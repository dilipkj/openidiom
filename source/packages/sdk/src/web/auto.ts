/**
 * Open Idiom on a page that has told it nothing. `OpenIdiom.auto()` reads the page on screen, treats the
 * page's own same-site links as the pages it may open, and finds the controls itself. Everything
 * found that can be pressed or switched waits for a say-so.
 *
 * It is the zero-setup way in for an app's own script tag, and what the bookmarklet runs.
 * An app that wants ids that never move, pages read ahead of time or its own approval cards still
 * declares them with `OpenIdiom.init`.
 */
import { createLineFeeder } from '../planner';
import { clip, idKey } from '../text';
import type { PageInfo, PlanInput, PlanRequest, Provider } from '../types';
import type { DomControl, DomPage } from './adapter';
import { READER, createAhead, stillLoading } from './ahead';
import { discoverControls } from './discover';
import { collectLinks } from './dom';
import { init } from './index';
import { linkAction, pageUrl } from './links';
import type { OpenIdiomConfig, OpenIdiomHandle } from './index';

export interface AutoConfig extends Partial<Omit<OpenIdiomConfig, 'pages' | 'current' | 'go' | 'read' | 'controls' | 'provider'>> {
  /** A provider, or a function that picks one per ask. Left out, the offline keyword matcher answers. */
  provider?: OpenIdiomConfig['provider'];
  /** Find the page's controls so Open Idiom can fill and press them. Default true. False: it only shows. */
  act?: boolean;
  /** Selectors of buttons and toggles that may run without a say-so. */
  safe?: string[];
  /**
   * Names for controls the page gives no name to, by CSS selector, such as `{ 'input[name="btnSave"]': 'Save' }`.
   * For an app whose own markup cannot be changed. `npx openidiom-check --map` lists the ones to name.
   */
  names?: Record<string, string>;
  /** Controls the app declares itself. They are listed before the ones found, and win over them. */
  controls?: DomControl[] | (() => DomControl[]);
  /** Most same-site links offered to the model as pages. Default 40. */
  maxLinks?: number;
  /** Most controls found on a page. Default 30. */
  maxControls?: number;
  /**
   * Read the pages in the app's menu before they are opened, so an answer on one of them comes in one step.
   * true: ask the server for the page and read it with every script taken out. 'scripts': open each page in a
   * hidden frame and let it run, for an app whose pages are empty until a script draws them. That is a full
   * visit, so counters and anything else a visit sets off will see it. false: read a page only once it is open.
   * Default true.
   */
  ahead?: boolean | 'scripts';
  /**
   * Carry an ask over a full page load: when opening a page reloads the document, the ask is kept
   * in this tab's sessionStorage and asked again once Open Idiom starts on the new page. Default true.
   */
  resume?: boolean;
  /** How long a kept ask stays good, in milliseconds. Default 30000. */
  resumeWindowMs?: number;
  /** Status line shown while a page is opening. */
  leaving?: string;
}

interface Resume {
  ask: string;
  /** Its id in the trail, so that the record shows one ask and not two. */
  id: string;
  url: string;
  at: number;
  hops: number;
  /** The answer, when the model had given it before the page went away. */
  kept?: Kept;
}

/** The lines of an answer to give on the next page. No page text goes along, only a fingerprint of what each line pointed at. */
interface Kept {
  lines: { do: 'highlight' | 'ink' | 'say' | 'finding'; at?: string; quote?: string; note?: string; shape?: string; text?: string; claim?: string }[];
}

const RESUME_KEY = 'openidiom:resume';
const NAV_WAIT_MS = 8000;
const MAX_RESUMES = 2;
/** How long the page waits, before it goes away, for an answer that is still being written. */
const FINISH_MS = 2500;
const MAX_KEPT_LINES = 8;

/** A new page counts as drawn once it has changed and then kept still for this long. */
const QUIET_MS = 100;
/** Longest wait for a page that has not changed at all, and for one that is still loading. */
const UNCHANGED_MS = 1500;
const DRAW_MS = 4000;

