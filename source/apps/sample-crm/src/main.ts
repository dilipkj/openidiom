/**
 * Northbeam: a fictional CRM with Open Idiom added through the script build. The app owns its pages, its
 * router and its controls; OpenIdiom.init gets them, plus the team's policy from the fixture.
 */
import { SAVE_LINES } from './strings';
import { ACME, FIXTURE, INITECH, controlOf, dealById, formatDate, freshState, pageOf, pageParas, parseDate } from './data';
import type { State } from './data';
import { createDemo, DEMO_ASKS } from './demo';
import { renderPage } from './pages';
import type { PageCtx } from './pages';
import { claudeLink, sdk } from './openidiom';
import type { SlateComponent, SlateViewRow, ApprovalInfo, DomControl, DomPage, RunOutcome, OpenIdiomHandle } from './openidiom';
import { closeSettings, createModelChoice, openSettings } from './settings';
import { avatar, h, icon, toast } from './ui';
import { stayInPlace } from './play';

const S = sdk();
/** Shown inside the site's Home page, which opens it as crm/?in=play: the page around it says what this is, so the banner is left out. */
const inPlay = new URLSearchParams(location.search).get('in') === 'play';
if (inPlay) stayInPlace();

const NAV: { id: string; label: string; icon: string }[] = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'inbox', label: 'Inbox', icon: 'inbox' },
  { id: 'contacts', label: 'Contacts', icon: 'contacts' },
  { id: 'companies', label: 'Companies', icon: 'companies' },
  { id: 'deals', label: 'Deals', icon: 'deals' },
  { id: 'reports', label: 'Reports', icon: 'reports' },
  { id: 'billing', label: 'Billing', icon: 'billing' },
];
const ROUTES = new Set(NAV.map((n) => n.id));

