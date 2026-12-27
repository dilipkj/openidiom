/**
 * The side panel: the ask box and the microphone, the say-so card, and what Open Idiom kept (trail,
 * findings, views). It follows the active tab of its window. Opened as a tab, ?tab=<id> picks the
 * page it follows. Everything goes through the worker; this page never holds a key.
 */
import type { ApprovalCard, OrbState, TrailEntry } from '../../../../packages/sdk/src/types';
import { createListener } from '../../../../packages/sdk/src/web/voice';
import type { PanelPush } from '../background/panel';
import { byId, el, saveText, today, webLink, wireTabs } from '../shared/dom';
import { describeEntry, groupByAsk, plural, shortUrl, timeText, whereText } from '../shared/format';
import { call } from '../shared/requests';
import type { PanelTab, SettingsView, StoredFinding, StoredView, TabStatus } from '../shared/types';
import { PANEL_TABS } from '../shared/types';

const SHOW_ASKS = 40;

const pinned = (() => {
  const n = Number(new URLSearchParams(location.search).get('tab'));
  return Number.isInteger(n) && n > 0 ? n : null;
})();

let tabId: number | undefined;
let status: TabStatus | null = null;
let view: SettingsView | null = null;
let entries: TrailEntry[] = [];
let kept: { findings: StoredFinding[]; views: StoredView[] } = { findings: [], views: [] };
let speaking = false;

const STATE_WORDS: Partial<Record<OrbState, string>> = {
  listening: 'Listening',
  thinking: 'Thinking',
  going: 'Opening a page',
  landed: 'Found it',
  speaking: 'Speaking',
  ask: 'Waiting for you',
  cant: 'No answer',
};

/* ------------------------------------------------------------------ */
/* The page Open Idiom follows                                              */
/* ------------------------------------------------------------------ */

async function followedTab(): Promise<number | undefined> {
  if (pinned) return pinned;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return typeof tab?.id === 'number' ? tab.id : undefined;
}

async function refreshStatus(): Promise<void> {
  tabId = await followedTab();
  try {
    status = await call('status', tabId === undefined ? {} : { tabId });
  } catch {
    status = null;
  }
  renderHere();
  renderCard(status?.pending ?? null);
  byId('caption').textContent = status?.active ? status.lastSaid : '';
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return '';
  }
}

function shortcutText(): string {
  return view?.shortcuts.invoke || 'the Open Idiom keyboard shortcut';
}

function renderHere(stateWord?: string): void {
  const tag = byId('here-tag');
  const site = byId('here-site');
  const text = byId('here-text');
  const actions = byId('here-actions');
  actions.replaceChildren();
  tag.className = 'tag';
  const s = status;
  const origin = s?.tab?.origin ?? '';
  const host = hostOf(origin);
  site.textContent = s?.tab && origin ? `${host}${s.tab.title ? `  ·  ${s.tab.title}` : ''}` : '';

  const button = (label: string, onClick: () => void, cls = 'btn small'): HTMLButtonElement => {
    const b = el('button', { class: cls, type: 'button', text: label });
    b.addEventListener('click', onClick);
    actions.append(b);
    return b;
  };
  const allowButtons = (): void => {
    if (!origin || !s) return;
    if (s.alwaysAllowed) button('Stop always allowing', () => void setAllowed(origin, false));
    else button(`Always allow on ${host}`, () => void allowSite(origin));
  };

  if (!s || !s.tab) {
    tag.textContent = 'No page';
    text.textContent = 'Open a web page in this window to use Open Idiom.';
    return;
  }
  if (s.policyOff) {
    tag.textContent = 'Off';
    tag.classList.add('warn');
    text.textContent = 'Open Idiom is turned off in Settings, so it reads nothing.';
    button('Open Governance', () => void openOptions('governance'));
    return;
  }
  if (s.unsupported) {
    tag.textContent = 'Not a web page';
    text.textContent = 'Open Idiom works on web pages. This tab is a browser page or a file.';
    return;
  }
  if (s.siteBlocked) {
    tag.textContent = 'Blocked';
    tag.classList.add('warn');
    text.textContent = 'Your rules turn Open Idiom off on this site, so it reads nothing here.';
    button('Open Governance', () => void openOptions('governance'));
    return;
  }
  if (s.active) {
    tag.textContent = stateWord ?? (STATE_WORDS[s.state as OrbState] || 'On');
    tag.classList.add('on');
    text.textContent = s.alwaysAllowed
      ? `Open Idiom is on this page, and opens by itself on ${host}.`
      : 'Open Idiom is on this page. Ask here or in the pill at the bottom of the page.';
    allowButtons();
    button('Close on this page', () => void dismiss());
    return;
  }
  tag.textContent = 'Not on yet';
  if (s.canAccess) {
    text.textContent = 'Open Idiom can open on this page when you ask.';
    button('Use Open Idiom here', () => void useHere(), 'btn small primary');
  } else {
    text.textContent = `Open Idiom reads a page only after you ask it to. Click the Open Idiom button in the toolbar, or press ${shortcutText()}.`;
  }
  allowButtons();
}

