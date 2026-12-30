/**
 * What the Open Idiom bookmarklet loads into a page: the SDK and a call to `auto()`. Pressing the
 * bookmark again takes Open Idiom off the page.
 *
 * The bookmark itself is one line that sets window.__openidiomBookmarklet.config and adds this file as
 * a script (see scripts/build-sdk.mjs and the try page it writes). No model key ever goes in a
 * bookmark or in this file: the model is the offline matcher, the browser's built-in model, an Open Idiom
 * server that holds the key in its own environment, or a model running on this machine. For a server with the free allowance,
 * the bookmark carries a random install id, which is a count of asks and never a secret.
 *
 * Nothing goes to a server on another address until the person has been told which one and pressed
 * Continue. That includes the question of whether it has a model.
 */
import { auto, onDevice, onDeviceState, openaiCompatible, prepareOnDevice, proxy, serverVoice } from './index';
import type { AutoConfig, OpenIdiomHandle } from './index';
import { clip } from '../text';
import type { Provider } from '../types';

interface BookmarkletConfig {
  /** Base URL of an Open Idiom server, such as http://127.0.0.1:8787. */
  server?: string;
  /** Who answers behind `server`, such as Anthropic. Named in the notice the person sees first. */
  provider?: string;
  /** A random id the try page made, used to get a free allowance token from `server` or `voice`. */
  install?: string;
  /** Base URL of an Open Idiom server with a natural voice. Spoken lines are sent there. */
  voice?: string;
  /** Base URL of an OpenAI-compatible model on this machine, such as http://localhost:11434/v1. */
  base?: string;
  /** Model id for `base`. */
  model?: string;
  /** Use the browser's built-in model. The keyword matcher answers where there is none. */
  builtin?: boolean;
  /** Only show: never fill or press. */
  show?: boolean;
  theme?: string;
  /**
   * For a site that adds this file to its own pages. Open Idiom starts on every page with the bar closed,
   * so an ask that opens another page carries on there by itself.
   */
  site?: boolean;
  /** One line about the site, for the planner. */
  app?: string;
  /** A few asks to suggest. */
  chips?: string[];
}

interface BookmarkletState {
  config?: BookmarkletConfig;
  toggle?(): void;
  handle?(): OpenIdiomHandle | null;
}

/** The built-in model is small: a short prompt, the plain verbs, and fewer things to choose from. */
const SMALL: Pick<AutoConfig, 'policy' | 'maxLinks' | 'maxControls'> = {
  policy: {
    verbs: ['go', 'fill', 'press', 'highlight', 'say'],
    limits: { highlights: 1, findings: 0, inks: 0, hops: 1, prompt_chars: 6000 },
  },
  maxLinks: 12,
  maxControls: 16,
};

/** How long an ask waits for the built-in model to start before the keyword matcher answers it. */
const START_WAIT_MS = 6000;

/** How long the bar waits to hear whether the server has a model. */
const HEALTH_WAIT_MS = 2500;

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