function routeFromHash(): string {
  const id = decodeURIComponent(location.hash.replace(/^#\/?/, '')).trim().toLowerCase();
  return ROUTES.has(id) ? id : 'home';
}

let state: State = freshState(routeFromHash());
let openidiom: OpenIdiomHandle;

/* ---------------------------------------------------------------- */
/* The shell                                                          */
/* ---------------------------------------------------------------- */

const navLinks = new Map<string, HTMLAnchorElement>();
const modelName = h('span', { class: 'model-name' });

function buildShell(): HTMLElement {
  const nav = h('nav', { class: 'side-nav', 'aria-label': 'Main' });
  NAV.forEach((item, i) => {
    if (item.id === 'billing') nav.append(h('p', { class: 'nav-label' }, 'Workspace'));
    const a = h('a', { href: `#${item.id}`, class: 'nav-item' }, icon(item.icon, 18), h('span', null, item.label));
    a.addEventListener('click', () => document.body.classList.remove('nav-open'));
    navLinks.set(item.id, a);
    nav.append(a);
    if (i === 1) nav.append(h('p', { class: 'nav-label' }, 'Sales'));
  });

  nav.append(h('div', { class: 'nav-slates', id: 'nav-slates' }, h('p', { class: 'nav-label' }, 'Custom views')));

  const modelBtn = h('button', { type: 'button', class: 'model-btn', id: 'open-settings' }, h('span', { class: 'openidiom-dot', 'aria-hidden': 'true' }), h('span', { class: 'model-text' }, h('span', { class: 'model-title' }, 'Open Idiom'), modelName), icon('sliders', 16));
  modelBtn.addEventListener('click', () => showSettings());

  const side = h(
    'aside',
    { class: 'side', id: 'side' },
    h('div', { class: 'brand' }, h('span', { class: 'logo-mark', 'aria-hidden': 'true' }, 'N'), h('span', null, 'Northbeam')),
    nav,
    h('div', { class: 'side-foot' }, modelBtn),
  );

  const menu = h('button', { type: 'button', class: 'icon-btn menu-btn', 'aria-label': 'Open the menu', 'aria-controls': 'side', 'aria-expanded': 'false' }, icon('menu', 20));
  menu.addEventListener('click', () => {
    const open = !document.body.classList.contains('nav-open');
    document.body.classList.toggle('nav-open', open);
    menu.setAttribute('aria-expanded', String(open));
  });

  const searchBtn = h('button', { type: 'button', class: 'icon-btn search-btn', 'aria-label': 'Search', 'aria-expanded': 'false' }, icon('search', 20));
  const top = h(
    'header',
    { class: 'top' },
    menu,
    h('span', { class: 'top-brand' }, h('span', { class: 'logo-mark', 'aria-hidden': 'true' }, 'N'), h('span', null, 'Northbeam')),
    buildSearch(),
    searchBtn,
    h('div', { class: 'top-right' }, fullscreenButton(), h('span', { class: 'me' }, avatar(FIXTURE.user), h('span', { class: 'me-name' }, FIXTURE.user))),
  );
  searchBtn.addEventListener('click', () => {
    const open = !top.classList.contains('search-open');
    top.classList.toggle('search-open', open);
    searchBtn.setAttribute('aria-expanded', String(open));
    if (open) top.querySelector<HTMLInputElement>('#search')?.focus();
  });

  const banner = h(
    'div',
    { class: 'banner', role: 'note' },
    h('span', { class: 'openidiom-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'banner-text' }, 'Northbeam is a fictional sample CRM with Open Idiom added. Every company, person and number in it is made up.'),
  );

  const scrim = h('div', { class: 'scrim', 'aria-hidden': 'true' });
  scrim.addEventListener('click', () => {
    document.body.classList.remove('nav-open');
    menu.setAttribute('aria-expanded', 'false');
  });

  const main = h('main', { id: 'main', 'data-openidiom-read': true, tabindex: '-1' });
  if (inPlay) document.documentElement.style.setProperty('--banner-h', '0px');
  return h('div', { class: 'app' }, inPlay ? null : banner, h('div', { class: 'frame' }, side, scrim, h('div', { class: 'col' }, top, main)));
}

/** Fills the window, when Claude opened this page in a chat that can do it. */
function fullscreenButton(): HTMLElement | null {
  const claude = claudeLink();
  if (!claude) return null;
  const b = h('button', { type: 'button', class: 'icon-btn' });
  const draw = (): void => {
    b.hidden = !claude.canFullscreen;
    b.setAttribute('aria-label', claude.fullscreen ? 'Leave full screen' : 'Full screen');
    b.replaceChildren(icon(claude.fullscreen ? 'shrink' : 'expand', 18));
  };
  b.addEventListener('click', () => void claude.toggleFullscreen());
  claude.onChange(draw);
  draw();
  return b;
}

/* ---- search: the app's own, not Open Idiom ---- */

interface Hit { label: string; sub: string; page: string; passage: string }

function searchIndex(): Hit[] {
  const hits: Hit[] = [];
  for (const d of state.deals) hits.push({ label: d.name, sub: `Deal · ${d.amount} · ${d.stage}`, page: 'deals', passage: d.id });
  for (const p of pageParas({ ...state, champions: false }, 'contacts')) {
    const [name, rest] = [p.text.split(',')[0]!, p.text.split(', ')[1]?.split('. ')[0] ?? ''];
    hits.push({ label: name, sub: `Contact · ${rest}`, page: 'contacts', passage: p.id });
  }
  for (const p of pageParas(state, 'companies')) {
    const name = ['Acme Corp', 'Northwind', 'Initech', 'Globex', 'Umbra Logistics'].find((c) => p.text.startsWith(c));
    if (name && !hits.some((x) => x.label === name)) hits.push({ label: name, sub: `Company · ${p.heading}`, page: 'companies', passage: p.id });
  }
  return hits;
}

function buildSearch(): HTMLElement {
  const input = h('input', { type: 'search', id: 'search', placeholder: 'Search deals, people and companies', 'aria-label': 'Search Northbeam', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'search-list', 'aria-autocomplete': 'list' });
  const list = h('ul', { class: 'search-list', id: 'search-list', role: 'listbox', hidden: true });
  let hits: Hit[] = [];
  let active = -1;
  const close = (): void => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    active = -1;
  };
  const choose = (hit: Hit): void => {
    close();
    input.value = '';
    input.blur();
    void (async () => {
      go(hit.page);
      await openidiom.adapter.reveal(hit.passage, hit.page);
    })();
  };
  const draw = (): void => {
    const q = input.value.trim().toLowerCase();
    list.replaceChildren();
    if (!q) return close();
    hits = searchIndex()
      .filter((x) => x.label.toLowerCase().includes(q) || x.sub.toLowerCase().includes(q))
      .slice(0, 6);
    if (!hits.length) list.append(h('li', { class: 'search-empty', role: 'option', 'aria-disabled': 'true' }, 'No matches. Ask Open Idiom instead, in the pill below.'));
    hits.forEach((hit, i) => {
      const li = h('li', { role: 'option', id: `search-${i}`, class: 'search-hit', 'aria-selected': String(i === active) }, h('span', { class: 'strong' }, hit.label), h('span', { class: 'muted small' }, hit.sub));
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        choose(hit);
      });
      list.append(li);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('input', () => {
    active = -1;
    draw();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hits.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      draw();
      input.setAttribute('aria-activedescendant', `search-${active}`);
    } else if (e.key === 'Enter') {
      const hit = hits[active >= 0 ? active : 0];
      if (hit) {
        e.preventDefault();
        choose(hit);
      }
    } else if (e.key === 'Escape') {
      input.value = '';
      close();
    }
  });
  input.addEventListener('blur', () => window.setTimeout(close, 120));
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !(t && (t.closest('input,textarea,select,[contenteditable]') || t.isContentEditable))) {
      e.preventDefault();
      input.focus();
    }
  });
  return h('div', { class: 'search' }, icon('search', 17), input, h('kbd', { class: 'kbd', 'aria-hidden': 'true' }, '/'), list);
}