export function auto(config: AutoConfig = {}): OpenIdiomHandle {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('OpenIdiom.auto runs in a web page. Elsewhere, use createOpenIdiom with your own adapter.');
  }
  const doc = document;
  const win = window;
  const act = config.act !== false;
  /** This is the hidden copy that Open Idiom on another page reads. */
  const passive = win.name === READER;
  const resumeOn = config.resume !== false && !passive;
  const resumeWindow = Number.isFinite(config.resumeWindowMs) ? Math.max(0, config.resumeWindowMs!) : 30000;

  /* ---- pages: this one, and the same-site links on it. An address keeps its id for the whole visit. ---- */

  const idOf = new Map<string, string>();
  const urlOf = new Map<string, string>();
  const idFor = (url: string): string => {
    let id = idOf.get(url);
    if (!id) {
      id = `u${idOf.size + 1}`;
      idOf.set(url, id);
      urlOf.set(id, url);
    }
    return id;
  };
  const hereUrl = (): string => pageUrl(win.location.href, doc);
  const current = (): string => idFor(hereUrl());

  // The adapter asks for the pages several times per ask. The links are gathered once per moment.
  let cache: { url: string; at: number; list: DomPage[] } | null = null;
  function pages(): DomPage[] {
    const url = hereUrl();
    if (cache && cache.url === url && Date.now() - cache.at < 250) return cache.list;
    let path = win.location.pathname + new URL(url).hash.split('?')[0]!;
    try {
      path = decodeURI(path);
    } catch {
      // Keep the encoded path.
    }
    const here: DomPage = { id: idFor(url), name: clip(doc.title, 80) || path || 'This page', about: path, url };
    const links: PageInfo[] = collectLinks({ max: config.maxLinks ?? 40, hashPages: true });
    const list = [here, ...links.filter((l) => !!l.url && l.url !== url).map((l) => ({ ...l, id: idFor(l.url!) }))];
    cache = { url, at: Date.now(), list };
    return list;
  }

  /* ---- moving: press the page's own link, so an app with a router stays in one document ---- */

  let lastAsk = '';
  let lastId = '';
  let hops = 0;
  let leavingFor: Resume | null = null;
  let handle: OpenIdiomHandle | null = null;
  /** The answer being written now. */
  let flow: { text: string; ended: boolean; whole: boolean; done: Promise<void>; req: PlanRequest } | null = null;
  /** Moves here have stayed in this document, so there is no page load to get ready for. */
  let inPlace = false;

  const ahead = config.ahead === false || passive ? null : createAhead({
    doc,
    win,
    pages: () => pages(),
    policy: () => handle?.policy ?? null,
    scripts: config.ahead === 'scripts',
    log: (data) => void handle?.trail.append('', 'read', data),
  });

  function anchorFor(url: string): HTMLAnchorElement | null {
    for (const a of Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
      if (a.closest('[data-openidiom-ui]') || linkAction(a, doc.baseURI) || (a.target && a.target !== '_self')) continue;
      if (pageUrl(a.href, doc) === url && a.getClientRects().length > 0) return a;
    }
    return null;
  }

  async function go(pageId: string): Promise<void> {
    const url = urlOf.get(idKey(pageId));
    if (!url || url === hereUrl()) return;
    if (resumeOn && lastAsk && hops < MAX_RESUMES) leavingFor = { ask: lastAsk, id: lastId, url, at: Date.now(), hops: hops + 1 };
    if (config.leaving) handle?.bar.status(config.leaving);
    const drawn = watchDrawing(doc, win);
    const next = new URL(url);
    if (leavingFor && flow && !flow.ended && !inPlace && url.split('#')[0] !== win.location.href.split('#')[0] && ahead?.has(pageId)) {
      // The answer is being written and the page may be about to go. Its last words are worth a moment.
      await Promise.race([flow.done, new Promise((r) => win.setTimeout(r, FINISH_MS))]);
      leavingFor.at = Date.now();
    }
    if (url.split('#')[0] === win.location.href.split('#')[0]) {
      // Only the fragment differs. Setting it reaches the app's router and runs nothing else, where
      // pressing the link could run a script that nobody approved.
      win.location.hash = next.hash;
    } else {
      const a = anchorFor(url);
      if (a) a.click();
      else win.location.assign(url);
    }
    // A router changes the address in place and the ask carries on here. A full load ends this
    // document, and pagehide below keeps the ask for the next one.
    const t0 = Date.now();
    await new Promise<void>((done) => {
      const tick = (): void => {
        if (hereUrl() === url || Date.now() - t0 > NAV_WAIT_MS) done();
        else win.setTimeout(tick, 50);
      };
      tick();
    });
    const arrived = hereUrl() === url;
    if (arrived) {
      leavingFor = null;
      inPlace = true;
    }
    // The address changes before the page does, so reading now would read the page just left.
    await drawn(arrived);
    cache = null;
  }

  function onPageHide(): void {
    if (!leavingFor || Date.now() - leavingFor.at > NAV_WAIT_MS * 2) return;
    try {
      const kept = keepable(idFor(leavingFor.url));
      win.sessionStorage.setItem(RESUME_KEY, JSON.stringify(kept ? { ...leavingFor, kept } : leavingFor));
    } catch {
      // No storage in this frame. The person asks again on the new page.
    }
  }
  win.addEventListener('pagehide', onPageHide);

  /** The answer in the making, when it is whole and only points, speaks and notes. Anything that fills, presses or builds is asked again. */
  function keepable(page: string): Kept | null {
    // Half an answer could be missing the line that matters, so only a finished one is kept.
    if (!flow?.whole) return null;
    const got: Record<string, unknown>[] = [];
    const feeder = createLineFeeder((o) => void got.push(o as Record<string, unknown>));
    feeder.push(flow.text);
    feeder.end();
    const lines: Kept['lines'] = [];
    for (const l of got) {
      // A line the server refused was never part of the answer.
      if (l.do === 'go' || l.do === '_end' || l.do === '_blocked') continue;
      if (l.do === 'say' && typeof l.text === 'string') lines.push({ do: 'say', text: l.text });
      else if (((l.do === 'highlight' || l.do === 'ink') && typeof l.quote === 'string') || (l.do === 'finding' && typeof l.claim === 'string')) {
        const from = flow.req.input.snapshot.passages.find((p) => p.id === String(l.chunk).trim().toUpperCase());
        if (!from || idKey(from.page) !== idKey(page)) return null;
        lines.push(l.do === 'finding' ? { do: 'finding', at: print(from.text), claim: l.claim as string } : { do: l.do, at: print(from.text), quote: l.quote as string, ...(typeof l.note === 'string' ? { note: l.note } : {}), ...(typeof l.shape === 'string' ? { shape: l.shape } : {}) });
      } else return null;
    }
    const points = lines.some((l) => l.do === 'highlight');
    return points && lines.length <= MAX_KEPT_LINES ? { lines } : null;
  }

  function takeResume(): Resume | null {
    try {
      const raw = win.sessionStorage.getItem(RESUME_KEY);
      if (!raw) return null;
      win.sessionStorage.removeItem(RESUME_KEY);
      const r = JSON.parse(raw) as Partial<Resume> | null;
      if (!r || typeof r.ask !== 'string' || typeof r.at !== 'number' || !r.ask.trim()) return null;
      if (Date.now() - r.at > resumeWindow) return null;
      return { ask: clip(r.ask, 400), id: typeof r.id === 'string' ? clip(r.id, 80) : '', url: typeof r.url === 'string' ? r.url : '', at: r.at, hops: typeof r.hops === 'number' ? r.hops : 1, ...(isKept(r.kept) ? { kept: r.kept } : {}) };
    } catch {
      return null;
    }
  }

  /** "Go back" on a page that was loaded whole. Only inside this app: never out to the site the person came from. */
  function browse(way: 'back' | 'forward'): boolean {
    if (way === 'forward') {
      const nav = (win as Window & { navigation?: { canGoForward?: boolean } }).navigation;
      if (nav?.canGoForward === false) return false;
      win.history.forward();
      return true;
    }
    let from = '';
    try {
      from = new URL(doc.referrer).origin;
    } catch {
      // Opened directly.
    }
    if (from !== win.location.origin || win.history.length < 2) return false;
    win.history.back();
    return true;
  }

  /* ---- controls: the app's own first, then what the page shows ---- */

  function controls(): DomControl[] {
    const declared = typeof config.controls === 'function' ? config.controls() : config.controls ?? [];
    const own = (Array.isArray(declared) ? declared : []).map((c) => ({ ...c, page: c.page || current() }));
    if (!act) return own;
    const taken = new Set<Element>();
    for (const c of own) {
      const el = typeof c.el === 'string' ? safeQuery(doc, c.el) : typeof c.el === 'function' ? safeCall(c.el) : c.el ?? null;
      if (el) taken.add(el);
    }
    const found = discoverControls({
      page: current(),
      offLimits: handle?.policy.off_limits ?? [],
      safe: config.safe,
      names: config.names,
      max: Math.max(0, (config.maxControls ?? 30) - own.length),
    }).filter((c) => !(c.el instanceof Element && taken.has(c.el)));
    return [...own, ...found];
  }

  const kept = resumeOn ? takeResume() : null;
  /** The kept answer, given once. */
  let carry = kept?.kept ?? null;
  /** Its lines, once they are found to stand on this page. */
  let ready: Record<string, unknown>[] | null = null;

  /** The app's own provider, with the answer it is writing listened to, and a kept answer given in its place. */
  function listening(p: Provider): Provider {
    return {
      id: p.id,
      host: p.host,
      model: p.model,
      label: p.label,
      kept: (input) => {
        ready = carry && placed(carry, input);
        carry = null;
        return ready?.length ?? 0;
      },
      plan: async (req, opts) => {
        const lines = ready;
        ready = null;
        if (lines) {
          for (const l of lines) opts.onText(JSON.stringify(l) + '\n');
          return { stop: 'end', model: p.model };
        }
        let over = (): void => {};
        const mine = { text: '', ended: false, whole: false, done: new Promise<void>((r) => (over = r)), req };
        flow = mine;
        try {
          const result = await p.plan(req, { ...opts, onText: (d) => { mine.text += d; opts.onText(d); } });
          mine.whole = result.stop === 'end';
          return result;
        } finally {
          mine.ended = true;
          over();
        }
      },
    };
  }

  const given = config.provider ?? null;

  const made = init({
    ...config,
    // The list below has them already, unless the app said not to act.
    unlisted: 'off',
    app: config.app ?? (clip(`${doc.title} (${win.location.hostname})`, 160) || undefined),
    provider: given === null ? null : async () => {
      const p = typeof given === 'function' ? await given() : given;
      return p && typeof p.plan === 'function' ? listening(p) : null;
    },
    read: ahead ? (id) => ahead.read(id) : undefined,
    isAhead: ahead ? (id) => ahead.has(id) : undefined,
    browse,
    pages,
    current,
    go,
    controls,
  });
  handle = made;

  const offs = [
    made.on('trail', (e) => {
      if (e.type !== 'ask' || typeof e.data.text !== 'string') return;
      lastAsk = e.data.text;
      lastId = e.ask;
    }),
    made.on('done', () => {
      leavingFor = null;
      flow = null;
      ahead?.start();
    }),
    made.on('state', (s) => {
      if (s.state === 'listening') ahead?.start();
    }),
    // Something was changed, so what was read before may be out of date.
    made.on('trail', (e) => {
      if (e.type === 'ran' || e.type === 'reverted' || (e.type === 'action' && (e.data.do === 'fill' || e.data.do === 'press'))) ahead?.forget();
    }),
  ];
  const onSubmit = (): void => ahead?.forget();
  /** The person reached for the bar, by pointer or by keyboard. */
  const onInterest = (e: Event): void => {
    if (e.target instanceof Element && e.target.closest('[data-openidiom-ui]')) ahead?.start();
  };
  doc.addEventListener('submit', onSubmit, true);
  doc.addEventListener('pointerover', onInterest, true);
  doc.addEventListener('focusin', onInterest, true);

  let resumeTimer = 0;
  if (kept) {
    hops = kept.hops;
    resumeTimer = win.setTimeout(() => {
      made.bar.status('Carrying on with what you asked on the last page.');
      void made.ask(kept.ask, { via: 'typed', ...(kept.id ? { resumes: kept.id } : {}) });
    }, kept.kept && doc.readyState !== 'loading' && !stillLoading(doc) ? 30 : 350);
  }

  const onMap = (e: Event): void => {
    Object.assign((e as CustomEvent<{ names?: object } | null>).detail?.names ?? {}, config.names);
  };
  doc.addEventListener('openidiom:map', onMap);

  const destroy = made.destroy.bind(made);
  // Getters on the handle (policy, pending, history ...) must stay live, so the handle itself is
  // returned with its destroy wrapped, never a copy of it.
  Object.defineProperty(made, 'destroy', {
    configurable: true,
    value: (): void => {
      win.clearTimeout(resumeTimer);
      win.removeEventListener('pagehide', onPageHide);
      doc.removeEventListener('openidiom:map', onMap);
      doc.removeEventListener('submit', onSubmit, true);
      doc.removeEventListener('pointerover', onInterest, true);
      doc.removeEventListener('focusin', onInterest, true);
      ahead?.destroy();
      for (const off of offs) off();
      destroy();
    },
  });
  return made;
}

