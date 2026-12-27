/**
 * Requests from the extension's own pages. The sender was checked by the caller: it is a page of this
 * extension. Arguments are still checked, because a mistake in a page must not reach storage unchecked.
 */
import { hostOf } from '../../../../packages/sdk/src/providers/sse';
import { MAX_ASK, cleanText, originOf } from '../shared/messages';
import { readPersonPolicy } from '../shared/policy';
import type { PageRequests, RequestName, SettingsPatch } from '../shared/requests';
import type { KeyProvider, PanelTab, SettingsView } from '../shared/types';
import { PANEL_TABS } from '../shared/types';
import { clearTrail, exportTrail, listEntries, verifyTrail } from './audit';
import { clearKept, listKept, removeKept } from './keep';
import { allowanceUrl, currentMeter, refreshAllowance, summarize, testConnection } from './models';
import { toPanels } from './panel';
import { askOn, endSession, forwardHeard, getSession, invoke, setAlwaysAllowed, tabStatus } from './sessions';
import { BUILD_ALLOWANCE_URL, keyStatus, saveSettings, setKey } from './settings';
import { speak } from './speech';
import { current, refresh } from './state';

declare const __OPENIDIOM_VERSION__: string;

type Raw = Record<string, unknown>;

const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);

export async function settingsView(): Promise<SettingsView> {
  const settings = current.settings;
  const commands = await chrome.commands.getAll().catch(() => [] as chrome.commands.Command[]);
  const shortcut = (name: string): string => commands.find((c) => c.name === name)?.shortcut ?? '';
  return {
    settings,
    keys: await keyStatus(hostOf(settings.model.openaiBaseURL)),
    policy: current.policyState,
    model: await summarize(settings),
    allowance: { url: allowanceUrl(settings), fromBuild: BUILD_ALLOWANCE_URL, meter: await currentMeter() },
    shortcuts: { invoke: shortcut('invoke-openidiom'), panel: shortcut('open-side-panel') },
    version: typeof __OPENIDIOM_VERSION__ === 'string' ? __OPENIDIOM_VERSION__ : '0.0.0',
  };
}

/** Only the fields a page may change, each the right type. */
function readPatch(raw: unknown): SettingsPatch | null {
  if (!isRecord(raw)) return null;
  const patch: SettingsPatch = {};
  if (typeof raw.policyText === 'string') patch.policyText = raw.policyText.slice(0, 200_000);
  if (typeof raw.speak === 'boolean') patch.speak = raw.speak;
  if (typeof raw.voiceName === 'string') patch.voiceName = raw.voiceName.slice(0, 200);
  if (typeof raw.rate === 'number' && Number.isFinite(raw.rate)) patch.rate = raw.rate;
  if (typeof raw.theme === 'string') patch.theme = raw.theme;
  if (typeof raw.chosen === 'boolean') patch.chosen = raw.chosen;
  if (isRecord(raw.model)) {
    const m = raw.model;
    const model: NonNullable<SettingsPatch['model']> = {};
    if (typeof m.kind === 'string') model.kind = m.kind as NonNullable<SettingsPatch['model']>['kind'];
    for (const k of ['anthropicModel', 'openaiBaseURL', 'openaiModel', 'geminiModel', 'allowanceUrl'] as const) {
      if (typeof m[k] === 'string') model[k] = (m[k] as string).trim().slice(0, 500);
    }
    for (const k of ['openaiBaseURL', 'allowanceUrl'] as const) {
      const v = model[k];
      if (v && !/^https?:\/\/[^\s]+$/i.test(v)) return null;
    }
    patch.model = model;
  }
  return patch;
}

function readKeyProvider(v: unknown): KeyProvider | null {
  return v === 'anthropic' || v === 'openai' || v === 'gemini' ? v : null;
}

async function takeSession(key: string): Promise<string | null> {
  const got = await chrome.storage.session.get(key).catch(() => ({} as Raw));
  const value = typeof got[key] === 'string' ? (got[key] as string) : null;
  if (value) await chrome.storage.session.remove(key).catch(() => undefined);
  return value;
}