async function useHere(): Promise<boolean> {
  if (tabId === undefined) return false;
  const r = await call('invoke', { tabId }).catch(() => ({ ok: false, why: 'failed' }));
  if (!r.ok) note(r.why === 'no-access' ? `Chrome needs a click on the Open Idiom toolbar button, or ${shortcutText()}, before Open Idiom can read this page.` : 'Open Idiom could not open on this page.', 'warn');
  await refreshStatus();
  return r.ok;
}

/** Must run straight from the click: Chrome asks the person, and only a click may ask. */
function allowSite(origin: string): Promise<void> {
  const host = hostOf(origin);
  return chrome.permissions.request({ origins: [`${origin}/*`] }).then(
    async (granted) => {
      if (!granted) {
        note(`Chrome did not allow access to ${host}, so nothing changed.`, 'warn');
        return;
      }
      await setAllowed(origin, true);
      note(`Open Idiom will open by itself on ${host}. You can stop that here or in Settings.`, 'ok');
    },
    () => note('Chrome could not ask for that permission here. Try again from Settings, under Governance.', 'warn'),
  );
}

async function setAllowed(origin: string, on: boolean): Promise<void> {
  await call('allowed', tabId === undefined ? { origin, on } : { origin, on, tabId }).catch(() => undefined);
  await refreshStatus();
}

async function dismiss(): Promise<void> {
  if (tabId !== undefined) await call('dismiss', { tabId }).catch(() => undefined);
  await refreshStatus();
}

function openOptions(section: string): Promise<void> {
  return chrome.storage.session
    .set({ 'openidiom.optionsSection': section })
    .catch(() => undefined)
    .then(() => chrome.runtime.openOptionsPage());
}

/* ------------------------------------------------------------------ */
/* The say-so card                                                     */
/* ------------------------------------------------------------------ */

let shownCard: string | null = null;

function renderCard(card: ApprovalCard | null): void {
  const box = byId('card');
  if (!card) {
    box.hidden = true;
    shownCard = null;
    return;
  }
  byId('card-title').textContent = card.title;
  byId('card-detail').textContent = card.detail;
  byId('card-note').textContent = card.note;
  byId('approve').textContent = card.confirmLabel ?? 'Approve';
  box.hidden = false;
  // Never focus Approve: a stray Enter must not say yes.
  if (shownCard !== card.id) byId('decline').focus({ preventScroll: true });
  shownCard = card.id;
}

async function decide(approve: boolean): Promise<void> {
  if (tabId === undefined) return;
  await call('decide', { tabId, approve }).catch(() => undefined);
  await refreshStatus();
}

/* ------------------------------------------------------------------ */
/* Asking                                                              */
/* ------------------------------------------------------------------ */

function note(text: string, kind: '' | 'warn' | 'ok' = ''): void {
  const n = byId('mic-note');
  n.textContent = text;
  n.className = `note small${kind ? ` ${kind}` : ''}`;
  n.hidden = !text;
}

async function ask(text: string, via: 'typed' | 'voice'): Promise<void> {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || tabId === undefined) return;
  if (!status?.active && status?.canAccess && !status.policyOff && !status.siteBlocked) await useHere();
  const r = await call('ask', { tabId, text: clean, via, handsFree: via === 'voice' && handsFree.checked }).catch(() => ({ ok: false, why: 'failed' }));
  if (r.ok) {
    note('');
    return;
  }
  if (r.why === 'not-on-page') note(`Open Idiom is not on this page yet. Click the Open Idiom button in the toolbar, or press ${shortcutText()}, then ask again.`, 'warn');
  else note('That did not go through. Try again.', 'warn');
}

