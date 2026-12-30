import { linkAction, pageUrl, staysHere } from './links';
import type { PageInfo, Passage, Snapshot, TextRange } from '../types';

/*
 * The page reader. It runs inside a content script on pages nobody here controls, so it reads and
 * never writes, never throws, and stops early on huge pages.
 *
 * One walk over the DOM, in document order. Each element's computed style and box are read once,
 * when the walk enters it. Text goes to a "collector" owned by its nearest block. Table rows,
 * list items and headings own one collector for everything inside them, so a row reads as one
 * passage with its cells joined by " | ". Joiners are in the passage text but belong to no node.
 */

export interface ReadPageOptions {
  /** Where to read. Default: the body. */
  root?: Element;
  /** Page id written on every passage. Default "here". */
  page?: string;
  /** Passage id prefix. Default "P", giving P1, P2, ... */
  prefix?: string;
  /** CSS selectors that are never read. Open Idiom's own UI and [data-openidiom="off"] are always skipped. */
  offLimits?: string[];
  /** A block longer than this splits at sentence ends. Default 600. */
  maxPassageChars?: number;
  /** Default 800. On a long page the passages kept are the ones around the screen. */
  maxPassages?: number;
}

export interface PageReading {
  passages: Passage[];
  /** Heading elements in document order. */
  headings: Element[];
  /** Ids of passages whose first block meets the viewport. */
  inView: string[];
  /** Maps passage offsets back to the DOM. Null when the passage is unknown or its text changed or left the page. */
  rangeFor(passageId: string, range: TextRange): Range | null;
  /** The block of the passage's first text. */
  elementFor(passageId: string): Element | null;
}

export interface CollectLinksOptions {
  root?: Element;
  /** Default 40. */
  max?: number;
  /** Count links such as "#/deals" and "#deals" as pages, for an app whose router uses the fragment. Default false. */
  hashPages?: boolean;
}

/* ------------------------------------------------------------------ */
/* Internals                                                           */
/* ------------------------------------------------------------------ */

interface Seg {
  node: Text;
  /** Offset in the passage text. */
  start: number;
  /** Offset in the text node. */
  offset: number;
  length: number;
  /** Nearest block-level element of the text node. */
  block: Element;
  /** Where that block was when it was read: -1 above the screen, 0 on it, 1 below or beside it. */
  where: number;
}

interface Raw { text: string; segs: Seg[] }

type Kind = 'block' | 'row' | 'item' | 'heading';

interface Frame {
  el: Element;
  /** Element whose collector takes text found directly in this frame. */
  owner: Element;
  kind: Kind;
  /** Heading level of the owner, 0 when it is not a heading. */
  level: number;
  block: Element;
  where: number;
  visible: boolean;
  /** Direct text is not drawn (a zero-size inline box that still has element children). */
  mute: boolean;
  chrome: boolean;
  /** Inside article, aside, main, nav or section, where header and footer are not page chrome. */
  scoped: boolean;
  closedDetails: boolean;
  /** A shadow host or custom element: text right inside it shows only when a slot takes it. */
  host: boolean;
  /** Headings as they were before this sectioning element, put back when it ends. */
  saved: string[] | null;
  /** This element owns a collector. */
  opened: boolean;
  /** A block that joined its container's collector. */
  absorbed: boolean;
}

interface Collector extends Raw {
  owner: Element;
  kind: Kind;
  level: number;
  joiner: string;
  /** 0 none, 1 space or line break, 2 list item, 3 table cell. */
  strength: number;
  chrome: boolean;
  heading: string;
}

interface Out extends Raw {
  heading?: string;
  chrome: boolean;
}

interface Reading {
  passages: Passage[];
  segs: Seg[][];
  texts: string[];
  byId: Map<string, number>;
  nodes: Map<Text, number[]> | null;
}

const READINGS = new WeakMap<PageReading, Reading>();