/**
 * Watches the page from before a move. The function it returns waits until the new page has drawn,
 * or gives up after a while, so an ask never hangs on a page that does not change or never keeps still.
 */
function watchDrawing(doc: Document, win: Window): (wait: boolean) => Promise<void> {
  let last = 0;
  const eyes = new MutationObserver((list) => {
    // Open Idiom's own orb and cards change during a move too.
    if (list.some((m) => !(m.target instanceof Element ? m.target : m.target.parentElement)?.closest('[data-openidiom-ui]') && !ours(m))) last = Date.now();
  });
  eyes.observe(doc.documentElement, { subtree: true, childList: true, characterData: true });
  return async (wait) => {
    const t0 = Date.now();
    while (wait) {
      const now = Date.now();
      if (now - t0 >= (last ? DRAW_MS : UNCHANGED_MS)) break;
      if (last && now - last >= QUIET_MS && now - t0 >= QUIET_MS && !stillLoading(doc)) break;
      await new Promise((r) => win.setTimeout(r, 25));
    }
    eyes.disconnect();
  };
}

/** True when all a change did was add or remove Open Idiom's own elements. */
function ours(m: MutationRecord): boolean {
  const nodes = [...Array.from(m.addedNodes), ...Array.from(m.removedNodes)];
  return nodes.length > 0 && nodes.every((n) => n instanceof Element && n.hasAttribute('data-openidiom-ui'));
}

