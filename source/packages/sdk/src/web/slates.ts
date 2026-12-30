/**
 * Slates on the page. A slate is drawn over the app's own content area in the app's own look, so it reads
 * as one more page of the app. It is changed by asking, or with the few buttons on it, and a saved one
 * gets a link in the app's menu.
 *
 * The engine part (checking, changing, refreshing) is ../slates.ts and never touches the page.
 */
import type { Policy, SentNote, Slate, SlateAction, SlateKind, SlateNote, Snapshot, SnapshotRequest } from '../types';
import { pointsOf } from '../types';
import { filterSnapshot, neverReadPages } from '../policy';
import { SLATE_CAPS, SLATE_KIND_NAMES, answerNotes, changeSlate, checkSlate, makeSlate, notesToSend, outlineSlate, refreshSlate, reviveSlate, viewBlock, pagesOf } from '../slates';
import type { SlateBlockView, SlateRefresh, SlateViewRow } from '../slates';
import { clip, idKey, passageKey } from '../text';
import { isToolPage, rowsFrom } from '../handoff';
import { controlVerdict } from '../policy';
import { packView } from '../shared';
import type { SharedView } from '../shared';
import type { DomAdapter, ElementLookup } from './adapter';
import { givenName, howMany } from './given';
import type { Given, Shelf } from './given';
import { readLook } from './look';
import type { SlateLook } from './look';
import { createNotes } from './notes';
import { elementAt, sameTarget } from './pointing';
import type { PointTarget } from './pointing';
import { ShareError, createSharing, drawShareBox, roomFor } from './share';
import type { ShareConfig, SharedLink } from './share';
import { SHEET_CSS, aboutRow, createDrawer, kindsFor, lookVars, maker } from './sheet';
import type { Spot } from './sheet';
import type { ThemeStops } from './tokens';

/** Draws one block with the app's own component. Return null to have Open Idiom draw it. */
export type SlateComponent = (view: SlateBlockView, tools: { open(row: SlateViewRow): void }) => Element | null | undefined;

export interface SlateStore {
  load(): unknown[] | Promise<unknown[]>;
  save(slates: Slate[]): void | Promise<void>;
}

export interface SlatesConfig {
  /** The part of the app a slate takes the place of. Default: where Open Idiom reads the page. */
  mount?: ElementLookup;
  /** Selector of the menu that gets a link for each saved slate. The link copies one that is already there. */
  nav?: string;
  /** The app's own components, by kind. Any kind left out is drawn by Open Idiom in the app's look. */
  components?: Partial<Record<SlateKind, SlateComponent>>;
  /** Corrects what Open Idiom read off the page, such as `{ accent: '#0A66C2' }`. */
  look?: Partial<SlateLook>;
  /** Where saved slates are kept. Default: this browser's localStorage. */
  store?: SlateStore;
  /** Lets a person share a copy of a view by link, through an Open Idiom server that has sharing on. */
  share?: ShareConfig;
}

export interface SlateDesk {
  /** Saved slates, in the order they were saved. */
  readonly saved: Slate[];
  /** The slate on screen. */
  readonly open: Slate | null;
  show(id: string): Promise<boolean>;
  close(): void;
  save(title?: string): boolean;
  /** quiet: nothing is said in the bar, because what called this says it. */
  remove(id: string, quiet?: boolean): boolean;
  /** A saved one gets a new name. */
  rename(id: string, title: string): boolean;
  /** Saves a second one like it, next to it. */
  copy(id: string): boolean;
  /** One place up (-1) or down (1) in the menu. */
  move(id: string, by: number): boolean;
  /** Puts back one that was removed, where it was. */
  restore(id: string): boolean;
  undo(): boolean;
  refresh(): Promise<SlateRefresh | null>;
  /** Writes a note on the open view: beside a row, on a block, or on the whole view when nothing is named. Null when there is no such place. */
  addNote(text: string, at?: { block?: string; row?: string }): SlateNote | null;
  removeNote(id: string): boolean;
  /** Sends every note that has not been sent, as one ask. False when there is none, or no view is open. */
  sendNotes(): Promise<boolean>;
  /** The link to a copy of a saved view, when it has one that works. */
  linkOf(id: string): SharedLink | null;
  /** Opens the box where the person can share the open view. Nothing is shared until they press the button in it. False when sharing is not available. */
  share(): Promise<boolean>;
  /** Turns a view's link off. False when the server could not be reached. */
  stopSharing(id: string): Promise<boolean>;
  /** Called when a slate is opened, closed, changed, saved or removed. */
  on(fn: () => void): () => void;
}

export interface DeskParts {
  doc: Document;
  win: Window;
  key: string;
  config: SlatesConfig;
  root?: ElementLookup;
  /** The page, with the rows the app's own tools brought back. */
  shelf: Shelf;
  /** Id of the app's page, as it says itself. */
  current(): string;
  policy(): Policy;
  storage: { get(key: string): string | null; set(key: string, value: string): void };
  /** Resolves when the ask is over. */
  ask(text: string): Promise<unknown>;
  status(text: string): void;
  /** What the app is called. */
  app?: string;
  /** Writes a line in the trail. */
  trail(data: Record<string, unknown>): void;
  theme(): { stops: ThemeStops; pen: string; mark: string };
  /** Opens the ask box for a new view. */
  compose?(): void;
}

export interface Desk extends SlateDesk {
  /** The adapter the runner gets: it can show slates, and puts the page back before it touches it. */
  readonly adapter: DomAdapter;
  readonly hasNav: boolean;
  /** The last slate that was open and is not saved, so it can be gone back to. */
  readonly draft: Slate | null;
  pageChanged(): void;
  recheck(): Promise<void>;
  /** The theme changed. */
  redress(): void;
  /** Said out loud while a note is being written: it goes in the note. */
  dictate(text: string): boolean;
  /** The open view, for a pointer that works on it as on the page. */
  readonly sheet: Element | null;
  destroy(): void;
}


const CSS = `
:host{all:initial!important;position:fixed!important;z-index:1!important;top:var(--sl-top)!important;left:var(--sl-left)!important;width:var(--sl-width)!important;height:var(--sl-height)!important;display:block!important;visibility:visible!important}
:host([hidden]){display:none!important}
`;

const SVG = 'http://www.w3.org/2000/svg';
const UNDO = 'M8.5 6 4.5 10l4 4M5 10h9a5 5 0 0 1 0 10h-3';
const AGAIN = 'M19 12a7 7 0 1 1-2.1-5M19.5 3.5V8H15';
const BIN = 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7';
const CROSS = 'M6 6l12 12M18 6 6 18';
const SHEET = 'M4.5 4h15a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM3.5 9.5h17M10 9.5V20';
const PLUS = 'M12 5v14M5 12h14';
const BACK = 'Back to my view';
export const SLATE_CHIPS = { back: BACK, save: 'Save this view' };


const same = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === b.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** An ask for all of something, in the languages the voice speaks most. */
const WANTS_ALL = /(?<!\p{L})(?:all|every|everything|each|todos?|todas?|cada|alle[ns]?|jede[rsnm]?|tous|toutes?|chaque|tutt[io]|tutte|ogni)(?!\p{L})/iu;
const listed = (names: string[]): string => (names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names).join(', ').replace(/, ([^,]*)$/, ' and $1');
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

const KIND_WORDS: [RegExp, SlateKind][] = [
  [/^tables?$/, 'table'],
  [/^timelines?$/, 'timeline'],
  [/^cards?$/, 'cards'],
  [/^(?:key )?(?:figures|numbers)$/, 'numbers'],
  [/^(?:bars|bar charts?|charts?)$/, 'bars'],
  [/^lists?$/, 'list'],
];
const kindOf = (word: string): SlateKind | undefined => KIND_WORDS.find(([re]) => re.test(word))?.[1];