const DEFAULT_PAGE = 'here';
const DEFAULT_PREFIX = 'P';
const DEFAULT_MAX_CHARS = 600;
const DEFAULT_MAX_PASSAGES = 800;
/** Stop collecting text after about this many characters. */
const TEXT_BUDGET = 400_000;
/** A hard stop for pages made of very many empty elements. */
const MAX_ELEMENTS = 250_000;
/** List items up to this long merge with their neighbours. */
const SHORT_ITEM = 80;
const HEADING_CHARS = 160;
const SELECTION_CHARS = 1000;
const LINK_NAME_CHARS = 60;

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'frame', 'frameset', 'object', 'embed',
  'video', 'audio', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'input', 'img', 'picture', 'head',
  'title', 'meta', 'link', 'base',
]);
const SCOPING_TAGS = new Set(['article', 'aside', 'main', 'nav', 'section']);
const CHROME_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary']);
const SCOPING_ROLES = new Set(['main', 'article', 'region', 'navigation', 'complementary']);
const CELL_ROLES = new Set(['cell', 'gridcell', 'columnheader', 'rowheader']);
const ALWAYS_OFF = '[data-openidiom-ui],[data-openidiom="off"]';

const HAS_WORD = /[\p{L}\p{N}]/u;
const NOT_SPACE = /\S/;
const SENTENCE_END = /[.!?\u2026]+["'\u2019\u201d)\]]*(?=\s)|[\u3002\uff01\uff1f]+["'\u2019\u201d)\]\u300d\u300f]*/g;
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'e.g', 'i.e', 'etc', 'no', 'inc', 'ltd', 'co', 'jr', 'sr', 'approx', 'fig', 'vol']);

function isSpaceCode(code: number): boolean {
  return (
    (code >= 9 && code <= 13) || code === 32 || code === 0xa0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200b) || code === 0x2028 || code === 0x2029 ||
    code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff
  );
}

function isInlineDisplay(display: string): boolean {
  return display.startsWith('inline') || display === 'math' || display.startsWith('ruby') || display === 'contents';
}