/** A short fingerprint, to tell whether a passage still says the same. Not a secret and not for security. */
function print(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ text.charCodeAt(i), 1597334677);
  }
  return `${text.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

function isKept(value: unknown): value is Kept {
  const lines = (value as Kept | undefined)?.lines;
  return Array.isArray(lines) && lines.length > 0 && lines.length <= MAX_KEPT_LINES && lines.every((l) =>
    !!l && (l.do === 'say' ? typeof l.text === 'string' : l.do === 'finding' ? typeof l.at === 'string' && typeof l.claim === 'string' : (l.do === 'highlight' || l.do === 'ink') && typeof l.at === 'string' && typeof l.quote === 'string'));
}

/** The kept lines with the ids of this page. Null when a passage they point at does not say the same here. */
function placed(kept: Kept, input: PlanInput): Record<string, unknown>[] | null {
  const snap = input.snapshot;
  const at = new Map(snap.passages.filter((p) => p.page === snap.page).map((p) => [print(p.text), p.id]));
  const out: Record<string, unknown>[] = [];
  for (const { at: where, ...line } of kept.lines) {
    if (line.do === 'say') {
      out.push(line);
      continue;
    }
    const chunk = at.get(where!);
    if (!chunk) return null;
    out.push({ ...line, chunk });
  }
  return out;
}

function safeQuery(doc: Document, sel: string): Element | null {
  try {
    return doc.querySelector(sel);
  } catch {
    return null;
  }
}

function safeCall(fn: () => Element | null | undefined): Element | null {
  try {
    return fn() ?? null;
  } catch {
    return null;
  }
}
