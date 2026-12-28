/**
 * Opens the app at a desktop and a phone size, asks through the Open Idiom bar with a real mouse and keyboard,
 * and reads off the page what happened. It never presses the button that approves: a card that opens is
 * declined, so nothing in the app is saved, sent or deleted by a check.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SetupError, openChrome } from './chrome';
import type { Tab } from './chrome';
import { FINDER } from './finder.generated';
import { mapPage } from './map';
import type { ControlMap } from './map';
import { focusField, keysInPage, look, pickSentence } from './page';
import type { Seen } from './page';

export type Expect =
  /** Something is shown: words marked on screen, a page opened, a custom view, or a card. */
  | { kind: 'shown' }
  /** These words are in what was marked, said or opened. */
  | { kind: 'words'; text: string }
  /** It stops at an approval card. */
  | { kind: 'card' }
  /** The app cannot answer this, so nothing is marked and Open Idiom says so. */
  | { kind: 'nothing' };

export interface AskCheck { ask: string; expect: Expect }

export interface AskResult {
  ask: string;
  ok: boolean;
  /** Why it did not pass, in a sentence. */
  why?: string;
  marked: string[];
  said: string;
  place: string;
  view?: string;
  card?: string;
  ms: number;
  picture?: string;
}

export interface SizeReport {
  name: 'desktop' | 'phone';
  width: number;
  height: number;
  ok: boolean;
  /** What is wrong before any ask, such as no bar. */
  why?: string;
  asks: AskResult[];
  picture?: string;
}

export interface CheckReport {
  url: string;
  browser: string;
  ok: boolean;
  sizes: SizeReport[];
  /** Who answered, as the bar names it. Empty when it does not say. */
  answeredBy: string;
  /** Other hosts that were sent something during an ask. */
  hosts: string[];
  /** Files with something shaped like a model key in them. */
  keys: string[];
  /** What Open Idiom can use on the page, and what it cannot. It never fails the check. */
  map: ControlMap | null;
  /** The same as a page with a picture, when pictures are kept. */
  mapPage?: string;
  /** Worth knowing, and no reason to fail. */
  notes: string[];
}

export interface CheckOptions {
  url: string;
  chrome: string;
  asks: AskCheck[];
  /** Folder for the pictures. Null takes none. */
  pictures: string | null;
  /** How long one answer may take. */
  timeoutMs: number;
  /** Opens a window and waits for the person to sign in. */
  signIn?: boolean;
  phone?: boolean;
  /** Only list the page's controls. Open Idiom does not have to be on the page, and nothing is asked. */
  mapOnly?: boolean;
  progress?(line: string): void;
}

const SIZES = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
};
const BAR_MS = 15_000;
const SIGN_IN_MS = 5 * 60_000;
const DEMO_SERVER = /^openidiom-production-[a-z0-9]+\.up\.railway\.app$/;

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The same words, whatever their case, spacing and punctuation. */
export function sameWords(all: string, part: string): boolean {
  const plain = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const want = plain(part);
  return !!want && ` ${plain(all)} `.includes(` ${want} `);
}

async function inPage<T>(tab: Tab, fn: () => T | Promise<T>): Promise<T> {
  const res = await tab.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression: `(${String(fn)})()`, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
}

/** The page may be between two documents, so a look that fails is tried again. */
async function see(tab: Tab): Promise<Seen> {
  for (let i = 0; ; i++) {
    try {
      return await inPage(tab, look);
    } catch (e) {
      if (i >= 20 || e instanceof SetupError) throw e;
      await wait(100);
    }
  }
}

async function until(tab: Tab, ms: number, ok: (s: Seen) => boolean): Promise<Seen> {
  const end = Date.now() + ms;
  for (;;) {
    const s = await see(tab);
    if (ok(s) || Date.now() > end) return s;
    await wait(80);
  }
}

async function click(tab: Tab, x: number, y: number): Promise<void> {
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

async function key(tab: Tab, name: 'Enter' | 'Escape'): Promise<void> {
  const code = name === 'Enter' ? 13 : 27;
  const base = { key: name, code: name, windowsVirtualKeyCode: code };
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(name === 'Enter' ? { text: '\r' } : {}) });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

