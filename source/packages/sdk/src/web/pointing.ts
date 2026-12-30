/**
 * Pointing: the person shows Open Idiom what they mean by "this". Works out what is under the pointer (a figure,
 * a line, a cell, a card, a control), draws a ring of dots round it, the orb's own dots, and hands it over.
 * The ring only follows. It never sits between the person and the page.
 */
import { MAX_POINTS } from '../types';
import type { ThemeStops } from './tokens';

/** What the person means: some text on the page, or one of the app's controls. */
export interface PointTarget {
  /** The words, as the page shows them. */
  text: string;
  /** Where the text is. Left out for a control or a picture. */
  range?: Range;
  /** What the ring goes round when there is no range. */
  el?: Element;
  /** Its edge on screen, when no one element has it: a column of a table. */
  box?(): DOMRect | null;
  control?: string;
  /** Where it is in the open custom view. */
  view?: { block: string; column?: string; passage?: string };
}

const edge = (r: Range): string => `${r.startOffset}:${r.endOffset}`;
/** The same words or the same box, read from the page twice. */
export function sameTarget(a: PointTarget | null, b: PointTarget | null): boolean {
  if (!a || !b || a.text !== b.text || a.control !== b.control) return false;
  if (a.view || b.view) return a.view?.block === b.view?.block && a.view?.column === b.view?.column && a.view?.passage === b.view?.passage;
  if (a.range && b.range) return a.range.startContainer === b.range.startContainer && edge(a.range) === edge(b.range);
  return a.el === b.el;
}

export interface TargetOptions {
  /** Where the page is read. Nothing outside it can be pointed at, except a control. */
  root: Element;
  /** Never read, and so never pointed at. */
  off(el: Element): boolean;
  /** The control this element is or is part of. */
  controlOf(el: Element): { id: string; label: string; el: Element } | null;
}

/** A block this short is pointed at whole: a cell, a label, a figure on a card. */
const SHORT = 48;
/** An amount, a share, a count with a unit: a number worth asking about without the rest of its line. */
const FIGURE = /[\p{Sc}%]|\d[KMBkmb]\b|\d[.,]\d|\d{5}/u;
/** A box with no text right under the pointer, such as a card's padding, counts up to this much text. */
const CARD = 240;
const MAX_TEXT = 400;
/** How far from the letters a pointer still counts as on them. */
const NEAR = 6;
const SENTENCE = /[^.!?\u3002\uff01\uff1f]+(?:[.!?](?=\S)[^.!?\u3002\uff01\uff1f]*)*[.!?\u3002\uff01\uff1f]*["'\u2019\u201d)\]]*/g;

const tidy = (s: string | null | undefined): string => String(s ?? '').replace(/\s+/g, ' ').trim();

export function elementAt(doc: Document, x: number, y: number): Element | null {
  let at = doc.elementFromPoint(x, y);
  for (let inner = at?.shadowRoot?.elementFromPoint?.(x, y); inner && inner !== at; inner = at?.shadowRoot?.elementFromPoint?.(x, y)) at = inner;
  return at;
}

function caretAt(doc: Document, x: number, y: number): { node: Text; offset: number } | null {
  type Caret = { offsetNode: Node; offset: number };
  const d = doc as unknown as { caretPositionFromPoint?(x: number, y: number): Caret | null; caretRangeFromPoint?(x: number, y: number): Range | null };
  const pos = d.caretPositionFromPoint?.(x, y);
  if (pos) return pos.offsetNode.nodeType === 3 ? { node: pos.offsetNode as Text, offset: pos.offset } : null;
  const range = d.caretRangeFromPoint?.(x, y);
  return range && range.startContainer.nodeType === 3 ? { node: range.startContainer as Text, offset: range.startOffset } : null;
}

function rangeIn(node: Text, start: number, end: number): Range {
  const r = node.ownerDocument.createRange();
  r.setStart(node, start);
  r.setEnd(node, end);
  return r;
}

const covers = (range: Range, x: number, y: number): boolean =>
  [...range.getClientRects()].some((r) => x >= r.left - NEAR && x <= r.right + NEAR && y >= r.top - NEAR && y <= r.bottom + NEAR);

function blockOf(node: Text, root: Element): Element {
  const win = node.ownerDocument.defaultView!;
  let el = node.parentElement ?? root;
  while (el !== root && el.parentElement && /^(inline|contents)$/.test(win.getComputedStyle(el).display)) el = el.parentElement;
  return el;
}

/** Words kept for screen readers in a box of one pixel. Nobody can point at them, and a ring round them would be round nothing. */
function unseen(el: Element, block: Element): boolean {
  for (let at: Element | null = el; at && at !== block; at = at.parentElement) {
    const style = at.ownerDocument.defaultView!.getComputedStyle(at);
    if (style.display === 'none' || style.visibility === 'hidden') return true;
    const box = at.getBoundingClientRect();
    if (style.position === 'absolute' && (box.width <= 1 || box.height <= 1)) return true;
  }
  return false;
}

/** The block's text that can be seen, with each character's place in the page. */
function textMap(block: Element, off: TargetOptions['off']): { text: string; at: { node: Text; offset: number }[] } {
  const at: { node: Text; offset: number }[] = [];
  let text = '';
  const walker = block.ownerDocument.createTreeWalker(block, 4);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (!n.parentElement || /^(script|style|noscript|template)$/i.test(n.parentElement.tagName) || off(n.parentElement) || unseen(n.parentElement, block)) continue;
    for (let i = 0; i < n.data.length && text.length < 20_000; i++) {
      text += n.data[i];
      at.push({ node: n, offset: i });
    }
  }
  return { text, at };
}