/* ---------------------------------------------------------------- */
/* Rendering and moving between pages                                */
/* ---------------------------------------------------------------- */

function mainEl(): HTMLElement {
  return document.getElementById('main')!;
}

function render(opts: { keepScroll?: boolean } = {}): void {
  const y = window.scrollY;
  mainEl().replaceChildren(renderPage(state.page, ctx));
  for (const [id, a] of navLinks) {
    if (id === state.page) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  const name = NAV.find((n) => n.id === state.page)?.label ?? 'Home';
  document.title = `${name} · Northbeam`;
  if (opts.keepScroll) window.scrollTo(0, y);
  else window.scrollTo(0, 0);
}

function go(page: string): void {
  const id = ROUTES.has(page) ? page : 'home';
  if (id !== state.page) {
    state.page = id;
    render();
  }
  if (location.hash !== `#${id}`) location.hash = id;
}

window.addEventListener('hashchange', () => {
  const id = routeFromHash();
  if (id !== state.page) {
    state.page = id;
    render();
  }
});

/* ---------------------------------------------------------------- */
/* What the controls do                                              */
/* ---------------------------------------------------------------- */

function acmeChanges(): string[] {
  const d = dealById(state, ACME);
  if (!d) return [];
  const f = state.form;
  const out: string[] = [];
  const date = f.closeDate.trim();
  if (date && date !== d.close) out.push(SAVE_LINES.dateChange(d.close, date));
  if (f.stage !== d.stage) out.push(`Stage from ${d.stage} to ${f.stage}.`);
  if (f.note.trim()) out.push(`Note: ${f.note.trim()}`);
  return out;
}

function updateDirty(): void {
  const chip = document.getElementById('dirty');
  if (chip) chip.hidden = acmeChanges().length === 0;
}

function describeSave(): Partial<ApprovalInfo> {
  const d = dealById(state, ACME);
  const f = state.form;
  const changes = acmeChanges();
  const date = f.closeDate.trim();
  let askLine = 'There is nothing to save yet.';
  if (date && d && date !== d.close) askLine = SAVE_LINES.ask(date);
  else if (d && f.stage !== d.stage) askLine = `Set the Acme renewal to ${f.stage}?`;
  else if (f.note.trim()) askLine = 'Save the note on the Acme renewal?';
  return {
    title: SAVE_LINES.title,
    confirmLabel: SAVE_LINES.button,
    detail: changes.length ? changes.join(' ') : 'Nothing has changed yet, so saving would do nothing.',
    snap: JSON.stringify([f.closeDate.trim(), f.stage, f.note.trim(), d?.close, d?.stage]),
    askLine,
    noLine: SAVE_LINES.declined,
  };
}

function runSave(): RunOutcome {
  const d = dealById(state, ACME);
  if (!d) return { say: 'The Acme renewal is not here any more.' };
  const f = state.form;
  const date = f.closeDate.trim();
  const when = parseDate(date);
  if (date !== d.close && !when) return { say: 'That close date is not a date I can save. Nothing changed.' };
  const changes = acmeChanges();
  if (!changes.length) return { say: 'Nothing changed, so there was nothing to save.' };
  const log: string[] = [];
  if (when && date !== d.close) {
    const next = formatDate(when);
    log.push(`${FIXTURE.user} moved the close date from ${d.close} to ${next}.`);
    d.close = next;
  }
  if (f.stage !== d.stage) {
    log.push(`${FIXTURE.user} changed the stage from ${d.stage} to ${f.stage}.`);
    d.stage = f.stage;
    d.closeWord = f.stage === 'Closed won' ? 'Closed' : 'Closes';
  }
  if (f.note.trim()) log.push(`Note: ${f.note.trim().replace(/[.!?]?$/, '.')}`);
  state.history.push({ id: `D${state.nextHistory++}`, text: `${FIXTURE.today}. ${log.join(' ')}` });
  state.form = { closeDate: d.close, stage: d.stage, note: '' };
  if (state.page === 'deals') render({ keepScroll: true });
  return {
    say: SAVE_LINES.saved(d.close),
    receipt: `Saved the Acme Corp renewal. ${changes.join(' ')}`,
    passage: ACME,
  };
}

function runReminder(): RunOutcome {
  state.history.push({ id: `D${state.nextHistory++}`, text: `${FIXTURE.today}. ${FIXTURE.user} sent the renewal reminder to Dana Whitfield.` });
  if (state.page === 'deals') render({ keepScroll: true });
  return {
    say: 'Logged. This sample sends no real email.',
    receipt: 'Renewal reminder logged for Dana Whitfield at Acme Corp. This sample sends no real email.',
    passage: ACME,
  };
}

function runDelete(): RunOutcome {
  const d = dealById(state, INITECH);
  if (!d) return { say: 'The Initech seats add-on is already gone.' };
  state.deals = state.deals.filter((x) => x.id !== INITECH);
  if (state.page === 'deals') render({ keepScroll: true });
  return { say: 'Deleted the Initech seats add-on.', receipt: 'Deleted the Initech seats add-on. Reset the sample in settings to bring it back.' };
}

type Extra = Partial<Omit<DomControl, 'id' | 'page' | 'kind' | 'label' | 'risk'>>;

/**
 * Setting goes through the state, so a change can be put back after the person has moved to another
 * page. On the page itself the field shows it at once.
 */
function setField(field: keyof State['form'], id: string): (value: string | boolean) => void {
  return (value) => {
    ctx.formChanged(field, String(value));
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    if (el) el.value = state.form[field];
  };
}

function redrawIf(page: string): void {
  if (state.page === page) render({ keepScroll: true });
}

const EXTRAS: Record<string, Extra> = {
  'deals-closing-soon': {
    el: '#deals-closing-soon',
    get: () => state.closingSoon,
    set: (on) => {
      state.closingSoon = on === true;
      redrawIf('deals');
    },
  },
  'acme-close-date': { el: '#acme-close-date', get: () => state.form.closeDate, set: setField('closeDate', 'acme-close-date') },
  'acme-stage': { el: '#acme-stage', get: () => state.form.stage, set: setField('stage', 'acme-stage') },
  'acme-note': { el: '#acme-note', get: () => state.form.note, set: setField('note', 'acme-note') },
  'acme-save': { el: '#acme-save', target: 'section[aria-labelledby="h-edit"]', describe: describeSave, run: runSave },
  'acme-reminder': {
    el: '#acme-reminder',
    describe: () => ({
      title: 'Send the renewal reminder to Dana Whitfield?',
      confirmLabel: 'Send reminder',
      detail: 'Emails the renewal reminder to Dana Whitfield, VP Finance at Acme Corp. This sample only logs it.',
      snap: 'acme-reminder',
      askLine: 'Send the renewal reminder to Dana Whitfield?',
      noLine: 'No reminder sent.',
    }),
    run: runReminder,
  },
  'initech-delete': {
    el: '#initech-delete',
    target: `[data-openidiom-passage="${INITECH}"]`,
    ready: () => (dealById(state, INITECH) ? '' : 'The Initech seats add-on is already deleted.'),
    describe: () => {
      const d = dealById(state, INITECH);
      return {
        title: 'Delete the Initech seats add-on for good?',
        confirmLabel: 'Delete deal',
        detail: d ? `Removes the ${d.stage} deal worth ${d.amount} from the deal list. This cannot be undone.` : 'The deal is already gone.',
        snap: d ? `initech:${d.amount}:${d.stage}` : 'initech:gone',
        askLine: 'Deleting needs your click on the card.',
        noLine: 'Kept the Initech add-on.',
      };
    },
    run: runDelete,
  },
  'contacts-champions': {
    el: '#contacts-champions',
    get: () => state.champions,
    set: (on) => {
      state.champions = on === true;
      redrawIf('contacts');
    },
  },
  'contacts-email-all': { el: '#contacts-email-all' },
  'contacts-export': { el: '#contacts-export' },
  'report-period': {
    el: '#report-period',
    get: () => state.period,
    set: (value) => {
      state.period = String(value);
      redrawIf('reports');
    },
  },
};

const CONTROLS: DomControl[] = FIXTURE.controls.map((c) => ({
  id: c.id,
  page: c.page,
  kind: c.kind,
  label: c.label,
  about: c.about,
  intent: c.intent,
  risk: c.risk,
  options: c.options,
  ...EXTRAS[c.id],
}));

const PAGES: DomPage[] = FIXTURE.pages.map((p) => ({ id: p.id, name: p.name, about: p.about, aliases: p.aliases, prefix: p.prefix, title: p.title }));

const ctx: PageCtx = {
  get state() {
    return state;
  },
  press(controlId) {
    if (controlId === 'contacts-email-all') {
      toast('This sample does not send email. Open Idiom is not allowed to press this button at all: the policy blocks bulk email.');
      return;
    }
    if (controlId === 'contacts-export') {
      toast('This sample does not export files. The policy keeps exports away from Open Idiom.');
      return;
    }
    void openidiom?.personPress(controlId);
  },
  setClosingSoon(on) {
    state.closingSoon = on;
    render({ keepScroll: true });
  },
  setChampions(on) {
    state.champions = on;
    render({ keepScroll: true });
  },
  setPeriod(value) {
    state.period = value;
    render({ keepScroll: true });
  },
  formChanged(field, value) {
    state.form[field] = value;
    updateDirty();
  },
  notice: toast,
};

/* ---------------------------------------------------------------- */
/* Start                                                             */
/* ---------------------------------------------------------------- */

document.body.prepend(buildShell());
render();

/** Northbeam's own table, so a slate with a table in it uses the same rows, avatars and spacing as Deals. */
const slateTable: SlateComponent = (view, tools) => {
  const total = view.total;
  const cell = (row: SlateViewRow, i: number): HTMLElement => {
    const { text, was } = row.cells[i]!;
    const { name, type } = view.columns[i]!;
    const value = name === 'Owner' && text ? h('span', { class: 'who' }, avatar(text), h('span', null, text)) : h('span', { class: i === view.roles.title ? 'strong' : '' }, text);
    return h('td', { class: type === 'amount' ? 'num strong' : type === 'date' ? 'nowrap' : '' }, value, was ? h('span', { class: 'muted small block-line' }, `was ${was}`) : null);
  };
  const source = (row: SlateViewRow): HTMLElement => {
    const b = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Show ${row.cells[view.roles.title]?.text ?? 'this row'} on its page` }, icon('arrow', 16));
    b.addEventListener('click', () => tools.open(row));
    return b;
  };
  // Rows in an unusual state and grouped rows are left to Open Idiom's own table.
  if (view.groups.length > 1 || view.rows.some((r) => r.state)) return null;
  return h(
    'div',
    { class: 'scroll-x' },
    h(
      'table',
      { class: 'grid slate-grid' },
      h('thead', null, h('tr', null, ...view.columns.map((c) => h('th', { scope: 'col', class: c.type === 'amount' ? 'num' : '' }, c.name)), h('th', { scope: 'col', class: 'c-act' }, h('span', { class: 'vh' }, 'Source')))),
      h('tbody', null, ...view.rows.map((row) => h('tr', { class: 'row' }, ...view.columns.map((_, i) => cell(row, i)), h('td', { class: 'c-act' }, source(row))))),
      total ? h('tfoot', null, h('tr', null, ...view.columns.map((c, i) => h('td', { class: c.name === total.column ? 'num strong' : 'strong' }, c.name === total.column ? total.text : i === 0 ? 'Total' : '')), h('td', null))) : null,
    ),
  );
};

const demo = createDemo();
const choice = createModelChoice(demo);
const showModel = (): void => {
  modelName.textContent = choice.label();
};
choice.on(() => {
  showModel();
  openidiom?.bar.setMode(choice.label());
});
showModel();

function showSettings(): void {
  openSettings({
    choice,
    ask: (text) => void openidiom.ask(text, { via: 'typed' }),
    reset,
  });
}

function reset(): void {
  openidiom.stop();
  void openidiom.adapter.clearMarks('all');
  state = freshState(state.page);
  render();
}

openidiom = S.init({
  app: FIXTURE.app,
  pages: PAGES,
  current: () => state.page,
  go: (page) => go(page),
  read: (page) => pageParas(state, page).map((p) => ({ id: p.id, text: p.text, heading: p.heading })),
  controls: CONTROLS,
  policy: FIXTURE.policy,
  provider: () => choice.provider(),
  mode: () => choice.label(),
  actor: FIXTURE.user,
  storageKey: 'northbeam-openidiom',
  placeholder: 'Ask Northbeam anything',
  voice: { speak: true, handsFree: true, source: () => choice.voice() },
  welcome: { ask: 'What is the Acme renewal worth?' },
  // The Share button shows only where the server beside the app has sharing on. A copy inside Claude has no such server.
  customViews: { nav: '#nav-slates', components: { table: slateTable }, ...(claudeLink() ? {} : { share: { endpoint: '/' } }) },
  chips: {
    home: ['Put every payment and date in one place', 'What is the Acme renewal worth?', 'Who is the decision maker at Acme?'],
    deals: ['What is the Acme renewal worth?', 'Push Acme to the 30th', 'Put every payment and date in one place'],
    slate: ['Make the open deals cards', 'Group the deals by owner', 'Only show Acme'],
    contacts: ['Who is the decision maker at Acme?', 'Email every contact we have', 'Open deals'],
    '*': DEMO_ASKS.slice(0, 3),
  },
});

claudeLink()?.attach(openidiom);
const unregisterWebMCP = S.registerWebMCP(openidiom);

(window as unknown as { northbeam: unknown }).northbeam = {
  openidiom,
  demo,
  choice,
  get state() {
    return state;
  },
  reset,
  render,
  openSettings: showSettings,
  closeSettings,
  unregisterWebMCP,
  controlOf,
  pageOf,
};
