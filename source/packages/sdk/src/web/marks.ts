import type { Box } from '../types';
import { HAND, loadHand } from './hand';

/*
 * Marks: highlights, margin notes and ink, drawn over pages nobody here controls.
 *
 * The page's DOM is never changed for a mark. Highlights go through the CSS Custom Highlight API
 * (`::highlight(openidiom-hl)`). Notes and ink live in one overlay (`div[data-openidiom-ui]`) placed in
 * document coordinates beside the body, and one style element holds the highlight rule. Both
 * leave with destroy(). Every public method returns quietly on a range that left the page.
 */

type RGB = [number, number, number];

interface Rect { left: number; top: number; right: number; bottom: number }

interface Paint { css: string; rgb: RGB | null }

/** How a quote is marked. The person picks one, and every highlight on the page takes it. */
export const MARK_STYLES = ['highlight-circle', 'highlight', 'highlight-line', 'underline', 'circle', 'bracket', 'spotlight', 'handwriting'] as const;
export type MarkStyle = (typeof MARK_STYLES)[number];
export const DEFAULT_MARK: MarkStyle = 'highlight-circle';

/** What the marks are drawn with: a pen, and a highlighter that goes with it. */
export const INKS = {
  honey: { name: 'Honey', stroke: '#C2356F', fill: '#FFB54A' },
  aurora: { name: 'Aurora', stroke: '#6D45D6', fill: '#2DD4BF' },
  ocean: { name: 'Ocean', stroke: '#1D4ED8', fill: '#6CCBFF' },
  blossom: { name: 'Blossom', stroke: '#B4237A', fill: '#FF9EC4' },
  moss: { name: 'Moss', stroke: '#1F7A4D', fill: '#A9DB45' },
  graphite: { name: 'Graphite', stroke: '#3B4150', fill: '#C5CAD3' },
} as const;
export type InkId = keyof typeof INKS;
export const DEFAULT_INK: InkId = 'honey';

/** The drawing a style adds round the words. */
const SHAPE_OF: Partial<Record<MarkStyle, Shape>> = {
  underline: 'underline', circle: 'circle', bracket: 'bracket', 'highlight-circle': 'circle', 'highlight-line': 'underline',
};
const hasFill = (style: MarkStyle): boolean => style.startsWith('highlight');

type Shape = 'circle' | 'underline' | 'bracket';
const ROW = 'tr,[role="row"]';
type Place = 'margin' | 'row' | 'beside' | 'before' | 'above' | 'below';

interface Mark {
  kind: 'highlight' | 'ink';
  range: Range;
  /** A highlight's words when it was made. */
  words?: string;
  shape?: Shape;
  note?: string;
  /** Chosen once when the note lands; resizes keep it unless the margin gets too narrow. */
  place?: Place;
  seed: number;
  /** Ancestors whose overflow clips the quote. */
  clips: Element[];
  /** The page colour behind the quote. */
  backdrop: RGB;
  /** The note. */
  el: HTMLElement | null;
  /** The ink drawing, or the drawing a highlight's style asks for. */
  svg: SVGSVGElement | null;
  /** Fallback highlight boxes when the Highlight API is missing. */
  boxes: HTMLElement[];
  anims: Animation[];
  /** What the note or the drawing was last laid out from, so a layout that changes nothing writes nothing. */
  key?: string;
  inkKey?: string;
  noteW?: number;
  noteH?: number;
}

const NAME = 'openidiom-hl';
const SVG_NS = 'http://www.w3.org/2000/svg';
/** The highlight's opacity on a light page, and on a dark one, where light text must still read on it. */
const FILL_ALPHA = 0.5;
const FILL_ALPHA_DARK = 0.42;
const DRAW_MS = 450;
/** A margin narrower than this puts the note above the quote. */
const MARGIN_MIN = 150;
const NOTE_MAX_W = 240;
const NOTE_GAP = 14;
/** One line of a note: 20 px type at a line height of 1.15. */
const NOTE_LINE = 23;
const EDGE = 8;
/** How long after a highlight scrolls the page later highlights leave the scroll alone. */
const SETTLE_MS = 1000;
const ZERO: Box = { x: 0, y: 0, w: 0, h: 0 };
const WHITE: RGB = [255, 255, 255];
const NIGHT: RGB = [20, 22, 31];

/* ------------------------------------------------------------------ */
/* Colour                                                              */
/* ------------------------------------------------------------------ */

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n);

function channel(v: string, pct: string): number {
  const n = parseFloat(v);
  return clamp(Math.round(pct ? (n * 255) / 100 : n), 0, 255);
}

function parseColor(value: string | null | undefined): { rgb: RGB; a: number } | null {
  const s = (value ?? '').trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1]!;
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { rgb: [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)], a };
  }
  m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)\s*(?:[,/]\s*([\d.]+)(%?)\s*)?\)$/.exec(s);
  if (m) {
    const a = m[7] === undefined ? 1 : m[8] ? parseFloat(m[7]) / 100 : parseFloat(m[7]);
    return { rgb: [channel(m[1]!, m[2]!), channel(m[3]!, m[4]!), channel(m[5]!, m[6]!)], a: clamp(a, 0, 1) };
  }
  return null;
}

function luminance(c: RGB): number {
  const f = (v: number): number => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function contrast(a: RGB, b: RGB): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
}

