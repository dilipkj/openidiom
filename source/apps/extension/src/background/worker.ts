/**
 * The Open Idiom service worker: the authority. It holds the policy and the keys, calls the model, runs the
 * gate and writes the trail. Content scripts only read the page, draw and show the pill.
 */
import type { PanelTab } from '../shared/types';
import { OPTIONS_SECTIONS, PANEL_TABS } from '../shared/types';
import { MAX_ASK, cleanText, isWebUrl, originOf, readContentMessage } from '../shared/messages';
import { clearTrail, exportTrail, getTrail, listEntries, verifyTrail } from './audit';
import { clearKept, listKept, removeKept } from './keep';
import { addPanelPort, PANEL_PORT, toPanels } from './panel';
import { pageRequest } from './requests';
import {
  allSessions, applyPolicy, broadcastPrefs, endSession, fromContent, getSession, invoke, onTabUpdated, openOptions, openPanel,
} from './sessions';
import { closeStorageToPages, E2E_MANAGED, saveSettings, STORAGE_KEYS } from './settings';
import { afterLateRefresh, current, ready, refresh } from './state';

declare const __OPENIDIOM_E2E__: boolean;

const EXTENSION_ORIGIN = `chrome-extension://${chrome.runtime.id}/`;

void closeStorageToPages();
void ready();

/** A message from one of the extension's own pages: the side panel, the options page, the microphone page. */
function fromOwnPage(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith(EXTENSION_ORIGIN);
}

/** A message from the content script in the top frame of a web page. */
function fromContentScript(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.id === chrome.runtime.id &&
    !!sender.tab &&
    typeof sender.tab.id === 'number' &&
    sender.frameId === 0 &&
    isWebUrl(sender.url ?? sender.tab.url)
  );
}

chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
  if (fromOwnPage(sender)) {
    void ready()
      .then(() => pageRequest(raw, sender))
      .then(sendResponse, (err: unknown) => sendResponse({ error: err instanceof Error ? err.message : 'failed' }));
    return true;
  }
  if (fromContentScript(sender)) {
    const msg = readContentMessage(raw);
    if (!msg) return false;
    return fromContent(msg, sender, sendResponse);
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PANEL_PORT || !port.sender || !fromOwnPage(port.sender)) {
    port.disconnect();
    return;
  }
  addPanelPort(port);
});

chrome.action.onClicked.addListener((tab) => {
  if (typeof tab.id !== 'number') return;
  const tabId = tab.id;
  void ready().then(() => invoke(tabId, { focus: true, toggle: true }));
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'open-side-panel') {
    // Before anything is awaited, so the key press still counts as the person's gesture.
    void openPanel(typeof tab?.id === 'number' ? { tabId: tab.id } : { windowId: tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT });
    return;
  }
  if (command === 'invoke-openidiom' && typeof tab?.id === 'number') {
    const tabId = tab.id;
    void ready().then(() => invoke(tabId, { focus: true, toggle: false }));
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  void ready().then(() => onTabUpdated(tabId, info, tab));
  if (info.status === 'complete' || info.url) toPanels({ t: 'tab', tabId });
});

chrome.tabs.onRemoved.addListener((tabId) => endSession(tabId, false));
chrome.tabs.onActivated.addListener(({ tabId }) => toPanels({ t: 'tab', tabId }));

chrome.permissions.onRemoved.addListener((removed) => {
  const origins = (removed.origins ?? []).map((p) => originOf(p.replace(/\/\*$/, '/')));
  if (!origins.length) return;
  void ready().then(async () => {
    const keep = current.settings.alwaysAllow.filter((o) => !origins.includes(o));
    if (keep.length !== current.settings.alwaysAllow.length) await saveSettings({ alwaysAllow: keep });
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  const relevant = area === 'managed' || (area === 'local' && (STORAGE_KEYS.SETTINGS in changes || STORAGE_KEYS.ALLOWANCE in changes || (__OPENIDIOM_E2E__ && E2E_MANAGED in changes)));
  if (!relevant) return;
  void refresh().then(async () => {
    applyPolicy();
    await broadcastPrefs();
    toPanels({ t: 'settings' });
  });
});

afterLateRefresh(() => {
  applyPolicy();
  void broadcastPrefs();
  toPanels({ t: 'settings' });
});

getTrail().on((entry) => toPanels({ t: 'trail', entry }));

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== 'install' || __OPENIDIOM_E2E__) return;
  void chrome.storage.session.set({ 'openidiom.optionsSection': 'model' }).then(() => chrome.runtime.openOptionsPage());
});

if (__OPENIDIOM_E2E__) {
  /** Test builds only. Lets Playwright drive the worker the way a toolbar click would. */
  (globalThis as Record<string, unknown>).__openidiomTest = {
    invoke: (tabId: number, toggle = false) => ready().then(() => invoke(tabId, { focus: true, toggle })),
    ask: async (tabId: number, text: string) => {
      const s = getSession(tabId);
      if (!s) return false;
      s.openidiom.ask(cleanText(text, MAX_ASK), { via: 'typed' });
      return true;
    },
    session: (tabId: number) => {
      const s = getSession(tabId);
      return s ? { origin: s.origin, url: s.url, state: s.state, pending: s.openidiom.pending, findings: s.openidiom.findings, lastSaid: s.lastSaid } : null;
    },
    sessions: () => allSessions().map((s) => ({ tabId: s.tabId, origin: s.origin, url: s.url })),
    entries: () => listEntries(),
    verify: () => verifyTrail(),
    exportTrail: (format: 'jsonl' | 'otlp') => exportTrail(format),
    clearTrail: () => clearTrail(),
    kept: () => listKept(),
    clearKept: () => clearKept(),
    removeKept: (kind: 'finding' | 'view', id: string) => removeKept(kind, id),
    refresh: async () => {
      await refresh();
      applyPolicy();
      await broadcastPrefs();
    },
    policy: () => current.policy,
    policyState: () => current.policyState,
    openOptions: (section?: string) => openOptions(section),
    panelTabs: PANEL_TABS as PanelTab[],
    optionsSections: OPTIONS_SECTIONS,
  };
}
