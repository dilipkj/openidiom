/**
 * One Open Idiom per tab. The runner, the gate, the provider and the trail all live here in the service worker.
 * The content script in the tab is eyes and hands: it reads the page, draws marks and shows the pill.
 * The adapter below is how the runner reaches it, one message at a time.
 */
import { siteAllowed } from '../../../../packages/sdk/src/policy';
import { createOpenIdiom } from '../../../../packages/sdk/src/runner';
import type { AppAdapter, AskResult, Lines, OrbState, OpenIdiom, Snapshot } from '../../../../packages/sdk/src/types';
import { isWebUrl, linkAllowed, originOf, originPattern, readBox, readSnapshot, sameOrigin } from '../shared/messages';
import type { ContentPrefs, FromContent, NoticeAction, ToContent } from '../shared/messages';
import type { PanelTab, TabStatus } from '../shared/types';
import { getTrail, pruneTrail } from './audit';
import { askSummary } from '../shared/format';
import { addFinding, addView } from './keep';
import { currentMeter, noteAllowance, resolveProvider, summarize } from './models';
import { toPanels } from './panel';
import { saveSettings } from './settings';
import { hush, speak } from './speech';
import { current } from './state';

const LINES: Partial<Lines> = {
  allowanceOut: 'Free asks are used up for today. Add your own key to keep going.',
  noModel: 'No model is set up yet. Open Open Idiom options to pick one.',
  siteBlocked: 'Open Idiom is turned off on this site.',
  off: 'Open Idiom is turned off.',
};

/** Links offered to the model as pages it may open. */
const MAX_LINKS = 40;
const LOAD_TIMEOUT_MS = 20000;
const REPLY_TIMEOUT_MS = 8000;
const SESSIONS_KEY = 'openidiom.sessions';

export interface Session {
  tabId: number;
  windowId: number;
  origin: string;
  url: string;
  title: string;
  openidiom: OpenIdiom;
  /** Page id from the last snapshot, lower case, to its address. */
  pages: Map<string, { url: string; name: string }>;
  /** Addresses Open Idiom navigated away from, for "go back". */
  backStack: string[];
  navigating: boolean;
  state: OrbState;
  lastSaid: string;
  lastError: string;
  off: (() => void)[];
}

const sessions = new Map<number, Session>();

export function getSession(tabId: number): Session | undefined {
  return sessions.get(tabId);
}

export function allSessions(): Session[] {
  return [...sessions.values()];
}

/* ---------------- talking to the content script ---------------- */

function toContent(s: Session, msg: ToContent): void {
  chrome.tabs.sendMessage(s.tabId, msg, { frameId: 0 }).catch(() => undefined);
}

async function request(s: Session, msg: ToContent, timeoutMs = REPLY_TIMEOUT_MS): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The page did not answer.')), timeoutMs);
  });
  try {
    return await Promise.race([chrome.tabs.sendMessage(s.tabId, msg, { frameId: 0 }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function alive(tabId: number): Promise<boolean> {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { t: 'ping' } satisfies ToContent, { frameId: 0 });
    return !!reply && (reply as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

async function inject(s: Session): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId: s.tabId }, files: ['content.js'] });
  await sendPrefs(s);
}

export async function prefsFor(s: Session): Promise<ContentPrefs> {
  const settings = current.settings;
  const commands = await chrome.commands.getAll().catch(() => [] as chrome.commands.Command[]);
  const panelShortcut = commands.find((c) => c.name === 'open-side-panel')?.shortcut ?? '';
  return {
    theme: settings.theme,
    markStyle: settings.markStyle,
    ink: settings.ink,
    notes: settings.notes,
    voice: settings.speak,
    meter: await currentMeter(),
    alwaysAllowed: settings.alwaysAllow.includes(s.origin),
    canAlwaysAllow: true,
    panelShortcut,
  };
}

async function sendPrefs(s: Session): Promise<void> {
  toContent(s, { t: 'prefs', prefs: await prefsFor(s) });
}

/** Sends fresh preferences to every pill, after a setting changed. */
export async function broadcastPrefs(): Promise<void> {
  await Promise.all(allSessions().map((s) => sendPrefs(s)));
}

export function notice(s: Session, text: string, action?: NoticeAction): void {
  toContent(s, action ? { t: 'notice', text, action } : { t: 'notice', text });
}

/* ---------------- navigation ---------------- */

/** Resolves with the tab once a navigation that starts after this call has finished loading. */
function waitForLoad(tabId: number): Promise<chrome.tabs.Tab> {
  return new Promise((resolve) => {
    let started = false;
    const finish = (): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listen);
      chrome.tabs.get(tabId).then(resolve, () => resolve({ id: tabId } as chrome.tabs.Tab));
    };
    const listen = (id: number, info: chrome.tabs.OnUpdatedInfo): void => {
      if (id !== tabId) return;
      if (info.status === 'loading') started = true;
      else if (info.status === 'complete' && started) finish();
    };
    const timer = setTimeout(finish, LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(listen);
  });
}

