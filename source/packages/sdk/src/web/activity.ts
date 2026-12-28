/**
 * Sends this page's trail to an Open Idiom server that has its activity page on, so the developer who
 * runs the app can see what was asked. Off unless the app sets `activity`. What the policy leaves out of
 * the trail (`trail.ask_text`, `trail.quote_text`) is not in what is sent, and neither is who asked.
 */
import type { TrailEntry } from '../types';

export interface ActivityConfig {
  /** Base address of the Open Idiom server, such as "/openidiom" or "https://openidiom.example.com". */
  url: string;
  /** Sent as a bearer token, where the server asks who is calling. The same one `proxy()` gets. */
  token?: string | (() => string | null | undefined | Promise<string | null | undefined>);
}

const SEND_MS = 1500;
const MOST = 100;
/** What a browser lets a page send while it closes. */
const LAST_BYTES = 60_000;

export interface ActivityLink {
  add(entry: TrailEntry): void;
  destroy(): void;
}

export function createActivityLink(win: Window, config: ActivityConfig): ActivityLink {
  const to = `${String(config.url ?? '').replace(/\/+$/, '')}/v1/activity`;
  const visit = [...win.crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  let waiting: TrailEntry[] = [];
  let auth: Record<string, string> = {};
  let timer = 0;
  let fails = 0;
  let busy = false;
  let dead = false;

  const bodyOf = (entries: TrailEntry[]): string =>
    // Who asked and the full address stay here. The server would drop them too.
    JSON.stringify({ visit, entries: entries.map(({ ask, seq, type, data: { actor: _a, role: _r, url: _u, quote: _q, ...data } }) => ({ ask, seq, type, data })) });

  function soon(ms = SEND_MS): void {
    win.clearTimeout(timer);
    if (!dead) timer = win.setTimeout(() => void send(), ms);
  }
  async function send(): Promise<void> {
    if (busy || dead || !waiting.length) return;
    busy = true;
    const batch = waiting.slice(0, MOST);
    try {
      const token = typeof config.token === 'function' ? await config.token() : config.token;
      auth = token ? { authorization: `Bearer ${token}` } : {};
      const res = await fetch(to, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: bodyOf(batch) });
      // What the server cannot take will not get better, so it is passed over. Anything else is tried again.
      if (!res.ok && res.status !== 400 && res.status !== 413) throw new Error(String(res.status));
      fails = 0;
      const sent = new Set(batch);
      waiting = waiting.filter((e) => !sent.has(e));
      if (waiting.length) soon(200);
    } catch {
      soon(Math.min(5 * 60_000, SEND_MS * 2 ** ++fails));
    } finally {
      busy = false;
    }
  }
  const leaving = (): void => {
    let n = Math.min(waiting.length, MOST);
    let body = '';
    while (n > 0 && (body = bodyOf(waiting.slice(0, n))).length > LAST_BYTES) n = Math.floor(n / 2);
    // Not cleared: a page that comes back sends them again, and the server keeps each one once.
    if (n > 0) void fetch(to, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body, keepalive: true }).catch(() => undefined);
  };
  win.addEventListener('pagehide', leaving);

  return {
    add(entry) {
      if (dead || !entry.ask) return;
      waiting.push(entry);
      if (waiting.length > 500) waiting.shift();
      if (!fails) soon();
    },
    destroy() {
      if (dead) return;
      leaving();
      dead = true;
      win.clearTimeout(timer);
      win.removeEventListener('pagehide', leaving);
    },
  };
}