const isDark = (c: RGB): boolean => luminance(c) < 0.22;
const rgbCss = (c: RGB, a = 1): string => (a >= 1 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`);

/** Moves the ink toward white on a dark page, or toward black on a light one, until it reads. */
function readable(ink: RGB, bg: RGB, min: number): RGB {
  if (contrast(ink, bg) >= min) return ink;
  const toward: RGB = isDark(bg) ? WHITE : [0, 0, 0];
  for (let t = 0.1; t < 0.95; t += 0.1) {
    const c = mix(ink, toward, t);
    if (contrast(c, bg) >= min) return c;
  }
  return mix(ink, toward, 0.9);
}

function validColor(s: string): boolean {
  if (!s || s.length > 120 || /[;{}<>\\]/.test(s)) return false;
  try {
    if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') return CSS.supports('color', s);
  } catch {
    return false;
  }
  return parseColor(s) !== null;
}

function paint(css: string): Paint {
  return { css, rgb: parseColor(css)?.rgb ?? null };
}

function resolveInk(value: unknown): { fill: Paint; stroke: Paint } | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  // An ink by its name or its pen color comes with its highlighter. Any other color is used for both.
  const known = Object.entries(INKS).find(([id, ink]) => id === s || ink.stroke === s.toUpperCase())?.[1];
  if (known) return { fill: paint(known.fill), stroke: paint(known.stroke) };
  if (!validColor(s)) return null;
  const p = paint(s);
  return { fill: p, stroke: p };
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

function union(rects: Rect[]): Rect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  return { left, top, right, bottom };
}

function shift(r: Rect, dx: number, dy: number): Rect {
  return { left: r.left + dx, top: r.top + dy, right: r.right + dx, bottom: r.bottom + dy };
}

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

/** The quote's boxes, one per line, in viewport pixels. Hidden text gives none. */
function lineBoxes(range: Range): Rect[] {
  const rects: Rect[] = [];
  const doc = range.startContainer.ownerDocument ?? document;
  for (const n of textNodesIn(range, 600)) {
    const s = n === range.startContainer ? range.startOffset : 0;
    const e = n === range.endContainer ? range.endOffset : n.data.length;
    if (e <= s || !/\S/.test(n.data.slice(s, e))) continue;
    const sub = doc.createRange();
    sub.setStart(n, s);
    sub.setEnd(n, e);
    const list = sub.getClientRects();
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!;
      if (r.width > 0 && r.height > 0) rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    }
    if (rects.length > 600) break;
  }
  rects.sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: Rect[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    if (last) {
      const overlap = Math.min(last.bottom, r.bottom) - Math.max(last.top, r.top);
      if (overlap >= Math.min(r.bottom - r.top, last.bottom - last.top) * 0.5) {
        last.left = Math.min(last.left, r.left);
        last.right = Math.max(last.right, r.right);
        last.top = Math.min(last.top, r.top);
        last.bottom = Math.max(last.bottom, r.bottom);
        continue;
      }
    }
    lines.push({ ...r });
  }
  return lines;
}

function alive(range: Range, doc: Document): boolean {
  const a = range.startContainer;
  const b = range.endContainer;
  return !!a && !!b && a.isConnected && b.isConnected && a.ownerDocument === doc && !range.collapsed;
}

/** Where the words of the table row a quote is in end, or null outside a table. */
function rowEnd(range: Range): number | null {
  const row = startElement(range)?.closest(ROW);
  if (!row) return null;
  const all = row.ownerDocument.createRange();
  let right = -Infinity;
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!/\S/.test((n as Text).data)) continue;
    all.selectNodeContents(n);
    for (const b of Array.from(all.getClientRects())) right = Math.max(right, b.right);
  }
  return Number.isFinite(right) ? right : null;
}

function startElement(range: Range): Element | null {
  const c = range.startContainer;
  if (c.nodeType === 1) {
    const child = c.childNodes[range.startOffset];
    return child && child.nodeType === 1 ? (child as Element) : (c as Element);
  }
  return c.parentElement;
}

/* ------------------------------------------------------------------ */
/* Hand-drawn strokes                                                  */
/* ------------------------------------------------------------------ */

function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Pt = [number, number];

/** A Catmull-Rom curve through the points, as cubic Beziers. */
function smooth(pts: Pt[]): string {
  const f = (n: number): string => n.toFixed(1);
  if (pts.length < 2) return '';
  let d = `M${f(pts[0]![0])} ${f(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[i + 2] ?? p2;
    d +=
      `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ` +
      `${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}

/**
 * A loop around the box, drawn the way a hand does: it starts just left of the top, goes round
 * anticlockwise and runs a little past where it began, outside its own start. The shape is a
 * superellipse, squarer for wide boxes so it hugs the words, sized so the box's corners stay
 * inside; the wobble only ever pushes outward, so the line never crosses the words. It stays
 * between minX and maxX.
 */
function circlePoints(u: Rect, rnd: () => number, minX: number, maxX: number): Pt[] {
  const w = u.right - u.left;
  const h = u.bottom - u.top;
  const cx = (u.left + u.right) / 2;
  const cy = (u.top + u.bottom) / 2;
  const hw = w / 2;
  const hh = h / 2;
  const n = clamp(2.2 + (0.35 * w) / Math.max(1, h), 2.4, 5);
  let a = hw + 4 + Math.min(2.5, h * 0.1);
  let b = hh + 2.5 + Math.min(3, h * 0.1);
  const v = Math.pow(hw / a, n) + Math.pow(hh / b, n);
  if (v > 0.97) {
    const k = Math.pow(v / 0.97, 1 / n);
    a *= k;
    b *= k;
  }
  a = Math.max(hw + 1, Math.min(a, cx - minX - 3, maxX - 3 - cx));
  const start = -Math.PI / 2 - 0.3 - rnd() * 0.35;
  const sweep = -(Math.PI * 2 + 0.28 + rnd() * 0.22);
  const lead = 1 + rnd();
  const flare = 2.6 + rnd();
  const f1 = 2 + Math.floor(rnd() * 2);
  const f2 = 5 + Math.floor(rnd() * 3);
  const p1 = rnd() * Math.PI * 2;
  const p2 = rnd() * Math.PI * 2;
  const w1 = 0.5 + rnd() * 0.6;
  const w2 = 0.2 + rnd() * 0.3;
  const steps = 64;
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const th = start + sweep * t;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const x = a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const y = b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    const off =
      lead * Math.max(0, 1 - t / 0.12) ** 2 +
      flare * Math.max(0, (t - 0.86) / 0.14) ** 2 +
      w1 * (0.5 + 0.5 * Math.sin(Math.PI * 2 * f1 * t + p1)) +
      w2 * (0.5 + 0.5 * Math.sin(Math.PI * 2 * f2 * t + p2));
    // Outward along the curve's normal.
    const gx = (Math.sign(x) * Math.pow(Math.abs(x / a), n - 1)) / a;
    const gy = (Math.sign(y) * Math.pow(Math.abs(y / b), n - 1)) / b;
    const gl = Math.hypot(gx, gy) || 1;
    pts.push([clamp(cx + x + (off * gx) / gl, minX + 1.5, maxX - 1.5), cy + y + (off * gy) / gl]);
  }
  return pts;
}

/** A slightly wavy stroke under one line box. */
function underlinePoints(line: Rect, rnd: () => number, minX: number, maxX: number): Pt[] {
  const x0 = Math.max(minX + 1.5, line.left - 1.5);
  const x1 = Math.min(maxX - 1.5, line.right + 2);
  const len = Math.max(1, x1 - x0);
  const y0 = line.bottom + 2 + rnd() * 1.2;
  const amp = 0.8 + rnd() * 0.6;
  const wave = 24 + rnd() * 14;
  const phase = rnd() * Math.PI * 2;
  const rise = (rnd() - 0.5) * 2.2;
  const steps = Math.max(2, Math.round(len / 10));
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = x0 + (len * i) / steps;
    const y = y0 + amp * Math.sin((Math.PI * 2 * (x - x0)) / wave + phase) + (rise * (x - x0)) / len + (rnd() - 0.5) * 0.4;
    pts.push([x, y]);
  }
  return pts;
}

/** A quote that wraps is one mark in two halves: each loop is open on the side where the words run on. */
function openLoopPoints(l: Rect, open: 'left' | 'right', rnd: () => number, minX: number, maxX: number): Pt[] {
  const h = l.bottom - l.top;
  const j = (): number => (rnd() - 0.5) * 1.2;
  const top = l.top - 3;
  const low = l.bottom + 3;
  // Drawn for a loop open on the right. The other one is its mirror image.
  const mirror = open === 'left' ? l.left + l.right : 0;
  const pts: Pt[] = [
    [l.right + 7, top + 1 + j()],
    [(l.left + l.right) / 2, top + j()],
    [l.left + 2, top + 0.4],
    [l.left - 3.4, l.top + 2],
    [l.left - 4.6, l.top + h * 0.5],
    [l.left - 3.6, l.bottom - 2],
    [l.left + 2, low - 0.4],
    [(l.left + l.right) / 2, low + 0.5 + j()],
    [l.right + 7, low + j()],
  ];
  return pts.map(([x, y]) => [clamp(open === 'left' ? mirror - x : x, minX + 1.5, maxX - 1.5), y]);
}

/** Two square brackets round the whole quote, a little uneven, as by hand. */
function bracketPoints(u: Rect, rnd: () => number, minX: number, maxX: number): Pt[][] {
  const arm = 6;
  const j = (): number => (rnd() - 0.5) * 1.2;
  const x0 = Math.max(minX + 1.5, u.left - 6);
  const x1 = Math.min(maxX - 1.5, u.right + 6);
  const top = u.top - 2;
  const low = u.bottom + 2;
  return [
    [[x0 + arm, top + j()], [x0, top], [x0 + j() * 0.5, (top + low) / 2], [x0, low], [x0 + arm, low + j()]],
    [[x1 - arm, top + j()], [x1, top], [x1 + j() * 0.5, (top + low) / 2], [x1, low], [x1 - arm, low + j()]],
  ];
}

/** Straight lines through the points, for corners that stay corners. */
const straight = (pts: Pt[]): string => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/* ------------------------------------------------------------------ */
/* Marks                                                               */
/* ------------------------------------------------------------------ */

function hasHighlights(): boolean {
  try {
    return (
      typeof CSS !== 'undefined' && !!CSS.highlights && typeof CSS.highlights.set === 'function' &&
      typeof Highlight === 'function'
    );
  } catch {
    return false;
  }
}

export class Marks {
  private readonly doc: Document | null;
  private readonly win: Window | null;
  private readonly native: boolean;
  private overlay: HTMLDivElement | null = null;
  private style: HTMLStyleElement | null = null;
  private adopted: CSSStyleSheet | null = null;
  private hl: Highlight | null = null;
  private marks: Mark[] = [];
  private fill: Paint;
  private stroke: Paint;
  /** The highlight rule is written for a dark page. */
  private darkFill = false;
  private look: MarkStyle = 'highlight';
  private notes = true;
  /** Shades the page round the quotes in the spotlight style. */
  private shade: SVGSVGElement | null = null;
  private raf = 0;
  private ro: ResizeObserver | null = null;
  private listening = false;
  private dead = false;
  /** The scroll a highlight started: later highlights in the same moment do not move the page again. */
  private settle: { until: number; finals: [Element, number, number][] } | null = null;
  private readonly onResize = (): void => this.schedule();
  private readonly onScroll = (e: Event): void => {
    if (e.target !== this.doc) this.schedule();
  };

  constructor(opts?: { ink?: string; style?: MarkStyle; notes?: boolean }) {
    this.doc = typeof document !== 'undefined' ? document : null;
    this.win = this.doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    this.native = hasHighlights();
    const ink = opts?.ink !== undefined ? resolveInk(opts.ink) : null;
    this.fill = ink?.fill ?? paint(INKS[DEFAULT_INK].fill);
    this.stroke = ink?.stroke ?? paint(INKS[DEFAULT_INK].stroke);
    if (opts?.style && MARK_STYLES.includes(opts.style)) this.look = opts.style;
    this.notes = opts?.notes !== false;
    if (!this.doc || !this.win) this.dead = true;
  }

  /**
   * Highlights the range, brings it into view and adds the margin note. Returns where the quote
   * will be once the scroll ends, in viewport pixels, clamped to the viewport. still: the page is not moved.
   */
  highlight(range: Range, note?: string, still = false): Box {
    if (this.dead || !this.usable(range)) return { ...ZERO };
    try {
      this.mount();
      const clips = clippers(range);
      const target = startElement(range);
      const backdrop = this.backdropOf(target);
      if (isDark(backdrop) !== this.darkFill) {
        this.darkFill = !this.darkFill;
        this.writeRules();
      }
      const text = typeof note === 'string' ? cutTo(note.replace(/\s+/g, ' ').trim(), 60) : '';
      const mark: Mark = {
        kind: 'highlight', range, words: range.toString(), seed: hash(range.toString().slice(0, 400)), clips, backdrop,
        el: null, svg: null, boxes: [], anims: [],
      };
      if (text) mark.note = text;
      this.dress(mark);
      const landed: { box: Rect | null } = { box: null };
      const land = (lines: Rect[], ahead: { dx: number; dy: number }): void => {
        landed.box = shift(union(lines), ahead.dx, ahead.dy);
        this.place(mark, lines, true);
      };
      if (still) land(lineBoxes(range), { dx: 0, dy: 0 });
      else this.reveal(range, target, clips, land);
      if (!landed.box) {
        this.drop(mark);
        return { ...ZERO };
      }
      this.tint(mark);
      this.marks.push(mark);
      this.placeShade();
      if (mark.svg && !reducedMotion(this.win!)) this.draw(mark);
      if (mark.el && !reducedMotion(this.win!)) {
        try {
          mark.anims.push(mark.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' }));
        } catch {
          // No Web Animations here: the note simply appears.
        }
      }
      return this.clampBox(landed.box);
    } catch {
      return { ...ZERO };
    }
  }

  /** The words that are highlighted now. */
  words(): string[] {
    if (this.marks.length) this.layout();
    return this.marks.flatMap((m) => (m.kind === 'highlight' && m.words !== undefined ? [m.words] : []));
  }

  /** Circles or underlines the range in the ink colour. Does not scroll. */
  ink(range: Range, shape: 'circle' | 'underline'): Box {
    if (this.dead || !this.usable(range)) return { ...ZERO };
    try {
      this.mount();
      const lines = lineBoxes(range);
      if (!lines.length) return { ...ZERO };
      const kind = shape === 'underline' ? 'underline' : 'circle';
      const mark: Mark = {
        kind: 'ink', range, shape: kind, seed: hash(`${kind}|${range.toString().slice(0, 400)}`), clips: clippers(range),
        backdrop: this.backdropOf(startElement(range)), el: null, svg: null, boxes: [], anims: [],
      };
      this.marks.push(mark);
      this.place(mark, lines, true);
      if (!reducedMotion(this.win!)) this.draw(mark);
      return this.clampBox(union(lines));
    } catch {
      return { ...ZERO };
    }
  }

  /** highlights: highlights and their notes. all: ink as well. */
  clear(scope: 'highlights' | 'all'): void {
    if (this.dead) return;
    try {
      const all = scope === 'all';
      const keep: Mark[] = [];
      for (const m of this.marks) {
        if (all || m.kind === 'highlight') this.drop(m);
        else keep.push(m);
      }
      this.marks = keep;
      this.placeShade();
      this.settle = null;
      if (this.hl) {
        this.hl.clear();
        if (this.native && CSS.highlights.get(NAME) === this.hl) CSS.highlights.delete(NAME);
      }
    } catch {
      // Nothing to clear on a page that changed under us.
    }
  }

  /** Handwriting is nothing but the note. */
  private noted(): boolean {
    return this.notes || this.look === 'handwriting';
  }

  /** An ink by its name, or any colour: notes and strokes take it, and so does the highlight. */
  setInk(color: string): void {
    if (this.dead) return;
    try {
      const ink = resolveInk(color);
      if (!ink) return;
      this.fill = ink.fill;
      this.stroke = ink.stroke;
      if (this.style || this.adopted) this.writeRules();
      for (const m of this.marks) this.recolor(m);
      if (this.marks.length) this.layout();
    } catch {
      // Keep the last good colour.
    }
  }

  /** Every highlight, the ones on the page too, is marked this way from now on. */
  setStyle(style: MarkStyle): void {
    if (this.dead || style === this.look || !MARK_STYLES.includes(style)) return;
    this.look = style;
    this.redress(true);
  }

  /** Whether highlights carry their margin note. */
  setNotes(on: boolean): void {
    if (this.dead || on === this.notes) return;
    this.notes = on;
    this.redress(false);
  }

  destroy(): void {
    if (this.dead) return;
    try {
      this.clear('all');
    } catch {
      // Removing the overlay below is what matters.
    }
    this.dead = true;
    const win = this.win;
    const doc = this.doc;
    try {
      if (this.raf && win) win.cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.ro?.disconnect();
      this.ro = null;
      if (this.listening && win && doc) {
        win.removeEventListener('resize', this.onResize);
        doc.removeEventListener('scroll', this.onScroll, true);
      }
      this.listening = false;
      this.overlay?.remove();
      this.style?.remove();
      if (this.adopted && doc) doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== this.adopted);
      if (this.hl && this.native && CSS.highlights.get(NAME) === this.hl) CSS.highlights.delete(NAME);
    } catch {
      // The page may already be gone.
    }
    this.overlay = null;
    this.shade = null;
    this.style = null;
    this.adopted = null;
    this.hl = null;
    this.marks = [];
  }

  /* ---- styles ---- */

  private dress(m: Mark): void {
    if (m.kind !== 'highlight') return;
    const shape = SHAPE_OF[this.look];
    if (shape) m.shape = shape;
    else delete m.shape;
  }

  /** The fill behind the words, where the style is one with a fill. */
  private tint(m: Mark): void {
    if (!this.native || m.kind !== 'highlight') return;
    if (!hasFill(this.look)) {
      this.hl?.delete(m.range);
      return;
    }
    if (!this.hl) this.hl = new Highlight();
    this.hl.add(m.range);
    if (CSS.highlights.get(NAME) !== this.hl) CSS.highlights.set(NAME, this.hl);
  }

  private redress(redraw: boolean): void {
    try {
      const marks = this.marks.filter((m) => m.kind === 'highlight');
      for (const m of marks) {
        this.dress(m);
        this.tint(m);
        if (redraw) {
          for (const a of m.anims.splice(0)) a.cancel();
          m.svg?.remove();
          m.svg = null;
          delete m.inkKey;
        }
        if (!this.noted()) {
          m.el?.remove();
          m.el = null;
          delete m.key;
        }
      }
      if (!marks.length) return;
      this.layout();
      if (redraw && !reducedMotion(this.win!)) for (const m of marks) this.draw(m);
    } catch {
      // The next layout tries again.
    }
  }

  /** One sheet over the page with a hole for each quote, so two quotes do not shade each other. */
  private placeShade(): void {
    const lit = this.look === 'spotlight' ? this.marks.filter((m) => m.kind === 'highlight') : [];
    if (!lit.length || !this.overlay) {
      this.shade?.remove();
      this.shade = null;
      return;
    }
    const doc = this.doc!;
    const root = doc.documentElement;
    const o = this.origin();
    const w = Math.max(root.scrollWidth, root.clientWidth);
    const h = Math.max(root.scrollHeight, root.clientHeight);
    let d = `M0 0H${w}V${h}H0Z`;
    for (const m of lit) {
      const lines = lineBoxes(m.range);
      if (!lines.length || !visibleIn(union(lines), m.clips)) continue;
      const u = shift(union(lines), -o.left, -o.top);
      const [x0, y0, x1, y1, r] = [u.left - 7, u.top - 5, u.right + 7, u.bottom + 5, 7];
      d += `M${(x0 + r).toFixed(1)} ${y0.toFixed(1)}H${(x1 - r).toFixed(1)}a${r} ${r} 0 0 1 ${r} ${r}V${(y1 - r).toFixed(1)}a${r} ${r} 0 0 1 -${r} ${r}H${(x0 + r).toFixed(1)}a${r} ${r} 0 0 1 -${r} -${r}V${(y0 + r).toFixed(1)}a${r} ${r} 0 0 1 ${r} -${r}Z`;
    }
    let s = this.shade;
    if (!s) {
      s = this.shade = doc.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
      s.setAttribute('data-openidiom-mark', 'spotlight');
      const p = doc.createElementNS(SVG_NS, 'path');
      p.setAttribute('fill-rule', 'evenodd');
      p.style.cssText = `fill:rgba(12,14,22,${isDark(lit[0]!.backdrop) ? 0.62 : 0.36});`;
      s.append(p);
      this.overlay.prepend(s);
      if (!reducedMotion(this.win!)) {
        try { s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' }); } catch { /* it appears at once */ }
      }
    }
    s.style.cssText = `all:initial;position:absolute;display:block;pointer-events:none;left:0;top:0;width:${w}px;height:${h}px;overflow:hidden;`;
    s.firstElementChild!.setAttribute('d', d);
  }

  /* ---- setup ---- */

  private usable(range: unknown): range is Range {
    try {
      return !!range && typeof (range as Range).getClientRects === 'function' && alive(range as Range, this.doc!);
    } catch {
      return false;
    }
  }

  private mount(): void {
    const doc = this.doc!;
    const host = doc.documentElement;
    if (!this.overlay) {
      const o = doc.createElement('div');
      o.setAttribute('data-openidiom-ui', '');
      o.setAttribute('aria-hidden', 'true');
      o.style.cssText =
        'all:initial;position:absolute;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;display:block;' +
        'overflow:visible;pointer-events:none;z-index:2147482980;';
      this.overlay = o;
    }
    if (!this.overlay.isConnected) host.appendChild(this.overlay);
    if (!this.style) {
      const s = doc.createElement('style');
      s.setAttribute('data-openidiom-ui', '');
      this.style = s;
    }
    if (!this.style.isConnected) {
      (doc.head ?? host).appendChild(this.style);
      this.writeRules();
    }
    this.listen();
  }

  private writeRules(): void {
    const fill = this.fillCss(this.darkFill);
    const css =
      `::highlight(${NAME}){background-color:${fill};}` +
      `@media (forced-colors:active){::highlight(${NAME}){background-color:Highlight;color:HighlightText;}}`;
    if (this.style) this.style.textContent = css;
    // A strict content security policy blocks the style element; a constructed sheet still applies.
    if (this.style && !this.style.sheet && this.doc && typeof CSSStyleSheet === 'function') {
      try {
        if (!this.adopted) this.adopted = new CSSStyleSheet();
        this.adopted.replaceSync(css);
        if (!this.doc.adoptedStyleSheets.includes(this.adopted)) {
          this.doc.adoptedStyleSheets = [...this.doc.adoptedStyleSheets, this.adopted];
        }
      } catch {
        // No way to style the highlight on this page.
      }
    }
  }

  private listen(): void {
    if (this.listening) return;
    const win = this.win!;
    const doc = this.doc!;
    this.listening = true;
    win.addEventListener('resize', this.onResize, { passive: true });
    // Scrolls inside the page (an app whose content scrolls in a panel) move the quote under the overlay.
    doc.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    if (typeof ResizeObserver === 'function') {
      this.ro = new ResizeObserver(() => this.schedule());
      this.ro.observe(doc.documentElement);
      if (doc.body) this.ro.observe(doc.body);
    }
  }

  private schedule(): void {
    if (this.dead || this.raf || !this.marks.length || !this.win) return;
    this.raf = this.win.requestAnimationFrame(() => {
      this.raf = 0;
      this.layout();
    });
  }

  private layout(): void {
    if (this.dead) return;
    try {
      this.mount();
      for (const m of this.marks.slice()) {
        // A long list uses its rows again for others as it scrolls, and a mark never stays on words it was not made for.
        if (!alive(m.range, this.doc!) || (m.words !== undefined && m.range.toString() !== m.words)) {
          this.drop(m);
          this.marks = this.marks.filter((x) => x !== m);
          continue;
        }
        this.place(m, lineBoxes(m.range), false);
      }
      this.placeShade();
    } catch {
      // Try again on the next resize.
    }
  }

  /* ---- scrolling ---- */

  /**
   * Brings the quote into view when it is not comfortably on screen. The scroll is made at once,
   * measured, undone and then made again smoothly, so `measure` sees where things will land.
   */
  private reveal(
    range: Range,
    target: Element | null,
    clips: Element[],
    measure: (lines: Rect[], ahead: { dx: number; dy: number }) => void,
  ): void {
    const win = this.win!;
    const now = Date.now();
    let lines = lineBoxes(range);
    if (!lines.length) return;
    if (this.settle && now < this.settle.until) {
      // Another highlight is still scrolling the page there: this one rides along.
      let dx = 0;
      let dy = 0;
      for (const [el, left, top] of this.settle.finals) {
        if (el.contains(range.startContainer) || el === this.doc!.scrollingElement) {
          dx -= left - el.scrollLeft;
          dy -= top - el.scrollTop;
        }
      }
      measure(lines, { dx, dy });
      return;
    }
    if (!target || this.comfortable(lines, clips)) {
      measure(lines, { dx: 0, dy: 0 });
      return;
    }
    const saved = scrollers(target, this.doc!);
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    lines = lineBoxes(range);
    if (lines.length) this.nudge(lines, saved);
    lines = lineBoxes(range);
    if (!lines.length) return;
    measure(lines, { dx: 0, dy: 0 });
    const finals: [Element, number, number][] = saved.map(([el]) => [el, el.scrollLeft, el.scrollTop]);
    const moved = finals.some(([, l, t], i) => l !== saved[i]![1] || t !== saved[i]![2]);
    if (!moved) return;
    this.settle = { until: now + SETTLE_MS, finals };
    if (reducedMotion(win)) return;
    for (const [el, l, t] of saved) {
      if (el.scrollLeft !== l || el.scrollTop !== t) el.scrollTo({ left: l, top: t, behavior: 'instant' });
    }
    for (const [el, l, t] of finals) {
      if (el.scrollLeft !== l || el.scrollTop !== t) el.scrollTo({ left: l, top: t, behavior: 'smooth' });
    }
  }

  /** The quote sits clear of a sticky header at the top and of the Open Idiom pill at the bottom. */
  private comfortable(lines: Rect[], clips: Element[]): boolean {
    const { vw, vh } = this.viewport();
    const u = union(lines);
    if (u.top < Math.min(72, vh * 0.12) || u.bottom > vh - Math.min(104, vh * 0.18) || u.left < 0 || u.right > vw) return false;
    for (const c of clips) {
      const r = c.getBoundingClientRect();
      if (u.top < r.top || u.bottom > r.bottom || u.left < r.left || u.right > r.right) return false;
    }
    return true;
  }

  /** The start element can be taller than the screen: then move the quote itself to the middle. */
  private nudge(lines: Rect[], saved: [Element, number, number][]): void {
    const { vh } = this.viewport();
    const u = union(lines);
    const top = Math.min(72, vh * 0.12);
    const bottom = vh - Math.min(104, vh * 0.18);
    if (u.top >= top && u.bottom <= bottom) return;
    const want = u.bottom - u.top <= bottom - top ? (u.top + u.bottom) / 2 - (top + bottom) / 2 : u.top - top;
    const scroller = saved.find(([el]) => {
      const oy = getComputedStyle(el).overflowY;
      return el === this.doc!.scrollingElement || ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight);
    });
    if (scroller) scroller[0].scrollBy({ top: want, behavior: 'instant' });
  }

  /* ---- drawing ---- */

  /** Positions a mark's elements from its line boxes. `fresh` is the first placement. */
  private place(m: Mark, lines: Rect[], fresh: boolean): void {
    const o = this.origin();
    const shown = lines.length > 0 && visibleIn(union(lines), m.clips);
    if (m.kind === 'highlight') {
      if (!this.native) this.placeBoxes(m, hasFill(this.look) ? lines : [], o);
      if (m.shape && lines.length) this.placeInk(m, lines, o);
      if (m.note && this.noted() && lines.length) this.placeNote(m, lines, o, fresh || !m.el);
    } else if (lines.length) {
      this.placeInk(m, lines, o);
    }
    const visibility = shown ? 'visible' : 'hidden';
    for (const e of [m.el, m.svg]) if (e && e.style.visibility !== visibility) e.style.visibility = visibility;
    for (const b of m.boxes) if (b.style.visibility !== visibility) b.style.visibility = visibility;
  }

  private placeBoxes(m: Mark, lines: Rect[], o: Rect): void {
    const doc = this.doc!;
    while (m.boxes.length > lines.length) m.boxes.pop()!.remove();
    const blend = isDark(m.backdrop) ? 'normal' : 'multiply';
    lines.forEach((l, i) => {
      let b = m.boxes[i];
      if (!b) {
        b = doc.createElement('div');
        b.setAttribute('data-openidiom-mark', 'box');
        this.overlay!.appendChild(b);
        m.boxes.push(b);
      }
      b.style.cssText =
        `all:initial;position:absolute;display:block;pointer-events:none;border-radius:3px;` +
        `left:${(l.left - o.left - 1).toFixed(1)}px;top:${(l.top - o.top - 1).toFixed(1)}px;` +
        `width:${(l.right - l.left + 2).toFixed(1)}px;height:${(l.bottom - l.top + 2).toFixed(1)}px;` +
        `background:${this.fillCss(isDark(m.backdrop))};mix-blend-mode:${blend};`;
    });
  }

  private placeNote(m: Mark, lines: Rect[], o: Rect, fresh: boolean): void {
    const doc = this.doc!;
    const { vw } = this.viewport();
    loadHand(doc);
    let el = m.el;
    if (!el) {
      el = doc.createElement('div');
      el.setAttribute('data-openidiom-mark', 'note');
      this.overlay!.appendChild(el);
      m.el = el;
    }
    const first = lines[0]!;
    const last = lines[lines.length - 1]!;
    const col = columnOf(startElement(m.range));
    const cr = col ? col.getBoundingClientRect() : union(lines);
    const rtl = col ? getComputedStyle(col).direction === 'rtl' : false;
    const colLeft = Math.min(cr.left, ...lines.map((l) => l.left));
    const colRight = Math.max(cr.right, ...lines.map((l) => l.right));
    const room = rtl ? colLeft : vw - colRight;

    let place: Place | undefined = m.place;
    if (place === 'margin' && room < MARGIN_MIN) place = undefined;
    let x = 0;
    let y = 0;
    let w = 0;
    let h = 0;
    if ((fresh || place === 'margin') && room >= MARGIN_MIN) {
      const max = Math.max(60, Math.min(NOTE_MAX_W, room - NOTE_GAP - EDGE));
      ({ w, h } = this.dressNote(el, m, 'margin', rtl, max, fresh));
      x = rtl ? colLeft - NOTE_GAP - w : colRight + NOTE_GAP;
      // The note's first line, with its arrow, sits level with the quote's first line.
      y = (first.top + first.bottom) / 2 - Math.min(h, NOTE_LINE) / 2;
      if (!fresh || this.isFree(x, y, w, h, col)) place = 'margin';
      else place = undefined;
    }
    if (place !== 'margin') {
      const max = Math.max(60, Math.min(NOTE_MAX_W, vw - 2 * EDGE));
      // A drawing round the quote needs a little more air than a fill does.
      const gap = m.shape || this.look === 'spotlight' ? 8 : 3;
      const beside = vw - EDGE - (last.right + 8 + gap);
      // In a table, the empty space after the row's last words, which leaves the row's own cells readable.
      const end = rtl ? null : rowEnd(m.range);
      const wall = Math.min(vw - EDGE, ...m.clips.filter((c) => !c.closest(ROW)).map((c) => c.getBoundingClientRect().right - 4));
      const after = end === null ? 0 : wall - end - 12;
      // The note leans, so its right end sits higher than its left.
      const tilt = 3;
      const before = first.left - 8 - gap - EDGE;
      const spot = (at: Place): void => {
        ({ w, h } = this.dressNote(el!, m, at, rtl, at === 'row' ? Math.min(max, after) : at === 'beside' ? Math.min(max, beside) : at === 'before' ? Math.min(max, before) : max, fresh));
        x = at === 'row' ? end! + 12 : at === 'beside' ? last.right + 8 + gap : at === 'before' ? first.left - 8 - gap - w : clamp(rtl ? first.right - w : first.left - 4, EDGE, Math.max(EDGE, vw - EDGE - w));
        y = at === 'row' || at === 'beside' ? (last.top + last.bottom - h) / 2 : at === 'before' ? (first.top + first.bottom - h) / 2 : at === 'above' ? first.top - h - gap : last.bottom + gap + tilt;
      };
      if ((place === 'beside' && beside < 60) || (place === 'before' && before < 60) || (place === 'row' && after < 90)) place = undefined;
      if (!place) {
        // The spot that covers the least of what is written there, so a note in a table leaves the next row readable.
        const spots: Place[] = [];
        if (after >= 90) spots.push('row');
        if (first.top - o.top > 40) spots.push('above');
        spots.push('below');
        if (!rtl && beside >= 60) spots.push('beside');
        if (!rtl && before >= 60) spots.push('before');
        let least = Infinity;
        for (const at of spots) {
          spot(at);
          const covered = this.covers({ left: x, top: y, right: x + w, bottom: y + h }, m.range, el);
          if (covered >= least) continue;
          least = covered;
          place = at;
          if (!covered) break;
        }
      }
      spot(place!);
      if (place === 'above' && y - o.top < 2) spot(place = 'below');
    }
    m.place = place!;
    const left = `${(x - o.left).toFixed(1)}px`;
    const top = `${(y - o.top).toFixed(1)}px`;
    if (el.style.left !== left) el.style.left = left;
    if (el.style.top !== top) el.style.top = top;
  }

  /** Sets the note's text and look for where it sits, and returns its size. */
  private dressNote(el: HTMLElement, m: Mark, place: Place, rtl: boolean, maxWidth: number, fresh: boolean): { w: number; h: number } {
    const chip = place !== 'margin';
    const under = chip ? this.chipOf(m.backdrop) : m.backdrop;
    const color = this.strokeFor(under);
    const key = `${place}|${Math.round(maxWidth)}|${rtl}|${color}|${under.join(',')}`;
    if (!fresh && m.key === key && m.noteW !== undefined && m.noteH !== undefined) return { w: m.noteW, h: m.noteH };
    const arrow = place === 'margin' || place === 'beside' || place === 'row' ? (rtl ? '\u2192' : '\u2190') : place === 'above' ? '\u2193' : '\u2191';
    const label = place === 'before' ? `${m.note} \u2192` : rtl && place === 'margin' ? `${m.note} ${arrow}` : `${arrow} ${m.note}`;
    if (el.textContent !== label) el.textContent = label;
    const visibility = el.style.visibility;
    el.style.cssText =
      `all:initial;position:absolute;display:block;box-sizing:border-box;pointer-events:none;white-space:normal;` +
      `width:max-content;max-width:${Math.round(maxWidth)}px;overflow-wrap:anywhere;text-wrap:balance;` +
      `font-family:${HAND};font-size:20px;font-weight:600;` +
      `line-height:1.15;letter-spacing:0;color:${color};direction:${rtl ? 'rtl' : 'ltr'};` +
      `transform:rotate(-1.2deg);transform-origin:${rtl ? 'right' : 'left'} center;` +
      (chip
        ? `background:${rgbCss(under)};padding:2px 9px 3px;border-radius:8px;` +
          `border:1px solid ${rgbCss(mix(under, this.strokeRgb(under) ?? (isDark(under) ? WHITE : NIGHT), 0.3))};` +
          `box-shadow:0 2px 8px rgba(0,0,0,${isDark(m.backdrop) ? '0.55' : '0.18'});`
        : 'padding:0 2px;');
    if (visibility) el.style.visibility = visibility;
    m.key = key;
    m.noteW = el.offsetWidth;
    m.noteH = el.offsetHeight;
    return { w: m.noteW, h: m.noteH };
  }

  /** How much writing a box would hide, in square pixels. The quote's own words count, since they are the answer. */
  private covers(box: Rect, quote: Range, own: Element): number {
    const doc = this.doc!;
    const seen = new Set<Element>();
    const texts: Rect[] = lineBoxes(quote);
    for (const m of this.marks) {
      if (!m.el || m.el === own) continue;
      // Its edges lean and have a little air, so two notes on neighboring rows may touch.
      const r = m.el.getBoundingClientRect();
      if (r.width) texts.push({ left: r.left, right: r.right, top: r.top + 6, bottom: r.bottom - 6 });
    }
    for (let y = box.top + 4; y < box.bottom; y += 9) {
      for (let x = box.left + 4; x < box.right; x += 14) {
        const el = doc.elementFromPoint(x, y);
        if (!el || seen.has(el) || seen.size > 24) continue;
        seen.add(el);
        for (const n of Array.from(el.childNodes)) {
          if (n.nodeType !== 3 || !/\S/.test((n as Text).data)) continue;
          const r = doc.createRange();
          r.selectNodeContents(n);
          for (const b of Array.from(r.getClientRects())) texts.push(b);
        }
        if (/^(IMG|SVG|INPUT|BUTTON|SELECT|TEXTAREA|CANVAS|VIDEO)$/i.test(el.tagName)) texts.push(el.getBoundingClientRect());
      }
    }
    return texts.reduce((sum, t) => sum + Math.max(0, Math.min(box.right, t.right) - Math.max(box.left, t.left)) * Math.max(0, Math.min(box.bottom, t.bottom) - Math.max(box.top, t.top)), 0);
  }

  /** How far a loop round one line may reach before it runs into the letters beside it. */
  private roomBeside(range: Range, line: Rect, lo: number, hi: number, o: Rect): [number, number] {
    const doc = this.doc!;
    const edge = (node: Node, at: number, step: -1 | 1): number | null => {
      if (node.nodeType !== 3) return null;
      const text = (node as Text).data;
      let i = step < 0 ? at - 1 : at;
      while (i >= 0 && i < text.length && /\s/.test(text[i]!)) i += step;
      if (i < 0 || i >= text.length) return null;
      const r = doc.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      const b = r.getBoundingClientRect();
      if (b.bottom - o.top <= line.top + 2 || b.top - o.top >= line.bottom - 2) return null;
      return (step < 0 ? b.right : b.left) - o.left;
    };
    const before = edge(range.startContainer, range.startOffset, -1);
    const after = edge(range.endContainer, range.endOffset, 1);
    return [before !== null && before <= line.left ? Math.max(lo, before - 0.5) : lo, after !== null && after >= line.right ? Math.min(hi, after + 0.5) : hi];
  }

  /** True when the margin spot holds nothing but the quote's own containers. */
  private isFree(x: number, y: number, w: number, h: number, col: Element | null): boolean {
    const doc = this.doc!;
    const { vw, vh } = this.viewport();
    const cy = y + h / 2;
    const points: Pt[] = [[x + 4, cy], [x + w - 4, cy], [x + w / 2, y + 3], [x + w / 2, y + h - 3]];
    for (const [px, py] of points) {
      if (px < 0 || py < 0 || px >= vw || py >= vh) continue;
      const hit = doc.elementFromPoint(px, py);
      if (!hit || hit === doc.documentElement || hit === doc.body) continue;
      if (col && hit.contains(col)) continue;
      return false;
    }
    return true;
  }

  private placeInk(m: Mark, lines: Rect[], o: Rect): void {
    const doc = this.doc!;
    const rnd = random(m.seed);
    const { vw } = this.viewport();
    // The screen's left and right edges, in document coordinates: strokes stay between them.
    const lo = -o.left;
    const hi = vw - o.left;
    const local = lines.map((l) => shift(l, -o.left, -o.top));
    let strokes: Pt[][];
    // A loop suits a figure or a few words. Round a sentence that wraps it runs through the text, so highlight and
    // circle draws a line under each row there.
    const wraps = m.kind === 'highlight' && this.look === 'highlight-circle' && local.length > 1;
    if (m.shape === 'underline' || wraps) strokes = local.map((l) => underlinePoints(l, rnd, lo, hi));
    else if (m.shape === 'bracket') strokes = bracketPoints(union(local), rnd, lo, hi);
    else if (local.length === 1) strokes = [circlePoints(local[0]!, rnd, ...this.roomBeside(m.range, local[0]!, lo, hi, o))];
    // Once round both lines would swallow the words around a quote that wraps.
    else if (local.length === 2) {
      strokes = local.map((l, i) => openLoopPoints(l, i ? 'left' : 'right', rnd, ...this.roomBeside(m.range, l, lo, hi, o)));
    }
    else strokes = [circlePoints(union(local), rnd, lo, hi)];
    const all = strokes.flat();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of all) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const pad = 4;
    const root = doc.documentElement;
    // Keep the drawing inside the document so it never adds a scrollbar.
    const left = Math.max(0, minX - pad);
    const top = Math.max(0, minY - pad);
    const right = Math.min(Math.max(root.scrollWidth, root.clientWidth), maxX + pad);
    const bottom = Math.min(Math.max(root.scrollHeight, root.clientHeight), maxY + pad);
    const ds = strokes.map((pts) => (m.shape === 'bracket' ? straight : smooth)(pts.map(([px, py]) => [px - left, py - top] as Pt)));
    const key = `${left.toFixed(1)}|${top.toFixed(1)}|${right.toFixed(1)}|${bottom.toFixed(1)}|${ds.join('|')}`;
    let svg = m.svg;
    if (svg && m.inkKey === key) return;
    if (!svg) {
      svg = doc.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
      svg.setAttribute('data-openidiom-mark', m.shape ?? 'circle');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      this.overlay!.appendChild(svg);
      m.svg = svg;
    }
    m.inkKey = key;
    for (const a of m.anims) a.cancel();
    m.anims = [];
    svg.style.cssText =
      `all:initial;position:absolute;display:block;overflow:hidden;pointer-events:none;` +
      `left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;` +
      `width:${Math.max(1, right - left).toFixed(1)}px;height:${Math.max(1, bottom - top).toFixed(1)}px;`;
    const paths = Array.from(svg.children) as SVGPathElement[];
    while (paths.length > strokes.length) paths.pop()!.remove();
    const color = this.strokeFor(m.backdrop);
    ds.forEach((d, i) => {
      let p = paths[i];
      if (!p) {
        p = doc.createElementNS(SVG_NS, 'path') as SVGPathElement;
        svg!.appendChild(p);
        paths.push(p);
      }
      p.setAttribute('d', d);
      p.style.cssText =
        `fill:none;stroke:${color};stroke-width:${m.shape === 'underline' ? 2.2 : 2.4}px;stroke-linecap:round;` +
        `stroke-linejoin:round;opacity:0.92;`;
    });
  }

  /** The stroke draws itself over about 450 ms. */
  private draw(m: Mark): void {
    const svg = m.svg;
    if (!svg) return;
    const paths = Array.from(svg.children) as SVGPathElement[];
    const lens = paths.map((p) => {
      try {
        return p.getTotalLength();
      } catch {
        return 0;
      }
    });
    const total = lens.reduce((a, b) => a + b, 0);
    if (!total) return;
    let delay = 0;
    paths.forEach((p, i) => {
      const len = lens[i]!;
      if (!len) return;
      const duration = (DRAW_MS * len) / total;
      p.style.strokeDasharray = `${len.toFixed(1)} ${len.toFixed(1)}`;
      try {
        const a = p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], {
          duration,
          delay,
          easing: paths.length > 1 ? 'linear' : 'cubic-bezier(.4,.1,.3,1)',
          fill: 'backwards',
        });
        a.onfinish = () => {
          p.style.strokeDasharray = '';
        };
        m.anims.push(a);
      } catch {
        p.style.strokeDasharray = '';
      }
      delay += duration;
    });
  }

  private recolor(m: Mark): void {
    const color = this.strokeFor(m.backdrop);
    if (m.svg) {
      for (const p of Array.from(m.svg.children) as SVGPathElement[]) p.style.stroke = color;
    }
    for (const b of m.boxes) b.style.background = this.fillCss(isDark(m.backdrop));
  }

  private drop(m: Mark): void {
    for (const a of m.anims) {
      try {
        a.cancel();
      } catch {
        // Already gone.
      }
    }
    m.anims = [];
    m.el?.remove();
    m.el = null;
    m.svg?.remove();
    m.svg = null;
    for (const b of m.boxes) b.remove();
    m.boxes = [];
    if (m.kind === 'highlight' && this.hl) this.hl.delete(m.range);
  }

  /* ---- colour and measures ---- */

  private fillCss(dark: boolean): string {
    const alpha = dark ? FILL_ALPHA_DARK : FILL_ALPHA;
    const rgb = this.fill.rgb ?? this.probe(this.fill.css);
    return rgb ? rgbCss(rgb, alpha) : `color-mix(in srgb, ${this.fill.css} ${alpha * 100}%, transparent)`;
  }

  /** A note that sits over the text is a small label tinted with the highlight colour. */
  private chipOf(bg: RGB): RGB {
    const fill = this.fill.rgb ?? this.probe(this.fill.css) ?? [255, 181, 74];
    return isDark(bg) ? mix(bg, fill, 0.2) : mix(WHITE, fill, 0.2);
  }

  /** The ink, made readable on the page colour behind the quote. */
  private strokeFor(bg: RGB): string {
    const rgb = this.strokeRgb(bg);
    return rgb ? rgbCss(rgb) : this.stroke.css;
  }

  private strokeRgb(bg: RGB): RGB | null {
    const rgb = this.stroke.rgb ?? this.probe(this.stroke.css);
    return rgb ? readable(rgb, bg, 4.5) : null;
  }

  /** Resolves any CSS colour to RGB through the overlay's computed style. */
  private probe(css: string): RGB | null {
    const o = this.overlay;
    if (!o || !this.win) return null;
    try {
      const before = o.style.color;
      o.style.color = css;
      const rgb = parseColor(this.win.getComputedStyle(o).color)?.rgb ?? null;
      o.style.color = before;
      return rgb;
    } catch {
      return null;
    }
  }

  private backdropOf(el: Element | null): RGB {
    const win = this.win!;
    let e = el;
    for (let i = 0; e && i < 60; e = e.parentElement, i++) {
      const c = parseColor(win.getComputedStyle(e).backgroundColor);
      if (c && c.a >= 0.5) return c.rgb;
    }
    // Nothing painted behind it: the canvas. Light text means a dark page.
    const text = el ? parseColor(win.getComputedStyle(el).color) : null;
    return text && luminance(text.rgb) > 0.4 ? NIGHT : WHITE;
  }

  private viewport(): { vw: number; vh: number } {
    const root = this.doc!.documentElement;
    const win = this.win!;
    return { vw: root.clientWidth || win.innerWidth, vh: win.innerHeight || root.clientHeight };
  }

  /** The overlay's corner in viewport pixels: subtract it to get document coordinates. */
  private origin(): Rect {
    const r = this.overlay!.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.left, bottom: r.top };
  }

  private clampBox(r: Rect): Box {
    const { vw, vh } = this.viewport();
    const x0 = clamp(r.left, 0, vw);
    const x1 = clamp(r.right, 0, vw);
    const y0 = clamp(r.top, 0, vh);
    const y1 = clamp(r.bottom, 0, vh);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }
}

/* ------------------------------------------------------------------ */
/* Helpers that read the page                                          */
/* ------------------------------------------------------------------ */

function reducedMotion(win: Window): boolean {
  try {
    return !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function cutTo(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = max;
  const code = s.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return s.slice(0, end).trimEnd();
}

/** Ancestors, below the body, whose overflow clips what is inside them. */
function clippers(range: Range): Element[] {
  const out: Element[] = [];
  const doc = range.startContainer.ownerDocument;
  let e: Element | null =
    range.commonAncestorContainer.nodeType === 1 ? (range.commonAncestorContainer as Element) : range.commonAncestorContainer.parentElement;
  for (; e && e !== doc?.body && e !== doc?.documentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') out.push(e);
  }
  return out;
}

function visibleIn(u: Rect, clips: Element[]): boolean {
  for (const c of clips) {
    const r = c.getBoundingClientRect();
    if (u.right <= r.left || u.left >= r.right || u.bottom <= r.top || u.top >= r.bottom) return false;
  }
  return true;
}

/** Ancestors that can scroll, with where each is scrolled now, the document's scroller last. */
function scrollers(el: Element, doc: Document): [Element, number, number][] {
  const out: [Element, number, number][] = [];
  const se = doc.scrollingElement;
  for (let e: Element | null = el.parentElement; e; e = e.parentElement) {
    if (e === se) continue;
    if (e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth) out.push([e, e.scrollLeft, e.scrollTop]);
  }
  if (se) out.push([se, se.scrollLeft, se.scrollTop]);
  return out;
}

/** The text column the quote sits in: its nearest block, or the whole table for a cell. */
function columnOf(el: Element | null): Element | null {
  for (let e = el; e; e = e.parentElement) {
    const d = getComputedStyle(e).display;
    if (d === 'block' || d === 'flow-root' || d === 'list-item' || d === 'flex' || d === 'grid' || d === 'table') return e;
  }
  return null;
}
