/**
 * The adapter for an app that owns its pages. It reads the app as passages, operates the controls the
 * app declares, and marks verified quotes. It never decides anything: the runner and its gate do.
 */
import type {
  AppAdapter,
  ApprovalInfo,
  Box,
  ControlInfo,
  ControlKind,
  PageInfo,
  Passage,
  PointedAt,
  Risk,
  RunOutcome,
  SavedView,
  ScrollCommand,
  Snapshot,
  SnapshotRequest,
  TextRange,
} from '../types';
import { clip, findQuote, idKey, passageKey } from '../text';
import { targetAt } from './pointing';
import type { PointTarget } from './pointing';
import { readPage, readRange, readSelection } from './dom';
import { Marks } from './marks';
import { findRow, longList, searchBox, settled } from './grid';
import type { LongList } from './grid';

type PageReading = ReturnType<typeof readPage>;
type Maybe<T> = T | Promise<T>;
/** A selector, an element, or a function that finds the element when it is needed. */
export type ElementLookup = string | Element | (() => Element | null | undefined);

export interface DomPage extends PageInfo {
  /** Id prefix for passages read with readPage on this page, such as "D" for D1, D2. Default "P". */
  prefix?: string;
  /** Title of the page as the person sees it. Default: its name. */
  title?: string;
}

/** A passage handed over by `read(pageId)`. The page is filled in when it is missing. */
export type ReadPassage = Omit<Passage, 'page'> & { page?: string };

export interface DomControl {
  id: string;
  page: string;
  kind: ControlKind;
  label: string;
  about?: string;
  /** One word the policy can name: change, send, delete, filter ... */
  intent?: string;
  risk: Risk;
  /** For a choice. Read from a select element when left out. */
  options?: string[];
  /**
   * The element. With only `el`: fill sets its value and sends input and change, a toggle sets
   * checked (or clicks a switch), and run clicks it.
   */
  el?: ElementLookup;
  /** Where the ring goes when Open Idiom fills or sets it. Default: the element, or the label around a checkbox. */
  ring?: ElementLookup;
  /** Current value: text for a field or choice, true or "on" for a toggle that is on. */
  get?(): string | boolean | null | undefined;
  /** Sets the value: text for a field or choice, a boolean for a toggle. */
  set?(value: string | boolean): Maybe<void>;
  /** Why the control cannot be used right now, as a sentence the app can speak. Empty when it can. */
  ready?(): string | null | undefined | false;
  /**
   * What the approval card is about, marked on the page while it is open: the row a delete removes, the
   * form a save sends. Default: the control itself.
   */
  target?: ElementLookup;
  /** The approval card for a button, built from the real values. snap must change when what would run changes. */
  describe?(): Maybe<Partial<ApprovalInfo>>;
  /** Does the thing. Only ever called after the person approved, for a control that asks. */
  run?(): Maybe<RunOutcome | void>;
  /** Using it only changes what of the page can be read. The ask is put again after it. */
  rereads?: boolean;
}

export interface DomAdapterConfig {
  /** One line describing the app, for the planner. */
  app?: string;
  pages: DomPage[] | (() => DomPage[]);
  /** Id of the page on screen now. */
  current(): string;
  /** Navigate with the app's own router. */
  go(pageId: string): Maybe<void>;
  /**
   * Passages of a page that is not on screen. Leave it out and such pages are "not loaded". `request.ask` is what
   * the person asked, so a long list can hand over only the rows that match. Without it, hand over everything.
   */
  read?(pageId: string, request: SnapshotRequest): Maybe<ReadPassage[] | null | undefined>;
  controls?: DomControl[] | (() => DomControl[]);
  /** Where the current page is read. Default: [data-openidiom-read], then main, then the body. */
  root?: ElementLookup;
  /** The element that scrolls, when it is not the document. */
  scroller?: ElementLookup;
  back?(): Maybe<boolean>;
  /** True for a page whose passages `read` took from a copy, before it was opened. */
  isAhead?(pageId: string): boolean;
  /** The browser's own way back or forward, tried when no page was opened here yet. False when there is none. */
  browse?(way: 'back' | 'forward'): boolean;
  showView?(view: SavedView): Maybe<void>;
  /** Shared with the rest of the layer. Made here when left out. */
  marks?: Marks;
  /** Colour of the ring on a filled field. */
  ink?: string | (() => string);
  /** CSS selectors that are never read or touched. Usually the policy's off_limits. */
  offLimits?: string[] | (() => string[]);
  /** Pages the policy lets the model read. Text of the others is not even gathered. */
  canRead?(page: PageInfo): boolean;
  /** Whether a control can be pointed at. One the policy withholds would be a question nobody can answer. */
  canPoint?(control: DomControl): boolean;
}

export interface DomAdapter extends AppAdapter {
  readonly marks: Marks;
  /** still: the page is not moved, because the person is scrolling it. */
  highlight(passageId: string, range: TextRange, note?: string, still?: boolean): Promise<Box | void | false>;
  /** The page on screen, as the app says it. */
  here(): string;
  /** Scrolls a list that draws only some of its rows until one with these words is there. False when there is no such list or row. */
  bring(text: string, ms: number): Promise<boolean>;
  /** Brings a passage into view and flashes it, for a person's own click on a finding or a source. */
  reveal(passageId: string, page?: string): Promise<boolean>;
  /** What is at this place on the screen, for a person who points at it. Null over nothing, and over what may not be read. */
  pointAt(x: number, y: number): PointTarget | null;
  /** The passage after or before the one pointed at, for pointing with the keyboard. */
  pointStep(from: PointTarget | null, by: 1 | -1): PointTarget | null;
  /** What the person means by "this" in the next ask, or by "these" when there are several. loose: the pointer only rested there. Null forgets it. */
  point(target: PointTarget | PointTarget[] | null, loose?: boolean): void;
  /** True while run() is carrying out this control, so the app can tell its own clicks from Open Idiom's. */
  running(controlId: string): boolean;
  destroy(): void;
}

