/**
 * Reads the pages an app links to before anyone opens them, so an answer on one of them takes one model
 * call and not two.
 *
 * It asks the server for the page the way a browser fetches a link ahead of time, draws the answer in a
 * hidden frame where no script can run, reads the words and throws the frame away. It is careful about what
 * it asks for, because asking is already a visit:
 *
 * - only links in the app's own menu, on this site, that the policy lets Open Idiom both open and read;
 * - never one whose name or address sounds like doing something, such as "Sign out" or "/items/3/archive";
 * - never a page that does not load Open Idiom itself, because the app left it out there;
 * - nothing before the person shows an interest in the bar, and nothing on a connection that saves data.
 *
 * What it read is kept in memory for a minute and dropped as soon as something is saved or changed. The
 * runner holds every answer from it against the real page.
 */
import type { PageInfo, Policy } from '../types';
import { canRead, navVerdict, siteAllowed } from '../policy';
import { idKey } from '../text';
import type { ReadPassage } from './adapter';
import { readPage } from './dom';
import { linkAction, pageUrl } from './links';

/** The name of the hidden frame. Open Idiom inside one with this name stays passive. */
export const READER = 'openidiom-reader';
/** How long a page read ahead may be answered from. */
const FRESH_MS = 60_000;
/** Interest in the bar reads again once this old, so what is there when the ask comes is recent. */
const AGAIN_MS = 20_000;
const WAIT_MS = 5000;
const MAX_PAGES = 8;
const AT_ONCE = 2;
/** A longer page is opened as before. The request to the model holds 24,000 characters in all. */
const PAGE_CHARS = 8000;
const ALL_CHARS = 16_000;
const MAX_HTML = 2_000_000;

const MENU = 'nav,header,[role="navigation"],[role="banner"],[role="menubar"],aside';
const DOES = /\b(?:log ?(?:out|off)|sign ?(?:out|off)|delete|remove|destroy|unsubscribe|cancel|checkout|buy|pay|add|create|new|edit|accept|approve|reject|decline|archive|restore|mark|toggle|switch|impersonate|start|stop|run|sync|generate|reset|confirm|download|export|import|send|submit|clear|enable|disable|activate|deactivate)\b/i;
const DOES_KEY = /^(?:action|do|cmd|command|op|operation|method|task|event|token|confirm)$/i;

/** This script's own address, when it came by a script tag. */
const OWN = typeof document !== 'undefined' && document.currentScript instanceof HTMLScriptElement ? document.currentScript.src : '';

export interface AheadParts {
  doc: Document;
  win: Window;
  /** The app's pages now, the one on screen first or not. */
  pages(): PageInfo[];
  policy(): Policy | null;
  /** Let each page run its own scripts in the frame. For apps whose pages are empty until a script draws them. */
  scripts: boolean;
  /** Told which pages were read and every address that was asked for, for the trail. */
  log(data: Record<string, unknown>): void;
}

export interface Ahead {
  /** Reads what is not there or is getting old. Quiet, and safe to call often. */
  start(): void;
  read(pageId: string): ReadPassage[] | null;
  has(pageId: string): boolean;
  /** Something was changed, so nothing read before counts. */
  forget(): void;
  destroy(): void;
}

interface Kept { at: number; passages: ReadPassage[]; chars: number }

/** The words of a link and its address, as plain words: "/deals/3/mark-done" is "deals 3 mark done". */
const words = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' ');

/** True when following the link may do more than show a page. */
export function mayAct(name: string, url: string): boolean {
  try {
    const u = new URL(url);
    if ([...u.searchParams.keys()].some((k) => DOES_KEY.test(k))) return true;
    return DOES.test(words(name)) || DOES.test(words(decodeURIComponent(u.pathname + u.search + u.hash)));
  } catch {
    return true;
  }
}

