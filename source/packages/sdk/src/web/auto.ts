/**
 * Open Idiom on a page that has told it nothing. `OpenIdiom.auto()` reads the page on screen, treats the
 * page's own same-site links as the pages it may open, and finds the controls itself. Everything
 * found that can be pressed or switched waits for a say-so.
 *
 * It is the zero-setup way in for an app's own script tag, and what the bookmarklet runs.
 * An app that wants ids that never move, pages read ahead of time or its own approval cards still
 * declares them with `OpenIdiom.init`.
 */
import { clip, idKey } from '../text';
import type { PageInfo } from '../types';
import type { DomControl, DomPage } from './adapter';
import { discoverControls } from './discover';
import { collectLinks } from './dom';
import { init } from './index';
import { linkAction } from './links';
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
  url: string;
  at: number;
  hops: number;
}

const RESUME_KEY = 'openidiom:resume';
const NAV_WAIT_MS = 8000;
const MAX_RESUMES = 2;

/** The address of a page without its fragment, so two links to one page are one page. */
function urlKey(href: string, base?: string): string {
  try {
    const u = new URL(href, base);
    u.hash = '';
    return u.href;
  } catch {
    return href;
  }
}

export function auto(config: AutoConfig = {}): OpenIdiomHandle {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('OpenIdiom.auto runs in a web page. Elsewhere, use createOpenIdiom with your own adapter.');
  }
  const doc = document;
  const win = window;
  const act = config.act !== false;
  const resumeOn = config.resume !== false;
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
  const hereUrl = (): string => urlKey(win.location.href);
  const current = (): string => idFor(hereUrl());

  // The adapter asks for the pages several times per ask. The links are gathered once per moment.
  let cache: { url: string; at: number; list: DomPage[] } | null = null;
  function pages(): DomPage[] {
    const url = hereUrl();
    if (cache && cache.url === url && Date.now() - cache.at < 250) return cache.list;
    let path = win.location.pathname;
    try {
      path = decodeURI(path);
    } catch {
      // Keep the encoded path.
    }
    const here: DomPage = { id: idFor(url), name: clip(doc.title, 80) || path || 'This page', about: path, url };
    const links: PageInfo[] = collectLinks({ max: config.maxLinks ?? 40 });
    const list = [here, ...links.filter((l) => !!l.url && l.url !== url).map((l) => ({ ...l, id: idFor(l.url!) }))];
    cache = { url, at: Date.now(), list };
    return list;
  }

  /* ---- moving: press the page's own link, so an app with a router stays in one document ---- */

  let lastAsk = '';
  let hops = 0;
  let leavingFor: Resume | null = null;
  let handle: OpenIdiomHandle | null = null;

  function anchorFor(url: string): HTMLAnchorElement | null {
    for (const a of Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
      if (a.closest('[data-openidiom-ui]') || linkAction(a, doc.baseURI) || (a.target && a.target !== '_self')) continue;
      if (urlKey(a.href, doc.baseURI) === url && a.getClientRects().length > 0) return a;
    }
    return null;
  }

  async function go(pageId: string): Promise<void> {
    const url = urlOf.get(idKey(pageId));
    if (!url || url === hereUrl()) return;
    if (resumeOn && lastAsk && hops < MAX_RESUMES) leavingFor = { ask: lastAsk, url, at: Date.now(), hops: hops + 1 };
    if (config.leaving) handle?.bar.status(config.leaving);
    const a = anchorFor(url);
    if (a) a.click();
    else win.location.assign(url);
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
    if (hereUrl() === url) leavingFor = null;
  }

  function onPageHide(): void {
    if (!leavingFor || Date.now() - leavingFor.at > NAV_WAIT_MS * 2) return;
    try {
      win.sessionStorage.setItem(RESUME_KEY, JSON.stringify(leavingFor));
    } catch {
      // No storage in this frame. The person asks again on the new page.
    }
  }
  win.addEventListener('pagehide', onPageHide);

  function takeResume(): Resume | null {
    try {
      const raw = win.sessionStorage.getItem(RESUME_KEY);
      if (!raw) return null;
      win.sessionStorage.removeItem(RESUME_KEY);
      const r = JSON.parse(raw) as Partial<Resume> | null;
      if (!r || typeof r.ask !== 'string' || typeof r.at !== 'number' || !r.ask.trim()) return null;
      if (Date.now() - r.at > resumeWindow) return null;
      return { ask: clip(r.ask, 400), url: typeof r.url === 'string' ? r.url : '', at: r.at, hops: typeof r.hops === 'number' ? r.hops : 1 };
    } catch {
      return null;
    }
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

  const made = init({
    ...config,
    // The list below has them already, unless the app said not to act.
    unlisted: 'off',
    app: config.app ?? (clip(`${doc.title} (${win.location.hostname})`, 160) || undefined),
    provider: config.provider ?? null,
    pages,
    current,
    go,
    controls,
  });
  handle = made;

  const offs = [
    made.on('trail', (e) => {
      if (e.type === 'ask' && typeof e.data.text === 'string') lastAsk = e.data.text;
    }),
    made.on('done', () => {
      leavingFor = null;
    }),
  ];

  const kept = resumeOn ? takeResume() : null;
  let resumeTimer = 0;
  if (kept) {
    hops = kept.hops;
    resumeTimer = win.setTimeout(() => {
      made.bar.status('Carrying on with what you asked on the last page.');
      void made.ask(kept.ask, { via: 'typed' });
    }, 350);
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
      for (const off of offs) off();
      destroy();
    },
  });
  return made;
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