interface Pos { node: Text; offset: number }
interface Marked { id: string; el: Element; text: string; map: Pos[] }

/** Never read, whatever the policy says, the same as readPage. */
const ALWAYS_OFF = '[data-openidiom-ui],[data-openidiom="off"]';
const SKIP = `script,style,noscript,template,${ALWAYS_OFF}`;
const CELL = 'td,th,[role=gridcell],[role=cell],[role=rowheader],[role=columnheader]';
const BLOCK = 'p,div,li,dt,dd,h1,h2,h3,h4,h5,h6,tr,section,article';
const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role=heading]';
const CHROME = 'nav,header,footer,aside';
const TOUCHED = 'data-openidiom-touched';
const TARGET = 'data-openidiom-target';
const FLASH = 'data-openidiom-flash';
const STYLE_ID = 'openidiom-adapter-style';
const SETTLE_MS = 1500;
const DEFAULT_INK = '#C2356F';

const isSpaceChar = (ch: string): boolean => ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\u00a0' || /\s/.test(ch);
const clean = (s: unknown, max = 400): string => clip(typeof s === 'string' ? s : s == null ? '' : String(s), max);

function selectorHit(el: Element, sel: string): Element | null {
  try {
    return el.closest(sel);
  } catch {
    return null;
  }
}

/** The element or one of its ancestors matches an off-limits selector. */
function offLimitsHit(el: Element, offLimits: string[]): boolean {
  return offLimits.some((sel) => selectorHit(el, sel) !== null);
}

/** Inside `within`, the text's parent sits in an off-limits or skipped element. */
function skippedWithin(parent: Element, within: Element, offLimits: string[]): boolean {
  const hit = (sel: string): boolean => {
    const at = selectorHit(parent, sel);
    return at !== null && within.contains(at);
  };
  return hit(SKIP) || offLimits.some(hit);
}

function hiddenEl(el: Element): boolean {
  if (selectorHit(el, '[hidden],[inert],[aria-hidden="true"]')) return true;
  return el.getClientRects().length === 0;
}

/** The text of an element with white space collapsed, and where each character came from. */
function walkText(el: Element, offLimits: string[]): { text: string; map: Pos[] } {
  const doc = el.ownerDocument;
  const map: Pos[] = [];
  let text = '';
  let cell: Element | null = null;
  let block: Element | null = null;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement;
    if (!parent || skippedWithin(parent, el, offLimits)) continue;
    const data = n.data;
    if (data.trim()) {
      // Two cells of a row often have nothing between them in the page's own code, and "214Tidewater" is no word of it.
      const inCell = parent.closest(CELL);
      const inBlock = parent.closest(BLOCK);
      const gap = inCell !== cell ? ' | ' : inBlock !== block ? ' ' : '';
      const last = map[map.length - 1];
      if (gap && last && !text.endsWith(' ') && !/^\s/.test(data)) {
        text += gap;
        for (let i = 0; i < gap.length; i++) map.push(last);
      }
      cell = inCell;
      block = inBlock;
    }
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]!;
      if (isSpaceChar(ch)) {
        if (!text || text.endsWith(' ')) continue;
        text += ' ';
      } else {
        text += ch;
      }
      map.push({ node: n, offset: i });
    }
  }
  while (text.endsWith(' ')) {
    text = text.slice(0, -1);
    map.pop();
  }
  return { text, map };
}

function rangeOf(doc: Document, m: { map: Pos[] }, start: number, end: number): Range | null {
  if (!(end > start) || start < 0 || end > m.map.length) return null;
  const a = m.map[start];
  const b = m.map[end - 1];
  if (!a || !b || !a.node.isConnected || !b.node.isConnected) return null;
  const range = doc.createRange();
  try {
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, Math.min(b.offset + 1, b.node.length));
  } catch {
    return null;
  }
  return range;
}

function boxOf(range: Range): Box {
  const r = range.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function headingText(h: Element): string {
  return clean(h.textContent, 120);
}

function headingFor(el: Element, heads: Element[]): string | undefined {
  const own = el.getAttribute('data-openidiom-heading');
  if (own) return clean(own, 120) || undefined;
  let best: Element | null = null;
  for (const h of heads) {
    if (el.contains(h) || h.contains(el)) continue;
    if (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) best = h;
    else break;
  }
  return best ? headingText(best) || undefined : undefined;
}

function onScreen(el: Element, win: Window): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.right > 0 && r.top < win.innerHeight && r.left < win.innerWidth && (r.width > 0 || r.height > 0);
}

function isCheck(el: Element): el is HTMLInputElement {
  return el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
}

function isOn(el: Element): boolean {
  if (isCheck(el)) return el.checked;
  return (el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed')) === 'true';
}

function optionTexts(el: HTMLSelectElement): string[] {
  return Array.from(el.options).map((o) => clean(o.textContent, 120) || o.value).filter(Boolean);
}

function elementValue(el: Element, kind: ControlKind): string | undefined {
  if (kind === 'toggle') return isOn(el) ? 'on' : 'off';
  if (kind === 'button') return undefined;
  if (el instanceof HTMLSelectElement) {
    const o = el.selectedOptions[0];
    return o ? clean(o.textContent, 200) || o.value : '';
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
  if ((el as HTMLElement).isContentEditable) return clean(el.textContent, 2000);
  return undefined;
}

/** Sets a value the way typing would, so frameworks that watch the native setter see it. */
function writeValue(el: Element, value: string): void {
  if (el instanceof HTMLSelectElement) {
    const want = value.trim().toLowerCase();
    const opt = Array.from(el.options).find((o) => clean(o.textContent).toLowerCase() === want || o.value.toLowerCase() === want);
    if (!opt) return;
    el.value = opt.value;
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  } else if ((el as HTMLElement).isContentEditable) {
    el.textContent = value;
  } else {
    return;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function frame(win: Window): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      win.requestAnimationFrame(() => finish());
    } catch {
      // No frames here: the timer below still ends the wait.
    }
    // A hidden tab gets no frames at all.
    win.setTimeout(finish, 60);
  });
}

