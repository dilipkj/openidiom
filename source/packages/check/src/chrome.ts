/**
 * Finds the Chrome that is already on the machine and talks to it over a pipe, so the check has nothing
 * to install and opens no port that another program could reach.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

/** Something about this machine or the command is wrong, not the app. */
export class SetupError extends Error {}

type Env = Record<string, string | undefined>;

function runs(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The browsers that Playwright downloads, newest first. */
function fromPlaywright(env: Env, platform: string): string[] {
  const home = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0' ? env.PLAYWRIGHT_BROWSERS_PATH
    : platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright')
      : platform === 'win32' ? join(env.LOCALAPPDATA ?? homedir(), 'ms-playwright')
        : join(homedir(), '.cache/ms-playwright');
  let found: string[];
  try {
    found = readdirSync(home).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  } catch {
    return [];
  }
  const inside = [
    'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe',
    ...['chrome-mac-arm64', 'chrome-mac-x64', 'chrome-mac'].flatMap((d) => [`${d}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, `${d}/Chromium.app/Contents/MacOS/Chromium`]),
  ];
  return found.flatMap((n) => inside.map((f) => join(home, n, f)));
}

export function findChrome(env: Env = process.env, platform: string = process.platform): string | null {
  const named = env.CHROME_PATH;
  if (named) {
    if (!runs(named)) throw new SetupError(`CHROME_PATH is ${named}, and there is no program there.`);
    return named;
  }
  const places: string[] = [];
  if (platform === 'darwin') {
    for (const app of ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Google Chrome Canary']) {
      for (const at of ['/Applications', join(homedir(), 'Applications')]) places.push(`${at}/${app}.app/Contents/MacOS/${app}`);
    }
  } else if (platform === 'win32') {
    for (const at of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
      if (at) places.push(join(at, 'Google/Chrome/Application/chrome.exe'), join(at, 'Microsoft/Edge/Application/msedge.exe'), join(at, 'Chromium/Application/chrome.exe'));
    }
  } else {
    for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
      for (const name of ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser']) places.push(join(dir, name));
    }
  }
  return [...places, ...fromPlaywright(env, platform)].find(runs) ?? null;
}

interface Reply { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string }
type Listener = (params: Record<string, unknown>) => void;

/** One page in its own private window: nothing is shared with the person's own browser, or between two of these. */
export interface Tab {
  send<T = Record<string, unknown>>(method: string, params?: object): Promise<T>;
  on(method: string, fn: Listener): void;
  close(): Promise<void>;
}

export interface Chrome {
  version: string;
  tab(): Promise<Tab>;
  close(): Promise<void>;
}

const CALL_MS = 30_000;

export async function openChrome(file: string, opts: { visible?: boolean } = {}): Promise<Chrome> {
  const profile = mkdtempSync(join(tmpdir(), 'openidiom-check-'));
  const args = [
    '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--mute-audio', '--password-store=basic', '--use-mock-keychain',
    ...(opts.visible ? [] : ['--headless=new', '--hide-scrollbars']),
    // Chrome refuses to start its sandbox for the root user, which is who runs things in most containers.
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const child: ChildProcess = spawn(file, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const to = child.stdio[3] as Writable;
  const from = child.stdio[4] as Readable;
  const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void }>();
  const listeners = new Map<string, Map<string, Listener[]>>();
  let next = 1;
  let gone = false;

  const over = (why: string): void => {
    gone = true;
    for (const w of waiting.values()) w.no(new SetupError(why));
    waiting.clear();
  };
  child.once('error', (e) => over(`The browser did not start: ${e.message}`));
  const exited = new Promise<void>((done) => child.once('close', () => { over('The browser closed before the check was done.'); done(); }));
  to.on('error', () => undefined);
  from.on('error', () => undefined);

  // Messages end with a zero byte. They are cut as bytes, because a letter can be split between two reads.
  let parts: Buffer[] = [];
  from.on('data', (chunk: Buffer) => {
    let at = 0;
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, at)) {
      const text = Buffer.concat([...parts, chunk.subarray(at, end)]).toString('utf8');
      parts = [];
      at = end + 1;
      const msg = JSON.parse(text) as Reply;
      if (msg.id !== undefined) {
        const w = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) w?.no(new Error(msg.error.message));
        else w?.ok(msg.result);
      } else if (msg.method) {
        for (const fn of listeners.get(msg.sessionId ?? '')?.get(msg.method) ?? []) fn(msg.params ?? {});
      }
    }
    if (at < chunk.length) parts.push(chunk.subarray(at));
  });

  function call<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (gone) return Promise.reject(new SetupError('The browser is closed.'));
    const id = next++;
    return new Promise<T>((ok, no) => {
      const timer = setTimeout(() => { waiting.delete(id); no(new Error(`The browser did not answer ${method}.`)); }, CALL_MS);
      waiting.set(id, {
        ok: (v) => { clearTimeout(timer); ok(v as T); },
        no: (e) => { clearTimeout(timer); no(e); },
      });
      to.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  async function close(): Promise<void> {
    if (!gone) await Promise.race([call('Browser.close').catch(() => undefined), new Promise((r) => setTimeout(r, 2000).unref())]);
    const late = setTimeout(() => child.kill('SIGKILL'), 2000);
    if (child.pid !== undefined) await exited;
    clearTimeout(late);
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }

  let version: string;
  try {
    version = (await call<{ product: string }>('Browser.getVersion')).product.replace(/^Headless/, '').replace('/', ' ');
  } catch (e) {
    await close();
    throw e;
  }
  return {
    version,
    close,
    async tab() {
      const { browserContextId } = await call<{ browserContextId: string }>('Target.createBrowserContext');
      const { targetId } = await call<{ targetId: string }>('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      const mine = new Map<string, Listener[]>();
      listeners.set(sessionId, mine);
      return {
        send: (method, params) => call(method, params, sessionId),
        on: (method, fn) => { mine.set(method, [...(mine.get(method) ?? []), fn]); },
        close: async () => {
          listeners.delete(sessionId);
          await call('Target.disposeBrowserContext', { browserContextId }).catch(() => undefined);
        },
      };
    },
  };
}
