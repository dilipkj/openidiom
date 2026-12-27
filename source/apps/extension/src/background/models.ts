/**
 * Which model an ask goes to, chosen in the options page: the free allowance, the person's own key for
 * Claude, an OpenAI-compatible server or Gemini, or Chrome's built-in model. A key is only ever handed to
 * the provider for the host shown beside it in the options page.
 */
import { anthropic } from '../../../../packages/sdk/src/providers/anthropic';
import { gemini } from '../../../../packages/sdk/src/providers/gemini';
import { listModels } from '../../../../packages/sdk/src/providers/models';
import { onDevice } from '../../../../packages/sdk/src/providers/ondevice';
import { openaiCompatible } from '../../../../packages/sdk/src/providers/openai';
import { getAllowance, proxy, registerInstall } from '../../../../packages/sdk/src/providers/proxy';
import { hostOf } from '../../../../packages/sdk/src/providers/sse';
import { ProviderError } from '../../../../packages/sdk/src/types';
import type { Allowance, Provider } from '../../../../packages/sdk/src/types';
import { meterText } from '../shared/format';
import { ANTHROPIC_ORIGIN, CLAUDE_MODEL_DEFAULT, GEMINI_ORIGIN } from '../shared/types';
import type { ModelSummary, Settings, TestResult } from '../shared/types';
import { BUILD_ALLOWANCE_URL, getAllowanceState, getKey, getSettings, saveAllowanceState } from './settings';

export function allowanceUrl(settings: Settings): string {
  return (settings.model.allowanceUrl || BUILD_ALLOWANCE_URL).replace(/\/+$/, '');
}

/** Where page text goes for each choice, and whether the choice can run yet. Never includes a key. */
export async function summarize(settings: Settings): Promise<ModelSummary> {
  const m = settings.model;
  switch (m.kind) {
    case 'allowance': {
      const url = allowanceUrl(settings);
      return url
        ? { kind: m.kind, label: 'Free allowance', host: hostOf(url), model: 'chosen by the Open Idiom server', ready: true }
        : { kind: m.kind, label: 'Free allowance', host: '', model: '', ready: false, missing: 'The free allowance is not live yet.' };
    }
    case 'anthropic': {
      const key = await getKey('anthropic');
      const s: ModelSummary = { kind: m.kind, label: 'Claude (your key)', host: hostOf(ANTHROPIC_ORIGIN), model: m.anthropicModel || CLAUDE_MODEL_DEFAULT, ready: !!key };
      if (!key) s.missing = 'Add your Claude key.';
      return s;
    }
    case 'openai': {
      const host = hostOf(m.openaiBaseURL);
      const s: ModelSummary = { kind: m.kind, label: 'OpenAI-compatible (your key)', host, model: m.openaiModel, ready: !!host && !!m.openaiModel };
      if (!host) s.missing = 'Add the server address.';
      else if (!m.openaiModel) s.missing = 'Pick a model.';
      return s;
    }
    case 'gemini': {
      const key = await getKey('gemini');
      const s: ModelSummary = { kind: m.kind, label: 'Gemini (your key)', host: hostOf(GEMINI_ORIGIN), model: m.geminiModel, ready: !!key && !!m.geminiModel };
      if (!key) s.missing = 'Add your Gemini key.';
      else if (!m.geminiModel) s.missing = 'Pick a model.';
      return s;
    }
    case 'ondevice':
      return { kind: m.kind, label: "Chrome's built-in model (experimental)", host: 'on-device', model: 'built-in', ready: true };
    default:
      // Picking "No model" on purpose is a working choice; only the untouched default is not ready.
      return settings.chosen
        ? { kind: 'none', label: 'No model', host: '', model: 'word match', ready: true }
        : { kind: 'none', label: 'No model picked yet', host: '', model: 'word match', ready: false, missing: 'Pick one to get real answers.' };
  }
}

/** A provider that fails every plan with the same error, so the runner reports it the usual way. */
function failing(error: ProviderError, host: string): Provider {
  return {
    id: 'proxy',
    host,
    model: 'server',
    async plan() {
      throw error;
    },
  };
}

/** Gets a token for the free allowance the first time, and keeps it. */
async function allowanceToken(url: string): Promise<string> {
  const state = await getAllowanceState();
  if (state.token && state.url === url) return state.token;
  const { token } = await registerInstall(url, state.installId);
  await saveAllowanceState({ token, url });
  return token;
}