async function navigate(s: Session, url: string, remember: boolean): Promise<void> {
  if (!linkAllowed(url, s.url)) throw new Error('That link leaves this site, so Open Idiom does not open it.');
  const from = s.url;
  s.navigating = true;
  try {
    const loaded = waitForLoad(s.tabId);
    await chrome.tabs.update(s.tabId, { url });
    const tab = await loaded;
    // A redirect can take a same-site link to another site. Access ends there, and so does Open Idiom.
    if (!tab.url || !sameOrigin(tab.url, s.origin)) {
      endSession(s.tabId);
      throw new Error('The link went to another site.');
    }
    s.url = tab.url;
    s.title = tab.title ?? '';
    if (remember) s.backStack.push(from);
    await inject(s);
  } finally {
    s.navigating = false;
  }
}

/* ---------------- the adapter ---------------- */

function makeAdapter(s: Session): AppAdapter {
  return {
    async snapshot(): Promise<Snapshot> {
      const tab = await chrome.tabs.get(s.tabId);
      if (tab.url && sameOrigin(tab.url, s.origin)) s.url = tab.url;
      const raw = await request(s, { t: 'snapshot', offLimits: current.policy.off_limits, maxLinks: MAX_LINKS });
      const snap = readSnapshot(raw, s.url);
      if (!snap) throw new Error('The page could not be read.');
      s.pages = new Map(snap.pages.filter((p) => p.url).map((p) => [p.id.toLowerCase(), { url: p.url as string, name: p.name }]));
      if (snap.title) s.title = snap.title;
      return snap;
    },
    async go(pageId: string): Promise<void> {
      const key = pageId.trim().toLowerCase();
      if (key === 'here') return;
      const target = s.pages.get(key);
      if (!target) throw new Error('Open Idiom does not know that page.');
      await navigate(s, target.url, true);
    },
    async highlight(passage, range, note) {
      return readBox(await request(s, note ? { t: 'highlight', passage, range, note } : { t: 'highlight', passage, range }));
    },
    async ink(passage, range, shape) {
      return readBox(await request(s, { t: 'ink', passage, range, shape }));
    },
    async clearMarks(scope) {
      await request(s, { t: 'clear', scope }).catch(() => undefined);
    },
    async scroll(cmd) {
      return (await request(s, { t: 'scroll', cmd }).catch(() => false)) === true;
    },
    async back() {
      const previous = s.backStack.pop();
      if (!previous) return false;
      await navigate(s, previous, false);
      return true;
    },
    async showView() {
      toPanels({ t: 'kept' });
      notice(s, 'Saved a view. It is in the side panel under Views.', { label: 'Open the side panel', kind: 'panel' });
    },
  };
}

/* ---------------- sessions ---------------- */