byId<HTMLFormElement>('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const box = byId<HTMLInputElement>('ask-box');
  const text = box.value;
  box.value = '';
  void ask(text, 'typed');
});

byId('stop').addEventListener('click', () => {
  listener?.stop();
  if (tabId !== undefined) void call('stop', { tabId }).catch(() => undefined);
});

byId('approve').addEventListener('click', () => void decide(true));
byId('decline').addEventListener('click', () => void decide(false));
byId('open-options').addEventListener('click', () => void openOptions('model'));

/* ------------------------------------------------------------------ */
/* The microphone                                                      */
/* ------------------------------------------------------------------ */

const listener = (() => {
  try {
    return createListener({ lang: navigator.language });
  } catch {
    return null;
  }
})();

const micButton = byId<HTMLButtonElement>('mic');
const handsFree = byId<HTMLInputElement>('handsfree');

function setMicUi(listening: boolean): void {
  micButton.setAttribute('aria-pressed', String(listening));
  byId('mic-label').textContent = listening && listener?.mode === 'hold' ? 'Listening' : 'Hold to talk';
}

/** True when the microphone may be used now. Otherwise opens the one-time permission page. */
async function micReady(): Promise<boolean> {
  if (!listener || !listener.supported) {
    note('Speech input is not available in this browser. Type your question instead.', 'warn');
    return false;
  }
  let state: PermissionState = 'prompt';
  try {
    state = (await navigator.permissions.query({ name: 'microphone' as PermissionName })).state;
  } catch {
    state = 'prompt';
  }
  if (state === 'granted') return true;
  await chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
  note(
    state === 'denied'
      ? 'Chrome blocked the microphone for Open Idiom. The tab that opened explains how to allow it.'
      : 'Allow the microphone once in the tab that just opened, then come back here.',
    'warn',
  );
  return false;
}

if (listener) {
  listener.on('state', (s) => {
    setMicUi(s === 'listening');
    if (s === 'denied') {
      handsFree.checked = false;
      note('The microphone was blocked. Allow it for Open Idiom and try again.', 'warn');
    }
    if (s === 'unsupported') note('Speech input is not available in this browser. Type your question instead.', 'warn');
  });
  listener.on('partial', (text) => {
    byId('heard').textContent = text;
    if (tabId !== undefined) void call('heard', { tabId, text, final: false }).catch(() => undefined);
  });
  listener.on('submit', (text) => {
    byId('heard').textContent = '';
    if (tabId !== undefined) void call('heard', { tabId, text, final: true }).catch(() => undefined);
    void ask(text, 'voice');
  });
}

let holding = false;
async function holdStart(): Promise<void> {
  if (holding || !listener) return;
  holding = true;
  if (handsFree.checked) {
    handsFree.checked = false;
    listener.stop();
  }
  if (!(await micReady())) {
    holding = false;
    return;
  }
  if (!holding) return;
  if (tabId !== undefined) void call('stop', { tabId }).catch(() => undefined);
  listener.start('hold');
}

function holdEnd(): void {
  if (!holding) return;
  holding = false;
  if (listener?.mode === 'hold') listener.stop();
}

micButton.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  micButton.setPointerCapture(e.pointerId);
  void holdStart();
});
micButton.addEventListener('pointerup', holdEnd);
micButton.addEventListener('pointercancel', holdEnd);
micButton.addEventListener('keydown', (e) => {
  if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
    e.preventDefault();
    void holdStart();
  }
});
micButton.addEventListener('keyup', (e) => {
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    holdEnd();
  }
});

handsFree.addEventListener('change', () => {
  if (!listener) return;
  if (!handsFree.checked) {
    listener.stop();
    return;
  }
  void micReady().then((ok) => {
    if (!ok) {
      handsFree.checked = false;
      return;
    }
    listener.start('handsfree');
    // Open Idiom's own voice must not be heard as a question.
    if (speaking) listener.pause();
  });
});

/* ------------------------------------------------------------------ */
/* Tabs: trail, findings, views                                        */
/* ------------------------------------------------------------------ */

const tabButtons = PANEL_TABS.map((t) => byId(`tab-${t}`));