export function createAhead(parts: AheadParts): Ahead {
  const { doc, win } = parts;
  const kept = new Map<string, Kept>();
  /** Pages that gave nothing, so they are not fetched over and over. */
  const barren = new Set<string>();
  const frames = new Set<HTMLIFrameElement>();
  let busy = false;
  let dead = false;
  /** Grows when something changed, so a page fetched before that is not kept after it. */
  let round = 0;

  const saving = (): boolean => (win.navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  const sleep = (ms: number): Promise<void> => new Promise((r) => win.setTimeout(r, ms));

  /** The scripts a page of this app has to have. Empty: it cannot be told, so nothing is read. */
  function mine(): Set<string> {
    const srcs = OWN ? [OWN] : Array.from(doc.querySelectorAll<HTMLScriptElement>('script[src]'), (s) => s.src);
    return new Set(srcs.map(bare).filter(Boolean));
  }

  function bare(src: string): string {
    try {
      const u = new URL(src, doc.baseURI);
      return u.origin + u.pathname;
    } catch {
      return '';
    }
  }

  function inMenu(url: string): boolean {
    return Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]')).some(
      (a) => pageUrl(a.href, doc) === url && !!a.closest(MENU) && !linkAction(a, doc.baseURI) && !(a.target && a.target !== '_self') && a.getAttribute('data-openidiom-ahead') !== 'off',
    );
  }

  function allowed(p: PageInfo, policy: Policy): boolean {
    if (!p.url || !siteOk(policy, p.url)) return false;
    return canRead(policy, p) && navVerdict(policy, p, win.location.href).verdict === 'allow' && !mayAct(p.name, p.url) && inMenu(p.url);
  }

  function siteOk(policy: Policy, url: string): boolean {
    return !(policy.sites?.allow?.length || policy.sites?.block?.length) || siteAllowed(policy, url);
  }

  function start(): void {
    if (busy || dead || saving() || doc.visibilityState === 'hidden') return;
    busy = true;
    void all().finally(() => (busy = false));
  }

  async function all(): Promise<void> {
    const policy = parts.policy();
    if (!policy?.enabled || !policy.verbs.includes('go')) return;
    const here = pageUrl(win.location.href, doc);
    const list = parts.pages().filter((p) => p.url !== here && !barren.has(p.url ?? '') && allowed(p, policy)).slice(0, MAX_PAGES);
    const todo = list.filter((p) => Date.now() - (kept.get(idKey(p.id))?.at ?? 0) > AGAIN_MS);
    if (!todo.length) return;
    const fetched: string[] = [];
    /** Every address asked for, also where nothing came of it: asking is a visit too. */
    const asked: string[] = [];
    const next = async (): Promise<void> => {
      for (let p = todo.shift(); p && !dead; p = todo.shift()) {
        const mark = round;
        asked.push(p.url!);
        const passages = await one(p, policy).catch(() => null);
        if (dead) return;
        if (!passages) {
          barren.add(p.url!);
          continue;
        }
        fetched.push(p.id);
        const chars = passages.reduce((n, q) => n + q.text.length, 0);
        if (mark === round && chars <= PAGE_CHARS) kept.set(idKey(p.id), { at: Date.now(), passages, chars });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    if (asked.length && !dead) parts.log({ via: 'ahead', pages: fetched, asked });
  }

  async function one(p: PageInfo, policy: Policy): Promise<ReadPassage[] | null> {
    const frame = doc.createElement('iframe');
    frame.name = READER;
    frame.setAttribute('data-openidiom-ui', '');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${Math.max(1024, win.innerWidth)}px;height:900px;border:0;pointer-events:none;visibility:visible`;
    if (parts.scripts) frame.src = p.url!;
    else {
      const html = await fetchPage(p.url!);
      if (!html || dead) return null;
      // Same origin, so its words can be read. Without allow-scripts nothing in it can run, submit or move on.
      frame.setAttribute('sandbox', 'allow-same-origin');
      frame.srcdoc = html;
    }
    frames.add(frame);
    try {
      const loaded = new Promise<void>((r) => frame.addEventListener('load', () => r(), { once: true }));
      doc.body.append(frame);
      await Promise.race([loaded, sleep(WAIT_MS)]);
      const inside = frame.contentDocument;
      if (!inside?.body || dead) return null;
      if (parts.scripts && !(await drawn(frame, p.url!))) return null;
      const now = frame.contentDocument;
      if (!now?.body || stillLoading(now)) return null;
      const root = now.querySelector('[data-openidiom-read]') ?? now.querySelector('main,[role=main]') ?? now.body;
      const id = idKey(p.id);
      const r = readPage({ root, page: id, prefix: `${id}x`, offLimits: policy.off_limits });
      // A page with next to nothing on it is one that a script would have filled.
      if (r.passages.reduce((n, q) => n + q.text.length, 0) < 40) return null;
      return r.passages.map((q) => ({ id: q.id, text: q.text, page: id, ...(q.heading ? { heading: q.heading } : {}) }));
    } finally {
      frames.delete(frame);
      frame.remove();
    }
  }

  /** The page as the server sends it, with everything that could run or load more taken out. */
  async function fetchPage(url: string): Promise<string | null> {
    const stop = new AbortController();
    const timer = win.setTimeout(() => stop.abort(), WAIT_MS);
    try {
      const res = await win.fetch(url, { credentials: 'same-origin', signal: stop.signal, headers: { accept: 'text/html', 'x-openidiom': 'ahead' } });
      // Sent somewhere else, such as a sign-in page: not the page the person would see, nor one the policy was asked about.
      if (!res.ok || (res.redirected && pageUrl(res.url, doc) !== url)) return null;
      if (!/^text\/html\b/i.test(res.headers.get('content-type') ?? '') || /\battachment\b/i.test(res.headers.get('content-disposition') ?? '')) return null;
      const text = await res.text();
      if (text.length > MAX_HTML) return null;
      const page = new DOMParser().parseFromString(text, 'text/html');
      const need = mine();
      if (!Array.from(page.querySelectorAll('script[src]')).some((s) => need.has(bareIn(s.getAttribute('src') ?? '', url)))) return null;
      page.querySelectorAll('script,noscript,template,iframe,frame,object,embed,base,meta[http-equiv],link:not([rel~="stylesheet"])').forEach((el) => el.remove());
      page.querySelectorAll('img,source,video,audio,track,input[type=image]').forEach((el) => ['src', 'srcset', 'poster'].forEach((a) => el.removeAttribute(a)));
      const base = page.createElement('base');
      base.href = url;
      page.head.prepend(base);
      return `<!doctype html>${page.documentElement.outerHTML}`;
    } finally {
      win.clearTimeout(timer);
    }
  }

  function bareIn(src: string, base: string): string {
    try {
      return bare(new URL(src, base).href);
    } catch {
      return '';
    }
  }

  /** Waits until a page that runs its scripts has drawn itself and keeps still. False when it went elsewhere. */
  async function drawn(frame: HTMLIFrameElement, url: string): Promise<boolean> {
    const t0 = Date.now();
    let last = '';
    let same = 0;
    while (Date.now() - t0 < WAIT_MS && !dead) {
      await sleep(60);
      const d = frame.contentDocument;
      if (!d?.body) return false;
      const text = d.body.innerText;
      same = text && text === last && !stillLoading(d) ? same + 1 : 0;
      last = text;
      if (same >= 2) return pageUrl(d.location.href, d) === url;
    }
    return false;
  }

  function fresh(pageId: string): Kept | null {
    const k = kept.get(idKey(pageId));
    return k && Date.now() - k.at <= FRESH_MS ? k : null;
  }

  function has(pageId: string): boolean {
    const id = idKey(pageId);
    if (!fresh(id)) return false;
    // The first ones that fit, in the order of the menu.
    let sum = 0;
    for (const [key, k] of kept) {
      if (!fresh(key)) continue;
      sum += k.chars;
      if (sum > ALL_CHARS) return false;
      if (key === id) return true;
    }
    return false;
  }

  return {
    start,
    has,
    read: (pageId) => (has(pageId) ? kept.get(idKey(pageId))!.passages : null),
    forget() {
      round++;
      kept.clear();
    },
    destroy() {
      dead = true;
      kept.clear();
      for (const f of frames) f.remove();
      frames.clear();
    },
  };
}

const LOADING = /^(?:loading|please wait)\b[^.\u2026]{0,40}(?:\.{1,3}|\u2026)?$/i;

/** The page says it is still loading: marked busy, a spinner, an empty main area, or a line such as "Loading deals...". */
export function stillLoading(doc: Document): boolean {
  const shown = (el: Element | null): boolean => !!el && !el.closest('[data-openidiom-ui]') && el.getClientRects().length > 0;
  if (Array.from(doc.querySelectorAll('[aria-busy="true"],[role="progressbar"]:not([aria-valuenow])')).some(shown)) return true;
  const main = doc.querySelector('main,[role="main"]');
  if (main && !main.textContent?.trim() && !main.querySelector('img,svg,canvas,iframe,video,input')) return true;
  const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = (walk.currentNode as Text).data.trim();
    if (text.length < 60 && LOADING.test(text) && shown(walk.currentNode.parentElement)) return true;
  }
  return false;
}