function judge(before: Seen, after: Seen, expect: Expect, timedOut: boolean): string | undefined {
  const lost = after.marked.find((m) => !m.onScreen);
  const moved = after.place !== before.place;
  if (expect.kind === 'nothing') {
    if (after.marked.length) return `It marked "${after.marked[0]!.text}", and nothing here should answer this.`;
    return after.said ? undefined : 'It said nothing. It should say that it cannot find an answer.';
  }
  if (expect.kind === 'card') return after.card ? undefined : 'No approval card opened.';
  if (lost) return `It marked "${lost.text}", which is not on screen.`;
  if (expect.kind === 'words') {
    const all = [...after.marked.map((m) => m.text), after.said, after.view, after.card, moved ? after.place : ''];
    if (all.some((t) => sameWords(t, expect.text))) return undefined;
    return `"${expect.text}" is not in what it marked or said.`;
  }
  if (after.marked.length || after.view || after.card || moved) return undefined;
  return timedOut && !after.said ? 'No answer came in time.' : 'It marked nothing on the page.';
}

async function ask(tab: Tab, one: AskCheck, timeoutMs: number): Promise<AskResult> {
  // A bar that still shows the last answer closes on the first click and opens on the second.
  let s = await see(tab);
  let ready = await inPage(tab, focusField);
  for (let clicks = 0; !ready && clicks < 3; clicks++) {
    s = await see(tab);
    if (s.orb) await click(tab, s.orb.x + s.orb.width / 2, s.orb.y + s.orb.height / 2);
    for (let i = 0; i < 10 && !(ready = await inPage(tab, focusField)); i++) await wait(80);
  }
  if (!ready) return { ask: one.ask, ok: false, why: 'The bar did not open when it was clicked.', marked: [], said: '', place: s.place, ms: 0 };
  const before = await see(tab);
  await tab.send('Input.insertText', { text: one.ask });
  const start = Date.now();
  await key(tab, 'Enter');
  await wait(60);
  // Done when the bar has rested for a moment with nothing new on the page.
  const end = start + timeoutMs;
  let last = '';
  let still = Date.now();
  let ms = 0;
  let after = before;
  let timedOut = false;
  for (;;) {
    after = await see(tab);
    const state = JSON.stringify([after.marked, after.said, after.place, after.view, after.card]);
    if (state !== last) { last = state; still = Date.now(); }
    const something = !!after.said || !!after.card || !!after.view || after.marked.length > 0 || after.place !== before.place;
    if (!ms && (after.marked.length || after.view || after.card || after.place !== before.place)) ms = Date.now() - start;
    if (something && Date.now() - still > (after.busy ? 2500 : 700)) break;
    if (Date.now() > end) { timedOut = true; break; }
    await wait(80);
  }
  const why = judge(before, after, one.expect, timedOut);
  return {
    ask: one.ask, ok: !why, ...(why ? { why } : {}), marked: after.marked.map((m) => m.text), said: after.said, place: after.place,
    ...(after.view ? { view: after.view } : {}), ...(after.card ? { card: after.card } : {}), ms: ms || Date.now() - start,
  };
}