function selectTab(index: number): void {
  PANEL_TABS.forEach((t, i) => {
    const on = i === index;
    tabButtons[i]!.setAttribute('aria-selected', String(on));
    tabButtons[i]!.tabIndex = on ? 0 : -1;
    byId(`pane-${t}`).hidden = !on;
  });
}

function showTab(tab: PanelTab): void {
  selectTab(Math.max(0, PANEL_TABS.indexOf(tab)));
}

wireTabs(tabButtons, selectTab);

function setCount(tab: PanelTab, n: number): void {
  const button = byId(`tab-${tab}`);
  const name = tab === 'trail' ? 'Trail' : tab === 'findings' ? 'Findings' : 'Views';
  button.replaceChildren(name, ...(n ? [el('span', { class: 'count', text: String(n) })] : []));
}

let trailTimer = 0;
function scheduleTrail(): void {
  if (trailTimer) return;
  trailTimer = window.setTimeout(() => {
    trailTimer = 0;
    renderTrail();
  }, 120);
}

function renderTrail(): void {
  const list = byId('trail');
  const open = new Set([...list.querySelectorAll('details[open]')].map((d) => d.getAttribute('data-ask')));
  const groups = groupByAsk(entries).filter((g) => g.text || g.entries.some((e) => e.type === 'ask' || e.type === 'policy'));
  setCount('trail', groups.length);
  if (!groups.length) {
    list.replaceChildren(el('li', { class: 'empty', text: 'Nothing yet. Each ask you make is written here: what was read, what was sent and where, and every action with its rule.' }));
    return;
  }
  const items = groups.slice(0, SHOW_ASKS).map((g, i) => {
    const details = el('details', { class: 'ask-group-details', 'data-ask': g.ask });
    if (open.has(g.ask) || (i === 0 && !open.size)) details.open = true;
    const meta = el(
      'span',
      { class: 'meta' },
      el('span', { text: timeText(g.at) }),
      g.page ? el('span', { text: shortUrl(g.page) }) : null,
      g.blocked ? el('span', { class: 'tag warn', text: `${g.blocked} blocked` }) : null,
      g.done ? null : el('span', { class: 'tag', text: 'Running' }),
    );
    details.append(
      el('summary', {}, el('span', { class: 'q', text: g.text || 'Ask kept as a hash only' }), meta),
      el(
        'ol',
        { class: 'entries' },
        ...g.entries.map((e) => {
          const line = describeEntry(e);
          const waiting = e.type === 'action' && (e.data as { verdict?: unknown }).verdict === 'ask';
          return el(
            'li',
            { class: `entry${line.warn ? ' warn' : waiting ? ' wait' : ''}`, 'data-type': e.type },
            el('span', { class: 'label', text: line.label }),
            el('span', { class: 'time', text: line.time }),
            el('span', { class: 'detail', text: line.detail }),
          );
        }),
      ),
    );
    return el('li', { class: `ask-group${g.blocked ? ' blocked' : ''}` }, details);
  });
  if (groups.length > SHOW_ASKS) items.push(el('li', { class: 'more', text: `Showing the latest ${SHOW_ASKS} of ${groups.length} asks. Export to see them all.` }));
  list.replaceChildren(...items);
}

async function loadTrail(): Promise<void> {
  entries = await call('trail.list', { limit: 2000 }).catch(() => []);
  renderTrail();
}

function removeButton(kind: 'finding' | 'view', id: string, what: string): HTMLButtonElement {
  const b = el('button', { class: 'btn quiet small', type: 'button', text: 'Remove', 'aria-label': `Remove ${kind}: ${what}` });
  b.addEventListener('click', () => {
    void call('keep.remove', { kind, id }).then(loadKept, () => undefined);
  });
  return b;
}

function fromLine(item: { url: string; title?: string; pageTitle?: string; site: string; at: string }): HTMLElement {
  // A view's title is its own, and a finding's is the page's.
  const page = item.pageTitle ?? item.title;
  return el('p', { class: 'from' }, 'From ', webLink(item.url, page || item.site || shortUrl(item.url)), `  ·  ${timeText(item.at)}`);
}

