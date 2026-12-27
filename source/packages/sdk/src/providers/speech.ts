/**
 * A natural voice through an Open Idiom server. The page sends one spoken line and gets audio back. The
 * voice key stays on the server, the way the model key does. When the server has no voice, has
 * spent today's share or cannot be reached, the caller gets null and the browser's own voice speaks.
 */
import { tokenFor } from './proxy';
import { hostOf, trimSlash } from './sse';

/** Something that turns one line into audio the browser can decode. Any voice service or in-page model fits. */
export interface VoiceSource {
  id: string;
  /** Host the line goes to, checked against Policy.model_hosts. "on-device" for a model in the page. */
  host: string;
  /** The audio of the line, or null when this voice cannot say it and the browser's voice should. */
  speech(text: string, opts: { lang?: string; signal: AbortSignal }): Promise<ArrayBuffer | null>;
}

export interface ServerVoiceOptions {
  /** Base URL of the Open Idiom server, without /v1/speak. */
  url: string;
  /** Sent as a bearer token when given: the team's own, or a free allowance token. */
  token?: string;
  /** The same random id `proxy` takes. The voice gets its own free allowance token with it. */
  install?: string;
  headers?: Record<string, string>;
}

/** Answers that will be the same for the next line. After one, or two other failures in a row, the server is not asked again on this page. */
const FINAL = new Set([401, 403, 404, 405, 429, 503]);

export function serverVoice(opts: ServerVoiceOptions): VoiceSource {
  const base = trimSlash(opts.url);
  const install = opts.token ? '' : (opts.install ?? '').trim();
  let token = opts.token;
  let asked = !install;
  let off = false;
  let misses = 0;
  return {
    id: 'server',
    host: hostOf(opts.url),
    async speech(text, { lang, signal }) {
      if (off || !text.trim()) return null;
      const register = async (): Promise<void> => {
        const got = await tokenFor(base, install, signal);
        if (got === 'aborted') return;
        token = got ?? undefined;
        asked = true;
      };
      const ask = (): Promise<Response> => {
        const headers = new Headers(opts.headers);
        headers.set('content-type', 'application/json');
        if (token) headers.set('authorization', `Bearer ${token}`);
        return fetch(`${base}/v1/speak`, { method: 'POST', headers, body: JSON.stringify(lang ? { text, lang } : { text }), signal });
      };
      try {
        if (!asked) await register();
        let res = await ask();
        if (res.status === 401 && install) {
          await res.body?.cancel().catch(() => undefined);
          await register();
          res = await ask();
        }
        if (!res.ok) {
          if (FINAL.has(res.status) || ++misses >= 2) off = true;
          await res.body?.cancel().catch(() => undefined);
          return null;
        }
        const audio = await res.arrayBuffer();
        misses = 0;
        return audio.byteLength ? audio : null;
      } catch {
        return null;
      }
    },
  };
}