export function createDesk(parts: DeskParts): Desk {
  const { doc, win, config } = parts;
  const { shelf } = parts;
  const base = shelf.adapter;
  const storeKey = `${parts.key}:slates`;
  const store: SlateStore = config.store ?? {
    load: () => {
      try {
        return JSON.parse(parts.storage.get(storeKey) ?? '[]') as unknown[];
      } catch {
        // Nothing can be read from it, so there is nothing to lose.
        return [];
      }
    },
    save: (slates) => parts.storage.set(storeKey, JSON.stringify(slates)),
  };

  let saved: Slate[] = [];
  let open: Slate | null = null;
  let draft: Slate | null = null;
  /** The view the person had last. An ask such as "add the contacts" is still about it after an answer led to another page. */
  let lastId: string | null = null;
  let undo: Slate[] = [];
  /** Removed on this page, with the place each had, so a slip can be put right. */
  const gone = new Map<string, { slate: Slate; at: number }>();
  let news: SlateRefresh['fresh'] = [];
  let openedOn = '';
  let names = new Map<string, string>();
  let host: HTMLElement | null = null;
  let sheet: HTMLElement | null = null;
  let mount: HTMLElement | null = null;
  let mountStyle = '';
  let scrolled = 0;
  let timer = 0;
  let drawn = new Map<string, string>();
  let links: HTMLElement[] = [];
  let currentLinks: [Element, string][] = [];
  let dead = false;
  /** The notes that are with the model now, in the order they were numbered. */
  let sent: { slate: string; ids: string[]; notes: SentNote[] } | null = null;
  const listeners = new Set<() => void>();
  /** The share box, while it is open. */
  let box: { busy: boolean; trouble: string } | null = null;
  /** What the sheet is drawn with, for a copy that is drawn somewhere else. */
  let worn: Record<string, string> = {};
  let poll = 0;

  /** The view a hand-over drew last. A second tool in the same answer adds to it. */
  let fed = { id: '', at: 0 };

  const isSaved = (id: string): boolean => saved.some((s) => s.id === id);
  const now = (): string => new Date().toISOString();
  const tell = (): void => {
    drawNav();
    for (const fn of [...listeners]) fn();
  };
  let loading: Promise<void> | null = null;
  /** The views kept earlier, put in front of the ones made since. One that failed is tried again the next time. */
  const loadSaved = (): Promise<void> =>
    (loading ??= Promise.resolve()
      .then(() => store.load())
      .then(
        (list) => {
          const have = new Set(saved.map((s) => s.id));
          saved = [...(Array.isArray(list) ? list : []).map(reviveSlate).filter((s): s is Slate => !!s && !have.has(s.id)), ...saved];
          if (!dead) tell();
        },
        (err: unknown) => {
          loading = null;
          throw err;
        },
      ));
  const persist = (): void => {
    // A list without the older views would replace them in the store, so nothing is saved before they are here.
    void loadSaved()
      .then(() => store.save(saved))
      .catch(() => parts.status('That view could not be saved. It stays open until you leave the page.'));
  };
  /** The view an ask can change: the open one, or the one the person had last. */
  const current = (): Slate | null => open ?? saved.find((s) => s.id === lastId) ?? (draft?.id === lastId ? draft : null);
  const put = (next: Slate): void => {
    const slate = wholeTotals(next);
    open = slate;
    lastId = slate.id;
    if (isSaved(slate.id)) {
      saved = saved.map((s) => (s.id === slate.id ? slate : s));
      persist();
    } else draft = slate;
  };
  const newId = (): string => {
    const id = `s${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
    return isSaved(id) ? `${id}x` : id;
  };

  /* ---- reading the page underneath ---- */

  /** The page is hidden while a slate is over it, and hidden text is not read. It is shown again only for the read, never on screen. */
  async function snapshot(request?: SnapshotRequest): Promise<Snapshot> {
    const el = open ? mount : null;
    if (el) el.style.visibility = mountStyle;
    let reading: Promise<Snapshot>;
    try {
      reading = base.snapshot(request);
    } finally {
      if (el) el.style.visibility = 'hidden';
    }
    const snap = await reading;
    names = new Map(snap.pages.map((p) => [p.id, p.name]));
    const about = current();
    snap.slates = about ? { open: outlineSlate(about, !open), ...(open && sent?.slate === open.id ? { notes: sent.notes } : {}) } : {};
    if (open) {
      delete snap.inView;
      delete snap.selection;
    }
    // While a view is open the page is under it, and "this" is something on the view.
    const points = pointsOf(snap).filter((p) => !!p.block === !!open);
    delete snap.point;
    delete snap.also;
    if (points.length) snap.point = points.pop();
    if (points.length) snap.also = points;
    return snap;
  }
  /** Names of the pages the policy keeps from the model, as they were at the last read. */
  let unread: string[] = [];
  const readable = async (): Promise<Snapshot> => {
    const all = await snapshot();
    // Rows that were handed over on an earlier visit are not here now, which is not the same as not allowed.
    const used = [...saved, ...(open ? [open] : []), ...(draft ? [draft] : [])].flatMap((s) => s.blocks.flatMap((b) => b.rows.flatMap((r) => [r.page, ...(r.more ?? []).map((m) => m.page)])));
    for (const id of new Set(used)) if (isToolPage(id) && !all.pages.some((p) => idKey(p.id) === id)) all.pages.push({ id, name: names.get(id) ?? givenName(id), loaded: false });
    unread = neverReadPages(parts.policy(), all).map((p) => p.name || p.id);
    return filterSnapshot(parts.policy(), all).snapshot;
  };

  /* ---- rows from the app's own tools ---- */

  /** A sum over some of the rows would read as the sum of them all. */
  function wholeTotals(slate: Slate): Slate {
    const partOf = (page: string): boolean => {
      const g = shelf.list.find((x) => x.id === page);
      return !!g && g.total > g.rows.length;
    };
    const cut = (b: Slate['blocks'][number]): boolean => !!b.total && b.rows.some((r) => partOf(r.page));
    if (!slate.blocks.some(cut)) return slate;
    return { ...slate, blocks: slate.blocks.map((b) => {
      if (!cut(b)) return b;
      const { total: _, ...rest } = b;
      return rest;
    }) };
  }

  const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  /** Rows that were handed over are as old as the call that got them, whenever the view was drawn. */
  function checkedAt(slate: Slate, time: string): string {
    const pages = [...new Set(slate.blocks.flatMap((b) => b.rows.map((r) => r.page)))];
    const from = shelf.list.filter((g) => pages.includes(g.id));
    const told = from.map((g) => `${from.length > 1 ? `${g.title}: ` : ''}${g.total > g.rows.length || g.rows.length > SLATE_CAPS.rows ? `${howMany(g, SLATE_CAPS.rows).replace(/^t/, 'T')}. ` : ''}Fetched at ${clock(g.at)}.`).join(' ');
    return pages.every(isToolPage) ? told : `Checked at ${time}.${told ? ` ${told}` : ''}`;
  }

  /** Asks the sources of a view for their rows again. What to tell the person, when one of them cannot be asked. */
  async function giveAgain(slate: Slate): Promise<string> {
    const pages = new Set(slate.blocks.flatMap((b) => b.rows.map((r) => r.page)));
    let old: Given | null = null;
    for (const g of shelf.list.filter((x) => pages.has(x.id))) {
      try {
        const data = g.again ? await g.again() : undefined;
        const rows = data === undefined ? null : rowsFrom(data);
        if (rows?.rows.length) shelf.take({ ...g, data, total: undefined }, rows);
        else old = g;
      } catch {
        old = g;
      }
    }
    if (old) return `${old.name} is as it was at ${clock(old.at)}. Ask again for newer rows.`;
    return [...pages].some((p) => isToolPage(p) && !shelf.list.some((g) => g.id === p)) ? 'Some of this was fetched on an earlier visit. Ask again for newer rows.' : '';
  }

  /** The rows as a table, straight from the tool's own columns. No model is asked, so it is there at once. Only when somebody asks for one. */
  async function drawGiven(g: Given, near = 0, from?: Snapshot): Promise<boolean> {
    const snap = from ?? (await readable());
    const first = Math.floor(near / SLATE_CAPS.rows) * SLATE_CAPS.rows;
    const columns = g.columns.slice(0, SLATE_CAPS.columns);
    const rows = snap.passages.filter((p) => p.page === g.id).map((p) => ({ p, at: shelf.row(p.id)?.i ?? 0 })).filter((r) => r.at >= first && r.at < first + SLATE_CAPS.rows).map(({ p, at }) => ({
      chunk: p.id,
      cells: shelf.cells(g, at, p.text).slice(0, columns.length),
    }));
    const block = { kind: 'table', title: first ? `${g.title}, from row ${first + 1}` : g.title, columns, rows };
    const action = checkSlate({ do: 'slate', title: g.title, blocks: [block] }, snap)?.action;
    if (!action?.blocks || dead) return false;
    const joins = !!open && open.id === fed.id && Date.now() - fed.at < 30_000 && open.blocks.length < SLATE_CAPS.blocks;
    const at = now();
    undo = [];
    news = [];
    if (joins && open) {
      const had = open.blocks.find((b) => b.rows.some((r) => r.page === g.id));
      const base = had ? changeSlate(open, { do: 'slate', change: [{ block: had.id, title: block.title, columns: action.blocks[0]!.columns, rows: action.blocks[0]!.rows }] }, snap, at) : changeSlate(open, { do: 'slate', change: [{ add: action.blocks[0]! }] }, snap, at);
      put(base);
    } else {
      const slate = makeSlate(action, snap, { id: newId(), ask: '', at });
      draft = slate;
      put(slate);
    }
    // Rows past the ones drawn are known, and are not news.
    put({ ...open!, seen: open!.seen.filter((s) => !isToolPage(s.page)) });
    names.set(g.id, g.name);
    fed = { id: open!.id, at: Date.now() };
    mountSheet();
    draw();
    tell();
    return true;
  }

  /** The rows an answer points at, on the view. */
  let hit = new Set<string>();
  const rowNode = (chunk: string): HTMLElement | null => sheet?.querySelector<HTMLElement>(`[data-chunk="${chunk}"]`) ?? null;
  function mark(): void {
    for (const node of sheet?.querySelectorAll('[data-chunk]') ?? []) node.classList.toggle('hit', hit.has(node.getAttribute('data-chunk')!));
  }
  async function pointIn(g: Given, i: number, chunk: string): Promise<{ x: number; y: number; w: number; h: number } | undefined> {
    const id = passageKey(chunk);
    if (!rowNode(id)) await drawGiven(g, i);
    const node = rowNode(id);
    if (!node) return undefined;
    hit.add(id);
    mark();
    node.scrollIntoView({ block: 'center' });
    const r = node.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  /* ---- the sheet over the page ---- */

  function lookup(at: ElementLookup | undefined): HTMLElement | null {
    try {
      const el = typeof at === 'function' ? at() : typeof at === 'string' ? doc.querySelector(at) : at;
      return el instanceof HTMLElement && el.isConnected ? el : null;
    } catch {
      return null;
    }
  }
  const findMount = (): HTMLElement =>
    lookup(config.mount) ?? lookup(parts.root) ?? doc.querySelector<HTMLElement>('[data-openidiom-read]') ?? doc.querySelector<HTMLElement>('main,[role=main]') ?? doc.body;

  function place(): void {
    if (!host || !mount) return;
    const box = mount.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const width = Math.min(win.innerWidth, box.right) - left;
    // A content area too narrow to hold a page gives the slate the whole window.
    const fits = width >= 300 && mount !== doc.body;
    const top = fits ? Math.min(Math.max(0, box.top), win.innerHeight * 0.4) : 0;
    let side = left;
    let wide = width;
    if (fits) {
      // A centred column leaves gutters on each side. They belong to the page too.
      const outer = mount.parentElement?.getBoundingClientRect();
      if (outer && outer.width > width && outer.left <= left) {
        side = Math.max(0, outer.left);
        wide = Math.min(win.innerWidth, outer.right) - side;
        const taken = Array.from(mount.parentElement!.children).some((el) => {
          if (el === mount || el.contains(host)) return false;
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0 && b.bottom > top + 1 && b.top < win.innerHeight && (b.right <= left + 1 || b.left >= left + width - 1);
        });
        if (taken) [side, wide] = [left, width];
      }
    }
    const at = { top, left: fits ? side : 0, width: fits ? wide : win.innerWidth, height: win.innerHeight - top };
    for (const [k, v] of Object.entries(at)) host.style.setProperty(`--sl-${k}`, `${v}px`);
  }

  function dress(): void {
    if (!sheet || !mount) return;
    const look = readLook(mount, config.look);
    const css = win.getComputedStyle(mount);
    const pad = (v: string, min: number): string => `${Math.max(min, parseFloat(v) || 0)}px`;
    const vars: Record<string, string> = {
      ...lookVars(look), mark: parts.theme().mark, pen: parts.theme().pen,
      'pad-t': pad(css.paddingTop, 20), 'pad-r': pad(css.paddingRight, 16), 'pad-l': pad(css.paddingLeft, 16),
      max: css.maxWidth && css.maxWidth !== 'none' ? css.maxWidth : '1240px',
    };
    worn = vars;
    for (const [k, v] of Object.entries(vars)) sheet.style.setProperty(`--${k}`, v);
  }

  function mountSheet(): void {
    if (host) return;
    mount = findMount();
    openedOn = parts.current();
    host = doc.createElement('div');
    host.setAttribute('data-openidiom-ui', '');
    host.setAttribute('data-openidiom-slate', '');
    const root = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = CSS + SHEET_CSS;
    sheet = doc.createElement('div');
    sheet.className = 's';
    sheet.setAttribute('role', 'region');
    root.append(style, sheet);
    dress();
    scrolled = win.scrollY;
    if (scrolled) win.scrollTo(0, 0);
    doc.body.append(host);
    if (!mount.contains(host)) {
      mountStyle = mount.style.visibility;
      mount.style.visibility = 'hidden';
    }
    place();
    drawn = new Map();
    win.addEventListener('resize', place);
    win.addEventListener('scroll', place, { passive: true });
    doc.addEventListener('click', clickAway, true);
    host.addEventListener('keydown', onKey);
    timer = win.setInterval(pageChanged, 300);
  }

  function takeDown(): void {
    if (!host) return;
    win.clearInterval(timer);
    win.removeEventListener('resize', place);
    win.removeEventListener('scroll', place);
    doc.removeEventListener('click', clickAway, true);
    host.remove();
    if (mount && !mount.contains(host) && mount.style.visibility === 'hidden') {
      mount.style.visibility = mountStyle;
      if (!mount.getAttribute('style')) mount.removeAttribute('style');
    }
    host = sheet = mount = null;
    if (scrolled && parts.current() === openedOn) win.scrollTo(0, scrolled);
    scrolled = 0;
  }

  /** The app went somewhere by itself: its new page must not stay under the slate. */
  function pageChanged(): void {
    if (!open || !host) return;
    if (parts.current() !== openedOn) return close();
    if (mount && !mount.isConnected) {
      mount = findMount();
      mountStyle = mount.style.visibility;
      if (!mount.contains(host)) mount.style.visibility = 'hidden';
      place();
    }
  }

  /** A link in the app's menu to the page underneath changes nothing for the app, but the person expects to see that page. */
  function clickAway(e: Event): void {
    const path = e.composedPath();
    if (path.some((n) => n instanceof Element && (n.hasAttribute('data-openidiom-ui') || links.includes(n as HTMLElement)))) return;
    if (path.some((n) => n instanceof Element && n.matches('a[href],[role=link],[role=tab],nav button'))) win.setTimeout(() => close(), 0);
  }

  function onKey(e: KeyboardEvent): void {
    if (notes.active) return;
    if (e.key === 'Escape' && !e.defaultPrevented) close();
  }

  /* ---- drawing ---- */

  const pageName = (id: string): string => names.get(id) ?? (isToolPage(id) ? givenName(id) : null) ?? (id ? id[0]!.toUpperCase() + id.slice(1) : 'the page');

  const { el, button, icon } = maker(doc);
  function openSource(row: { chunk: string; page: string }): void {
    if (isToolPage(row.page)) {
      const at = shelf.list.find((g) => g.id === row.page)?.url;
      if (at) win.open(at, '_blank', 'noopener,noreferrer');
      return;
    }
    close();
    void base.reveal(row.chunk, row.page);
  }
  /** The app's own component goes in the page's own tree, through a slot, so the app's style sheet reaches it. */
  function ownComponent(view: SlateBlockView): HTMLElement | null {
    const make = config.components?.[view.kind];
    if (!make || !host) return null;
    try {
      const node = make(view, { open: openSource });
      if (!node) return null;
      const slot = el('slot');
      slot.name = view.id;
      node.setAttribute('slot', view.id);
      host.append(node);
      // Its rows can take a note too: the ones it marks, or the lines of its table when there is one for each row.
      const marked = node.querySelectorAll('[data-openidiom-row]');
      const rows = marked.length ? marked : node.querySelectorAll('tbody tr');
      if (rows.length === view.rows.length) view.rows.forEach((row, n) => drawer.spots.set(rows[n]!, { block: view.id, row: row.key, about: aboutRow(row) }));
      return slot;
    } catch {
      return null;
    }
  }

  const drawer = createDrawer({
    doc,
    pageName,
    onSource: openSource,
    canOpen: (page) => !isToolPage(page) || !!shelf.list.find((g) => g.id === page)?.url,
    onKind: (block, kind) => edit({ do: 'slate', change: [{ block, kind }] }, block),
    own: ownComponent,
  });
  const { drawBlock } = drawer;

  /* ---- pointing at a part of the view ---- */

  const upFrom = (at: Element): Element | null => at.assignedSlot ?? at.parentElement;

  /** The cell, row, column or block an element on the sheet belongs to. The app's own table counts the same as ours. */
  function targetOn(from: Element | null): PointTarget | null {
    if (!open || !sheet) return null;
    let cell: Element | null = null;
    for (let at = from; at && at !== sheet; at = upFrom(at)) {
      if (at.hasAttribute('data-openidiom-ui') || at.hasAttribute('data-openidiom-note')) return null;
      if (at.matches('th,td')) cell = at;
      const spot = at.tagName === 'H2' ? undefined : drawer.spots.get(at);
      const id = spot ? spot.block : at.matches('section.bk') ? (drawer.spots.get(at.querySelector('h2') ?? at)?.block ?? '') : null;
      if (id === null) continue;
      const block = open.blocks.find((b) => b.id === id);
      if (!block) return null;
      const view = viewBlock(block);
      const column = cell ? view.columns[(cell as HTMLTableCellElement).cellIndex]?.name : undefined;
      const row = spot?.row ? view.rows.find((r) => r.key === spot.row) : undefined;
      if (row && cell && column) return { text: clip(row.cells[(cell as HTMLTableCellElement).cellIndex]?.text, 200) || column, el: cell, view: { block: id, column, passage: row.chunk } };
      if (row) return { text: spot!.about, el: at, view: { block: id, passage: row.chunk } };
      if (cell && column) return { text: column, el: cell, box: () => columnBox(cell!), view: { block: id, column } };
      return { text: view.title, el: at, view: { block: id } };
    }
    return null;
  }

  /** What the person points at now, so "drop this column" needs no model. */
  let shown: PointTarget[] = [];
  /** They only rested there while they talked, so one "this" is the last of them. */
  let restedOnly = false;

  /** An ask that only shapes the part of the view the person points at, done at once. Null when it is about something else. */
  function shape(q: string): string | null {
    const meant = restedOnly && !/\b(?:these|those|them|both)\b/.test(q) ? shown.slice(-1) : shown;
    const at = meant.flatMap((t) => t.view ?? []);
    if (!open || !at.length || at.length < meant.length) return null;
    const views = open.blocks.map(viewBlock);
    const view = views.find((v) => v.id === at[0]!.block);
    if (!view) return null;
    const { column } = at[0]!;
    const ONE = '(?:this|that|it|these|those|them)';
    const AWAY = '(?:drop|hide|remove|delete|lose|take away|get rid of)';
    const is = (re: string): RegExpExecArray | null => new RegExp(`^(?:${re})$`).exec(q);
    const away = (what: string): boolean => !!is(`${AWAY} ${ONE}${what}|take ${ONE}${what} (?:out|off|away)`);
    const columns = at.every((a) => a.column && !a.passage);
    if (at.every((a) => a.column) && away(columns ? '(?: columns?)?' : ' columns?')) {
      const blocks = [...new Set(at.map((a) => a.block))];
      if (blocks.some((b) => views.find((v) => v.id === b)!.columns.length <= new Set(at.filter((a) => a.block === b).map((a) => a.column)).size)) return 'That is all there is in it, so I left it.';
      edit({ do: 'slate', change: blocks.map((b) => ({ block: b, hide: [...new Set(at.filter((a) => a.block === b).map((a) => a.column!))] })) });
      const names = [...new Set(at.map((a) => a.column!))];
      return `${listed(names)} ${names.length === 1 ? 'is' : 'are'} hidden.`;
    }
    if (at.every((a) => a.passage && a.block === view.id) && away(at.some((a) => a.column) ? ' (?:rows?|ones?|lines?|cards?)' : '(?: (?:rows?|ones?|lines?|cards?))?')) {
      const rest = view.rows.filter((r) => !at.some((a) => a.passage === r.chunk)).map((r) => r.chunk);
      if (!rest.length) return 'Nothing would be left, so I kept it.';
      edit({ do: 'slate', change: [{ block: view.id, only: rest }] });
      return at.length === 1 ? 'Took it out.' : 'Took them out.';
    }
    if (at.length > 1) return null;
    if (column && is(`sort(?: it)?(?: by| on)? ${ONE}(?: column)?`)) {
      const desc = view.columns.find((c) => c.name === column)?.type === 'amount';
      edit({ do: 'slate', change: [{ block: view.id, sort: column, desc }] });
      return `Sorted by ${column.toLowerCase()}${desc ? ', largest first' : ''}.`;
    }
    if (column && is(`group(?: it)? by ${ONE}(?: column)?`)) {
      edit({ do: 'slate', change: [{ block: view.id, group: column }] });
      return `Grouped by ${column.toLowerCase()}.`;
    }
    const make = is(`(?:make|turn|show|draw) ${ONE}(?: (?:view|block|section|part|table|list))?(?: (?:to|into|as|be|look like))?(?: an?| some)? ((?:key )?(?:tables?|timelines?|cards?|figures|numbers|bars|bar charts?|charts?|lists?))`);
    const kind = make ? kindOf(make[1]!) : undefined;
    if (kind && kind !== view.kind) {
      if (!kindsFor(view).includes(kind)) return `${view.title} has no ${kind === 'timeline' ? 'dates' : 'amounts'} to draw that with.`;
      edit({ do: 'slate', change: [{ block: view.id, kind }] });
      return `Here it is as ${kind === 'cards' || kind === 'numbers' || kind === 'bars' ? '' : 'a '}${SLATE_KIND_NAMES[kind].toLowerCase()}.`;
    }
    const move = is(`(?:move|put|show) ${ONE}(?: (?:block|section|part|table))? (?:to the |at the |on )?(top|first|up|down|last|bottom)`);
    if (move && views.length > 1) {
      const to = ({ top: 'first', bottom: 'last' } as Record<string, string>)[move[1]!] ?? move[1]!;
      edit({ do: 'slate', change: [{ block: view.id, move: to as 'first' }] });
      return 'Moved.';
    }
    if (!column && !at[0]!.passage && views.length > 1 && away('(?: (?:block|section|part|table|chart|timeline|list))?')) {
      edit({ do: 'slate', change: [{ block: view.id, remove: true }] });
      return 'Took it out.';
    }
    return null;
  }

  /** A heading stands for its whole column, so the ring goes round all of it. */
  function columnBox(th: Element): DOMRect | null {
    const top = th.getBoundingClientRect();
    const table = th.closest('table')?.getBoundingClientRect();
    return top.width ? new DOMRect(top.left, top.top, top.width, Math.max(top.height, (table?.bottom ?? top.bottom) - top.top)) : null;
  }

  /** Blocks, their columns and their rows, from top to bottom, for pointing with the keyboard. */
  function stepOn(from: PointTarget | null, by: 1 | -1): PointTarget | null {
    if (!sheet) return null;
    const all: Element[] = [];
    for (const section of sheet.querySelectorAll('section.bk')) {
      const slot = section.querySelector('slot');
      const body = [section, ...(slot?.assignedElements() ?? [])];
      all.push(section, ...body.flatMap((b) => [...b.querySelectorAll('thead th')]), ...body.flatMap((b) => [...b.querySelectorAll('*')]).filter((e) => drawer.spots.get(e)?.row));
    }
    const targets = all.map(targetOn).filter((t): t is PointTarget => !!t);
    const at = targets.findIndex((t) => sameTarget(t, from));
    const next = targets[at < 0 ? (by > 0 ? 0 : targets.length - 1) : at + by] ?? null;
    next?.el?.scrollIntoView({ block: 'nearest' });
    return next;
  }

  /* ---- notes ---- */

  const notes = createNotes({
    doc,
    win,
    sheet: () => sheet,
    spots: drawer.spots,
    theme: parts.theme,
    list: () => open?.notes ?? [],
    add: (spot, text) => void addNote(spot, text),
    edit: (id, text) => keepNotes((list) => list.map((n) => (n.id === id ? { ...n, text } : n))),
    remove: (ids) => keepNotes((list) => list.filter((n) => !ids.includes(n.id))),
    send: () => void sendNotes(),
    onSource: (n) => openSource({ chunk: n.reply!.chunk!, page: n.reply!.page ?? '' }),
    status: parts.status,
    // What a friend asked was answered here, and their copy does not show it yet.
    after: () => (open && canShare() && sharing!.behind(open) && open.notes?.some((n) => n.by && n.reply) ? { label: 'Show them the answers', run: () => void renew() } : null),
  });

  /** A note is not a change to the view, so it is not something to undo. */
  function keepNotes(fn: (list: SlateNote[]) => SlateNote[]): void {
    if (!open) return;
    const { notes: was = [], ...rest } = open;
    const list = fn(was);
    put(list.length ? { ...rest, notes: list } : rest);
    notes.draw();
    tell();
  }

  function addNote(spot: Spot, text: string): SlateNote | null {
    const words = clip(text, SLATE_CAPS.note);
    if (!open || !words) return null;
    if ((open.notes?.length ?? 0) >= SLATE_CAPS.notes) {
      parts.status(`That is ${SLATE_CAPS.notes} notes, the most one view can hold. Send or remove some first.`);
      return null;
    }
    const note: SlateNote = { id: newId().replace(/^s/, 'n'), block: spot.block, ...(spot.row ? { row: spot.row } : {}), about: clip(spot.about, 200), text: words, at: now(), state: 'draft' };
    keepNotes((list) => [...list, note]);
    return note;
  }

  async function sendNotes(): Promise<boolean> {
    if (!open || sent) return false;
    const slate = open.id;
    const { ids, notes: list } = notesToSend(open);
    if (!ids.length) return false;
    const mark = (state: 'draft' | 'sent') => (all: SlateNote[]): SlateNote[] => all.map((n) => (ids.includes(n.id) && !n.reply ? { ...n, state } : n));
    sent = { slate, ids, notes: list };
    keepNotes(mark('sent'));
    notes.setSending(true);
    try {
      const from = [...new Set(list.map((n) => n.from))];
      const which = from.every((f) => !f) ? ['my note', `my ${ids.length} notes`] : from.length === 1 ? [`this note from ${from[0]}`, `these ${ids.length} notes from ${from[0]}`] : ['this note', `these ${ids.length} notes`];
      await parts.ask(`Go through ${which[ids.length === 1 ? 0 : 1]} on this view.`);
    } finally {
      sent = null;
      const here = open?.id === slate;
      const left = here ? (open!.notes ?? []).filter((n) => ids.includes(n.id) && !n.reply).length : 0;
      // One without an answer goes back to being ready to send, wherever the view is now.
      if (here) keepNotes(mark('draft'));
      else {
        const back = (s: Slate): Slate => (s.id === slate && s.notes ? { ...s, notes: mark('draft')(s.notes) } : s);
        saved = saved.map(back);
        if (draft) draft = back(draft);
      }
      if (!dead) notes.setSending(false);
      if (left && !dead) parts.status(`${left === ids.length ? (left === 1 ? 'That note' : 'Those notes') : plural(left, 'note')} got no answer. ${left === 1 ? 'It is' : 'They are'} still here to send again.`);
    }
    return true;
  }

  function draw(focus?: string): void {
    if (!open || !host || !sheet) return;
    const slate = open;
    const kept = isSaved(slate.id);
    const top = sheet.scrollTop;
    for (const node of [...host.children]) node.remove();
    const title = el('h1', '', slate.title);
    title.tabIndex = -1;
    drawer.spots.set(title, { block: '', about: slate.title });
    sheet.setAttribute('aria-label', `Custom view: ${slate.title}`);
    const from = [...new Set(slate.blocks.flatMap((b) => viewBlock(b).rows.flatMap(pagesOf)))].map(pageName);
    const time = new Date(slate.checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    // "Every payment" sounds complete. When the policy kept a page out, the person hears which one.
    const without = unread.length && WANTS_ALL.test(slate.ask) ? ` ${listed(unread)} ${unread.length === 1 ? 'is private in this app, so it is' : 'are private in this app, so they are'} not included.` : '';
    const meta = el('p', 'meta', `${kept ? 'Your view' : 'Draft view'} from ${from.join(', ')}. ${checkedAt(slate, time)}${without}`);
    const small = (label: string, face: string, run: () => void): HTMLButtonElement => {
      const b = button('', 'b i', run);
      b.title = label;
      b.setAttribute('aria-label', label);
      b.append(icon(face));
      return b;
    };
    const acts = el(
      'div',
      'acts',
      undo.length ? small('Undo', UNDO, () => void takeBack()) : null,
      small('Refresh', AGAIN, () => void refresh()),
      kept ? small('Remove from my views', BIN, () => remove(slate.id)) : null,
      button('Add a note', 'b', () => notes.start()),
      canShare() ? button(sharing!.of(slate.id) ? 'Shared' : 'Share', 'b', () => (box ? closeBox() : void openBox())) : null,
      kept ? null : button('Save', 'b main', () => save()),
      small('Close', CROSS, () => close()),
    );
    acts.setAttribute('data-openidiom-ui', '');
    acts.setAttribute('role', 'group');
    acts.setAttribute('aria-label', 'This view');
    const inner = el('div', 'in', el('header', '', el('div', '', title, meta), acts));
    if (box && canShare()) {
      inner.append(drawShareBox({
        doc,
        view: pack(slate),
        link: sharing!.of(slate.id),
        behind: sharing!.behind(slate),
        days: sharing!.days!,
        ...box,
        make: (days) => void shareNow(days),
        copy: (url) => void copyLink(url),
        update: () => void renew(),
        stop: () => void stopLink(slate.id),
        close: closeBox,
      }));
    }
    if (news.length) {
      const words = news.map((f) => `${plural(f.count, 'new item')} in ${f.heading} on ${pageName(f.page)}`).join('; ');
      const add = button('Add to this view', 'b', () => parts.ask(`Add what is new in ${news.map((f) => f.heading).join(' and ')} to this view`));
      inner.append(el('div', 'note', el('span', '', `${words}.`), add));
    }
    const grid = el('div', 'grid');
    const next = new Map<string, string>();
    slate.blocks.forEach((b, i) => {
      const view = viewBlock(b);
      const print = JSON.stringify(view);
      next.set(b.id, print);
      grid.append(drawBlock(view, i, drawn.get(b.id) !== print));
    });
    drawn = next;
    inner.append(grid);
    sheet.replaceChildren(inner);
    mark();
    notes.draw();
    sheet.scrollTop = top;
    if (focus === 'title') title.focus({ preventScroll: true });
    else if (focus) sheet.querySelector<HTMLElement>(`[aria-labelledby="t-${focus}"] select`)?.focus({ preventScroll: true });
  }

  /* ---- sharing ---- */

  const pack = (slate: Slate): SharedView => packView(slate, { app: parts.app?.split(/[,(:]| - /)[0]!.trim(), pageName, look: worn });
  const sharing = config.share ? createSharing({ win, key: parts.key, config: config.share, storage: parts.storage, pack }) : null;
  /** A team can rule it out like any control: `never: [share_view]` in the policy. */
  const mayShare = (): boolean => {
    const policy = parts.policy();
    return policy.enabled && controlVerdict(policy, { id: 'share_view', page: '', kind: 'button', label: 'Share', risk: 'clickOnly' }).verdict !== 'block';
  };
  const canShare = (): boolean => !!sharing?.days && mayShare();

  async function openBox(): Promise<boolean> {
    if (!open || !sharing || !(await sharing.ready()) || !canShare() || !open) return false;
    notes.stop();
    box = { busy: false, trouble: '' };
    draw();
    sheet?.querySelector('.share')?.scrollIntoView({ block: 'nearest' });
    sheet?.querySelector<HTMLElement>('.share .main')?.focus({ preventScroll: true });
    return true;
  }
  function closeBox(): void {
    box = null;
    draw();
  }
  /** Runs one thing in the box, and shows what went wrong in the box when it does. */
  async function inBox(run: () => Promise<void>): Promise<void> {
    if (box?.busy) return;
    if (box) box = { busy: true, trouble: '' };
    draw();
    let trouble = '';
    try {
      await run();
    } catch (err) {
      trouble = err instanceof ShareError ? err.message : 'That did not work. Try again.';
      parts.status(trouble);
    }
    if (box) box = { busy: false, trouble };
    if (!dead) draw();
  }
  const shareNow = (days: number): Promise<void> => inBox(async () => {
    if (!open || !canShare()) return;
    // The link belongs to a view that is still here tomorrow.
    if (!isSaved(open.id)) save(undefined, true);
    const slate = open;
    const link = await sharing!.make(slate, days);
    const view = pack(slate);
    parts.trail({ did: 'made', title: slate.title, days, blocks: view.blocks.length, rows: view.blocks.reduce((n, b) => n + b.rows.length, 0), pages: Object.keys(view.pages) });
    tell();
    if (!(await copyLink(link.url))) parts.status('The link is ready.');
  });
  const renew = (): Promise<void> => inBox(async () => {
    if (!open || !canShare()) return;
    const slate = open;
    await sharing!.update(slate);
    parts.trail({ did: 'updated', title: slate.title });
    parts.status('They see this now, on the same link.');
  });
  async function stopLink(id: string): Promise<boolean> {
    if (!sharing?.of(id)) return true;
    const title = (saved.find((s) => s.id === id) ?? gone.get(id)?.slate)?.title ?? '';
    let ok = false;
    await inBox(async () => {
      ok = await sharing.stop(id);
      if (!ok) throw new ShareError('The server could not be reached, so the link still works. Try again.');
      parts.trail({ did: 'stopped', title });
      parts.status('The link is off. Nobody can open the copy now.');
      tell();
    });
    return ok;
  }
  async function copyLink(url: string): Promise<boolean> {
    try {
      await win.navigator.clipboard.writeText(url);
      parts.status('Link copied.');
      return true;
    } catch {
      // Not allowed here: the link is in the box, selected, for the person to copy.
      const field = sheet?.querySelector<HTMLInputElement>('.share input');
      field?.focus();
      field?.select();
      return false;
    }
  }

  /** Fetches what people wrote on the views that are shared. The open one is asked about each time, the others now and then. */
  let turn = 0;
  let fetching = false;
  async function takeIn(all = false): Promise<void> {
    if (!sharing || dead || fetching || !mayShare()) return;
    const live = sharing.live();
    const due = saved.filter((s) => live.includes(s.id) && (all || s.id === open?.id));
    if (!due.length) return;
    fetching = true;
    for (const { id } of due) {
      const slate = (): Slate | undefined => (open?.id === id ? open : saved.find((s) => s.id === id));
      const here = slate();
      const got = here ? await sharing.fetch(here, roomFor(here)).catch(() => []) : [];
      const now = slate();
      if (!got.length || !now || dead) continue;
      const next = { ...now, notes: [...(now.notes ?? []), ...got] };
      const who = [...new Set(got.map((n) => n.by!))];
      parts.trail({ did: 'notes', title: next.title, count: got.length });
      if (open?.id === id) {
        put(next);
        notes.draw();
      } else {
        saved = saved.map((s) => (s.id === id ? next : s));
        persist();
      }
      tell();
      parts.status(`${who.length > 2 ? `${who.length} people` : who.join(' and ')} left ${plural(got.length, 'note')} on ${next.title}.`);
    }
    fetching = false;
  }
  if (sharing) {
    void sharing.ready().then((on) => {
      if (!on || dead) return;
      draw();
      void takeIn(true);
      poll = win.setInterval(() => {
        if (doc.visibilityState === 'visible') void takeIn(turn++ % 3 === 0);
      }, 20_000);
    });
  }

  /* ---- the menu ---- */

  const navBox = (): Element | null => (config.nav ? doc.querySelector(config.nav) : null);

  function drawNav(): void {
    for (const [a, value] of currentLinks) if (!a.hasAttribute('aria-current')) a.setAttribute('aria-current', value);
    currentLinks = [];
    for (const a of links) a.remove();
    links = [];
    const box = navBox();
    if (!box || dead) return;
    const like = box.querySelector('a') ?? box.closest('nav')?.querySelector('a') ?? box.parentElement?.querySelector('a');
    const copyOf = (): HTMLElement => {
      const a = (like?.cloneNode(true) as HTMLElement | undefined) ?? doc.createElement('a');
      a.removeAttribute('id');
      a.removeAttribute('aria-current');
      a.setAttribute('href', '#');
      return a;
    };
    const put = (a: HTMLElement): void => {
      const item = like?.parentElement?.tagName === 'LI' && like.parentElement !== box ? (like.parentElement.cloneNode(false) as HTMLElement) : null;
      item?.append(a);
      box.append(item ?? a);
      links.push(item ?? a);
    };
    // One that is not saved yet is in the menu too, or an answer on another page would be the end of it.
    const unsaved = draft && !isSaved(draft.id) && !gone.has(draft.id) ? [draft] : [];
    for (const slate of [...saved, ...unsaved]) {
      const a = copyOf();
      a.setAttribute('data-openidiom-slate-link', slate.id);
      relabel(a, slate.title);
      if (slate === draft) a.title = 'Not saved yet';
      a.addEventListener('click', (e) => {
        e.preventDefault();
        void show(slate.id, true);
      });
      if (open?.id === slate.id) {
        for (const other of (box.closest('nav') ?? box).querySelectorAll('[aria-current]')) {
          currentLinks.push([other, other.getAttribute('aria-current')!]);
          other.removeAttribute('aria-current');
        }
        a.setAttribute('aria-current', 'page');
      }
      // The copy may have sat in a list item, and so must this.
      put(a);
    }
    // The section says what it is for before there is anything in it.
    if (parts.compose) {
      const a = copyOf();
      a.setAttribute('data-openidiom-slate-new', '');
      relabel(a, saved.length ? 'New view' : 'Ask for a view', PLUS);
      a.addEventListener('click', (e) => {
        e.preventDefault();
        parts.compose!();
      });
      put(a);
    }
  }

  function relabel(a: HTMLElement, text: string, face = SHEET): void {
    const walk = doc.createTreeWalker(a, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walk.nextNode()) if (walk.currentNode.textContent?.trim() && !(walk.currentNode.parentElement?.closest('svg'))) texts.push(walk.currentNode as Text);
    if (texts[0]) texts[0].textContent = text;
    else a.append(text);
    for (const t of texts.slice(1)) t.remove();
    const svg = a.querySelector('svg');
    if (svg) {
      const shape = doc.createElementNS(SVG, 'path');
      shape.setAttribute('d', face);
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.replaceChildren(shape);
    }
  }

  /* ---- what a person can do to a slate ---- */

  function edit(action: SlateAction, focus?: string): void {
    if (!open) return;
    undo = [...undo.slice(-19), open];
    // A change of layout needs nothing from the page.
    put(changeSlate(open, action, { pages: [], passages: [], controls: [], page: '' }));
    draw(focus);
    tell();
  }

  const rowCount = (blocks: { rows: unknown[] }[]): number => blocks.reduce((n, b) => n + b.rows.length, 0);

  async function showSlate(action: SlateAction, ask: string): Promise<void> {
    const snap = await readable();
    if (action.replies && open && sent?.slate === open.id) {
      put(answerNotes(open, action.replies, sent.ids, snap));
      if (!action.change && !action.title) {
        draw();
        return tell();
      }
    }
    if (action.blocks) {
      undo = [];
      news = [];
      const meta = { id: newId(), ask, at: now() };
      const asked = rowCount(action.blocks);
      let slate = makeSlate(action, snap, meta);
      // The page may still be drawing, so its rows are not there to be read yet. They were when the view was checked.
      for (let i = 0; i < 6 && rowCount(slate.blocks) < asked && !dead; i++) {
        await new Promise((r) => win.setTimeout(r, 150));
        const again = makeSlate(action, await readable(), meta);
        if (rowCount(again.blocks) > rowCount(slate.blocks)) slate = again;
      }
      slate.blocks = slate.blocks.filter((b) => b.rows.length);
      if (dead) return;
      if (!slate.blocks.length) return parts.status('That view came out empty. Ask for it again.');
      draft = slate;
      put(slate);
    } else {
      const from = current();
      if (!from) return;
      // Left a moment ago: its values are read again before it is on screen.
      const was = open ? from : refreshSlate(from, snap, now()).slate;
      undo = [...(open ? undo.slice(-19) : []), was];
      const next = changeSlate(was, action, snap, now());
      if (!next.blocks.length) next.blocks = was.blocks;
      put(next);
      news = refreshSlate(next, snap, now()).fresh;
    }
    mountSheet();
    draw();
    tell();
  }

  async function show(id: string, focus = false): Promise<boolean> {
    const slate = saved.find((s) => s.id === id) ?? (draft?.id === id ? draft : null);
    if (!slate) return false;
    if (open?.id !== id) undo = [];
    // Read first and draw after, so a value this person may no longer see is never on screen.
    const got = refreshSlate(slate, await readable(), now());
    if (dead) return false;
    news = got.fresh;
    put(got.slate);
    mountSheet();
    draw(focus ? 'title' : undefined);
    tell();
    if (got.changed) parts.status(`${plural(got.changed, 'value')} changed since you last looked.`);
    return true;
  }

  function close(): void {
    if (!open) return;
    notes.stop();
    open = null;
    box = null;
    takeDown();
    tell();
  }

  function save(title?: string, quiet = false): boolean {
    if (!open) return false;
    const name = clip(title, SLATE_CAPS.title);
    const slate = name ? { ...open, title: name } : open;
    open = slate;
    if (!isSaved(slate.id)) saved = [...saved, slate];
    else saved = saved.map((s) => (s.id === slate.id ? slate : s));
    if (draft?.id === slate.id) draft = null;
    persist();
    draw();
    tell();
    // An ask to save is answered in words already.
    if (!quiet) parts.status(`Saved "${slate.title}".`);
    return true;
  }

  function remove(id: string, quiet = false): boolean {
    if (!isSaved(id)) return false;
    const slate = saved.find((s) => s.id === id)!;
    gone.set(id, { slate, at: saved.indexOf(slate) });
    saved = saved.filter((s) => s.id !== id);
    if (open?.id === id) draft = open;
    else if (lastId === id) lastId = null;
    // Without the view there would be nowhere left to turn its link off.
    const shared = !!sharing?.of(id);
    if (shared) void stopLink(id);
    persist();
    draw();
    tell();
    if (!quiet) parts.status(`Removed "${slate.title}" from your views.${shared ? ' Its link is off too.' : ''}${open?.id === id ? ' It is still open, so you can save it again.' : ''}`);
    return true;
  }

  function restore(id: string): boolean {
    const was = gone.get(id);
    if (!was || isSaved(id)) return false;
    gone.delete(id);
    saved = [...saved.slice(0, was.at), draft?.id === id ? draft : was.slate, ...saved.slice(was.at)];
    if (draft?.id === id) draft = null;
    keep();
    return true;
  }

  function rename(id: string, title: string): boolean {
    const name = clip(title, SLATE_CAPS.title);
    if (!name || !isSaved(id)) return false;
    saved = saved.map((s) => (s.id === id ? { ...s, title: name } : s));
    if (open?.id === id) open = { ...open, title: name };
    keep();
    return true;
  }

  function copy(id: string): boolean {
    const at = saved.findIndex((s) => s.id === id);
    if (at < 0) return false;
    const base = clip(saved[at]!.title.replace(/ copy(?: \d+)?$/, ''), SLATE_CAPS.title - 8);
    let title = `${base} copy`;
    for (let n = 2; saved.some((s) => same(s.title, title)); n++) title = `${base} copy ${n}`;
    saved = [...saved.slice(0, at + 1), { ...structuredClone(saved[at]!), id: newId(), title, notes: undefined }, ...saved.slice(at + 1)];
    keep();
    return true;
  }

  function move(id: string, by: number): boolean {
    const at = saved.findIndex((s) => s.id === id);
    const to = at + Math.sign(by);
    if (at < 0 || !saved[to]) return false;
    const next = [...saved];
    [next[at], next[to]] = [next[to]!, next[at]!];
    saved = next;
    keep();
    return true;
  }

  function keep(): void {
    persist();
    draw();
    tell();
  }

  async function takeBack(): Promise<boolean> {
    const last = undo.pop();
    if (!open || !last) return false;
    const { notes: _, ...was } = last;
    put(open.notes ? { ...was, notes: open.notes } : was);
    draw();
    tell();
    await recheck();
    return true;
  }

  async function refresh(): Promise<SlateRefresh | null> {
    if (!open) return null;
    const slate = open;
    const asked = await giveAgain(slate);
    const got = refreshSlate(slate, await readable(), now());
    if (open !== slate) return null;
    news = got.fresh;
    put(got.slate);
    draw();
    tell();
    void takeIn();
    parts.status(asked ? asked : got.changed ? `${plural(got.changed, 'value')} changed.` : got.gone ? `${plural(got.gone, 'row')} no longer in the app.` : 'Everything still matches the app.');
    return got;
  }

  /** The quiet kind: only a real difference is drawn, so marks from the last refresh stay until they are read. */
  async function recheck(): Promise<void> {
    if (!open) return;
    const slate = open;
    const got = refreshSlate(slate, await readable(), now());
    if (open !== slate) return;
    const states = (s: Slate): string => s.blocks.flatMap((b) => b.rows.map((r) => r.state ?? '')).join();
    if (!got.changed && states(got.slate) === states(slate) && JSON.stringify(got.fresh) === JSON.stringify(news)) return;
    news = got.fresh;
    put(got.slate);
    draw();
    tell();
  }

  /* ---- asks that need no model ---- */

  /** "make it cards", "show the timeline as a table": a layout is one word, so it changes at once. */
  async function relayout(q: string): Promise<string | null> {
    const about = current();
    if (!about) return null;
    const m = /^(?:make|turn|show|change|switch|draw) (it|this|that|(?:the|this|that) (.+?))(?: (?:view|block|section|part))?(?: (?:to|into|as|be|look like))?(?: an?| some)? ((?:key )?(?:tables?|timelines?|cards?|figures|numbers|bars|bar charts?|charts?|lists?))(?: view)?$/.exec(q);
    const kind = m ? kindOf(m[3]!) : undefined;
    if (!m || !kind) return null;
    const views = about.blocks.map(viewBlock);
    const name = m[2];
    const named = name ? views.filter((v) => kindOf(name) === v.kind || v.title.toLowerCase().includes(name)) : views;
    if (named.length !== 1 || named[0]!.kind === kind) return null;
    const view = named[0]!;
    if (!kindsFor(view).includes(kind)) return `${view.title} has no ${kind === 'timeline' ? 'dates' : 'amounts'} to draw that with.`;
    if (!open && !(await show(about.id))) return null;
    edit({ do: 'slate', change: [{ block: view.id, kind }] });
    return `Here it is as ${kind === 'cards' || kind === 'numbers' || kind === 'bars' ? '' : 'a '}${SLATE_KIND_NAMES[kind].toLowerCase()}.`;
  }

  async function command(text: string): Promise<{ name: string; say?: string; about?: string[] } | null> {
    const raw = text.trim().replace(/[.!?]+$/, '');
    const q = raw.toLowerCase().replace(/^(?:please|ok|okay|now|and)\s+/, '').replace(/\s+please$/, '').replace(/\s+/g, ' ');
    const thing = '(?:(?:this|the|my|that)(?: \\w+)? )?(?:slate|view|page|dashboard)';
    const is = (re: string): RegExpExecArray | null => new RegExp(`^(?:${re})$`, 'i').exec(q);
    const said = (part: string | undefined): string => (part ? clip(raw.slice(raw.toLowerCase().lastIndexOf(part.toLowerCase())), SLATE_CAPS.title).replace(/^["']|["']$/g, '') : '');
    if (open) {
      const about = shown.map((t) => t.text);
      const shaped = shape(q);
      if (shaped) return { name: 'shape slate', say: shaped, about };
      const named = is(`(?:save|keep) (?:it|this|that|${thing}) (?:as|and call it|under) (.+)`) ?? is(`(?:call|name|rename) (?:it|this|that|${thing})(?: to| as)? (.+)`);
      if (named) {
        const title = said(named[1]);
        if (/^(?:save|keep)/.test(q)) {
          save(title, true);
          return { name: 'save slate', say: `Saved as ${title}.` };
        }
        edit({ do: 'slate', title });
        return { name: 'rename slate', say: `It is called ${title} now.` };
      }
      if (is(`(?:save|keep)(?: it| this| that| ${thing})?(?: (?:to|in) (?:my|the) (?:app|menu|sidebar))?`)) {
        save(undefined, true);
        return { name: 'save slate', say: 'Saved. You can open it any time.' };
      }
      if (is('undo(?: that| it| the last change)?|(?:change|put|take) (?:it|that) back')) {
        return undo.length ? ((await takeBack()), { name: 'undo slate change', say: 'Undone.' }) : null;
      }
      if (is(`(?:add|leave|write|make)(?: an?| some| my)? notes?(?: (?:on|to) (?:it|this|${thing}))?`)) {
        // After the answer, or the bar would take the pointer back.
        win.setTimeout(() => notes.start(), 0);
        return { name: 'write notes' };
      }
      if (open.notes?.some((n) => n.state === 'draft') && is('(?:send|submit|go through)(?: all)?(?: (?:the|my|these|those))? notes?')) {
        win.setTimeout(() => void sendNotes(), 0);
        return { name: 'send notes' };
      }
      // Asking for it opens the box. Only the button in the box makes a link.
      if (is(`(?:share|send) (?:it|this|that|${thing})(?: (?:with|to) .+)?|(?:make|get|give me|copy) (?:a |the )?link(?: (?:to|for) (?:it|this|${thing}))?`)) {
        if (!sharing || !(await sharing.ready())) return { name: 'share view', say: 'Sharing is not set up in this app.' };
        if (!mayShare()) return { name: 'share view', say: 'Your team does not allow sharing views.' };
        win.setTimeout(() => void openBox(), 0);
        return { name: 'share view', say: 'Check what is in it, then make the link.' };
      }
      if (sharing?.of(open.id) && is(`(?:stop sharing|unshare)(?: it| this| that| ${thing})?|turn (?:off )?(?:the|this|my) link(?: off)?`)) {
        return { name: 'stop sharing', say: (await stopLink(open.id)) ? 'The link is off.' : 'I could not reach the server. The link still works.' };
      }
      if (is(`(?:close|hide|leave) (?:it|this|${thing})`)) {
        close();
        return { name: 'close slate' };
      }
      if (is(`(?:refresh|update|reload|check) (?:it|this|${thing})|refresh`)) {
        const got = await refresh();
        return { name: 'refresh slate', say: got?.changed ? `${plural(got.changed, 'value')} changed.` : 'It is up to date.' };
      }
      if (is('(?:delete|remove) (?:this|the|my) (?:slate|view|dashboard)') && isSaved(open.id)) {
        remove(open.id, true);
        return { name: 'remove slate', say: 'Removed from your views.' };
      }
    }
    const say = await relayout(q);
    if (say) return { name: 'change slate layout', say };
    if (!open && draft && is('(?:go )?back to (?:my|the) (?:slate|view)|(?:open|show)(?: me)? my (?:last )?(?:slate|view)')) {
      const { title } = draft;
      return (await show(draft.id)) ? { name: 'open slate', say: `Here is \u201c${title}\u201d.` } : null;
    }
    const want = is('(?:open|show|go to|pull up)(?: me)?(?: my| the)? (.+?)(?: (?:slate|view))?');
    const hit = want ? saved.find((s) => same(s.title, want[1]!) || same(s.title, `${want[1]!} view`)) : undefined;
    // A page of the app with the same name wins.
    if (hit && ![...names.values()].some((n) => same(n, hit.title)) && (await show(hit.id))) return { name: 'open slate', say: `Here is \u201c${hit.title}\u201d.` };
    return null;
  }

  /* ---- what the runner sees ---- */

  /** Marks and form fields are on the page underneath, so the page comes back first. */
  const uncover = <A extends unknown[], R>(fn: (...args: A) => R): ((...args: A) => R) => (...args) => {
    close();
    return fn(...args);
  };
  const onView = (g: Given): boolean => !!open?.blocks.some((b) => b.rows.some((r) => r.page === g.id));
  shelf.views = {
    draw: (g, snap) => drawGiven(g, 0, snap),
    read: () => snapshot(),
    covered: () => open !== null,
    uncover: () => void (open && close()),
    onShow: () => new Set((open?.blocks ?? []).flatMap((b) => b.rows.map((r) => r.page))),
  };
  const adapter: DomAdapter = {
    ...base,
    snapshot,
    point: (t, loose) => {
      shown = t ? [t].flat() : [];
      restedOnly = loose === true;
      base.point(t, loose);
    },
    pointAt: (x, y) => (open && sheet ? targetOn(elementAt(doc, x, y)) : base.pointAt(x, y)),
    pointStep: (from, by) => (open && sheet ? stepOn(from, by) : base.pointStep(from, by)),
    go: async (page) => {
      const g = shelf.list.find((x) => x.id === idKey(page));
      if (g) await drawGiven(g);
      else {
        close();
        await base.go(page);
      }
    },
    highlight: async (id, range, note, still) => {
      const row = shelf.row(id);
      if (row && onView(row.g)) return pointIn(row.g, row.i, id);
      // A row's mark takes the view away itself, once the row is found on the page.
      if (!row) close();
      return base.highlight(id, range, note, still);
    },
    ink: async (id, range, shape) => {
      const row = shelf.row(id);
      if (row && onView(row.g)) return pointIn(row.g, row.i, id);
      if (!row) close();
      return base.ink(id, range, shape);
    },
    clearMarks: async (scope) => {
      hit = new Set();
      mark();
      await base.clearMarks(scope);
    },
    fill: base.fill && uncover(base.fill),
    setToggle: base.setToggle && uncover(base.setToggle),
    describe: base.describe && uncover(base.describe),
    reveal: async (id, page) => {
      const row = shelf.row(id);
      if (row && onView(row.g)) return !!(await pointIn(row.g, row.i, id));
      if (!row) close();
      return base.reveal(id, page);
    },
    back: async () => {
      if (!open) return base.back?.() ?? false;
      close();
      return true;
    },
    forward: base.forward && uncover(base.forward),
    scroll: async (cmd) => {
      if (!open || !sheet) return base.scroll?.(cmd) ?? false;
      const before = sheet.scrollTop;
      const max = sheet.scrollHeight - sheet.clientHeight;
      const heads = Array.from(sheet.querySelectorAll<HTMLElement>('.bk')).map((b) => b.offsetTop - 16);
      const to =
        cmd.kind === 'by' ? before + cmd.pages * sheet.clientHeight * 0.8
        : cmd.kind === 'top' ? 0
        : cmd.kind === 'bottom' ? max
        : cmd.kind === 'next-section' ? heads.find((y) => y > before + 8)
        : cmd.kind === 'previous-section' ? [...heads].reverse().find((y) => y < before - 8)
        : heads[cmd.index];
      if (to === undefined) return false;
      const top = Math.max(0, Math.min(max, to));
      sheet.scrollTo({ top, behavior: win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return Math.abs(top - before) > 2;
    },
    showSlate,
    command,
  };

  void loadSaved().catch(() => undefined);

  return {
    adapter,
    get saved() {
      return [...saved];
    },
    get open() {
      return open;
    },
    get draft() {
      return draft;
    },
    get sheet() {
      return sheet;
    },
    get hasNav() {
      return navBox() !== null;
    },
    show: (id) => show(id),
    close,
    save: (title) => save(title),
    remove,
    rename,
    copy,
    move,
    restore,
    undo: () => {
      const had = !!open && undo.length > 0;
      void takeBack();
      return had;
    },
    refresh,
    addNote: (text, at) => {
      if (!open) return null;
      const block = open.blocks.find((b) => b.id === at?.block);
      if (at?.block && !block) return null;
      if (!block) return addNote({ block: '', about: open.title }, text);
      const row = at?.row ? viewBlock(block).rows.find((r) => r.key === at.row) : undefined;
      if (at?.row && !row) return null;
      return addNote({ block: block.id, row: row?.key, about: row ? aboutRow(row) : block.title }, text);
    },
    removeNote: (id) => {
      const had = !!open?.notes?.some((n) => n.id === id);
      if (had) keepNotes((list) => list.filter((n) => n.id !== id));
      return had;
    },
    sendNotes,
    linkOf: (id) => (isSaved(id) ? (sharing?.of(id) ?? null) : null),
    share: openBox,
    stopSharing: stopLink,
    recheck,
    redress: () => {
      dress();
      notes.setTheme();
    },
    dictate: (text) => notes.dictate(text),
    pageChanged,
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    destroy() {
      close();
      dead = true;
      win.clearInterval(poll);
      notes.destroy();
      drawNav();
      listeners.clear();
    },
  };
}