function createSession(tab: chrome.tabs.Tab): Session {
  const tabId = tab.id as number;
  const url = tab.url ?? '';
  const s: Session = {
    tabId,
    windowId: tab.windowId,
    origin: originOf(url),
    url,
    title: tab.title ?? '',
    openidiom: null as unknown as OpenIdiom,
    pages: new Map(),
    backStack: [],
    navigating: false,
    state: 'idle',
    lastSaid: '',
    lastError: '',
    off: [],
  };
  s.openidiom = createOpenIdiom({
    adapter: makeAdapter(s),
    provider: () => resolveProvider(),
    policy: current.policy,
    trail: getTrail(),
    actor: 'local',
    lines: LINES,
    offlineFallback: true,
  });
  wire(s);
  sessions.set(tabId, s);
  void remember();
  return s;
}

function wire(s: Session): void {
  const { openidiom } = s;
  s.off.push(
    openidiom.on('state', ({ state, box }) => {
      s.state = state;
      toContent(s, box ? { t: 'state', state, box } : { t: 'state', state });
      toPanels({ t: 'state', tabId: s.tabId, state });
    }),
    openidiom.on('say', ({ id, text }) => sayLine(s, id, text)),
    openidiom.on('hush', () => {
      hush();
      toContent(s, { t: 'hush' });
      toPanels({ t: 'speaking', on: false });
    }),
    openidiom.on('approval', ({ card }) => {
      toContent(s, { t: 'approval', card });
      toPanels({ t: 'approval', tabId: s.tabId, card });
    }),
    openidiom.on('finding', (finding) => {
      toContent(s, { t: 'finding', finding });
      void addFinding(finding, { url: s.url, title: s.title }).then(() => toPanels({ t: 'kept' }));
    }),
    openidiom.on('view', (view) => {
      void addView(view, { url: s.url, title: s.title }).then(() => toPanels({ t: 'kept' }));
    }),
    openidiom.on('trail', (entry) => toContent(s, { t: 'trail', entry })),
    openidiom.on('status', ({ text }) => toContent(s, { t: 'status', text })),
    openidiom.on('error', ({ code }) => {
      s.lastError = code ?? 'error';
    }),
    openidiom.on('done', (result) => {
      void afterAsk(s, result);
    }),
  );
}

function sayLine(s: Session, id: string, text: string): void {
  const settings = current.settings;
  const voiced = settings.speak;
  s.lastSaid = text;
  toContent(s, { t: 'say', id, text, voiced });
  toPanels({ t: 'say', tabId: s.tabId, text });
  if (!voiced) return;
  speak(text, { voiceName: settings.voiceName, rate: settings.rate }, {
    onStart: () => toPanels({ t: 'speaking', on: true }),
    onWord: (index) => toContent(s, { t: 'word', id, index }),
    onEnd: (spoken) => {
      // Without a voice the caption keeps its own pace, so only a line that was really said ends it.
      if (spoken) toContent(s, { t: 'sayEnd', id });
      toPanels({ t: 'speaking', on: false });
    },
  });
}

async function afterAsk(s: Session, result: AskResult): Promise<void> {
  const error = s.lastError;
  s.lastError = '';
  const meter = await noteAllowance(result.allowance, error).catch(() => null);
  if (meter !== null || error === 'allowance') await sendPrefs(s);
  toContent(s, { t: 'history', items: s.openidiom.history.slice(-12).reverse().map((t) => ({ ask: t.ask, said: t.said })) });
  const line = askSummary(result);
  if (line) toContent(s, { t: 'status', text: line });
  if (error === 'allowance') {
    notice(s, 'Free asks are used up for today.', { label: 'Add your own key', kind: 'options', section: 'model' });
  } else if (error === 'auth') {
    notice(s, 'The model did not accept the key.', { label: 'Open model settings', kind: 'options', section: 'model' });
  } else if (result.engine === 'offline matcher') {
    const summary = await summarize(current.settings);
    if (summary.ready && summary.kind === 'none') return finishAsk(s);
    notice(
      s,
      summary.kind === 'none' ? 'That answer came from the offline matcher. Pick a model for real answers.' : `${summary.label} is not ready. ${summary.missing ?? ''}`.trim(),
      { label: summary.kind === 'none' ? 'Pick a model' : 'Open model settings', kind: 'options', section: 'model' },
    );
  }
  await finishAsk(s);
}

