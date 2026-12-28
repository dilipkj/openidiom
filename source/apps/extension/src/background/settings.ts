/**
 * Settings, keys and the allowance state in chrome.storage.local, and the administrator's policy in
 * chrome.storage.managed. Only the service worker and the extension's own pages reach these. Keys are
 * never logged and never sent to a content script.
 */
import { DEFAULT_SETTINGS } from '../shared/types';
import type { AllowanceState, KeyProvider, KeyStatus, Settings } from '../shared/types';
import { themeId } from '../../../../packages/sdk/src/web/tokens';
import { INKS, MARK_STYLES } from '../../../../packages/sdk/src/web/marks';
import type { InkId } from '../../../../packages/sdk/src/web/marks';

const SETTINGS = 'openidiom.settings';
const KEYS = 'openidiom.keys';
const ALLOWANCE = 'openidiom.allowance';
declare const __OPENIDIOM_E2E__: boolean;

/** Test builds only: stands in for chrome.storage.managed, which a test cannot write. Empty in a normal build. */
export const E2E_MANAGED = __OPENIDIOM_E2E__ ? 'openidiom.e2eManaged' : '';

/** openaiHost binds the OpenAI-compatible key to the server it was saved for, so changing the address never sends it elsewhere. */
type Keys = Partial<Record<KeyProvider | 'openaiHost', string>>;

/** Keeps every stored field the right type, so a hand-edited or old value cannot break the worker. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings> & { model?: Partial<Settings['model']> };
  const m = (r.model && typeof r.model === 'object' ? r.model : {}) as Partial<Settings['model']>;
  const d = DEFAULT_SETTINGS;
  const str = (v: unknown, fallback: string, max = 2000): string => (typeof v === 'string' ? v.slice(0, max) : fallback);
  const kinds = ['allowance', 'anthropic', 'openai', 'gemini', 'ondevice', 'none'];
  return {
    model: {
      kind: typeof m.kind === 'string' && kinds.includes(m.kind) ? m.kind : defaultKind(),
      anthropicModel: str(m.anthropicModel, d.model.anthropicModel, 120).trim() || d.model.anthropicModel,
      openaiBaseURL: str(m.openaiBaseURL, d.model.openaiBaseURL, 500).trim(),
      openaiModel: str(m.openaiModel, d.model.openaiModel, 200).trim(),
      geminiModel: str(m.geminiModel, d.model.geminiModel, 200).trim(),
      allowanceUrl: str(m.allowanceUrl, d.model.allowanceUrl, 500).trim(),
    },
    policyText: str(r.policyText, d.policyText, 200_000),
    speak: typeof r.speak === 'boolean' ? r.speak : d.speak,
    voiceName: str(r.voiceName, d.voiceName, 200),
    rate: typeof r.rate === 'number' && Number.isFinite(r.rate) ? Math.min(2, Math.max(0.5, r.rate)) : d.rate,
    markStyle: MARK_STYLES.find((s) => s === r.markStyle) ?? d.markStyle,
    ink: typeof r.ink === 'string' && Object.hasOwn(INKS, r.ink) ? (r.ink as InkId) : d.ink,
    notes: typeof r.notes === 'boolean' ? r.notes : d.notes,
    theme: (typeof r.theme === 'string' && themeId(r.theme)) || d.theme,
    alwaysAllow: Array.isArray(r.alwaysAllow) ? [...new Set(r.alwaysAllow.filter((o): o is string => typeof o === 'string' && /^https?:\/\/[^/\s]+$/.test(o)))].slice(0, 200) : [],
    chosen: typeof r.chosen === 'boolean' ? r.chosen : d.chosen,
  };
}

declare const __OPENIDIOM_ALLOWANCE_URL__: string;

export const BUILD_ALLOWANCE_URL: string = typeof __OPENIDIOM_ALLOWANCE_URL__ === 'string' ? __OPENIDIOM_ALLOWANCE_URL__ : '';

/** A new install starts on the free allowance when this build has one, and on no model otherwise. */
function defaultKind(): Settings['model']['kind'] {
  return BUILD_ALLOWANCE_URL ? 'allowance' : 'none';
}

let cache: Settings | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache) return cache;
  const got = await chrome.storage.local.get(SETTINGS);
  cache = normalizeSettings(got[SETTINGS]);
  return cache;
}

/** Saves a change. Nested model fields merge one level deep. */
export async function saveSettings(patch: Partial<Omit<Settings, 'model'>> & { model?: Partial<Settings['model']> }): Promise<Settings> {
  const now = await getSettings();
  const next = normalizeSettings({ ...now, ...patch, model: { ...now.model, ...(patch.model ?? {}) } });
  cache = next;
  await chrome.storage.local.set({ [SETTINGS]: next });
  return next;
}

export function forgetCache(): void {
  cache = null;
}