function renderFindings(): void {
  const list = byId('findings');
  setCount('findings', kept.findings.length);
  if (!kept.findings.length) {
    list.replaceChildren(el('li', { class: 'empty', text: 'No findings yet. When Open Idiom answers from a page, it keeps the claim and where it came from here.' }));
    return;
  }
  list.replaceChildren(
    ...kept.findings.map((f) =>
      el(
        'li',
        { class: 'kept-item', 'data-id': f.id },
        el('p', { class: 'claim', text: f.claim }),
        fromLine(f),
        el('div', { class: 'foot' }, el('p', { class: 'asked', text: f.ask ? `You asked: ${f.ask}` : '' }), removeButton('finding', f.id, f.claim)),
      ),
    ),
  );
}

function viewBody(v: StoredView): HTMLElement {
  const body = el('div', { class: 'view-body' });
  const items = v.items ?? [];
  const s = (x: unknown): string => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
  switch (v.kind) {
    case 'table': {
      const table = el('table');
      if (v.columns?.length) table.append(el('thead', {}, el('tr', {}, ...v.columns.map((c) => el('th', { scope: 'col', text: c })))));
      table.append(el('tbody', {}, ...(v.rows ?? []).map((r) => el('tr', {}, ...r.cells.map((c) => el('td', { text: c }))))));
      body.append(table);
      break;
    }
    case 'timeline':
      body.append(el('ol', {}, ...items.map((it) => el('li', {}, it.when ? el('span', { class: 'when', text: s(it.when) }) : null, s(it.what)))));
      break;
    case 'steps':
      body.append(el('ol', {}, ...items.map((it) => el('li', {}, el('strong', { text: s(it.title) }), it.detail ? ` ${s(it.detail)}` : ''))));
      break;
    case 'checklist':
      body.append(el('ul', { class: 'check' }, ...items.map((it) => el('li', { text: s(it.text) }))));
      break;
    case 'numbers':
      body.append(
        el(
          'div',
          { class: 'nums' },
          ...items.map((it) =>
            el('div', { class: 'num' }, el('div', { class: 'label', text: s(it.label) }), el('div', { class: 'value', text: s(it.value) }), it.note ? el('div', { class: 'note', text: s(it.note) }) : null),
          ),
        ),
      );
      break;
    case 'bars': {
      const max = Math.max(1, ...items.map((it) => Math.abs(Number(it.value) || 0)));
      body.append(
        el(
          'div',
          { class: 'bars' },
          ...items.map((it) => {
            const fill = el('div', { class: 'bar-fill' });
            fill.style.width = `${Math.round((Math.abs(Number(it.value) || 0) / max) * 100)}%`;
            return el('div', { class: 'bar-row' }, el('span', { text: s(it.label) }), el('div', { class: 'bar-track', 'aria-hidden': 'true' }, fill), el('span', { text: s(it.display) || s(it.value) }));
          }),
        ),
      );
      break;
    }
    default:
      body.append(el('div', { class: 'cards' }, ...items.map((it) => el('div', { class: 'vcard' }, el('strong', { text: s(it.title) }), it.detail ? el('div', { class: 'detail', text: s(it.detail) }) : null))));
  }
  return body;
}

function renderViews(): void {
  const list = byId('views');
  setCount('views', kept.views.length);
  if (!kept.views.length) {
    list.replaceChildren(el('li', { class: 'empty', text: 'No views yet. Ask Open Idiom to compare or list things, such as "make a table of the plans", and the view is kept here.' }));
    return;
  }
  list.replaceChildren(
    ...kept.views.map((v) =>
      el(
        'li',
        { class: 'kept-item', 'data-id': v.id },
        el('div', { class: 'view-head' }, el('h3', { text: v.title }), el('span', { class: 'tag', text: v.kind })),
        viewBody(v),
        fromLine(v),
        el('div', { class: 'foot' }, el('p', { class: 'asked', text: v.ask ? `You asked: ${v.ask}` : '' }), removeButton('view', v.id, v.title)),
      ),
    ),
  );
}

async function loadKept(): Promise<void> {
  kept = await call('keep.list', {}).catch(() => ({ findings: [], views: [] }));
  renderFindings();
  renderViews();
}