async function finishAsk(s: Session): Promise<void> {
  await pruneTrail(current.policy.trail.keep_days).catch(() => 0);
  toPanels({ t: 'tab', tabId: s.tabId });
}

/** Ends a session: the runner stops, the pill goes away, nothing more is read. */
export function endSession(tabId: number, removePill = true): void {
  const s = sessions.get(tabId);
  if (!s) return;
  sessions.delete(tabId);
  try {
    s.openidiom.stop();
  } catch {
    // Already stopped.
  }
  for (const off of s.off) off();
  if (removePill) toContent(s, { t: 'dismiss' });
  hush();
  void remember();
  toPanels({ t: 'tab', tabId });
}

/** Keeps the list of tabs Open Idiom is on in session storage, so a restarted worker can pick them up again. */
async function remember(): Promise<void> {
  const list: Record<string, string> = {};
  for (const s of sessions.values()) list[String(s.tabId)] = s.origin;
  await chrome.storage.session.set({ [SESSIONS_KEY]: list }).catch(() => undefined);
}

async function rememberedOrigin(tabId: number): Promise<string> {
  const got = await chrome.storage.session.get(SESSIONS_KEY).catch(() => ({} as Record<string, unknown>));
  const list = (got[SESSIONS_KEY] ?? {}) as Record<string, string>;
  return typeof list[String(tabId)] === 'string' ? list[String(tabId)] : '';
}

async function badge(tabId: number, why: 'off' | 'blocked' | 'unsupported' | null): Promise<void> {
  const titles = {
    off: 'Open Idiom is turned off. Turn it on in Open Idiom options.',
    blocked: 'Open Idiom is turned off on this site by your policy.',
    unsupported: 'Open Idiom works on web pages that start with http or https.',
  };
  try {
    await chrome.action.setBadgeText({ tabId, text: why ? (why === 'unsupported' ? '' : 'off') : '' });
    if (why) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#191916' });
    await chrome.action.setTitle({ tabId, title: why ? titles[why] : 'Open Idiom: ask about this page' });
  } catch {
    // The tab closed.
  }
}

export interface InvokeResult {
  ok: boolean;
  why?: 'off' | 'blocked' | 'unsupported' | 'no-access' | 'removed';
}

/**
 * Puts Open Idiom on a tab: after a toolbar click or the shortcut (which grant activeTab), or on a site the
 * person chose to always allow. With toggle, a second click takes it off again.
 */
export async function invoke(tabId: number, how: { focus: boolean; toggle: boolean }): Promise<InvokeResult> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, why: 'no-access' };
  }
  const url = tab.url ?? '';
  if (!isWebUrl(url)) {
    await badge(tabId, 'unsupported');
    return { ok: false, why: 'unsupported' };
  }
  if (!current.policy.enabled) {
    endSession(tabId);
    await badge(tabId, 'off');
    return { ok: false, why: 'off' };
  }
  if (!siteAllowed(current.policy, url)) {
    endSession(tabId);
    await badge(tabId, 'blocked');
    return { ok: false, why: 'blocked' };
  }
  let s = sessions.get(tabId);
  if (s && s.origin !== originOf(url)) {
    endSession(tabId, false);
    s = undefined;
  }
  const running = s ? await alive(tabId) : false;
  if (s && running && how.toggle) {
    endSession(tabId);
    return { ok: true, why: 'removed' };
  }
  s ??= createSession(tab);
  s.url = url;
  s.windowId = tab.windowId;
  try {
    if (!running) await inject(s);
  } catch {
    endSession(tabId, false);
    return { ok: false, why: 'no-access' };
  }
  await badge(tabId, null);
  if (how.focus) toContent(s, { t: 'open', focus: true });
  toPanels({ t: 'tab', tabId });
  return { ok: true };
}