/** The provider for the next ask, or null for the offline matcher. */
export async function resolveProvider(): Promise<Provider | null> {
  const settings = await getSettings();
  const m = settings.model;
  switch (m.kind) {
    case 'allowance': {
      const url = allowanceUrl(settings);
      if (!url) return null;
      try {
        return proxy({ url, token: await allowanceToken(url) });
      } catch (err) {
        const error = err instanceof ProviderError ? err : new ProviderError('network', `Could not reach ${hostOf(url)}.`);
        return failing(error, hostOf(url));
      }
    }
    case 'anthropic': {
      const apiKey = await getKey('anthropic');
      if (!apiKey) return null;
      return anthropic({ apiKey, model: m.anthropicModel || CLAUDE_MODEL_DEFAULT, browser: true });
    }
    case 'openai': {
      if (!m.openaiBaseURL || !m.openaiModel) return null;
      const apiKey = await getKey('openai', hostOf(m.openaiBaseURL));
      return openaiCompatible({ baseURL: m.openaiBaseURL, model: m.openaiModel, ...(apiKey ? { apiKey } : {}) });
    }
    case 'gemini': {
      const apiKey = await getKey('gemini');
      if (!apiKey || !m.geminiModel) return null;
      return gemini({ apiKey, model: m.geminiModel });
    }
    case 'ondevice':
      return onDevice();
    default:
      return null;
  }
}

/** After an ask on the free allowance: remember what is left, and drop a token the server refused. */
export async function noteAllowance(allowance: Allowance | undefined, errorCode?: string): Promise<string | null> {
  if (errorCode === 'auth') {
    await saveAllowanceState({ token: undefined, url: undefined });
  }
  if (!allowance) return null;
  await saveAllowanceState({ remaining: allowance.remaining, limit: allowance.limit, reset: allowance.reset });
  return meterText(allowance);
}

/** The meter for the pill, from what was last seen. Null when the allowance is not in use. */
export async function currentMeter(): Promise<string | null> {
  const settings = await getSettings();
  if (settings.model.kind !== 'allowance' || !allowanceUrl(settings)) return null;
  const state = await getAllowanceState();
  if (typeof state.remaining !== 'number' || typeof state.limit !== 'number') return null;
  if (state.reset && Date.parse(state.reset) < Date.now()) return null;
  return meterText({ remaining: state.remaining, limit: state.limit });
}

/** Asks the allowance server how many free asks are left. Uses none up. */
export async function refreshAllowance(): Promise<string | null> {
  const settings = await getSettings();
  const url = allowanceUrl(settings);
  if (settings.model.kind !== 'allowance' || !url) return null;
  const token = await allowanceToken(url);
  const a = await getAllowance(url, token);
  return noteAllowance(a);
}

function errorText(err: unknown): string {
  if (err instanceof ProviderError) return err.message;
  return 'The connection test failed.';
}

/** Checks that the chosen model can be reached with what is saved, and lists the models it offers. */
export async function testConnection(): Promise<TestResult> {
  const settings = await getSettings();
  const m = settings.model;
  try {
    switch (m.kind) {
      case 'allowance': {
        const url = allowanceUrl(settings);
        if (!url) return { ok: false, message: 'The free allowance is not live yet. Pick your own key or the built-in model instead.' };
        const meter = await refreshAllowance();
        return { ok: true, message: `Connected to ${hostOf(url)}.${meter ? ` ${meter}.` : ''}` };
      }
      case 'anthropic': {
        const apiKey = await getKey('anthropic');
        if (!apiKey) return { ok: false, message: 'Add your Claude key first.' };
        const models = await listModels('anthropic', { apiKey, browser: true });
        return { ok: true, message: `Connected to ${hostOf(ANTHROPIC_ORIGIN)}. ${models.length} models available.`, models };
      }
      case 'openai': {
        if (!m.openaiBaseURL) return { ok: false, message: 'Add the server address first.' };
        const apiKey = await getKey('openai', hostOf(m.openaiBaseURL));
        const models = await listModels('openai', { baseURL: m.openaiBaseURL, ...(apiKey ? { apiKey } : {}) });
        return { ok: true, message: `Connected to ${hostOf(m.openaiBaseURL)}. ${models.length} models available.`, models };
      }
      case 'gemini': {
        const apiKey = await getKey('gemini');
        if (!apiKey) return { ok: false, message: 'Add your Gemini key first.' };
        const models = await listModels('gemini', { apiKey });
        return { ok: true, message: `Connected to ${hostOf(GEMINI_ORIGIN)}. ${models.length} models available.`, models };
      }
      case 'ondevice': {
        const lm = (globalThis as { LanguageModel?: { availability(o?: unknown): Promise<string> } }).LanguageModel;
        if (!lm) return { ok: false, message: "Chrome's built-in model is not available to the extension in this browser." };
        const state = await lm.availability();
        return state === 'available'
          ? { ok: true, message: "Chrome's built-in model is ready. Nothing leaves this device." }
          : { ok: false, message: `Chrome's built-in model is ${state}. Chrome downloads it once it is turned on.` };
      }
      default:
        return { ok: false, message: 'Pick a model first. Until then Open Idiom uses its offline matcher, which sends nothing anywhere.' };
    }
  } catch (err) {
    return { ok: false, message: errorText(err) };
  }
}
