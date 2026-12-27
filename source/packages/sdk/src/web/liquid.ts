/**
 * Liquid motion for the bar. The page's own layout decides where every surface ends up. When that changes,
 * this draws the surfaces as drops that spring from where they were to where they are now, and melt into
 * each other on the way. At rest nothing here is on screen: the surfaces draw themselves, crisp.
 */
const SVG = 'http://www.w3.org/2000/svg';

interface Spring { x: number; v: number; to: number }
interface Rect { x: number; y: number; w: number; h: number; r: number }
type Key = keyof Rect;
interface Drop { el: HTMLElement; s: Record<Key, Spring>; edge: SVGRectElement; skin: SVGRectElement; out: boolean }

const KEYS: Key[] = ['x', 'y', 'w', 'h', 'r'];
/** Stiffness and damping. A surface pouring out overshoots a little, one going back does not. */
const POUR: [number, number] = [1100, 54];
const BACK: [number, number] = [1300, 72];
const STILL = 0.5;
/** A slow frame is made up for, so a busy page does not slow the motion. Longer than this, such as after a hidden tab, is not. */
const MAX_DT = 0.1;
const STEP = 0.004;
/**
 * How far surfaces reach for each other, as the blur between them. Suggestions rest 8px apart, and a blur above
 * 5.4 joins across that, so it stays under it and thins out as they arrive: every gap opens on the way, not at the end.
 */
const GLUE = 5;
const GLUE_PER_PX = 1 / 12;

let made = 0;

export class Liquid {
  private readonly svg: SVGSVGElement;
  private readonly filter: SVGFilterElement;
  private readonly blur: SVGFEGaussianBlurElement;
  private readonly edges: SVGGElement;
  private readonly skins: SVGGElement;
  private readonly drops = new Map<string, Drop>();
  private raf = 0;
  private last = 0;
  private guard = 0;

  /**
   * `frame` is the dock. While something moves it carries data-flow, and its surfaces drop their own paint.
   * `source` is the surface the others pour out of.
   */
  constructor(private readonly frame: HTMLElement, private readonly source: string, private readonly win: Window, private readonly calm: () => boolean, private readonly right = false) {
    const id = `openidiom-goo-${++made}`;
    const node = <K extends keyof SVGElementTagNameMap>(tag: K, set: Record<string, string>, ...kids: Element[]): SVGElementTagNameMap[K] => {
      const e = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(set)) e.setAttribute(k, v);
      e.append(...kids);
      return e;
    };
    this.blur = node('feGaussianBlur', { stdDeviation: String(GLUE) });
    this.filter = node('filter', { id, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' },
      this.blur,
      node('feColorMatrix', { values: '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -11' }));
    this.edges = node('g', { filter: `url(#${id})`, class: 'goo-edge' });
    this.skins = node('g', { filter: `url(#${id})`, class: 'goo-skin' });
    this.svg = node('svg', { class: 'goo', 'aria-hidden': 'true' }, node('defs', {}, this.filter), this.edges, this.skins);
    frame.prepend(this.svg);
  }

  /** Call after the layout changed, with every surface on screen now. */
  to(surfaces: Record<string, HTMLElement>): void {
    const at = this.measure(surfaces);
    if (this.calm()) {
      this.rest(at, surfaces);
      return;
    }
    const from = this.drops.get(this.source);
    let moved = false;
    for (const [name, box] of Object.entries(at)) {
      let d = this.drops.get(name);
      if (!d) {
        const start = from && name !== this.source ? this.seed(from) : box;
        d = this.add(name, surfaces[name]!, start);
        if (from && name !== this.source) moved = true;
      }
      d.out = false;
      d.el = surfaces[name]!;
      for (const k of KEYS) {
        if (Math.abs(d.s[k].to - box[k]) > STILL) moved = true;
        d.s[k].to = box[k];
      }
    }
    for (const [name, d] of this.drops) {
      if (name in at || d.out) continue;
      d.out = true;
      moved = true;
      const home = at[this.source];
      if (home) Object.assign(d.s, this.springsTo(d, { x: home.x, y: home.y, w: Math.min(40, home.w), h: Math.min(40, home.h), r: 20 }));
    }
    if (moved) this.start();
  }

  /** The window changed size: nothing pours, everything is simply where it is. */
  reset(surfaces: Record<string, HTMLElement>): void {
    this.rest(this.measure(surfaces), surfaces);
  }

  destroy(): void {
    this.stop();
    this.drops.clear();
    this.svg.remove();
  }

  private measure(surfaces: Record<string, HTMLElement>): Record<string, Rect> {
    const o = this.frame.getBoundingClientRect();
    const out: Record<string, Rect> = {};
    // From the bottom middle of the dock, or its bottom corner, which stays put while the dock grows and shrinks around it.
    const ox = this.right ? o.right : o.left + o.width / 2;
    for (const [name, el] of Object.entries(surfaces)) {
      const held = el.style.transform;
      if (held) el.style.transform = '';
      const r = el.getBoundingClientRect();
      if (held) el.style.transform = held;
      if (!r.width || !r.height) continue;
      out[name] = { x: r.left + r.width / 2 - ox, y: r.top + r.height / 2 - o.bottom, w: r.width, h: r.height, r: Math.min(parseFloat(this.win.getComputedStyle(el).borderTopLeftRadius) || 0, r.height / 2) };
    }
    return out;
  }

  private seed(d: Drop): Rect {
    return { x: d.s.x.x, y: d.s.y.x, w: Math.min(40, d.s.w.x), h: Math.min(40, d.s.h.x), r: 20 };
  }