/** A message from a content script whose session the worker no longer holds, after a restart. */
async function revive(tabId: number, senderUrl: string): Promise<Session | undefined> {
  const origin = originOf(senderUrl);
  if (!origin || (await rememberedOrigin(tabId)) !== origin) return undefined;
  if (!current.policy.enabled || !siteAllowed(current.policy, senderUrl)) return undefined;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || !tab.url || !sameOrigin(tab.url, origin)) return undefined;
  return sessions.get(tabId) ?? createSession(tab);
}

/** Starts an ask on a tab, from the pill or the side panel. */
export function askOn(s: Session, text: string, via: 'typed' | 'voice', handsFree = false): void {
  if (!current.policy.enabled || !siteAllowed(current.policy, s.url)) {
    endSession(s.tabId);
    return;
  }
  hush();
  void s.openidiom.ask(text, { via, handsFree });
}

/**
 * Opens the side panel. Chrome allows this only inside a user gesture, so it is called before anything
 * is awaited. Resolves false when Chrome refused.
 */
export function openPanel(where: { tabId?: number; windowId?: number }, tab?: PanelTab): Promise<boolean> {
  if (tab) {
    void chrome.storage.session.set({ 'openidiom.panelTab': tab }).catch(() => undefined);
    toPanels({ t: 'show', tab });
  }
  let opening: Promise<void>;
  try {
    opening = where.tabId !== undefined ? chrome.sidePanel.open({ tabId: where.tabId }) : chrome.sidePanel.open({ windowId: where.windowId as number });
  } catch {
    return Promise.resolve(false);
  }
  return opening.then(() => true, () => false);
}

export async function openOptions(section?: string): Promise<void> {
  if (section) await chrome.storage.session.set({ 'openidiom.optionsSection': section }).catch(() => undefined);
  await chrome.runtime.openOptionsPage();
}

/** Records an origin as always allowed, or forgets it. The permission itself is asked for by the caller. */
export async function setAlwaysAllowed(origin: string, on: boolean): Promise<void> {
  const list = current.settings.alwaysAllow.filter((o) => o !== origin);
  if (on) list.push(origin);
  await saveSettings({ alwaysAllow: list });
  current.settings = { ...current.settings, alwaysAllow: list };
  if (!on) {
    try {
      await chrome.permissions.remove({ origins: [originPattern(origin)] });
    } catch {
      // A permission the extension was installed with cannot be removed, which only happens in test builds.
    }
  }
  await broadcastPrefs();
}

/**
 * Handles a message from a content script. Returns true when sendResponse will be called later.
 * The sender was checked by the caller: it is this extension's content script in a tab's top frame.
 */
export function fromContent(msg: FromContent, sender: chrome.runtime.MessageSender, reply: (value: unknown) => void): boolean {
  const tabId = sender.tab?.id as number;
  const senderUrl = sender.url ?? sender.tab?.url ?? '';
  const origin = originOf(senderUrl);

  // These two need the click the person just made, so they run before anything is awaited.
  if (msg.t === 'panel') {
    void openPanel({ tabId }, msg.tab).then((opened) => reply({ ok: opened }));
    return true;
  }
  if (msg.t === 'allowSite' && msg.on) {
    if (!origin) {
      reply({ ok: false });
      return false;
    }
    let asking: Promise<boolean>;
    try {
      asking = chrome.permissions.request({ origins: [originPattern(origin)] });
    } catch {
      asking = Promise.reject(new Error('no gesture'));
    }
    asking.then(
      async (granted) => {
        if (granted) await setAlwaysAllowed(origin, true);
        reply({ ok: granted });
      },
      () => reply({ ok: false, needsPanel: true }),
    );
    return true;
  }

  void (async () => {
    let s = sessions.get(tabId);
    if (!s) s = await revive(tabId, senderUrl);
    if (!s || !sameOrigin(senderUrl, s.origin)) {
      reply(null);
      return;
    }
    switch (msg.t) {
      case 'hello':
        reply(await prefsFor(s));
        return;
      case 'ask':
        askOn(s, msg.text, 'typed');
        break;
      case 'stop':
        s.openidiom.stop();
        hush();
        break;
      case 'decide':
        await s.openidiom.decide(msg.approve, 'click');
        break;
      case 'voice':
        await saveSettings({ speak: msg.on });
        current.settings = { ...current.settings, speak: msg.on };
        if (!msg.on) hush();
        await broadcastPrefs();
        toPanels({ t: 'settings' });
        break;
      case 'look': {
        const patch = { ...(msg.style ? { markStyle: msg.style } : {}), ...(msg.notes !== undefined ? { notes: msg.notes } : {}), ...(msg.ink ? { ink: msg.ink } : {}) };
        await saveSettings(patch);
        current.settings = { ...current.settings, ...patch };
        await broadcastPrefs();
        break;
      }
      case 'theme':
        await saveSettings({ theme: msg.id });
        current.settings = { ...current.settings, theme: msg.id };
        await broadcastPrefs();
        toPanels({ t: 'settings' });
        break;
      case 'allowSite':
        await setAlwaysAllowed(s.origin, false);
        break;
      case 'options':
        await openOptions(msg.section);
        break;
      case 'dismiss':
        endSession(tabId, false);
        break;
    }
    reply({ ok: true });
  })();
  return true;
}