function trimmed(map: ReturnType<typeof textMap>, start: number, end: number): Range | null {
  while (start < end && /\s/.test(map.text[start]!)) start++;
  while (end > start && /\s/.test(map.text[end - 1]!)) end--;
  const a = map.at[start];
  const b = map.at[end - 1];
  if (!a || !b || end <= start) return null;
  const r = a.node.ownerDocument.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset + 1);
  return r;
}

/** The figure under the pointer, else the whole block when it is short, else the sentence. */
function wordsAt(node: Text, offset: number, x: number, y: number, o: TargetOptions): PointTarget | null {
  const data = node.data;
  let a = Math.min(offset, data.length);
  let b = a;
  while (a > 0 && !/\s/.test(data[a - 1]!)) a--;
  while (b < data.length && !/\s/.test(data[b]!)) b++;
  if (a === b || !covers(rangeIn(node, a, b), x, y)) return null;
  const block = blockOf(node, o.root);
  const map = textMap(block, o.off);
  const whole = trimmed(map, 0, map.text.length);
  if (whole && tidy(map.text).length <= SHORT) return { text: tidy(map.text), range: whole };
  if (/\p{N}/u.test(data.slice(a, b)) && FIGURE.test(data.slice(a, b))) {
    while (a < b && /[("'\u201c\u2018[{]/.test(data[a]!)) a++;
    while (b > a && /[)"'\u201d\u2019\]},;:.!?]/.test(data[b - 1]!)) b--;
    if (a < b) return { text: data.slice(a, b), range: rangeIn(node, a, b) };
  }
  const here = map.at.findIndex((p) => p.node === node && p.offset >= Math.min(offset, data.length - 1));
  for (const m of map.text.matchAll(SENTENCE)) {
    if (here < m.index || here >= m.index + m[0].length) continue;
    const range = trimmed(map, m.index, m.index + m[0].length);
    return range ? { text: tidy(m[0]).slice(0, MAX_TEXT), range } : null;
  }
  return whole && { text: tidy(map.text).slice(0, MAX_TEXT), range: whole };
}

/** What a picture or a piece of a chart says it is. */
function nameOf(el: Element, root: Element): { text: string; el: Element } | null {
  for (let at: Element | null = el; at && at !== root && root.contains(at); at = at.parentElement) {
    const own = at.namespaceURI === 'http://www.w3.org/2000/svg' ? [...at.children].find((c) => c.tagName === 'title')?.textContent : '';
    const text = tidy(own || at.getAttribute('aria-label') || at.getAttribute('alt') || at.getAttribute('title'));
    if (text) return { text: text.slice(0, MAX_TEXT), el: at };
    if (at.tagName.toLowerCase() === 'svg') return null;
  }
  return null;
}

/** What is under the pointer, or null when there is nothing there to mean. */
export function targetAt(doc: Document, x: number, y: number, o: TargetOptions): PointTarget | null {
  const el = elementAt(doc, x, y);
  if (!el || o.off(el)) return null;
  const control = o.controlOf(el);
  if (control) return { text: control.label, el: control.el, control: control.id };
  if (!o.root.contains(el)) return null;
  const caret = caretAt(doc, x, y);
  if (caret && el.contains(caret.node) && !(caret.node.parentElement && o.off(caret.node.parentElement))) {
    const words = wordsAt(caret.node, caret.offset, x, y, o);
    if (words) return words;
  }
  const named = nameOf(el, o.root);
  if (named) return named;
  for (let at: Element | null = el; at && at !== o.root; at = at.parentElement) {
    const map = textMap(at, o.off);
    const text = tidy(map.text);
    if (!text) continue;
    const range = text.length <= CARD ? trimmed(map, 0, map.text.length) : null;
    // A line that runs the width of its box is ringed at its letters, a card at its edge.
    return range && { text, range, ...(text.length > SHORT || at.childElementCount > 1 ? { el: at } : {}) };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* The ring of dots                                                    */
/* ------------------------------------------------------------------ */

interface Rect { x: number; y: number; w: number; h: number }
type Side = keyof Rect;
const SIDES: Side[] = ['x', 'y', 'w', 'h'];
const SVG = 'http://www.w3.org/2000/svg';
const LOOSE = 9;
const SNUG = 5;
const STIFF = 420;
const DAMP = 30;
/** While someone talks, a pointer that stays this long on something has shown it. */
const REST_MS = 600;

const RING_CSS = `
:host{all:initial!important;position:fixed!important;inset:0!important;z-index:2147482980!important;pointer-events:none!important;display:block!important}
:host([hidden]){display:none!important}
svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
rect[hidden]{display:none}
rect{fill:none;stroke-width:3.4;stroke-linecap:round;stroke-dasharray:.01 7.4;filter:drop-shadow(0 0 .7px rgba(20,22,31,.75))}
g{opacity:0;transition:opacity .16s}
g.on{opacity:1}
g.walk rect{animation:walk .9s linear infinite}
@keyframes walk{to{stroke-dashoffset:-7.41}}
@media (prefers-reduced-motion:reduce){g.walk rect{animation:none}g{transition:none}}
`;

/** An arrow with the orb's dots at its tail. A browser that cannot draw it shows a crosshair. */
export function cursorOf(stops: ThemeStops): string {
  const dots = Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * Math.PI * 2;
    return `<circle cx='${(23 + 6 * Math.cos(a)).toFixed(1)}' cy='${(23 + 6 * Math.sin(a)).toFixed(1)}' r='1.5' fill='${stops[i % 3]}'/>`;
  }).join('');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><path d='M3 2l5 15 3-6 6-3z' fill='#191916' stroke='#fff' stroke-width='1.5' stroke-linejoin='round'/>${dots}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 2,crosshair`;
}

export interface PointerOptions {
  doc: Document;
  win: Window;
  stops: ThemeStops;
  at(x: number, y: number): PointTarget | null;
  /** The next thing to point at with the arrow keys. */
  step(from: PointTarget | null, by: 1 | -1): PointTarget | null;
  /** The person clicked, tapped or pressed Enter on something. more: with Shift, so there is another to come. */
  onPick(target: PointTarget, more: boolean): void;
  onCancel(): void;
  /** A part of Open Idiom's own page that can be pointed at like the app's. Its buttons still work. */
  within?(): Element | null;
  /** What the ring is round now, for whoever says it out loud. */
  onKey?(target: PointTarget): void;
}

/** pick: a click points and does nothing else. follow: the ring goes along and the page works as ever. */
type Mode = 'off' | 'pick' | 'follow' | 'held';

const PRESSES = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick', 'touchend'];

export class Pointer {
  private mode: Mode = 'off';
  private target: PointTarget | null = null;
  /** What was pointed at before `target`, each with a ring of its own. */
  private kept: PointTarget[] = [];
  private since = 0;
  private host: HTMLElement | null = null;
  private g!: SVGGElement;
  private ring!: SVGRectElement;
  private others!: SVGGElement;
  private grad!: SVGLinearGradientElement;
  private cursor: HTMLStyleElement | null = null;
  private readonly s: Record<Side, { x: number; v: number }> = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, w: { x: 0, v: 0 }, h: { x: 0, v: 0 } };
  private pad = { x: LOOSE, v: 0 };
  private shown = false;
  private raf = 0;
  private last = 0;
  private mouse: { x: number; y: number } | null = null;
  private stale = false;

  constructor(private readonly o: PointerOptions) {
    // Always known, so the ring is there the moment the person starts to talk. Nothing is read until then.
    o.win.addEventListener('pointermove', this.onMove, { passive: true, capture: true });
  }

  get active(): boolean { return this.mode === 'pick'; }
  get following(): boolean { return this.mode === 'follow'; }
  /** Something was picked, and the ring sits round it. */
  get held(): boolean { return this.mode === 'held'; }
  get now(): PointTarget | null { return this.target; }
  /** Everything there is a ring round, in the order it was pointed at. */
  get all(): PointTarget[] { return this.target ? [...this.kept, this.target] : [...this.kept]; }

  /** Click what you mean. The page gets none of it until something is picked. add: along with what is held already. */
  pick(add = false): void {
    const kept = add && this.held ? this.all.slice(1 - MAX_POINTS) : [];
    this.start('pick');
    this.kept = kept;
    this.look();
    const { win, doc } = this.o;
    for (const type of PRESSES) win.addEventListener(type, this.onPress, { capture: true, passive: false });
    win.addEventListener('click', this.onClick, true);
    win.addEventListener('keydown', this.onKey, true);
    this.cursor = doc.createElement('style');
    this.cursor.setAttribute('data-openidiom-ui', '');
    this.cursor.textContent = `*:not([data-openidiom-ui]){cursor:${cursorOf(this.o.stops)}!important}`;
    (doc.head ?? doc.documentElement).append(this.cursor);
  }

  /** While the person talks: whatever the pointer is on. */
  follow(): void {
    if (!this.mouse) return;
    this.start('follow');
    this.look();
  }

  /** Stops following and keeps the ring where it is. Null when it is round nothing. */
  hold(target = this.target): PointTarget | null {
    this.release();
    this.target = target;
    if (!target) { this.clear(); return null; }
    this.kept = this.kept.filter((k) => !sameTarget(k, target)).slice(1 - MAX_POINTS);
    this.mode = 'held';
    this.g.classList.remove('walk');
    // The dots draw in, then sit.
    if (!this.calm()) this.pad.v = -190;
    this.wake();
    return target;
  }

  clear(): void {
    this.release();
    this.mode = 'off';
    this.target = null;
    this.kept = [];
    this.others?.replaceChildren();
    this.g?.classList.remove('on', 'walk');
    this.shown = false;
    this.o.win.cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.host) this.host.hidden = true;
  }

  setColors(stops: ThemeStops): void {
    this.o.stops = stops;
    this.grad?.querySelectorAll('stop').forEach((s, i) => s.setAttribute('stop-color', stops[i] ?? stops[0]));
  }

  destroy(): void {
    this.clear();
    this.o.win.removeEventListener('pointermove', this.onMove, true);
    this.host?.remove();
    this.host = null;
  }

  /* ---- listening ---- */

  private start(mode: Mode): void {
    this.clear();
    this.build();
    this.mode = mode;
    this.host!.hidden = false;
    this.g.classList.add('walk');
  }

  private release(): void {
    const { win } = this.o;
    for (const type of PRESSES) win.removeEventListener(type, this.onPress, true);
    win.removeEventListener('click', this.onClick, true);
    win.removeEventListener('keydown', this.onKey, true);
    this.cursor?.remove();
    this.cursor = null;
  }

  private onMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    this.mouse = { x: e.clientX, y: e.clientY };
    if (this.mode !== 'pick' && this.mode !== 'follow') return;
    this.stale = true;
    this.wake();
  };

  /** Open Idiom's own bar still works while pointing, so Cancel can be pressed. */
  private ours(e: Event): boolean {
    const within = this.o.within?.() ?? null;
    for (const n of e.composedPath()) {
      if (n === within && within) return false;
      if (n instanceof Element && n.hasAttribute('data-openidiom-ui')) return true;
    }
    return false;
  }

  private onPress = (e: Event): void => {
    if (this.ours(e)) return;
    // A tap has to go on to be a click, which is where it is picked up.
    if (e.type !== 'touchend' && !(e.type === 'pointerdown' && (e as PointerEvent).pointerType === 'touch')) e.preventDefault();
    e.stopImmediatePropagation();
  };

  private onClick = (e: MouseEvent): void => {
    if (this.ours(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const target = this.o.at(e.clientX, e.clientY);
    if (target) this.o.onPick(target, e.shiftKey);
  };

  private onKey = (e: KeyboardEvent): void => {
    const by = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    // Enter on Cancel is Cancel.
    const cancel = e.composedPath().some((n) => n instanceof Element && n.hasAttribute('data-openidiom-cancel'));
    const done = e.key === 'Escape' || (e.key === 'Enter' && this.target && !cancel);
    if (!by && !done) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === 'Escape') this.o.onCancel();
    else if (done) this.o.onPick(this.target!, e.shiftKey);
    else {
      const next = this.o.step(this.target, by as 1 | -1);
      if (!next) return;
      this.aim(next);
      this.o.onKey?.(next);
    }
  };

  /* ---- drawing ---- */

  private build(): void {
    if (this.host) return;
    const { doc } = this.o;
    const host = doc.createElement('div');
    host.setAttribute('data-openidiom-ui', '');
    host.setAttribute('aria-hidden', 'true');
    host.hidden = true;
    const root = host.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = RING_CSS;
    const node = <K extends keyof SVGElementTagNameMap>(tag: K, set: Record<string, string> = {}): SVGElementTagNameMap[K] => {
      const e = doc.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(set)) e.setAttribute(k, v);
      return e;
    };
    const svg = node('svg');
    this.grad = node('linearGradient', { id: 'dots', x1: '0', y1: '0', x2: '1', y2: '1' });
    for (const at of ['0', '.55', '1']) this.grad.append(node('stop', { offset: at }));
    this.g = node('g');
    this.ring = node('rect', { stroke: 'url(#dots)' });
    this.g.append(this.ring);
    this.others = node('g', { class: 'on' });
    svg.append(this.grad, this.others, this.g);
    root.append(style, svg);
    (doc.body ?? doc.documentElement).append(host);
    this.host = host;
    this.setColors(this.o.stops);
  }

  private calm(): boolean {
    return !!this.o.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  private look(): void {
    this.stale = false;
    this.aim(this.mouse ? this.o.at(this.mouse.x, this.mouse.y) : null);
  }

  private aim(target: PointTarget | null): void {
    const now = this.o.win.performance.now();
    if (!sameTarget(this.target, target)) {
      // "Compare this with this", said while the pointer goes from one to the other.
      if (this.following && this.target && now - this.since >= REST_MS) this.kept = [...this.kept.filter((k) => !sameTarget(k, this.target)), this.target].slice(1 - MAX_POINTS);
      this.since = now;
    }
    this.target = target;
    this.wake();
  }

  private boxOf(t: PointTarget): Rect | null {
    // A whole card is ringed at its edge, not round its words.
    const from = t.el ?? t.range;
    const r = t.box ? t.box() : from?.getBoundingClientRect();
    return r && (r.width || r.height) ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  }

  private wake(): void {
    if (!this.raf) {
      this.last = 0;
      this.raf = this.o.win.requestAnimationFrame(this.frame);
    }
  }

  /** The rings of what is already picked sit still round it. */
  private drawKept(): void {
    const { others, kept } = this;
    while (others.childElementCount > kept.length) others.lastElementChild!.remove();
    while (others.childElementCount < kept.length) {
      const ring = this.ring.cloneNode() as SVGRectElement;
      others.append(ring);
    }
    kept.forEach((t, i) => {
      const box = this.boxOf(t);
      const py = t.el || t.box ? SNUG : 1;
      const h = (box?.h ?? 0) + py * 2;
      const at: Record<string, number> = box ? { x: box.x - SNUG, y: box.y - py, width: box.w + SNUG * 2, height: h, rx: Math.min(12, h / 2) } : { width: 0, height: 0 };
      for (const [k, v] of Object.entries(at)) others.children[i]!.setAttribute(k, v.toFixed(1));
      others.children[i]!.toggleAttribute('hidden', !box);
    });
  }

  /** Runs while there is a ring, because the page under it can scroll or move at any time. */
  private frame = (now: number): void => {
    this.raf = 0;
    if (this.mode === 'off' || !this.host) return;
    if (this.stale && this.mode !== 'held') this.look();
    this.drawKept();
    const box = this.target && this.boxOf(this.target);
    this.g.classList.toggle('on', !!box);
    if (box) {
      const dt = Math.min(0.032, this.last ? (now - this.last) / 1000 : 0.016);
      const jump = !this.shown || this.calm();
      for (const k of SIDES) {
        const s = this.s[k];
        // Settled, the ring is tied to its words. Only a change of target springs.
        if (jump || (this.mode === 'held' && Math.abs(s.v) < 1)) { s.x = box[k]; s.v = 0; } else {
          s.v += (STIFF * (box[k] - s.x) - DAMP * s.v) * dt;
          s.x += s.v * dt;
        }
      }
      const want = this.mode === 'held' ? SNUG : LOOSE;
      if (this.calm()) this.pad = { x: want, v: 0 };
      else {
        this.pad.v += (520 * (want - this.pad.x) - 17 * this.pad.v) * dt;
        this.pad.x += this.pad.v * dt;
      }
      this.shown = true;
      const p = this.pad.x;
      const w = Math.max(0, this.s.w.x + p * 2);
      // Letters come with room above and below already. More would strike through the lines next to them.
      const py = this.target?.el || this.target?.box ? p : Math.max(0, p - 4);
      const h = Math.max(0, this.s.h.x + py * 2);
      const set = (k: string, v: number): void => this.ring.setAttribute(k, v.toFixed(1));
      set('x', this.s.x.x - p); set('y', this.s.y.x - py); set('width', w); set('height', h); set('rx', Math.min(12, h / 2));
    } else this.shown = false;
    this.last = now;
    if (this.target || this.stale || this.kept.length) this.raf = this.o.win.requestAnimationFrame(this.frame);
  };
}