function intOr(value: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return n < lo ? lo : n > hi ? hi : n;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Cuts to max UTF-16 units without splitting a surrogate pair. */
function cutTo(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return s.slice(0, end).trimEnd();
}

/** Keeps only the selectors the browser accepts, so one bad selector cannot stop the read. */
function validSelectors(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const probe = typeof document !== 'undefined' ? document.createDocumentFragment() : null;
  for (const raw of list.slice(0, 200)) {
    if (typeof raw !== 'string') continue;
    const sel = raw.trim();
    if (!sel || !probe) continue;
    try {
      probe.querySelector(sel);
      out.push(sel);
    } catch {
      // Not a selector this browser understands.
    }
  }
  return out;
}

function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

/** First index whose segment ends after pos. */
function segAfter(segs: Seg[], pos: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const s = segs[mid]!;
    if (s.start + s.length > pos) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Last index whose segment starts before pos, or -1. */
function segBefore(segs: Seg[], pos: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid]!.start < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * The part of a raw passage between a and b, without whitespace or joiner characters at either
 * end. Null when nothing that belongs to a node is left.
 */
function cut(raw: Raw, a: number, b: number): Raw | null {
  const { text, segs } = raw;
  let s = -1;
  let si = -1;
  for (let i = segAfter(segs, a); i < segs.length; i++) {
    const g = segs[i]!;
    if (g.start >= b) break;
    const to = Math.min(b, g.start + g.length);
    for (let p = Math.max(a, g.start); p < to; p++) {
      if (!isSpaceCode(text.charCodeAt(p))) { s = p; break; }
    }
    if (s >= 0) { si = i; break; }
  }
  if (s < 0) return null;
  let e = -1;
  let ei = -1;
  for (let j = segBefore(segs, b); j >= si; j--) {
    const g = segs[j]!;
    const from = Math.max(a, g.start, s);
    for (let p = Math.min(b, g.start + g.length) - 1; p >= from; p--) {
      if (!isSpaceCode(text.charCodeAt(p))) { e = p + 1; break; }
    }
    if (e >= 0) { ei = j; break; }
  }
  if (e < 0) return null;
  const out: Seg[] = [];
  for (let k = si; k <= ei; k++) {
    const g = segs[k]!;
    const from = Math.max(g.start, s);
    const to = Math.min(g.start + g.length, e);
    if (to <= from) continue;
    out.push({ node: g.node, start: from - s, offset: g.offset + (from - g.start), length: to - from, block: g.block, where: g.where });
  }
  return { text: text.slice(s, e), segs: out };
}

function isAbbreviation(text: string, dot: number): boolean {
  if (text[dot] !== '.') return false;
  let i = dot;
  while (i > 0 && !isSpaceCode(text.charCodeAt(i - 1))) i--;
  const word = text.slice(i, dot).toLowerCase().replace(/^[("'\u2018\u201c[]+/, '');
  return word.length === 1 || ABBREVIATIONS.has(word);
}

/** Where a long text splits: the last sentence end that fits, else the last space, else the limit. */
function cutPoints(text: string, max: number): number[] {
  const cuts: number[] = [];
  const len = text.length;
  let pos = 0;
  while (len - pos > max) {
    const limit = pos + max;
    let best = -1;
    // Search this piece only, so a long text with no sentence ends is not scanned again for every piece.
    const piece = text.slice(pos, Math.min(len, limit + 1));
    SENTENCE_END.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SENTENCE_END.exec(piece)) !== null) {
      const end = pos + m.index + m[0].length;
      if (end > limit) break;
      if (end > pos && !isAbbreviation(text, pos + m.index)) best = end;
      if (m[0].length === 0) SENTENCE_END.lastIndex++;
    }
    if (best < 0) {
      for (let p = limit; p > pos + (max >> 1); p--) {
        if (isSpaceCode(text.charCodeAt(p - 1))) { best = p; break; }
      }
    }
    if (best < 0) {
      best = limit;
      const code = text.charCodeAt(best - 1);
      if (code >= 0xd800 && code <= 0xdbff) best--;
    }
    if (best <= pos) best = limit;
    cuts.push(best);
    pos = best;
  }
  return cuts;
}

/** Text right inside a shadow host is drawn only through a slot; a closed root hides which, so ask the layout. */
function slotted(node: Text, host: Element): boolean {
  if (node.assignedSlot) return true;
  if (host.shadowRoot) return false;
  const r = node.ownerDocument.createRange();
  r.selectNodeContents(node);
  return r.getClientRects().length > 0;
}

function emptyReading(): PageReading {
  const reading: PageReading = {
    passages: [],
    headings: [],
    inView: [],
    rangeFor: () => null,
    elementFor: () => null,
  };
  READINGS.set(reading, { passages: [], segs: [], texts: [], byId: new Map(), nodes: null });
  return reading;
}

function passageKey(id: unknown): string {
  if (typeof id !== 'string' && typeof id !== 'number') return '';
  return String(id).slice(0, 64).replace(/[[\]\s]/g, '').toUpperCase();
}

/* ------------------------------------------------------------------ */
/* readPage                                                            */
/* ------------------------------------------------------------------ */

/**
 * Reads the visible text of the page as numbered passages in document order.
 * Never throws: a page it cannot read gives an empty reading.
 */
export function readPage(opts: ReadPageOptions = {}): PageReading {
  try {
    return read(opts ?? {});
  } catch {
    return emptyReading();
  }
}

function read(opts: ReadPageOptions): PageReading {
  if (typeof document === 'undefined') return emptyReading();
  const doc = document;
  const root = opts.root ?? doc.body ?? doc.documentElement;
  if (!root || root.nodeType !== 1 || !root.isConnected) return emptyReading();
  const view = root.ownerDocument.defaultView ?? window;

  const page = typeof opts.page === 'string' && opts.page.trim() ? opts.page.trim() : DEFAULT_PAGE;
  const prefix = (typeof opts.prefix === 'string' ? opts.prefix : '').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || DEFAULT_PREFIX;
  const maxChars = intOr(opts.maxPassageChars, DEFAULT_MAX_CHARS, 40, 100_000);
  const maxPassages = intOr(opts.maxPassages, DEFAULT_MAX_PASSAGES, 1, 100_000);
  const offSel = validSelectors(opts.offLimits).join(',');
  const vw = view.innerWidth || doc.documentElement.clientWidth || 0;
  const vh = view.innerHeight || doc.documentElement.clientHeight || 0;

  if (matches(root, ALWAYS_OFF) || root.closest(ALWAYS_OFF) || (offSel && root.closest(offSel))) return emptyReading();

  const out: Out[] = [];
  const headings: Element[] = [];
  const complexRows = new Set<Element>();
  const brokenItems = new Set<Element>();
  const headingStack: string[] = ['', '', '', '', '', '', ''];
  let currentHeading = '';
  let cur: Collector | null = null;
  let group: (Out & { list: Element | null }) | null = null;
  let budget = TEXT_BUDGET;
  let elements = 0;
  let stopped = false;
  /** Passages already out when the first passage that is not above the screen came. */
  let reach = -1;
  const tail = Math.ceil(maxPassages * 0.75);
  const keepAbove = (maxPassages >> 2) + 8;

  /* ---- passages out ---- */

  function push(raw: Raw, heading: string, chrome: boolean): void {
    if (reach < 0 && raw.segs[0]!.where >= 0) reach = out.length;
    const item: Out = { text: raw.text, segs: raw.segs, chrome };
    if (heading) item.heading = heading;
    out.push(item);
    // Far above the screen only the last few passages can be kept, so the rest give their text back.
    if (reach < 0 && out.length >= 2 * keepAbove + 64) {
      for (const o of out.splice(0, out.length - keepAbove)) budget += o.text.length;
    }
  }

  function flushGroup(): void {
    if (!group) return;
    const g = group;
    group = null;
    push(g, g.heading ?? '', g.chrome);
  }

  function emit(c: Collector): void {
    flushGroup();
    const cuts = c.text.length > maxChars ? cutPoints(c.text, maxChars) : [];
    let a = 0;
    for (let i = 0; i <= cuts.length; i++) {
      const b = i < cuts.length ? cuts[i]! : c.text.length;
      const piece = cut(c, a, b);
      a = b;
      if (piece && HAS_WORD.test(piece.text)) push(piece, c.heading, c.chrome);
    }
  }

  function addItem(t: Raw, c: Collector): void {
    const list = c.owner.parentElement;
    if (group && group.list === list && group.text.length + 3 + t.text.length <= maxChars) {
      const at = group.text.length + 3;
      group.text += ' \u2022 ' + t.text;
      for (const s of t.segs) group.segs.push({ ...s, start: s.start + at });
      return;
    }
    flushGroup();
    group = { text: t.text, segs: t.segs.slice(), chrome: c.chrome, list };
    if (c.heading) group.heading = c.heading;
  }

  function emitHeading(c: Collector): void {
    flushGroup();
    const t = cut(c, 0, c.text.length);
    if (!t || !HAS_WORD.test(t.text)) return;
    const level = c.level >= 1 && c.level <= 6 ? c.level : 2;
    let parent = '';
    for (let l = level - 1; l >= 1; l--) {
      if (headingStack[l]) { parent = headingStack[l]!; break; }
    }
    if (t.text.length > maxChars) emit({ ...c, heading: parent });
    else push(t, parent, c.chrome);
    const name = cutTo(collapse(t.text), HEADING_CHARS);
    headingStack[level] = name;
    for (let l = level + 1; l <= 6; l++) headingStack[l] = '';
    currentHeading = name;
    headings.push(c.owner);
  }

  function flush(): void {
    const c = cur;
    if (!c) return;
    cur = null;
    if (!c.segs.length || !HAS_WORD.test(c.text)) return;
    if (c.kind === 'heading') { emitHeading(c); return; }
    if (c.kind === 'item' && !brokenItems.has(c.owner)) {
      const t = cut(c, 0, c.text.length);
      if (!t) return;
      if (t.text.length <= SHORT_ITEM) { addItem(t, c); return; }
    }
    emit(c);
  }

  /* ---- the walk ---- */

  function open(p: Frame): Collector {
    return {
      owner: p.owner, kind: p.kind, level: p.level, text: '', segs: [], joiner: '', strength: 0,
      chrome: p.chrome, heading: currentHeading,
    };
  }

  function join(owner: Element, joiner: string, strength: number): void {
    if (!cur || cur.owner !== owner || !cur.text.length) return;
    if (strength > cur.strength) {
      cur.joiner = joiner;
      cur.strength = strength;
    } else if (strength === 3 && cur.strength === 3) {
      // The cell before was empty: keep its place so columns still line up.
      cur.joiner += '| ';
    }
  }

  function text(node: Text, p: Frame): void {
    if (!p.visible || p.mute || p.closedDetails) return;
    const data = node.data;
    const n = data.length;
    if (!n) return;
    if (p.host && NOT_SPACE.test(data) && !slotted(node, p.el)) return;
    if (cur && cur.owner !== p.owner) flush();
    const blank = !NOT_SPACE.test(data);
    if (!cur) {
      if (blank) return;
      cur = open(p);
    } else if (blank && (cur.strength > 0 || !cur.text.length)) {
      return;
    }
    if (cur.strength > 0) {
      if (cur.text.length) cur.text += cur.joiner;
      cur.joiner = '';
      cur.strength = 0;
    }
    const take = n <= budget ? n : budget;
    if (take <= 0) { stopped = true; return; }
    cur.segs.push({ node, start: cur.text.length, offset: 0, length: take, block: p.block, where: p.where });
    cur.text += take === n ? data : data.slice(0, take);
    budget -= take;
    if (budget <= 0) stopped = true;
  }

  function enter(el: Element, p: Frame): Frame | null {
    const tag = el.localName;
    if (tag === 'br') {
      join(p.owner, '\n', 1);
      return null;
    }
    if (SKIP_TAGS.has(tag)) return null;
    if (p.closedDetails && tag !== 'summary') return null;
    if (el.hasAttribute('hidden') || el.hasAttribute('inert') || el.hasAttribute('data-openidiom-ui')) return null;
    const hiddenAttr = el.getAttribute('aria-hidden');
    if (hiddenAttr !== null && hiddenAttr.trim().toLowerCase() === 'true') return null;
    if (el.getAttribute('data-openidiom') === 'off') return null;
    if (offSel && matches(el, offSel)) return null;

    const cs = view.getComputedStyle(el);
    const display = cs.display;
    if (!display || display === 'none') return null;
    if (cs.contentVisibility === 'hidden') return null;
    const contents = display === 'contents';
    const inline = isInlineDisplay(display);
    let mute = false;
    let where = p.where;
    if (!contents) {
      const rects = el.getClientRects();
      if (rects.length === 0) return null;
      const box = rects.length === 1 ? rects[0]! : el.getBoundingClientRect();
      const w = box.width;
      const h = box.height;
      const clipX = cs.overflowX !== 'visible';
      const clipY = cs.overflowY !== 'visible';
      if ((h === 0 && clipY) || (w === 0 && clipX) || (w <= 1 && h <= 1 && (clipX || clipY))) return null;
      if (w === 0 && h === 0) {
        if (inline) {
          if (!el.firstElementChild) return null;
          mute = true;
        }
      }
      if (!inline) {
        where = box.bottom <= 0 ? -1 : box.top < vh && box.right > 0 && box.left < vw ? 0 : 1;
      }
    }

    const role = el.getAttribute('role');
    let level = 0;
    if (tag.length === 2 && tag.charCodeAt(0) === 104 && tag.charCodeAt(1) >= 49 && tag.charCodeAt(1) <= 54) {
      level = tag.charCodeAt(1) - 48;
    } else if (role === 'heading') {
      const n = parseInt(el.getAttribute('aria-level') ?? '', 10);
      level = n >= 1 && n <= 6 ? n : 2;
    }
    // A list item styled inline (an old-style menu) still reads as an item.
    const isBlock = level > 0 || !inline || tag === 'li';
    const scoped = p.scoped || SCOPING_TAGS.has(tag) || (role !== null && SCOPING_ROLES.has(role));
    const chrome =
      p.chrome || tag === 'nav' || tag === 'aside' ||
      ((tag === 'header' || tag === 'footer') && !p.scoped) ||
      (role !== null && CHROME_ROLES.has(role));
    const visible = cs.visibility === 'visible';
    const closedDetails = tag === 'details' && !el.hasAttribute('open');
    const host = !!el.shadowRoot || tag.includes('-');
    const saved = SCOPING_TAGS.has(tag) ? [...headingStack, currentHeading] : null;

    if (!isBlock) {
      return {
        el, owner: p.owner, kind: p.kind, level: p.level, block: p.block, where: p.where, visible, mute, chrome, scoped,
        closedDetails, host, saved, opened: false, absorbed: false,
      };
    }

    const block = contents ? p.block : el;
    const isRow = tag === 'tr' || display === 'table-row' || role === 'row';
    const isCell = tag === 'td' || tag === 'th' || display === 'table-cell' || (role !== null && CELL_ROLES.has(role));
    const isItem = tag === 'li' || role === 'listitem';

    let absorb = false;
    let joiner = ' ';
    let strength = 1;
    if (p.kind === 'heading') {
      absorb = true;
    } else if (p.kind === 'row' && !complexRows.has(p.owner)) {
      if (isRow || level > 0) {
        complexRows.add(p.owner);
      } else {
        absorb = true;
        if (isCell) { joiner = ' | '; strength = 3; } else if (isItem) { joiner = ' \u2022 '; strength = 2; }
      }
    } else if (p.kind === 'item') {
      if (isItem || isRow || level > 0) brokenItems.add(p.owner);
      else absorb = true;
    }

    if (absorb) {
      join(p.owner, joiner, strength);
      return {
        el, owner: p.owner, kind: p.kind, level: p.level, block, where, visible, mute, chrome, scoped, closedDetails, host,
        saved, opened: false, absorbed: true,
      };
    }

    flush();
    const kind: Kind = isRow ? 'row' : level > 0 ? 'heading' : isItem ? 'item' : 'block';
    return {
      el, owner: el, kind, level, block, where, visible, mute, chrome, scoped, closedDetails, host, saved, opened: true,
      absorbed: false,
    };
  }

  function exit(f: Frame): void {
    if (f.opened) flush();
    else if (f.absorbed) join(f.owner, ' ', 1);
    if (f.saved) {
      // What follows an article or an aside does not sit under the headings inside it.
      for (let l = 0; l < headingStack.length; l++) headingStack[l] = f.saved[l]!;
      currentHeading = f.saved[headingStack.length]!;
    }
  }

  const top: Frame = {
    el: root, owner: root, kind: 'block', level: 0, block: root, where: 0, visible: true, mute: false,
    chrome: !!root.parentElement?.closest('nav,aside,[role="navigation"],[role="complementary"]'),
    scoped: !!root.parentElement?.closest('article,aside,main,nav,section'),
    closedDetails: false, host: false, saved: null, opened: false, absorbed: false,
  };
  const first = enter(root, top);
  if (!first) return emptyReading();

  const stack: Frame[] = [first];
  let node: Node | null = root.firstChild;
  while (stack.length) {
    if (stopped) break;
    if (node) {
      const type = node.nodeType;
      if (type === 3) {
        text(node as Text, stack[stack.length - 1]!);
        node = node.nextSibling;
        continue;
      }
      if (type === 1) {
        if (++elements > MAX_ELEMENTS) break;
        if (out.length >= maxPassages && reach >= 0 && out.length - reach >= tail) break;
        const f = enter(node as Element, stack[stack.length - 1]!);
        if (f) {
          stack.push(f);
          node = node.firstChild;
          continue;
        }
      }
      node = node.nextSibling;
      continue;
    }
    const done = stack.pop()!;
    exit(done);
    node = done.el === root ? null : done.el.nextSibling;
  }
  flush();
  flushGroup();

  /* ---- keep the passages around the screen, number them ---- */

  let kept = out;
  if (out.length > maxPassages) {
    let anchor = out.findIndex((o) => o.segs[0]!.where === 0);
    if (anchor < 0) anchor = reach >= 0 ? reach : 0;
    const startAt = Math.max(0, Math.min(out.length - maxPassages, anchor - (maxPassages >> 2)));
    kept = out.slice(startAt, startAt + maxPassages);
  }

  const passages: Passage[] = [];
  const inView: string[] = [];
  const state: Reading = { passages, segs: [], texts: [], byId: new Map(), nodes: null };
  kept.forEach((o, i) => {
    const id = prefix + (i + 1);
    const seen = o.segs[0]!.where === 0;
    const bias = (seen ? 1 : 0) - (o.chrome ? 1 : 0);
    const p: Passage = { id, page, text: o.text };
    if (o.heading) p.heading = o.heading;
    if (bias) p.bias = bias;
    passages.push(p);
    if (seen) inView.push(id);
    state.segs.push(o.segs);
    state.texts.push(o.text);
    state.byId.set(id, i);
  });

  const reading: PageReading = {
    passages,
    headings,
    inView,
    rangeFor: (passageId, range) => rangeFor(state, passageId, range),
    elementFor: (passageId) => {
      try {
        const i = state.byId.get(passageKey(passageId));
        const block = i === undefined ? undefined : state.segs[i]![0]?.block;
        return block && block.isConnected ? block : null;
      } catch {
        return null;
      }
    },
  };
  READINGS.set(reading, state);
  return reading;
}

function rangeFor(state: Reading, passageId: string, range: TextRange): Range | null {
  try {
    const i = state.byId.get(passageKey(passageId));
    if (i === undefined || !range || typeof range !== 'object') return null;
    const segs = state.segs[i]!;
    const text = state.texts[i]!;
    let start = Number(range.start);
    let end = Number(range.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    start = Math.max(0, Math.min(text.length, Math.floor(start)));
    end = Math.max(0, Math.min(text.length, Math.floor(end)));
    if (end <= start) return null;
    // An offset inside a joiner snaps: the start forward to the next segment, the end back to the last one.
    const a = segAfter(segs, start);
    const b = segBefore(segs, end);
    if (a >= segs.length || b < a) return null;
    for (let k = a; k <= b; k++) {
      const g = segs[k]!;
      if (!g.node.isConnected || g.node.data.substr(g.offset, g.length) !== text.substr(g.start, g.length)) return null;
    }
    const sg = segs[a]!;
    const eg = segs[b]!;
    const sOff = sg.offset + Math.max(0, start - sg.start);
    const eOff = eg.offset + Math.min(eg.length, end - eg.start);
    const r = sg.node.ownerDocument.createRange();
    r.setStart(sg.node, sOff);
    r.setEnd(eg.node, eOff);
    return r.collapsed ? null : r;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* readSelection                                                       */
/* ------------------------------------------------------------------ */

/** Text nodes the range touches, in document order, up to limit. */
function textNodesIn(range: Range, limit: number): Text[] {
  const out: Text[] = [];
  const sc = range.startContainer;
  if (sc.nodeType === 3 && sc === range.endContainer) return [sc as Text];
  const rootNode = range.commonAncestorContainer;
  const doc = rootNode.ownerDocument ?? (rootNode as Document);
  const walker = doc.createTreeWalker(rootNode, 4);
  let n: Node | null;
  if (sc.nodeType === 3) {
    walker.currentNode = sc;
    n = sc;
  } else {
    const child = sc.childNodes[range.startOffset];
    if (child) {
      walker.currentNode = child;
      n = child.nodeType === 3 ? child : walker.nextNode();
    } else {
      let next: Node | null = sc;
      while (next && next !== rootNode && !next.nextSibling) next = next.parentNode;
      if (!next || next === rootNode) return out;
      walker.currentNode = next.nextSibling!;
      n = next.nextSibling!.nodeType === 3 ? next.nextSibling : walker.nextNode();
    }
  }
  while (n && out.length < limit) {
    if (!range.intersectsNode(n)) break;
    out.push(n as Text);
    n = walker.nextNode();
  }
  return out;
}

/** What the person has selected, limited to text the reading could read. */
export function readSelection(reading: PageReading): Snapshot['selection'] {
  try {
    const sel = typeof window === 'undefined' ? null : window.getSelection?.();
    return sel && sel.rangeCount > 0 && !sel.isCollapsed ? readRange(reading, sel.getRangeAt(0)) : undefined;
  } catch {
    return undefined;
  }
}

/** The text inside a range, limited to what the reading could read, and the passage it starts in. */
export function readRange(reading: PageReading, range: Range): { passage?: string; text: string } | undefined {
  try {
    const state = reading ? READINGS.get(reading) : undefined;
    if (!state || !state.passages.length) return undefined;
    if (!state.nodes) {
      const nodes = new Map<Text, number[]>();
      state.segs.forEach((segs, i) => {
        for (const g of segs) {
          const list = nodes.get(g.node);
          if (list) { if (list[list.length - 1] !== i) list.push(i); } else nodes.set(g.node, [i]);
        }
      });
      state.nodes = nodes;
    }
    let passage: string | undefined;
    let text = '';
    let last = -1;
    for (const node of textNodesIn(range, 5000)) {
      const hits = state.nodes.get(node);
      if (!hits) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.data.length;
      for (const i of hits) {
        for (const g of state.segs[i]!) {
          if (g.node !== node) continue;
          const s = Math.max(from, g.offset);
          const e = Math.min(to, g.offset + g.length);
          if (e <= s) continue;
          if (passage === undefined) passage = state.passages[i]!.id;
          if (last !== -1 && last !== i) text += ' ';
          text += node.data.slice(s, e);
          last = i;
        }
      }
      if (text.length > SELECTION_CHARS * 2) break;
    }
    const clean = cutTo(collapse(text), SELECTION_CHARS);
    if (!clean) return undefined;
    return passage ? { passage, text: clean } : { text: clean };
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ */
/* collectLinks                                                        */
/* ------------------------------------------------------------------ */

const LINKS = 'a[href],area[href]';
const NAV_LINKS = ['nav', 'header', '[role="navigation"]', '[role="banner"]']
  .map((scope) => `${scope} a[href],${scope} area[href]`)
  .join(',');
const NOT_LINKS = '[data-openidiom-ui],[data-openidiom="off"],[aria-hidden="true"],[inert]';

function linkName(el: Element): string {
  const inner = (el as HTMLElement).innerText;
  let name = collapse(typeof inner === 'string' ? inner : el.textContent ?? '');
  if (!name) name = collapse(el.getAttribute('aria-label') ?? '');
  return cutTo(name, LINK_NAME_CHARS);
}

function linkHref(el: Element): string {
  const href = (el as HTMLAnchorElement).href;
  if (typeof href === 'string') return href;
  return el.getAttribute('href') ?? '';
}

/**
 * Same-origin http and https links as pages the model may open, N1, N2, ... Links inside nav or
 * header come first, then the rest, each in document order. A link that hands over a file or
 * calls an API is an action, not a page, and is left out (see links.ts).
 */
export function collectLinks(opts: CollectLinksOptions = {}): PageInfo[] {
  const out: PageInfo[] = [];
  try {
    if (typeof document === 'undefined') return out;
    const doc = document;
    const root = opts?.root ?? doc.body ?? doc.documentElement;
    const loc = doc.location;
    if (!root || !loc) return out;
    const max = intOr(opts?.max, 40, 0, 1000);
    if (!max) return out;
    const origin = loc.origin;
    const hashPages = opts?.hashPages === true;
    const bare = (href: string): string => href.split('#')[0]!;
    const here = hashPages ? pageUrl(loc.href, doc) : bare(loc.href);
    const seen = new Set<string>([here]);
    const take = (el: Element): boolean => {
      if (el.closest(NOT_LINKS) || linkAction(el, doc.baseURI)) return false;
      const href = linkHref(el);
      if (!href) return false;
      let u: URL;
      try {
        u = new URL(href, doc.baseURI);
      } catch {
        return false;
      }
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== origin) return false;
      if (hashPages && staysHere(el, href, doc)) return false;
      const key = hashPages ? pageUrl(href, doc) : bare(u.href);
      if (seen.has(key)) return false;
      const name = linkName(el);
      if (!name) return false;
      seen.add(key);
      // What follows "?" in a fragment is the app's own business, the same as a query.
      let about = u.pathname + new URL(key).hash.split('?')[0]!;
      try {
        about = decodeURI(about);
      } catch {
        // Keep the encoded path.
      }
      out.push({ id: `N${out.length + 1}`, name, about, url: key, loaded: false });
      return out.length >= max;
    };
    for (const el of Array.from(root.querySelectorAll(NAV_LINKS))) if (take(el)) return out;
    for (const el of Array.from(root.querySelectorAll(LINKS))) if (take(el)) return out;
  } catch {
    // An odd page gives the links found so far.
  }
  return out;
}