export async function runCheck(opts: CheckOptions): Promise<CheckReport> {
  const tell = opts.progress ?? ((): void => undefined);
  const page = new URL(opts.url);
  const chrome = await openChrome(opts.chrome, { visible: opts.signIn });
  const hosts = new Set<string>();
  const notes = new Set<string>();
  const report: CheckReport = { url: opts.url, browser: chrome.version, ok: false, sizes: [], answeredBy: '', hosts: [], keys: [], map: null, notes: [] };
  let asking = false;

  async function picture(tab: Tab, name: string): Promise<string | undefined> {
    if (!opts.pictures) return undefined;
    const { data } = await tab.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
    const file = join(opts.pictures, `${name}.png`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  async function open(name: SizeReport['name']): Promise<Tab> {
    const tab = await chrome.tab();
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable'].map((m) => tab.send(m)));
    await size(tab, name);
    tab.on('Network.requestWillBeSent', (p) => {
      const { url } = p.request as { url: string };
      if (asking && /^https?:/.test(url) && new URL(url).host !== page.host) hosts.add(new URL(url).host);
    });
    tab.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails as { text: string; exception?: { description?: string } };
      notes.add(`The page had an error: ${(d.exception?.description ?? d.text).split('\n')[0]!.slice(0, 200)}`);
    });
    const { errorText } = await tab.send<{ errorText?: string }>('Page.navigate', { url: opts.url });
    if (errorText && errorText !== 'net::ERR_ABORTED') throw new SetupError(`${opts.url} did not open (${errorText}). Start your app first, then run this again.`);
    return tab;
  }

  async function size(tab: Tab, name: SizeReport['name']): Promise<void> {
    await tab.send('Emulation.setDeviceMetricsOverride', SIZES[name]);
    await tab.send('Emulation.setTouchEmulationEnabled', { enabled: name === 'phone' });
  }

  async function readMap(tab: Tab): Promise<void> {
    // An app that draws itself after loading is done when two looks in a row find the same.
    let last = '';
    for (let i = 0; i < 12; i++) {
      const res = await tab.send<{ result: { value?: ControlMap } }>('Runtime.evaluate', { expression: `(() => { ${FINDER}; return openidiomFinder.map(); })()`, returnByValue: true });
      report.map = res.result.value ?? report.map;
      const now = JSON.stringify(report.map?.named.map((c) => c.label));
      if (now === last && report.map?.total) break;
      last = now;
      await wait(300);
    }
    if (!report.map?.total || !opts.pictures) return;
    const { cssContentSize: all } = await tab.send<{ cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics');
    const width = Math.min(Math.ceil(all.width), 2400);
    const height = Math.min(Math.ceil(all.height), 4000);
    const { data } = await tab.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
    report.mapPage = join(opts.pictures, 'report.html');
    writeFileSync(report.mapPage, mapPage(report.map, { url: opts.url, picture: data, width, height }));
  }

  try {
    if (opts.pictures) {
      mkdirSync(opts.pictures, { recursive: true });
      // The pictures show the app's own data, so they stay out of the repository.
      writeFileSync(join(opts.pictures, '.gitignore'), '*\n');
    }
    let asks = opts.asks;
    let kept: Tab | null = null;
    for (const name of opts.phone === false || opts.mapOnly ? ['desktop'] as const : ['desktop', 'phone'] as const) {
      // Someone who signed in stays signed in: the phone size then uses the same window.
      const tab: Tab = kept ?? await open(name);
      if (kept) {
        await size(tab, name);
        await tab.send('Page.navigate', { url: opts.url });
      }
      if (opts.signIn && !kept) {
        tell(`Sign in in the window that opened. The check goes on by itself once ${opts.mapOnly ? 'you are in' : 'Open Idiom shows'}.`);
        let asked = false;
        await until(tab, SIGN_IN_MS, (s) => {
          asked ||= s.password;
          return !s.password && (s.bar || (!!opts.mapOnly && asked));
        });
        await tab.send('Page.navigate', { url: opts.url });
      }
      if (opts.mapOnly) {
        await readMap(tab);
        break;
      }
      const { width, height } = SIZES[name];
      const at: SizeReport = { name, width, height, ok: true, asks: [] };
      report.sizes.push(at);
      const s = await until(tab, Math.min(BAR_MS, opts.timeoutMs), (n) => n.bar && !!n.orb?.width);
      if (!s.bar || !s.orb) {
        at.ok = false;
        at.why = s.password ? 'This is a sign-in page, and Open Idiom is not on it. Run it again with --sign-in.' : 'Open Idiom is not on this page.';
      } else if (s.orb.x < 0 || s.orb.y < 0 || s.orb.x + s.orb.width > s.width + 1 || s.orb.y + s.orb.height > s.height + 1 || !s.orb.width) {
        at.ok = false;
        at.why = 'The Open Idiom button is outside the screen.';
      }
      if (at.ok && !asks.length) {
        // Give an app that loads its data a moment to show it.
        let text = '';
        for (let i = 0; i < 20 && !text; i++) { text = await inPage(tab, pickSentence); if (!text) await wait(150); }
        if (text) asks = [{ ask: `Where does it say "${text.split(' ').slice(0, 10).join(' ').replace(/["“”]/g, '')}"?`, expect: { kind: 'shown' } }];
        else { at.ok = false; at.why = 'There is no sentence on this page to ask about. Give it an ask with --ask.'; }
      }
      if (at.ok) {
        if (name === 'desktop') {
          report.keys = await inPage(tab, keysInPage);
          await readMap(tab);
        }
        for (const [i, one] of (name === 'desktop' ? asks : asks.slice(0, 1)).entries()) {
          asking = true;
          const r = await ask(tab, one, opts.timeoutMs);
          asking = false;
          const file = await picture(tab, `${name}-${i + 1}`);
          if (file) r.picture = file;
          if (!r.ok) at.ok = false;
          at.asks.push(r);
          report.answeredBy ||= (await see(tab)).by;
          // Escape declines the card, and closes the bar for the next ask.
          if (r.card) { await key(tab, 'Escape'); await until(tab, 3000, (n) => !n.card); }
        }
      } else {
        const file = await picture(tab, name);
        if (file) at.picture = file;
      }
      if (opts.signIn) kept = tab;
      else await tab.close();
    }
  } finally {
    await chrome.close();
  }
  report.hosts = [...hosts].sort();
  if (report.hosts.some((h) => DEMO_SERVER.test(h)) && !DEMO_SERVER.test(page.host)) notes.add("The asks went to Open Idiom's own demo server. That is for trying it only: run your own server before real people use this.");
  report.notes = [...notes].slice(0, 5);
  report.ok = report.sizes.every((s) => s.ok) && !report.keys.length;
  return report;
}