export async function pageRequest(raw: unknown, _sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (!isRecord(raw) || typeof raw.q !== 'string') throw new Error('Unknown request.');
  const q = raw.q as RequestName;
  const tabId = num(raw.tabId);
  type Reply<K extends RequestName> = PageRequests[K]['reply'];

  switch (q) {
    case 'status':
      return tabStatus(tabId) satisfies Promise<Reply<'status'>>;
    case 'invoke': {
      if (tabId === undefined) throw new Error('No tab.');
      return (await invoke(tabId, { focus: false, toggle: false })) satisfies Reply<'invoke'>;
    }
    case 'ask': {
      const text = cleanText(raw.text, MAX_ASK);
      const s = tabId === undefined ? undefined : getSession(tabId);
      if (!s || !text) return { ok: false, why: s ? 'empty' : 'not-on-page' } satisfies Reply<'ask'>;
      askOn(s, text, raw.via === 'voice' ? 'voice' : 'typed', raw.handsFree === true);
      return { ok: true } satisfies Reply<'ask'>;
    }
    case 'stop': {
      const s = tabId === undefined ? undefined : getSession(tabId);
      s?.openidiom.stop();
      return { ok: !!s };
    }
    case 'decide': {
      const s = tabId === undefined ? undefined : getSession(tabId);
      if (!s || typeof raw.approve !== 'boolean') return { ok: false };
      return { ok: await s.openidiom.decide(raw.approve, 'click') };
    }
    case 'heard': {
      const s = tabId === undefined ? undefined : getSession(tabId);
      if (s) forwardHeard(s, cleanText(raw.text, 400), raw.final === true);
      return { ok: !!s };
    }
    case 'dismiss':
      if (tabId !== undefined) endSession(tabId);
      return { ok: true };
    case 'allowed': {
      const origin = typeof raw.origin === 'string' ? originOf(raw.origin) : '';
      if (!origin || typeof raw.on !== 'boolean') return { ok: false };
      await setAlwaysAllowed(origin, raw.on);
      if (raw.on && tabId !== undefined) await invoke(tabId, { focus: false, toggle: false });
      toPanels({ t: 'settings' });
      return { ok: true };
    }
    case 'trail.list':
      return listEntries(num(raw.limit) ?? 2000);
    case 'trail.verify':
      return verifyTrail();
    case 'trail.export':
      return exportTrail(raw.format === 'otlp' ? 'otlp' : 'jsonl');
    case 'trail.clear':
      await clearTrail();
      return { ok: true };
    case 'keep.list':
      return listKept();
    case 'keep.remove': {
      const kind = raw.kind === 'view' ? 'view' : raw.kind === 'finding' ? 'finding' : null;
      if (!kind || typeof raw.id !== 'string') return { ok: false };
      const ok = await removeKept(kind, raw.id);
      toPanels({ t: 'kept' });
      return { ok };
    }
    case 'keep.clear':
      await clearKept();
      toPanels({ t: 'kept' });
      return { ok: true };
    case 'settings.get':
      return settingsView();
    case 'settings.save': {
      const patch = readPatch(raw.patch);
      if (!patch) return { ok: false, errors: ['That setting is not valid.'] };
      if (patch.policyText !== undefined) {
        if (current.policyState.locked) return { ok: false, errors: ['Your administrator set the policy, so it cannot be changed here.'] };
        const check = readPersonPolicy(patch.policyText);
        if (!check.ok) return { ok: false, errors: check.errors };
      }
      await saveSettings(patch);
      await refresh();
      toPanels({ t: 'settings' });
      return { ok: true, view: await settingsView() };
    }
    case 'key.save': {
      const provider = readKeyProvider(raw.provider);
      if (!provider || typeof raw.key !== 'string') throw new Error('Unknown key.');
      const host = provider === 'openai' ? hostOf(current.settings.model.openaiBaseURL) : undefined;
      await setKey(provider, raw.key.slice(0, 500), host);
      toPanels({ t: 'settings' });
      return { ok: true, view: await settingsView() };
    }
    case 'model.test':
      return testConnection();
    case 'allowance.refresh':
      try {
        return { meter: await refreshAllowance() };
      } catch (err) {
        return { meter: null, error: err instanceof Error ? err.message : 'failed' };
      }
    case 'voice.test':
      speak('This is how Open Idiom sounds.', { voiceName: current.settings.voiceName, rate: current.settings.rate });
      return { ok: true };
    case 'panel.take': {
      const tab = await takeSession('openidiom.panelTab');
      return { tab: tab && (PANEL_TABS as string[]).includes(tab) ? (tab as PanelTab) : null };
    }
    case 'options.take':
      return { section: await takeSession('openidiom.optionsSection') };
    default:
      throw new Error('Unknown request.');
  }
}