/**
 * The saved key for a provider. For the OpenAI-compatible server, pass the host the call is about to go to:
 * a key saved for another host is not given out.
 */
export async function getKey(provider: KeyProvider, forHost?: string): Promise<string> {
  const got = await chrome.storage.local.get(KEYS);
  const keys = (got[KEYS] ?? {}) as Keys;
  const key = typeof keys[provider] === 'string' ? keys[provider] : '';
  if (provider === 'openai' && key && (keys.openaiHost ?? '') !== (forHost ?? '')) return '';
  return key;
}

export async function setKey(provider: KeyProvider, key: string, host?: string): Promise<void> {
  const got = await chrome.storage.local.get(KEYS);
  const keys = { ...((got[KEYS] ?? {}) as Keys) };
  const clean = key.trim();
  if (clean) keys[provider] = clean;
  else delete keys[provider];
  if (provider === 'openai') {
    if (clean) keys.openaiHost = host ?? '';
    else delete keys.openaiHost;
  }
  await chrome.storage.local.set({ [KEYS]: keys });
}

export async function keyStatus(openaiHost?: string): Promise<Record<KeyProvider, KeyStatus>> {
  const got = await chrome.storage.local.get(KEYS);
  const keys = (got[KEYS] ?? {}) as Keys;
  const one = (k: string | undefined): KeyStatus => (k ? { set: true, hint: k.length > 8 ? k.slice(-4) : '' } : { set: false, hint: '' });
  const openai = keys.openai && (keys.openaiHost ?? '') === (openaiHost ?? '') ? keys.openai : undefined;
  return { anthropic: one(keys.anthropic), openai: one(openai), gemini: one(keys.gemini) };
}

export async function getAllowanceState(): Promise<AllowanceState> {
  const got = await chrome.storage.local.get(ALLOWANCE);
  const raw = (got[ALLOWANCE] ?? {}) as Partial<AllowanceState>;
  if (typeof raw.installId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(raw.installId)) return raw as AllowanceState;
  // A random id the install makes for itself. It names no person and no device.
  const state: AllowanceState = { installId: crypto.randomUUID() };
  await chrome.storage.local.set({ [ALLOWANCE]: state });
  return state;
}

export async function saveAllowanceState(patch: Partial<AllowanceState>): Promise<AllowanceState> {
  const now = await getAllowanceState();
  const next = { ...now, ...patch, installId: now.installId };
  for (const k of Object.keys(next) as (keyof AllowanceState)[]) if (next[k] === undefined) delete next[k];
  await chrome.storage.local.set({ [ALLOWANCE]: next });
  return next;
}

export interface ManagedRead {
  /** False until Chrome has answered once. Open Idiom stays off until then. */
  known: boolean;
  /** The policy an administrator pushed, or undefined when none is. */
  value: unknown;
}

/** Chrome can take seconds to answer the first managed storage read, and has been seen not to answer at all. */
const MANAGED_WAIT_MS = 10_000;
let managed: ManagedRead = { known: false, value: undefined };
let pendingManaged: Promise<void> | null = null;
let lateManaged = false;
let onLateManaged: (() => void) | null = null;

/** Called once a read that ran past the wait finally answers, so the worker can apply what it says. */
export function whenManagedArrives(fn: () => void): void {
  onLateManaged = fn;
}

function readManaged(): Promise<void> {
  pendingManaged ??= chrome.storage.managed
    .get('policy')
    .then(
      (got) => {
        managed = { known: true, value: got.policy };
      },
      () => {
        // No managed storage on this platform, or no schema: nothing is pushed.
        managed = { known: true, value: undefined };
      },
    )
    .finally(() => {
      pendingManaged = null;
      if (lateManaged) {
        lateManaged = false;
        onLateManaged?.();
      }
    });
  return pendingManaged;
}

/** The administrator's policy. Waits for Chrome once; while a read is stuck, the last answer stands. */
export async function getManagedPolicy(): Promise<ManagedRead> {
  if (__OPENIDIOM_E2E__) {
    const got = await chrome.storage.local.get(E2E_MANAGED);
    if (got[E2E_MANAGED] !== undefined) return { known: true, value: got[E2E_MANAGED] };
  }
  const read = readManaged();
  if (!lateManaged) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inTime = await Promise.race([read.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), MANAGED_WAIT_MS)))]);
    clearTimeout(timer);
    if (!inTime) lateManaged = true;
  }
  return managed;
}

export const STORAGE_KEYS = { SETTINGS, KEYS, ALLOWANCE };

/**
 * Content scripts can read chrome.storage.local unless the area is closed to them. Keys live there, so
 * close it. Older Chrome versions only allow this for session storage; the keys then still never reach
 * the content script through the extension, which never sends them.
 */
export async function closeStorageToPages(): Promise<boolean> {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return true;
  } catch {
    return false;
  }
}