(() => {
  const w = window as unknown as { __openidiomBookmarklet?: BookmarkletState };
  // A bookmark saved before the rename looks for its state under the old name.
  const old = w as unknown as { __saysoBookmarklet?: BookmarkletState };
  const state: BookmarkletState = (w.__openidiomBookmarklet ??= old.__saysoBookmarklet ?? {});
  if (old.__saysoBookmarklet) old.__saysoBookmarklet = state;
  if (state.toggle) {
    state.toggle();
    return;
  }
  const cfg = state.config ?? {};
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const server = text(cfg.server);
  const base = text(cfg.base);
  const model = text(cfg.model);
  const install = /^[A-Za-z0-9_-]{16,64}$/.test(text(cfg.install)) ? text(cfg.install) : undefined;

  const voiceUrl = text(cfg.voice);
  const site = cfg.site === true;
  const host = (url: string): string => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  /** An address that is neither this machine nor the page's own. */
  const away = (url: string): boolean => !!url && !LOCAL.test(url) && host(url) !== window.location.host;
  const asksGo = away(server);
  const voiceGoes = away(voiceUrl);
  const OK_KEY = 'openidiom-bookmarklet:sends-to';
  const sendsTo = [asksGo && host(server), voiceGoes && host(voiceUrl)].filter(Boolean).join(' ');

  /** True once the person has pressed Continue for these addresses on this site. */
  const agreed = (): boolean => {
    try {
      return !sendsTo || window.localStorage.getItem(OK_KEY) === sendsTo;
    } catch {
      return false;
    }
  };
  const tell = async (h: OpenIdiomHandle): Promise<boolean> => {
    const who = clip(text(cfg.provider), 40) || 'the model that server uses';
    const yes = await h.bar.notice({
      label: 'Before you start',
      title: asksGo ? `Asks on this site go to ${host(server)}` : `Spoken lines on this site go to ${host(voiceUrl)}`,
      detail: [
        asksGo && `What you ask and the text of the page go there, and on to ${who}.`,
        voiceGoes && `The line Open Idiom says aloud goes to ${asksGo ? 'ElevenLabs too' : 'ElevenLabs from there'}.`,
        'Masked first: card numbers, US social security numbers and key-like secrets. Password and card fields are never read.',
      ].filter(Boolean).join('\n'),
      note: 'With no model, a keyword matcher answers and nothing leaves this page.',
      yes: 'Continue',
      no: 'Use no model',
    });
    if (yes) {
      try {
        window.localStorage.setItem(OK_KEY, sendsTo);
      } catch {
        // Asked again next time.
      }
    }
    return yes;
  };
  const PRIVATE = voiceUrl ? '' : ' What you type stays on this computer.';

  let handle: OpenIdiomHandle | null = null;

  const status = (line: string): void => handle?.bar.status(line);
  let starting: Promise<boolean> | null = null;
  /** Starts the built-in model on this site. Allowed only right after a press, so an ask tries again. */
  const wake = (): Promise<boolean> => {
    starting ??= prepareOnDevice({
      // A model that is already on the device reports 0 and then 1, which is not worth a line.
      onProgress: (n) => {
        if (n > 0 && n < 1) status(`Chrome is downloading its built-in model: ${Math.floor(n * 100)}%. The keyword matcher answers until then.`);
      },
    }).then(
      () => {
        status(`Chrome's built-in model is ready.${PRIVATE}`);
        return true;
      },
      () => {
        starting = null;
        return false;
      },
    );
    return starting;
  };
  const builtin = async (): Promise<Provider | null> => {
    const state = await onDeviceState();
    if (state === 'available') return onDevice();
    if (state === 'missing' || state === 'unavailable') {
      status(
        window.isSecureContext
          ? "Chrome's built-in model is not available here, so a keyword matcher is answering."
          : "Chrome's built-in model needs a page served over https, so a keyword matcher is answering.",
      );
      return null;
    }
    const ready = await Promise.race([wake(), new Promise<boolean>((done) => window.setTimeout(() => done(false), START_WAIT_MS))]);
    if (ready) return onDevice();
    status("Chrome's built-in model is not ready yet, so a keyword matcher is answering. Try again in a moment.");
    return null;
  };

  /** False only when the server says it has no model. A server that does not say, or cannot be asked, is tried. */
  const serverAnswers = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${server.replace(/\/+$/, '')}/healthz`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(HEALTH_WAIT_MS) });
      return ((await res.json()) as { model?: unknown }).model !== false;
    } catch {
      return true;
    }
  };

  /** Alone, nothing but the keyword matcher runs and no address is called. */
  const start = (useServer: boolean, alone = false): void => {
    // A server without a model still leaves the browser's own, and then the keyword matcher.
    const provider = alone
      ? null
      : useServer
      ? proxy({ url: server, install })
      // A bookmark is not a place for a key, so a model reached this way must be on this machine.
      : base && model && LOCAL.test(base)
        ? openaiCompatible({ baseURL: base, model })
        : cfg.builtin === true || server
          ? builtin
          : null;
    const chips = Array.isArray(cfg.chips) ? cfg.chips.filter((c) => typeof c === 'string' && c.trim()).slice(0, 4).map((c) => clip(c, 80)) : [];
    handle = auto({
      ...(provider === builtin ? SMALL : {}),
      ...(text(cfg.app) ? { app: clip(text(cfg.app), 160) } : {}),
      ...(chips.length ? { chips: { '*': chips } } : {}),
      provider,
      // On a site's own pages the orb waits quietly: no first-use tip over the page.
      ...(site ? { welcome: false as const } : {}),
      act: cfg.show !== true,
      // With the built-in model a browser voice that runs on this computer speaks, unless a server's was chosen.
      voice: { source: voiceUrl && !alone ? serverVoice({ url: voiceUrl, install }) : null, localOnly: provider === builtin },
      theme: text(cfg.theme) || undefined,
      mode: useServer ? 'Live model' : provider === builtin ? "Chrome's built-in model" : provider ? 'Model on this machine' : 'No model',
      position: 'right',
      storageKey: 'openidiom-bookmarklet',
      resumeWindowMs: 120000,
      // On a site someone else built, nothing is asked of its server that the person did not ask for.
      ...(site ? {} : { ahead: false as const }),
      leaving: site ? 'Opening that page.' : 'Opening that page. If the page reloads, press the Open Idiom bookmark again and I will carry on.',
    });
    // Someone just pressed the bookmark, so open the bar with the cursor in it. A closed pill in the
    // corner is easy to miss. A site's own pages start it on every load, and there the orb waits.
    if (site) return;
    handle.bar.open(true);
    if (provider === builtin) {
      void onDeviceState().then((state) => {
        if (state === 'available') status(`Chrome's built-in model is answering.${PRIVATE}`);
        else if (state === 'missing' || state === 'unavailable') void builtin();
        else void wake();
      });
    } else if (alone) {
      handle.bar.status('No model is connected, so a keyword matcher is answering. Press the bookmark twice to choose again.');
    } else if (!provider) {
      handle.bar.status('No model is connected, so a keyword matcher is answering. Pick a model on the Open Idiom try page.');
    }
  };
  // Counts presses, so a press while the server is being asked takes the start back.
  let press = 0;
  let opening = false;
  const open = async (): Promise<void> => {
    const mine = ++press;
    if (!agreed()) {
      start(false, true);
      const h = handle;
      // Taking the bar off the page is a no as well.
      if (!h || !(await tell(h)) || handle !== h) return;
      h.destroy();
      handle = null;
    }
    if (!server) return start(false);
    opening = true;
    const answers = await serverAnswers();
    if (mine !== press) return;
    opening = false;
    start(answers);
  };
  state.toggle = (): void => {
    if (handle) {
      handle.destroy();
      handle = null;
    } else if (opening) {
      press++;
      opening = false;
    } else {
      void open();
    }
  };
  state.handle = () => handle;
  void open();
})();
