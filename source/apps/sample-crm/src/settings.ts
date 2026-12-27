/**
 * Where Open Idiom's answers come from, picked in a small sheet: the Demo model (no key), a proxy that holds
 * the key, or the person's own key for local testing. On the hosted site the live model is the default
 * when that address has one, and the Demo steps in when it cannot answer. Keys typed here
 * live in this tab's sessionStorage only.
 */
import type { Demo } from './demo';
import { DEMO_ASKS } from './demo';
import { claudeLink, sdk } from './openidiom';
import type { PlanResult, Provider, VoiceSource } from './openidiom';
import { CLAUDE_LABEL, DEMO_LABEL, LIVE_LABEL } from './strings';
import { button, h, icon } from './ui';

export type Mode = 'claude' | 'demo' | 'server' | 'key';
export type KeyKind = 'openai' | 'gemini';

interface Prefs {
  /** Null until the person picks: then the live model answers where there is one, else the Demo. */
  picked: Mode | null;
  serverUrl: string;
  keyKind: KeyKind;
  baseURL: string;
  model: string;
}

const PREFS = 'northbeam:model';
const KEY = 'northbeam:key';
const INSTALL = 'northbeam:install';
/** Served from somewhere other than this machine: the same address is also the Open Idiom server. */
/** Opened by Claude in a chat, where the person's own Claude answers and no address is this app's own. */
const claude = claudeLink();
const HOSTED = !claude && /^https?:$/.test(location.protocol) && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const DEFAULTS: Prefs = { picked: null, serverUrl: HOSTED ? location.origin : 'http://127.0.0.1:8787', keyKind: 'openai', baseURL: '', model: '' };

/** A random id that counts this browser's free asks on a server with the allowance. Never a secret. */
function installId(): string {
  let id = '';
  try {
    id = localStorage.getItem(INSTALL) ?? '';
  } catch {
    // Storage refused: the id lasts until the page closes.
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    // getRandomValues, because randomUUID is missing on pages that are not served over https.
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      localStorage.setItem(INSTALL, id);
    } catch {
      // Storage refused.
    }
  }
  return id;
}