  private springsTo(d: Drop, to: Rect): Record<Key, Spring> {
    const out = {} as Record<Key, Spring>;
    for (const k of KEYS) out[k] = { ...d.s[k], to: to[k] };
    return out;
  }

  private add(name: string, el: HTMLElement, at: Rect): Drop {
    const s = {} as Record<Key, Spring>;
    for (const k of KEYS) s[k] = { x: at[k], v: 0, to: at[k] };
    const rect = (): SVGRectElement => document.createElementNS(SVG, 'rect');
    const d: Drop = { el, s, edge: rect(), skin: rect(), out: false };
    this.edges.append(d.edge);
    this.skins.append(d.skin);
    this.drops.set(name, d);
    return d;
  }

  private rest(at: Record<string, Rect>, surfaces: Record<string, HTMLElement>): void {
    this.stop();
    for (const [name, d] of this.drops) if (!(name in at)) this.remove(name, d);
    for (const [name, box] of Object.entries(at)) {
      const d = this.drops.get(name) ?? this.add(name, surfaces[name]!, box);
      d.out = false;
      d.el = surfaces[name]!;
      for (const k of KEYS) d.s[k] = { x: box[k], v: 0, to: box[k] };
    }
  }

  private remove(name: string, d: Drop): void {
    d.edge.remove();
    d.skin.remove();
    this.drops.delete(name);
  }

  private start(): void {
    this.frame.dataset.flow = 'true';
    this.frameFilter();
    // A tab in the background gets no frames, and a surface must never be left without its paint.
    this.win.clearTimeout(this.guard);
    this.guard = this.win.setTimeout(() => this.settle(), 600);
    if (this.raf) return;
    this.last = 0;
    this.draw();
    this.raf = this.win.requestAnimationFrame(this.tick);
  }

  /** Only the part of the screen that something crosses goes through the blur, which is what costs. */
  private frameFilter(): void {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { s } of this.drops.values()) {
      for (const at of ['x', 'to'] as const) {
        x0 = Math.min(x0, s.x[at] - s.w[at] / 2);
        x1 = Math.max(x1, s.x[at] + s.w[at] / 2);
        y0 = Math.min(y0, s.y[at] - s.h[at] / 2);
        y1 = Math.max(y1, s.y[at] + s.h[at] / 2);
      }
    }
    const pad = 70;
    for (const [k, v] of Object.entries({ x: x0 - pad, y: y0 - pad, width: x1 - x0 + 2 * pad, height: y1 - y0 + 2 * pad })) this.filter.setAttribute(k, v.toFixed(0));
  }

  private stop(): void {
    this.win.cancelAnimationFrame(this.raf);
    this.win.clearTimeout(this.guard);
    this.raf = 0;
    delete this.frame.dataset.flow;
    for (const d of this.drops.values()) d.el.style.transform = '';
  }

  private settle(): void {
    for (const [name, d] of [...this.drops]) {
      if (d.out) this.remove(name, d);
      else for (const k of KEYS) d.s[k] = { x: d.s[k].to, v: 0, to: d.s[k].to };
    }
    this.stop();
  }

  private readonly tick = (now: number): void => {
    const dt = this.last ? Math.min(MAX_DT, (now - this.last) / 1000) : 0.016;
    this.last = now;
    const steps = Math.ceil(dt / STEP);
    let busy = false;
    for (const d of this.drops.values()) {
      const [k, c] = d.out ? BACK : POUR;
      for (const key of KEYS) {
        const s = d.s[key];
        for (let i = 0; i < steps; i++) {
          s.v += (k * (s.to - s.x) - c * s.v) * (dt / steps);
          s.x += s.v * (dt / steps);
        }
        if (Math.abs(s.to - s.x) > STILL || Math.abs(s.v) > 20) busy = true;
      }
    }
    if (!busy) {
      this.settle();
      return;
    }
    this.draw();
    this.raf = this.win.requestAnimationFrame(this.tick);
  };

  private draw(): void {
    let far = 0;
    for (const { s } of this.drops.values()) far = Math.max(far, Math.abs(s.x.to - s.x.x), Math.abs(s.y.to - s.y.x));
    this.blur.setAttribute('stdDeviation', Math.max(0.4, Math.min(GLUE, far * GLUE_PER_PX)).toFixed(2));
    for (const [name, d] of this.drops) {
      const { x, y, w, h, r } = d.s;
      // What moves fast stretches along its way and thins across it.
      const q = Math.max(-0.2, Math.min(0.2, (Math.abs(x.v) - Math.abs(y.v)) / 9000));
      const ww = Math.max(0, w.x * (1 + q));
      const hh = Math.max(0, h.x * (1 - q));
      for (const [rect, g] of [[d.edge, 1], [d.skin, 0]] as const) {
        rect.setAttribute('x', (x.x - ww / 2 - g).toFixed(2));
        rect.setAttribute('y', (y.x - hh / 2 - g).toFixed(2));
        rect.setAttribute('width', (ww + 2 * g).toFixed(2));
        rect.setAttribute('height', (hh + 2 * g).toFixed(2));
        rect.setAttribute('rx', (Math.min(Math.max(0, r.x), ww / 2, hh / 2) + g).toFixed(2));
      }
      if (d.out) continue;
      // The pill's content rides on its left edge, where the orb is. The rest rides on the middle.
      const dx = name === this.source ? x.x - w.x / 2 - (x.to - w.to / 2) : x.x - x.to;
      const dy = y.x - y.to;
      d.el.style.transform = Math.abs(dx) + Math.abs(dy) < 0.05 ? '' : `translate(${dx.toFixed(2)}px,${dy.toFixed(2)}px)`;
    }
  }
}