export function createDomAdapter(config: DomAdapterConfig): DomAdapter {
  const doc = document;
  const win = doc.defaultView ?? window;
  const marks = config.marks ?? new Marks({ ink: inkColor() });
  const ownMarks = !config.marks;
  const touched = new Set<Element>();
  let targeted: Element | null = null;
  const flashTimers = new Map<Element, number>();
  const stack: string[] = [];
  /** Pages gone back from, for "go forward". */
  let undone: string[] = [];
  let seen = '';
  let runningId = '';
  /** What the last snapshot said each passage holds, so a highlight still lands after the DOM changed. */
  let lastTexts = new Map<string, Passage>();
  let reading: { page: string; reading: PageReading } | null = null;
  let styleEl: HTMLStyleElement | null = null;

  function inkColor(): string {
    const ink = typeof config.ink === 'function' ? config.ink() : config.ink;
    return typeof ink === 'string' && /^#[0-9a-f]{3,8}$|^(?:rgb|hsl)a?\([\d\s.,%]+\)$/i.test(ink.trim()) ? ink.trim() : DEFAULT_INK;
  }

  function offLimits(): string[] {
    const list = typeof config.offLimits === 'function' ? config.offLimits() : config.offLimits;
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()) : [];
  }

  function pageList(): DomPage[] {
    const list = typeof config.pages === 'function' ? config.pages() : config.pages;
    return Array.isArray(list) ? list : [];
  }

  /** What the last look down a long list was for, and how it went. */
  let looked: { page: string; list: LongList; text: string; found: boolean; whole: boolean; at: number } | null = null;
  /** The app's own search box, and what was in it before Open Idiom looked with it. */
  let searched: { box: HTMLInputElement; before: string } | null = null;
  const FIND = 'find_in_list';

  function controlList(): DomControl[] {
    const list = typeof config.controls === 'function' ? config.controls() : config.controls;
    return Array.isArray(list) ? list : [];
  }

  /**
   * A list that draws only the rows on screen gets a way to be looked through. It changes nothing of the person's: it
   * uses the list's own search box when the app or zero setup listed that box as one to fill, and else it scrolls.
   */
  function listControl(own: DomControl[]): DomControl | null {
    if (own.some((c) => idKey(c.id) === FIND)) return null;
    const page = current();
    const off = (el: Element): boolean => untouchable(el, offLimits());
    const last = looked && looked.page === page && looked.list.el.isConnected ? looked : null;
    // Its search box still holds the last look, so it is short now and long without it.
    const narrowed = !!last && !!searched?.box.isConnected && searched.box.value === last.text;
    const list = narrowed ? last!.list : longList(rootEl(), win, off);
    if (!list) return null;
    const went = !last || last.list.el !== list.el ? '' : last.found ? `Last looked for "${clip(last.text, 60)}": found, and in the passages now. ` : `Last looked for "${clip(last.text, 60)}": ${last.whole ? 'no row has those words' : 'not found in the part that could be read in time'}. `;
    return {
      id: FIND, page, kind: 'field', risk: 'runs', intent: 'find', rereads: true, label: `Find in ${list.name}`,
      about: `${went}Only ${list.total !== undefined ? `about ${list.drawn} of ${list.total}` : 'some'} rows are in the passages. If the row asked about is missing, fill this with one or two words from it, as the only line. You are asked again then.`,
      get: () => (went ? last!.text : ''),
      async set(value) {
        // Asked for again right after it was not there: looking a second time only keeps the person waiting.
        if (went && !last!.found && Date.now() - last!.at < 20_000 && clean(String(value), 120).toLowerCase() === last!.text.toLowerCase()) return;
        if (searched?.box.isConnected && searched.box.value !== searched.before) {
          writeValue(searched.box, searched.before);
          await settled(list.el, win);
        }
        searched = null;
        looked = null;
        const text = clean(String(value), 120);
        const now = text ? longList(rootEl(), win, off) ?? list : null;
        if (!now) return;
        const near = searchBox(now);
        const box = near && own.some((c) => c.kind === 'field' && c.risk === 'runs' && lookup(c.el) === near && !off(near) && (config.canPoint?.(c) ?? true)) ? near : null;
        const before = box?.value ?? '';
        const got = await findRow(now, text, win, box, writeValue);
        if (box && got.by === 'search') searched = { box, before };
        looked = { page, list: now, text, found: got.found, whole: got.whole, at: Date.now() };
      },
    };
  }

  function find(controlId: string): DomControl | null {
    const key = idKey(controlId);
    return controlList().find((c) => idKey(c.id) === key) ?? (key === FIND ? listControl(controlList()) : null);
  }

  function lookup(l: ElementLookup | undefined): Element | null {
    if (!l) return null;
    if (typeof l === 'string') {
      try {
        return doc.querySelector(l);
      } catch {
        return null;
      }
    }
    if (typeof l === 'function') {
      try {
        return l() ?? null;
      } catch {
        return null;
      }
    }
    return l.isConnected ? l : null;
  }

  function rootEl(): Element {
    return lookup(config.root) ?? doc.querySelector('[data-openidiom-read]') ?? doc.querySelector('main,[role=main]') ?? doc.body;
  }

  function current(): string {
    try {
      return idKey(config.current());
    } catch {
      return '';
    }
  }

  function observe(page: string): void {
    if (seen && page && seen !== page) {
      stack.push(seen);
      if (stack.length > 30) stack.shift();
    }
    if (page) seen = page;
  }

  function reduced(): boolean {
    return !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  function ensureStyle(): void {
    if (!styleEl || !styleEl.isConnected) {
      styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.setAttribute('data-openidiom-ui', '');
        (doc.head ?? doc.documentElement).append(styleEl);
      }
    }
    const ink = inkColor();
    const css =
      `[${TARGET}]{outline:2px dashed ${ink}!important;outline-offset:3px!important}` +
      // A row usually sits in a box that clips, so its mark goes inside.
      `:is(tr,li,[role=row],[role=listitem])[${TARGET}]{outline-offset:-3px!important}` +
      `[${TOUCHED}]{outline:2px solid ${ink}!important;outline-offset:2px!important}` +
      `[${FLASH}]{outline:2px solid ${ink}!important;outline-offset:3px!important}` +
      `@media (prefers-reduced-motion:no-preference){[${TOUCHED}],[${FLASH}]{transition:outline-color .25s ease}}`;
    if (styleEl.textContent !== css) styleEl.textContent = css;
  }

  /* ---- reading ---- */

  function readMarked(root: Element, off: string[], prefix: string): Marked[] {
    const out: Marked[] = [];
    const used = new Set<string>();
    const els = Array.from(root.querySelectorAll('[data-openidiom-passage]')).filter(
      (el) => !el.parentElement?.closest('[data-openidiom-passage]') && !selectorHit(el, ALWAYS_OFF) && !offLimitsHit(el, off) && !hiddenEl(el),
    );
    let n = 0;
    for (const el of els) {
      const { text, map } = walkText(el, off);
      if (!text) continue;
      let id = passageKey(el.getAttribute('data-openidiom-passage'));
      if (!id) {
        do id = `${prefix}${++n}`;
        while (used.has(id));
      }
      if (used.has(id)) continue;
      used.add(id);
      out.push({ id, el, text, map });
    }
    return out;
  }

  function headingsIn(root: Element, off: string[]): Element[] {
    return Array.from(root.querySelectorAll(HEADINGS)).filter((h) => !selectorHit(h, ALWAYS_OFF) && !offLimitsHit(h, off) && !hiddenEl(h));
  }

  function markedSelection(list: Marked[]): Snapshot['selection'] {
    const sel = win.getSelection?.();
    if (!sel || sel.isCollapsed || !sel.anchorNode) return undefined;
    const text = clean(sel.toString(), 600);
    if (!text) return undefined;
    const hit = list.find((m) => m.el.contains(sel.anchorNode));
    if (!hit) {
      // Text selected outside the passages, for example in the Open Idiom bar, is not the person's selection.
      return rootEl().contains(sel.anchorNode) ? { text } : undefined;
    }
    return { passage: hit.id, text };
  }

  /* ---- pointing ---- */

  let meant: { targets: PointTarget[]; loose: boolean } = { targets: [], loose: false };

  function offIn(el: Element, off: string[]): boolean {
    return !!el.closest(ALWAYS_OFF) || offLimitsHit(el, off);
  }

  function readableHere(): boolean {
    const here = pageList().find((p) => idKey(p.id) === current());
    try {
      return !here || !config.canRead || config.canRead(here);
    } catch {
      return false;
    }
  }

  function pointAt(x: number, y: number): PointTarget | null {
    if (!readableHere()) return null;
    const off = offLimits();
    const controlAt = (el: Element): { c: DomControl; at: Element } | null => {
      // A box's words are as much the box as the box is.
      const label = el.closest('label')?.control;
      for (const c of controlList()) {
        const at = c.el && idKey(c.page) === current() ? lookup(c.el) : null;
        if (at && (at.contains(el) || label === at)) return { c, at };
      }
      return null;
    };
    return targetAt(doc, x, y, {
      root: rootEl(),
      off: (el) => {
        const hit = controlAt(el);
        return offIn(el, off) || (!!hit && config.canPoint?.(hit.c) === false);
      },
      controlOf: (el) => {
        const hit = controlAt(el);
        return hit && { id: idKey(hit.c.id), label: clean(hit.c.label, 120), el: hit.at };
      },
    });
  }

  function point(target: PointTarget | PointTarget[] | null, loose = false): void {
    meant = { targets: target ? [target].flat() : [], loose };
  }

  const pointed = (marked: Marked[], r: PageReading | null): PointedAt[] => meant.targets.flatMap((t) => pointedAt(t, marked, r) ?? []);

  /** The passage a target sits in, as this reading numbers it, and only the words the reading holds. */
  function pointedAt(target: PointTarget, marked: Marked[], r: PageReading | null): PointedAt | undefined {
    const as = (at: PointedAt): PointedAt => ({ ...at, ...(meant.loose ? { loose: true } : {}) });
    if (target.view) return as({ ...target.view, text: target.text });
    if (target.control) return as({ control: target.control, text: target.text });
    const range = target.range ?? null;
    if (!range && target.el) {
      // A picture or a bar of a chart has a name of its own. The words around it say where it is.
      for (let at = target.el.parentElement; at && at !== rootEl().parentElement; at = at.parentElement) {
        const around = doc.createRange();
        around.selectNodeContents(at);
        const near = wordsIn(around, marked, r);
        if (near) return as({ ...(near.passage ? { passage: near.passage } : {}), text: target.text });
      }
      return as({ text: target.text });
    }
    const words = range && range.startContainer.isConnected ? wordsIn(range, marked, r) : null;
    return words ? as({ ...(words.passage ? { passage: words.passage } : {}), text: clean(words.text, 600) }) : undefined;
  }

  function wordsIn(range: Range, marked: Marked[], r: PageReading | null): { passage?: string; text: string } | null {
    if (r) return readRange(r, range) ?? null;
    for (const m of marked) {
      if (!range.intersectsNode(m.el)) continue;
      let text = '';
      m.map.forEach((p, i) => { if (range.isPointInRange(p.node, p.offset) && range.isPointInRange(p.node, p.offset + 1)) text += m.text[i]; });
      if (text.trim()) return { passage: m.id, text };
    }
    return null;
  }

  function pointStep(from: PointTarget | null, by: 1 | -1): PointTarget | null {
    if (!readableHere()) return null;
    const off = offLimits();
    const page = current();
    const got = readCurrent(page, prefixHere(), off);
    const marked = reading ? [] : readMarked(rootEl(), off, prefixHere());
    const rangeFor = (id: string): Range | null => {
      const text = got.passages.find((p) => p.id === id)?.text ?? '';
      if (reading) return reading.reading.rangeFor(id, { start: 0, end: text.length });
      const m = marked.find((x) => x.id === id);
      return m ? rangeOf(doc, m, 0, m.text.length) : null;
    };
    const ids = got.passages.map((p) => p.id);
    const now = from?.range ? ids.indexOf(wordsIn(from.range, marked, reading?.reading ?? null)?.passage ?? '') : -1;
    const first = by > 0 ? ids.indexOf(got.inView[0] ?? ids[0] ?? '') : ids.indexOf(got.inView.at(-1) ?? ids.at(-1) ?? '');
    for (let i = now < 0 ? first : now + by; i >= 0 && i < ids.length; i += by) {
      const range = rangeFor(ids[i]!);
      const text = clean(got.passages[i]!.text, 400);
      if (!range || !text) continue;
      const el = range.startContainer.parentElement;
      if (el) bringIntoView(el);
      return { text, range };
    }
    return null;
  }

  function readCurrent(page: string, prefix: string, off: string[]): { passages: Passage[]; inView: string[]; selection?: Snapshot['selection']; points: PointedAt[] } {
    const root = rootEl();
    const marked = readMarked(root, off, prefix);
    if (marked.length) {
      reading = null;
      const heads = headingsIn(root, off);
      const passages = marked.map((m) => {
        const p: Passage = { id: m.id, page, text: m.text };
        const heading = headingFor(m.el, heads);
        if (heading) p.heading = heading;
        const bias = (onScreen(m.el, win) ? 1 : 0) - (m.el.closest(CHROME) ? 1 : 0);
        if (bias) p.bias = bias;
        return p;
      });
      return { passages, inView: marked.filter((m) => onScreen(m.el, win)).map((m) => m.id), selection: markedSelection(marked), points: pointed(marked, null) };
    }
    const r = readPage({ root, page, prefix, offLimits: off });
    reading = { page, reading: r };
    return {
      passages: r.passages.map((p) => ({ ...p, page })),
      inView: r.inView,
      selection: readSelection(r),
      points: pointed([], r),
    };
  }

  function normalizePassage(p: ReadPassage, page: string): Passage | null {
    const id = passageKey(p?.id);
    const text = typeof p?.text === 'string' ? p.text : '';
    if (!id || !text) return null;
    const out: Passage = { id, page: idKey(p.page) || page, text };
    if (p.heading) out.heading = clean(p.heading, 120);
    if (typeof p.bias === 'number' && Number.isFinite(p.bias)) out.bias = p.bias;
    return out;
  }

  function controlValue(c: DomControl, el: Element | null): string | undefined {
    if (c.get) {
      let v: string | boolean | null | undefined;
      try {
        v = c.get();
      } catch {
        v = undefined;
      }
      if (typeof v === 'boolean') return v ? 'on' : 'off';
      if (typeof v === 'string') return c.kind === 'toggle' ? (/^(on|true|yes|1)$/i.test(v.trim()) ? 'on' : 'off') : v;
      if (c.kind === 'button') return undefined;
    }
    return el ? elementValue(el, c.kind) : undefined;
  }

  function notReady(c: DomControl, el: Element | null): string {
    if (c.ready) {
      try {
        const why = c.ready();
        return typeof why === 'string' ? clean(why, 200) : '';
      } catch {
        return 'It is not available right now.';
      }
    }
    if (el && (el as HTMLButtonElement).disabled === true) return 'It is turned off right now.';
    if (el && el.getAttribute('aria-disabled') === 'true') return 'It is turned off right now.';
    return '';
  }

  function untouchable(el: Element | null, off: string[]): boolean {
    if (!el) return false;
    return offLimitsHit(el, off) || (el instanceof HTMLInputElement && el.type === 'password');
  }

  function controlInfos(off: string[]): ControlInfo[] {
    const out: ControlInfo[] = [];
    const ids = new Set<string>();
    const own = controlList();
    const list = listControl(own);
    for (const c of list ? [...own, list] : own) {
      const id = idKey(c.id);
      if (!id || ids.has(id)) continue;
      const el = lookup(c.el);
      if (untouchable(el, off)) continue;
      ids.add(id);
      const info: ControlInfo = { id, page: idKey(c.page), kind: c.kind, label: clean(c.label, 120), risk: c.risk };
      if (c.about) info.about = clean(c.about, 240);
      if (c.intent) info.intent = clean(c.intent, 40);
      const options = c.options ?? (el instanceof HTMLSelectElement ? optionTexts(el) : undefined);
      if (c.kind === 'choice' && options?.length) info.options = options.map((o) => clean(o, 120)).filter(Boolean);
      const value = controlValue(c, el);
      if (value !== undefined) info.value = c.kind === 'field' ? value.slice(0, 2000) : clean(value, 200);
      const why = notReady(c, el);
      if (why) info.notReady = why;
      if (c.rereads) info.rereads = true;
      out.push(info);
    }
    return out;
  }

  async function snapshot(request: SnapshotRequest = { reason: 'check' }): Promise<Snapshot> {
    const page = current();
    observe(page);
    const pages = pageList();
    const off = offLimits();
    const allowed = (p: PageInfo): boolean => {
      try {
        return config.canRead ? config.canRead(p) : true;
      } catch {
        return false;
      }
    };
    const here = pages.find((p) => idKey(p.id) === page);
    const passages: Passage[] = [];
    const loaded = new Map<string, boolean>();
    let inView: string[] = [];
    let selection: Snapshot['selection'];
    let points: PointedAt[] = [];

    if (!here || allowed(here)) {
      const r = readCurrent(page, here?.prefix?.trim().toUpperCase() || 'P', off);
      passages.push(...r.passages);
      inView = r.inView;
      selection = r.selection;
      points = r.points;
      loaded.set(page, true);
    } else {
      reading = null;
      loaded.set(page, false);
    }

    for (const p of pages) {
      const id = idKey(p.id);
      if (id === page || loaded.has(id)) continue;
      if (!config.read || !allowed(p)) {
        loaded.set(id, false);
        continue;
      }
      try {
        const got = await config.read(p.id, request);
        if (!Array.isArray(got)) {
          loaded.set(id, false);
          continue;
        }
        for (const q of got) {
          const passage = normalizePassage(q, id);
          if (passage) passages.push(passage);
        }
        loaded.set(id, true);
      } catch {
        loaded.set(id, false);
      }
    }

    // Two passages with one id would make every pointer ambiguous. The first one keeps it.
    const unique: Passage[] = [];
    const ids = new Set<string>();
    for (const p of passages) {
      if (ids.has(p.id)) continue;
      ids.add(p.id);
      unique.push(p);
    }
    lastTexts = new Map(unique.map((p) => [p.id, p]));

    const snap: Snapshot = {
      page,
      pages: pages.map((p) => {
        const info: PageInfo = { id: idKey(p.id), name: clean(p.name, 80) || idKey(p.id) };
        if (p.about) info.about = clean(p.about, 200);
        if (p.url) info.url = p.url;
        if (p.aliases?.length) info.aliases = p.aliases.map((a) => clean(a, 60).toLowerCase()).filter(Boolean);
        info.loaded = loaded.get(info.id) ?? false;
        if (info.loaded && info.id !== page && config.isAhead?.(info.id)) info.ahead = true;
        return info;
      }),
      passages: unique,
      controls: controlInfos(off),
    };
    if (config.app) snap.app = clean(config.app, 200);
    const title = clean(here?.title ?? here?.name ?? doc.title, 120);
    if (title) snap.title = title;
    try {
      snap.url = win.location.href;
    } catch {
      // No location in this frame.
    }
    const lang = doc.documentElement.lang?.trim();
    if (lang) snap.lang = lang;
    if (inView.length) snap.inView = inView;
    if (selection) snap.selection = selection;
    if (points.length) snap.point = points.pop();
    if (points.length) snap.also = points;
    return snap;
  }

  /* ---- finding text on screen ---- */

  /** The DOM range of a verified quote. The snapshot is the authority on what the quote says. */
  function prefixHere(): string {
    const page = current();
    return pageList().find((p) => idKey(p.id) === page)?.prefix?.trim().toUpperCase() || 'P';
  }

  function locate(passageId: string, range: TextRange): Range | null {
    const id = passageKey(passageId);
    const known = lastTexts.get(id);
    const quote = known ? known.text.slice(range.start, range.end) : '';
    const off = offLimits();
    const root = rootEl();
    const marked = readMarked(root, off, prefixHere());

    const hit = marked.find((m) => m.id === id);
    if (hit) {
      if (!known || hit.text === known.text) {
        const r = rangeOf(doc, hit, range.start, range.end);
        if (r) return r;
      }
      const again = quote ? findQuote(hit.text, quote) : null;
      if (again) return rangeOf(doc, hit, again.start, again.end);
    }

    if (!marked.length && reading && reading.page === current()) {
      const r = reading.reading.rangeFor(id, range);
      if (r && r.startContainer.isConnected) return r;
    }

    // The page changed under the snapshot (a navigation or a re-render). Find the same words on screen.
    if (!quote) return null;
    // A short quote such as "15" can be in many places, so the passage it was read from comes first.
    const likeliest = <T extends { id: string; text: string }>(list: T[]): T[] => {
      const rank = (p: T): number => (p.text !== known?.text ? 2 : p.id === id ? 0 : 1);
      return [...list].sort((a, b) => rank(a) - rank(b));
    };
    for (const m of likeliest(marked)) {
      const at = findQuote(m.text, quote);
      if (at) return rangeOf(doc, m, at.start, at.end);
    }
    if (!marked.length) {
      const page = current();
      const fresh = readPage({ root, page, prefix: prefixHere(), offLimits: off });
      reading = { page, reading: fresh };
      for (const p of likeliest(fresh.passages)) {
        const at = findQuote(p.text, quote);
        if (at) return fresh.rangeFor(p.id, at);
      }
    }
    return null;
  }

  async function highlight(passageId: string, range: TextRange, note?: string, still = false): Promise<Box | void> {
    const r = locate(passageId, range);
    if (!r) return undefined;
    return marks.highlight(r, note, still) ?? boxOf(r);
  }

  async function ink(passageId: string, range: TextRange, shape: 'circle' | 'underline'): Promise<Box | void> {
    const r = locate(passageId, range);
    if (!r) return undefined;
    return marks.ink(r, shape) ?? boxOf(r);
  }

  async function bring(text: string, ms: number): Promise<boolean> {
    const list = longList(rootEl(), win, (el) => untouchable(el, offLimits()));
    return !!list && (await findRow(list, text, win, null, writeValue, ms)).found;
  }

  function clearRings(): void {
    for (const el of touched) el.removeAttribute(TOUCHED);
    touched.clear();
  }

  async function clearMarks(scope: 'highlights' | 'all'): Promise<void> {
    marks.clear(scope);
    clearRings();
  }

  /* ---- operating controls ---- */

  function bringIntoView(el: Element): void {
    const r = el.getBoundingClientRect();
    // Room for a sticky app header above and the Open Idiom pill below.
    if (r.top >= 72 && r.bottom <= win.innerHeight - 104) return;
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
    } catch {
      el.scrollIntoView();
    }
  }

  function ringTarget(c: DomControl, el: Element | null): Element | null {
    const own = lookup(c.ring);
    if (own) return own;
    if (el && isCheck(el)) return el.closest('label') ?? el;
    return el;
  }

  function touch(c: DomControl): void {
    const target = ringTarget(c, lookup(c.el));
    if (!target) return;
    ensureStyle();
    target.setAttribute(TOUCHED, '');
    touched.add(target);
    bringIntoView(target);
  }

  /** The value as it stands: whole, not clipped or masked, in the form restore() takes. */
  async function capture(controlId: string): Promise<string | boolean | undefined> {
    const c = find(controlId);
    if (!c || c.kind === 'button') return undefined;
    const el = lookup(c.el);
    if (untouchable(el, offLimits())) return undefined;
    if (c.get) {
      let v: string | boolean | null | undefined;
      try {
        v = c.get();
      } catch {
        return undefined;
      }
      if (c.kind === 'toggle') return typeof v === 'boolean' ? v : /^(on|true|yes|1)$/i.test(String(v ?? '').trim());
      return v == null ? undefined : String(v);
    }
    if (!el) return undefined;
    if (c.kind === 'toggle') return isOn(el);
    if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value;
    // Rich text cannot be put back from its words alone, so only plain content counts.
    if ((el as HTMLElement).isContentEditable && !el.childElementCount) return el.textContent ?? '';
    return undefined;
  }

  async function restore(controlId: string, value: string | boolean): Promise<void> {
    const c = find(controlId);
    if (!c) return;
    const el = lookup(c.el);
    if (untouchable(el, offLimits())) return;
    // Setting puts a ring on and may scroll there. A change taken back should do neither.
    if (value !== (await capture(controlId))) {
      if (typeof value === 'boolean') await applyToggle(c, el, value);
      else if (c.set) await c.set(value);
      else if (el instanceof HTMLSelectElement && !c.get) {
        // Two options can share a text, so go by the value that was captured.
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el) writeValue(el, value);
    }
    const ring = ringTarget(c, lookup(c.el));
    if (ring) {
      ring.removeAttribute(TOUCHED);
      touched.delete(ring);
    }
  }

  async function target(controlId: string | null): Promise<void> {
    targeted?.removeAttribute(TARGET);
    targeted = null;
    const c = controlId ? find(controlId) : null;
    if (!c) return;
    const el = lookup(c.target) ?? ringTarget(c, lookup(c.el));
    if (!el) return;
    ensureStyle();
    el.setAttribute(TARGET, '');
    targeted = el;
    bringIntoView(el);
  }

  async function fill(controlId: string, value: string): Promise<void> {
    const c = find(controlId);
    if (!c) return;
    if (c.kind === 'toggle') return setToggle(controlId, /^(on|true|yes|1)$/i.test(String(value).trim()));
    const el = lookup(c.el);
    if (untouchable(el, offLimits())) return;
    const text = typeof value === 'string' ? value : String(value ?? '');
    if (c.set) await c.set(text);
    else if (el) writeValue(el, text);
    touch(c);
  }

  async function setToggle(controlId: string, on: boolean): Promise<void> {
    const c = find(controlId);
    if (!c) return;
    const el = lookup(c.el);
    if (untouchable(el, offLimits())) return;
    await applyToggle(c, el, on);
    touch(c);
  }

  async function applyToggle(c: DomControl, el: Element | null, on: boolean): Promise<void> {
    if (c.set) {
      await c.set(on);
    } else if (el) {
      if (isCheck(el)) {
        if (el.checked !== on) {
          el.checked = on;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (isOn(el) !== on) {
        (el as HTMLElement).click();
      }
    }
  }

  /** Values of the fields, choices and toggles on the control's page: what a save would carry. */
  function pageValues(c: DomControl): { label: string; value: string }[] {
    const page = idKey(c.page);
    return controlList()
      .filter((k) => idKey(k.page) === page && k.kind !== 'button' && idKey(k.id) !== idKey(c.id))
      .map((k) => {
        const el = lookup(k.el);
        return { label: clean(k.label, 80), value: untouchable(el, offLimits()) ? '' : clean(controlValue(k, el) ?? '', 200) };
      });
  }

  async function describe(controlId: string): Promise<ApprovalInfo> {
    const c = find(controlId);
    if (!c) return { title: 'This control is no longer here.', detail: '', snap: `missing:${idKey(controlId)}` };
    const own = c.describe ? await c.describe() : {};
    const values = pageValues(c);
    const why = notReady(c, lookup(c.el));
    const fallbackDetail = [clean(c.about, 240), ...values.filter((v) => v.value).map((v) => `${v.label}: ${v.value}.`)].filter(Boolean).join(' ');
    const info: ApprovalInfo = {
      title: clean(own?.title, 200) || `${clean(c.label, 160)}?`,
      detail: own?.detail != null ? clean(own.detail, 600) : clip(fallbackDetail, 600),
      snap: own?.snap != null ? String(own.snap) : JSON.stringify([values.map((v) => v.value), controlValue(c, lookup(c.el)) ?? '', why]),
    };
    if (own?.askLine) info.askLine = clean(own.askLine, 200);
    if (own?.noLine) info.noLine = clean(own.noLine, 200);
    if (own?.confirmLabel) info.confirmLabel = clean(own.confirmLabel, 32);
    return info;
  }

  async function run(controlId: string): Promise<RunOutcome | void> {
    const c = find(controlId);
    if (!c) return undefined;
    const el = lookup(c.el);
    if (untouchable(el, offLimits())) return undefined;
    runningId = idKey(c.id);
    try {
      if (c.run) return (await c.run()) ?? undefined;
      if (el) (el as HTMLElement).click();
      return undefined;
    } finally {
      runningId = '';
      clearRings();
    }
  }

  /* ---- moving around ---- */

  async function settle(pageId: string): Promise<void> {
    const want = idKey(pageId);
    const t0 = Date.now();
    while (current() !== want && Date.now() - t0 < SETTLE_MS) await frame(win);
    await frame(win);
    await frame(win);
  }

  async function go(pageId: string): Promise<void> {
    observe(current());
    undone = [];
    await config.go(idKey(pageId));
    await settle(pageId);
    observe(current());
  }

  async function back(): Promise<boolean> {
    if (config.back) return !!(await config.back());
    const here = current();
    while (stack.length) {
      const prev = stack.pop()!;
      if (prev === here) continue;
      await config.go(prev);
      await settle(prev);
      seen = current();
      undone.push(here);
      return true;
    }
    return config.browse?.('back') ?? false;
  }

  async function forward(): Promise<boolean> {
    observe(current());
    const next = undone.pop();
    if (!next) return config.browse?.('forward') ?? false;
    const rest = undone;
    await go(next);
    undone = rest;
    return true;
  }

  function scroller(): Element {
    return lookup(config.scroller) ?? doc.scrollingElement ?? doc.documentElement;
  }

  function scrollTo(top: number): boolean {
    const sc = scroller();
    const isDoc = sc === doc.scrollingElement || sc === doc.documentElement || sc === doc.body;
    const view = isDoc ? win.innerHeight : sc.clientHeight;
    const max = Math.max(0, sc.scrollHeight - view);
    const target = Math.max(0, Math.min(max, Math.round(top)));
    const before = isDoc ? win.scrollY : sc.scrollTop;
    if (Math.abs(target - before) < 2) return false;
    const behavior: ScrollBehavior = reduced() ? 'auto' : 'smooth';
    if (isDoc) win.scrollTo({ top: target, behavior });
    else sc.scrollTo({ top: target, behavior });
    return true;
  }

  async function scroll(cmd: ScrollCommand): Promise<boolean> {
    const sc = scroller();
    const isDoc = sc === doc.scrollingElement || sc === doc.documentElement || sc === doc.body;
    const now = isDoc ? win.scrollY : sc.scrollTop;
    const view = isDoc ? win.innerHeight : sc.clientHeight;
    const top = isDoc ? 0 : sc.getBoundingClientRect().top;
    switch (cmd.kind) {
      case 'by':
        return scrollTo(now + cmd.pages * view * 0.8);
      case 'top':
        return scrollTo(0);
      case 'bottom':
        return scrollTo(sc.scrollHeight);
      default: {
        const heads = headingsIn(rootEl(), offLimits());
        if (!heads.length) return false;
        // A band under the app's own sticky header counts as the top of the view.
        const band = top + 88;
        const ys = heads.map((h) => h.getBoundingClientRect().top - band);
        let index = -1;
        if (cmd.kind === 'next-section') index = ys.findIndex((y) => y > 8);
        else if (cmd.kind === 'previous-section') {
          for (let i = ys.length - 1; i >= 0; i--) if (ys[i]! < -8) { index = i; break; }
        } else index = cmd.index;
        const h = heads[index];
        if (!h) return false;
        return scrollTo(now + h.getBoundingClientRect().top - band);
      }
    }
  }

  async function reveal(passageId: string, page?: string): Promise<boolean> {
    const id = passageKey(passageId);
    const want = page ? idKey(page) : lastTexts.get(id)?.page;
    if (want && want !== current()) await go(want);
    const root = rootEl();
    let el: Element | null = readMarked(root, offLimits(), prefixHere()).find((m) => m.id === id)?.el ?? null;
    if (!el && reading && reading.page === current()) el = reading.reading.elementFor(id);
    // A page that was only read beforehand has no reading of its own yet.
    if (!el) el = locate(id, { start: 0, end: lastTexts.get(id)?.text.length ?? 0 })?.startContainer.parentElement ?? null;
    if (!el) return false;
    ensureStyle();
    bringIntoView(el);
    win.clearTimeout(flashTimers.get(el));
    el.setAttribute(FLASH, '');
    flashTimers.set(
      el,
      win.setTimeout(() => {
        el?.removeAttribute(FLASH);
        if (el) flashTimers.delete(el);
      }, 1400),
    );
    return true;
  }

  function destroy(): void {
    clearRings();
    void target(null);
    for (const [el, t] of flashTimers) {
      win.clearTimeout(t);
      el.removeAttribute(FLASH);
    }
    flashTimers.clear();
    styleEl?.remove();
    styleEl = null;
    if (ownMarks) marks.destroy();
  }

  const adapter: DomAdapter = {
    marks,
    here: current,
    bring,
    snapshot,
    go,
    highlight,
    ink,
    clearMarks,
    fill,
    setToggle,
    describe,
    run,
    capture,
    restore,
    target,
    scroll,
    back,
    forward,
    reveal,
    pointAt,
    pointStep,
    point,
    running: (controlId) => runningId !== '' && runningId === idKey(controlId),
    destroy,
  };
  if (config.showView) {
    const show = config.showView;
    adapter.showView = async (view) => {
      await show(view);
    };
  }
  return adapter;
}