/** What the side panel shows about a tab. */
export async function tabStatus(tabId: number | undefined): Promise<TabStatus> {
  const empty: TabStatus = {
    tab: null, active: false, unsupported: false, policyOff: !current.policy.enabled, siteBlocked: false,
    alwaysAllowed: false, canAccess: false, state: 'idle', pending: null, lastSaid: '',
  };
  if (tabId === undefined) return empty;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab) return empty;
  const url = tab.url ?? '';
  const origin = originOf(url);
  const s = sessions.get(tabId);
  const status: TabStatus = {
    ...empty,
    tab: { id: tabId, windowId: tab.windowId, url, title: tab.title ?? '', origin },
    active: !!s && (await alive(tabId)),
    unsupported: !!url && !origin,
    siteBlocked: !!origin && !siteAllowed(current.policy, url),
    alwaysAllowed: !!origin && current.settings.alwaysAllow.includes(origin),
    canAccess: !!origin && (await chrome.permissions.contains({ origins: [originPattern(origin)] }).catch(() => false)),
    state: s?.state ?? 'idle',
    pending: s?.openidiom.pending ?? null,
    lastSaid: s?.lastSaid ?? '',
  };
  return status;
}

/** Tab events: keep Open Idiom on the tab while it stays on the same site, and bring it to always-allowed sites. */
export async function onTabUpdated(tabId: number, info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): Promise<void> {
  if (info.status === 'loading' && info.url) await badge(tabId, null);
  if (info.status !== 'complete') return;
  const s = sessions.get(tabId);
  const url = tab.url ?? '';
  if (s) {
    if (s.navigating) return;
    if (!sameOrigin(url, s.origin)) {
      endSession(tabId, false);
      return;
    }
    // The person followed a link on the same site: activeTab still holds, so the pill comes along.
    s.url = url;
    s.title = tab.title ?? '';
    if (!(await alive(tabId))) await inject(s).catch(() => endSession(tabId, false));
    return;
  }
  const origin = originOf(url);
  if (!origin || !current.settings.alwaysAllow.includes(origin)) return;
  const granted = await chrome.permissions.contains({ origins: [originPattern(origin)] }).catch(() => false);
  if (granted) await invoke(tabId, { focus: false, toggle: false });
}

/** The policy changed: every runner takes it, and pills on sites that are now off go away. */
export function applyPolicy(): void {
  for (const s of allSessions()) {
    if (!current.policy.enabled || !siteAllowed(current.policy, s.url)) {
      endSession(s.tabId);
      continue;
    }
    s.openidiom.setPolicy(current.policy);
  }
}

export function forwardHeard(s: Session, text: string, final: boolean): void {
  toContent(s, { t: 'heard', text, final });
}