function readPrefs(): Prefs {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PREFS) ?? 'null');
    if (!raw || typeof raw !== 'object') return { ...DEFAULTS };
    const r = raw as Partial<Prefs>;
    return {
      picked: r.picked === 'server' || r.picked === 'key' || r.picked === 'demo' ? r.picked : null,
      serverUrl: typeof r.serverUrl === 'string' && r.serverUrl ? r.serverUrl : DEFAULTS.serverUrl,
      keyKind: r.keyKind === 'gemini' ? 'gemini' : 'openai',
      baseURL: typeof r.baseURL === 'string' ? r.baseURL : '',
      model: typeof r.model === 'string' ? r.model : '',
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function writePrefs(p: Prefs): void {
  try {
    localStorage.setItem(PREFS, JSON.stringify(p));
  } catch {
    // Storage refused: the choice lasts until the page closes.
  }
}

function readKey(): string {
  try {
    return sessionStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

function writeKey(k: string): void {
  try {
    if (k) sessionStorage.setItem(KEY, k);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage refused: the key is kept in memory below instead.
  }
}

/** Why the live model did not answer, for the status line. */
const LIVE_FAILED: Record<string, string> = {
  not_configured: 'The live model is not set up yet, so the demo answered',
  allowance: 'Today\u2019s free asks are used up, so the demo answered',
  rate_limit: 'The live model is busy, so the demo answered',
  network: 'The live model could not be reached, so the demo answered',
};

/** The live model, with the Demo behind it. Only a failure with nothing said yet is handed over. */
function withDemo(live: Provider, demo: Demo): Provider {
  return {
    ...live,
    label: LIVE_LABEL,
    async plan(req, opts): Promise<PlanResult> {
      let started = false;
      try {
        return await live.plan(req, {
          ...opts,
          onText: (text) => {
            started = true;
            opts.onText(text);
          },
        });
      } catch (err) {
        if (started || opts.signal?.aborted) throw err;
        const { code, allowance } = err as { code?: string; allowance?: PlanResult['allowance'] };
        const result = await demo.plan(req, opts);
        return { ...result, label: DEMO_LABEL, notice: LIVE_FAILED[code ?? ''] ?? 'The live model returned an error, so the demo answered', ...(allowance ? { allowance } : {}) };
      }
    },
  };
}

export interface ModelChoice {
  mode(): Mode;
  /** True once this address has said that it has a model. */
  live(): boolean;
  provider(): Provider | null;
  /** The natural voice of the Open Idiom server in use, or null for the browser's voice. */
  voice(): VoiceSource | null;
  label(): string;
  prefs(): Prefs;
  set(p: Partial<Prefs>): void;
  key(): string;
  setKey(k: string): void;
  on(fn: () => void): void;
}

export function createModelChoice(demo: Demo): ModelChoice {
  let prefs = readPrefs();
  let live = false;
  let speaks = false;
  const mode = (): Mode => prefs.picked ?? (claude?.connected ? 'claude' : live ? 'server' : 'demo');
  const address = (): string => prefs.serverUrl.trim() || DEFAULTS.serverUrl;
  const own = (): boolean => HOSTED && address() === location.origin;
  let memoryKey = readKey();
  const listeners: (() => void)[] = [];
  const changed = (): void => listeners.forEach((fn) => fn());
  // Kept while the address stays the same, because it remembers when that server has no voice.
  let voice: { url: string; source: VoiceSource } | null = null;
  claude?.onChange(changed);
  if (HOSTED) {
    void fetch('/healthz', { cache: 'no-store' })
      .then((r) => r.json())
      .then((health: { model?: unknown; voice?: unknown }) => {
        speaks = health.voice === true;
        live = health.model === true;
        if (live) changed();
      })
      .catch(() => undefined);
  }
  return {
    mode,
    live: () => live,
    voice() {
      if (mode() !== 'server' && !HOSTED) return null;
      if ((mode() !== 'server' || own()) && !speaks) return null;
      const url = mode() === 'server' ? address() : location.origin;
      if (voice?.url !== url) voice = { url, source: sdk().serverVoice({ url, install: installId() }) };
      return voice.source;
    },
    provider() {
      const S = sdk();
      if (mode() === 'claude' && claude) return claude.provider;
      if (mode() === 'server') {
        const proxy = S.proxy({ url: address(), install: installId() });
        // Someone testing their own proxy needs to see what it said, not a demo answer in its place.
        return own() ? withDemo(proxy, demo) : { ...proxy, label: 'Your proxy' };
      }
      if (mode() === 'key') {
        const key = memoryKey;
        if (!key || !prefs.model.trim()) return null;
        if (prefs.keyKind === 'gemini') return S.gemini({ apiKey: key, model: prefs.model.trim() });
        if (!prefs.baseURL.trim()) return null;
        return S.openaiCompatible({ apiKey: key, baseURL: prefs.baseURL.trim(), model: prefs.model.trim() });
      }
      return demo;
    },
    label() {
      if (mode() === 'claude') return CLAUDE_LABEL;
      if (mode() === 'server') return own() ? LIVE_LABEL : 'Your proxy';
      if (mode() === 'key') return prefs.keyKind === 'gemini' ? 'Your Gemini key' : 'Your own key';
      return DEMO_LABEL;
    },
    prefs: () => ({ ...prefs }),
    set(p) {
      prefs = { ...prefs, ...p };
      writePrefs(prefs);
      changed();
    },
    key: () => memoryKey,
    setKey(k) {
      memoryKey = k.trim();
      writeKey(memoryKey);
      changed();
    },
    on(fn) {
      listeners.push(fn);
    },
  };
}

export interface SheetOptions {
  choice: ModelChoice;
  ask(text: string): void;
  reset(): void;
}

let openSheet: { close(): void } | null = null;

export function openSettings(opts: SheetOptions): void {
  if (openSheet) return;
  const { choice } = opts;
  const before = document.activeElement as HTMLElement | null;
  const p = choice.prefs();

  const radio = (mode: Mode): HTMLInputElement => {
    const r = h('input', { type: 'radio', name: 'model-mode', value: mode, id: `mode-${mode}` });
    r.checked = choice.mode() === mode;
    r.addEventListener('change', () => {
      if (r.checked) {
        choice.set({ picked: mode });
        sync();
      }
    });
    return r;
  };

  const option = (mode: Mode, title: string, text: string, tag: string | null, more: HTMLElement | null): HTMLElement =>
    h(
      'div',
      { class: 'choice', 'data-mode': mode },
      h(
        'label',
        { class: 'choice-row', for: `mode-${mode}` },
        radio(mode),
        h('span', { class: 'choice-body' }, h('span', { class: 'choice-title' }, title, tag ? h('span', { class: 'tag' }, tag) : null), h('span', { class: 'choice-text' }, text)),
      ),
      more,
    );

  const field = (label: string, input: HTMLInputElement | HTMLSelectElement, hint?: string): HTMLElement =>
    h('div', { class: 'field' }, h('label', { for: input.id }, label), input, hint ? h('p', { class: 'hint' }, hint) : null);

  const serverUrl = h('input', { id: 'server-url', type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false' });
  serverUrl.value = p.serverUrl;
  serverUrl.addEventListener('change', () => choice.set({ serverUrl: serverUrl.value.trim() || DEFAULTS.serverUrl }));
  const serverMore = h(
    'div',
    { class: 'choice-more' },
    field('Server address', serverUrl),
    h(
      'p',
      { class: 'hint' },
      HOSTED
        ? 'The model key stays on the server, never in the page. This address is the hosted demo server this page came from. Free asks are capped each day, and the demo answers when it cannot.'
        : `The team's model key stays on the server, never in the page. Start it on this machine with OPENIDIOM_ALLOWED_ORIGINS set to ${location.origin === 'null' ? 'this page\u2019s origin' : location.origin}.`,
    ),
  );

  const kind = h('select', { id: 'key-kind' }, h('option', { value: 'openai' }, 'OpenAI-compatible'), h('option', { value: 'gemini' }, 'Gemini'));
  kind.value = p.keyKind;
  const base = h('input', { id: 'key-base', type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'http://localhost:11434/v1' });
  base.value = p.baseURL;
  const model = h('input', { id: 'key-model', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Model name' });
  model.value = p.model;
  const key = h('input', { id: 'key-value', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste a key' });
  key.value = choice.key();
  const baseField = field('Base URL', base, 'Up to and including the version, such as /v1.');
  kind.addEventListener('change', () => {
    choice.set({ keyKind: kind.value === 'gemini' ? 'gemini' : 'openai' });
    sync();
  });
  base.addEventListener('change', () => choice.set({ baseURL: base.value.trim() }));
  model.addEventListener('change', () => choice.set({ model: model.value.trim() }));
  key.addEventListener('change', () => choice.setKey(key.value));
  const keyMore = h(
    'div',
    { class: 'choice-more' },
    field('Provider', kind),
    baseField,
    field('Model', model),
    field('API key', key),
    h(
      'p',
      { class: 'hint warn' },
      icon('key', 15),
      h(
        'span',
        null,
        "For local testing only. The key stays in this tab's session storage and goes only to the address above. A Claude key belongs on a server, never in a page: use your own proxy for Claude.",
      ),
    ),
  );

  const status = h('p', { class: 'sheet-status', role: 'status', 'aria-live': 'polite' });

  function sync(): void {
    const now = choice.prefs();
    const mode = choice.mode();
    for (const el of sheet.querySelectorAll<HTMLElement>('.choice')) {
      const on = el.dataset.mode === mode;
      el.classList.toggle('on', on);
      const more = el.querySelector<HTMLElement>('.choice-more');
      if (more) more.hidden = !on;
    }
    baseField.hidden = now.keyKind === 'gemini';
    if (mode === 'key' && !choice.provider()) status.textContent = 'Add a model and a key to use them. Until then Open Idiom uses the offline keyword matcher.';
    else if (mode === 'claude') status.textContent = 'Asks go to this chat, and your own Claude answers. No key is used.';
    else if (mode === 'server') status.textContent = HOSTED && !choice.live() ? 'This address has no model connected yet, so the demo answers for now.' : 'Asks go to the address above.';
    else if (mode === 'key') status.textContent = 'Asks go straight from this tab to your provider.';
    else status.textContent = 'The demo answers the sample questions. No model is called.';
  }

  const tryList = h('ul', { class: 'try' });
  for (const q of DEMO_ASKS) {
    const b = h('button', { type: 'button', class: 'try-ask' }, icon('play', 14), h('span', null, q));
    b.addEventListener('click', () => {
      close();
      opts.ask(q);
    });
    tryList.append(h('li', null, b));
  }

  const reset = button('Reset sample data', { kind: 'secondary' });
  reset.addEventListener('click', () => {
    opts.reset();
    status.textContent = 'The sample data is back to how it started.';
  });

  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close settings' }, icon('x', 18));
  const done = button('Done', { kind: 'primary' });
  const backdrop = h('div', { class: 'sheet-backdrop' });
  const sheet = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' },
    h('div', { class: 'sheet-head' }, h('div', null, h('p', { class: 'eyebrow' }, h('span', { class: 'openidiom-dot', 'aria-hidden': 'true' }), 'Open Idiom'), h('h2', { id: 'sheet-title' }, 'Model settings')), closeBtn),
    h(
      'div',
      { class: 'sheet-body' },
      h('p', { class: 'lead' }, 'Pick where answers come from. The policy, the highlights and the approval card work the same way with each.'),
      h(
        'fieldset',
        { class: 'choices' },
        h('legend', { class: 'vh' }, 'Model'),
        claude?.connected ? option('claude', CLAUDE_LABEL, 'Your question goes to this chat, and the Claude you are talking to answers it here.', 'Default', null) : null,
        option('demo', 'Demo, scripted', 'Knows the sample questions and what is in each deal. Anything else gets a keyword match. No model is called.', choice.live() || claude?.connected ? null : 'Default', null),
        HOSTED
          ? option('server', LIVE_LABEL, 'Asks go to the hosted demo server behind this site. It holds the key and checks every answer again.', choice.live() ? 'Default' : null, serverMore)
          : option('server', 'Your proxy', 'Asks go to a server you run. It holds the key and checks every answer again.', null, serverMore),
        option('key', 'Your own key in this browser', 'Calls an OpenAI-compatible server or Gemini straight from this tab.', 'Testing', keyMore),
      ),
      status,
      h('h3', { class: 'sheet-h' }, 'Try asking'),
      tryList,
      h('h3', { class: 'sheet-h' }, 'Sample data'),
      h('p', { class: 'small muted' }, 'Northbeam is fictional. Resetting puts every deal, contact and filter back the way the sample started.'),
      reset,
    ),
    h('div', { class: 'sheet-foot' }, done),
  );

  function close(): void {
    document.removeEventListener('keydown', onKey, true);
    sheet.classList.remove('in');
    backdrop.classList.remove('in');
    window.setTimeout(() => {
      sheet.remove();
      backdrop.remove();
    }, 180);
    openSheet = null;
    before?.focus?.();
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = [...sheet.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((el) => !el.closest('[hidden]') && !(el as HTMLButtonElement).disabled);
    if (!focusable.length) return;
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  closeBtn.addEventListener('click', close);
  done.addEventListener('click', close);
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop, sheet);
  sync();
  openSheet = { close };
  requestAnimationFrame(() => {
    sheet.classList.add('in');
    backdrop.classList.add('in');
    sheet.querySelector<HTMLInputElement>('input[name="model-mode"]:checked')?.focus();
  });
}

export function closeSettings(): void {
  openSheet?.close();
}