byId('verify').addEventListener('click', () => {
  const out = byId('verify-result');
  out.className = 'small';
  out.textContent = 'Checking every entry...';
  void call('trail.verify', {}).then(
    (r) => {
      out.className = `small ${r.ok ? 'ok' : 'warn'}`;
      out.textContent = r.ok
        ? r.count
          ? `All ${plural(r.count, 'entry', 'entries')} check out. The chain is unbroken.`
          : 'The trail is empty, so there is nothing to check.'
        : `The chain breaks at entry ${(r.brokenAt ?? 0) + 1} of ${r.count}. An entry was changed or removed.`;
    },
    () => {
      out.className = 'small warn';
      out.textContent = 'The trail could not be read.';
    },
  );
});

function exportAs(format: 'jsonl' | 'otlp'): void {
  void call('trail.export', { format }).then(
    (r) => {
      if (format === 'jsonl') saveText(`openidiom-trail-${today()}.jsonl`, r.text, 'application/jsonl');
      else saveText(`openidiom-trail-${today()}.otlp.json`, r.text, 'application/json');
      const out = byId('verify-result');
      out.className = 'small';
      out.textContent = `Exported ${plural(r.count, 'entry', 'entries')}.`;
    },
    () => undefined,
  );
}

byId('export-jsonl').addEventListener('click', () => exportAs('jsonl'));
byId('export-otlp').addEventListener('click', () => exportAs('otlp'));

/* ------------------------------------------------------------------ */
/* Settings shown here                                                 */
/* ------------------------------------------------------------------ */

async function loadSettings(): Promise<void> {
  try {
    view = await call('settings.get', {});
  } catch {
    view = null;
  }
  const meter = byId('meter');
  meter.textContent = view?.model.kind === 'allowance' && view.allowance.meter ? view.allowance.meter : '';
  meter.hidden = !meter.textContent;
  const line = byId('model-line');
  line.replaceChildren();
  if (view) {
    const m = view.model;
    const where = m.kind === 'none' && !m.ready ? m.missing ?? '' : whereText(m);
    const change = el('a', { href: '#', text: m.ready ? 'Change' : 'Pick a model' });
    change.addEventListener('click', (e) => {
      e.preventDefault();
      void openOptions('model');
    });
    const notReady = !m.ready && m.kind !== 'none' ? ` (not ready${m.missing ? `: ${m.missing}` : ''})` : '';
    line.append(`${m.label}${notReady}. ${where} `, change);
  }
}

/* ------------------------------------------------------------------ */
/* Live updates from the worker                                        */
/* ------------------------------------------------------------------ */

function onPush(msg: PanelPush): void {
  switch (msg.t) {
    case 'trail':
      entries.push(msg.entry);
      if (entries.length > 2000) entries.splice(0, entries.length - 2000);
      scheduleTrail();
      break;
    case 'tab':
      void refreshStatus();
      break;
    case 'state':
      if (msg.tabId === tabId && status?.active) renderHere(STATE_WORDS[msg.state] || 'On');
      break;
    case 'say':
      if (msg.tabId === tabId) byId('caption').textContent = msg.text;
      break;
    case 'heard':
      if (msg.tabId === tabId) byId('heard').textContent = msg.final ? '' : msg.text;
      break;
    case 'approval':
      if (msg.tabId === tabId) renderCard(msg.card);
      break;
    case 'kept':
      void loadKept();
      break;
    case 'speaking':
      speaking = msg.on;
      if (listener?.mode === 'handsfree') {
        if (msg.on) listener.pause();
        else listener.resume();
      }
      break;
    case 'show':
      showTab(msg.tab);
      break;
    case 'settings':
      void loadSettings().then(refreshStatus);
      break;
  }
}

function connect(): void {
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: 'openidiom-panel' });
  } catch {
    setTimeout(connect, 1000);
    return;
  }
  port.onMessage.addListener((msg: PanelPush) => onPush(msg));
  port.onDisconnect.addListener(() => {
    // The worker went to sleep or restarted. Come back and catch up on what was missed.
    setTimeout(() => {
      connect();
      void Promise.all([loadTrail(), loadKept(), loadSettings().then(refreshStatus)]);
    }, 500);
  });
}

async function start(): Promise<void> {
  connect();
  await loadSettings();
  await Promise.all([refreshStatus(), loadTrail(), loadKept()]);
  const asked = await call('panel.take', {}).catch(() => ({ tab: null }));
  if (asked.tab) showTab(asked.tab);
}

void start();
