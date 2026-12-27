import type { Box, OrbState } from '../types';
import { DEFAULT_THEME, INK, themeStops } from './tokens';
import type { ThemeStops } from './tokens';

/*
 * The dot-matrix orb, ported from the design canvas.
 *
 * Every moving thing is a body on a spring: frequency in Hz and damping ratio.
 * Travel 2.2 Hz, ratio 0.62: about 8% overshoot, the small thump of something arriving.
 * Landing squash 5 Hz, ratio 0.45: a quick wobble that dies in two cycles.
 * State blends 2.6 Hz, ratio 0.8: fast, with no visible bounce.
 * Each dot also trails the orb on its own small spring, which is where the tail comes from.
 */

const TWO_PI = Math.PI * 2;
const STATES: readonly OrbState[] = ['idle', 'listening', 'thinking', 'going', 'landed', 'speaking', 'ask', 'done', 'cant'];

export type RGB = [number, number, number];

interface Body { x: number; v: number; t: number; k: number; c: number }

function body(x: number, hz: number, ratio: number): Body {
  const w = TWO_PI * hz;
  return { x, v: 0, t: x, k: w * w, c: 2 * ratio * w };
}
function stepBody(b: Body, h: number): void {
  b.v += (-b.k * (b.x - b.t) - b.c * b.v) * h;
  b.x += b.v * h;
}
function rest(b: Body, x: number): void { b.x = x; b.t = x; b.v = 0; }

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n);
const clamp01 = (n: number): number => clamp(n, 0, 1);

/* ------------------------------------------------------------------ */
/* Colour                                                              */
/* ------------------------------------------------------------------ */

export function parseColor(value: string | undefined): RGB | null {
  const s = (value ?? '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const h = m[1]!;
    return [parseInt(h[0]! + h[0]!, 16), parseInt(h[1]! + h[1]!, 16), parseInt(h[2]! + h[2]!, 16)];
  }
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const h = m[1]!;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s);
  if (m) return [clamp(+m[1]!, 0, 255), clamp(+m[2]!, 0, 255), clamp(+m[3]!, 0, 255)];
  return null;
}

const luma = (c: RGB): number => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/**
 * The grey the orb turns when it cannot do something. Not a fixed colour: it sits at the
 * theme's own average lightness, washed out a little, and carries the ink's faint tint.
 * For Honey on the brand ink this lands within a step or two of the design's #9EA3AF.
 */
function greyFor(stops: RGB[], ink: RGB): RGB {
  const mean = stops.reduce((sum, s) => sum + luma(s), 0) / stops.length;
  const y = clamp(mean + (255 - mean) * 0.12, 96, 200);
  const base = luma(ink);
  const spread = Math.max(...ink) - Math.min(...ink);
  const k = spread > 0 ? 17 / spread : 0;
  return [0, 1, 2].map((i) => Math.round(clamp(y + (ink[i]! - base) * k, 0, 255))) as RGB;
}

interface Palette { a: RGB; b: RGB; c: RGB; grey: RGB }

function paletteOf(stops: readonly string[] | undefined, ink: string | undefined): Palette {
  const fallback = themeStops(DEFAULT_THEME);
  const [a, b, c] = [0, 1, 2].map((i) => parseColor(stops?.[i]) ?? parseColor(fallback[i])!) as [RGB, RGB, RGB];
  return { a, b, c, grey: greyFor([a, b, c], parseColor(ink) ?? parseColor(INK)!) };
}

/* ------------------------------------------------------------------ */
/* The orb itself: dots on a sphere, blends, and how they are drawn    */
/* ------------------------------------------------------------------ */

export interface Dot {
  lat: number; lon: number; cl: number; sl: number;
  /** Phase, so no two dots breathe or bubble together. */
  n: number;
  /** How heavily it trails. */
  w: number;
  /** One dot in three opens into the ring when the orb asks. */
  halo: boolean;
  /** Where on the ring it goes. */
  ring: number;
  /** Trail offset and its velocity, in radii. */
  lx: number; ly: number; lvx: number; lvy: number;
}

export function makeDots(rings: number): Dot[] {
  const dots: Dot[] = [];
  let i = 0;
  for (let r = 0; r < rings; r++) {
    const lat = -1.31 + (2.62 * r) / (rings - 1);
    const n = Math.max(5, Math.round(rings * 1.9 * Math.cos(lat)));
    for (let k = 0; k < n; k++) {
      const lon = (TWO_PI * k) / n + r * 0.4;
      dots.push({
        lat, lon, cl: Math.cos(lat), sl: Math.sin(lat),
        n: i * 2.399, w: 0.25 + ((i * 7919) % 100) / 80, halo: i % 3 === 0, ring: lon,
        lx: 0, ly: 0, lvx: 0, lvy: 0,
      });
      i++;
    }
  }
  // The design sends each ring dot out along its own longitude. With few dots that leaves a wide gap in the ring,
  // so space them evenly, in the same order around, and each still opens out close to where it sat.
  const halo = dots.filter((d) => d.halo);
  const at = (d: Dot): number => ((d.lon % TWO_PI) + TWO_PI) % TWO_PI;
  halo.sort((a, b) => at(a) - at(b));
  const start = halo.length ? at(halo[0]!) : 0;
  halo.forEach((d, k) => { d.ring = start + (TWO_PI * k) / halo.length; });
  return dots;
}

/** 9 rings at a radius of 20 and 15 at 78, as drawn in the design, and sensible in between. */
function ringsFor(radius: number): number {
  return clamp(Math.round(1.31 * Math.sqrt(Math.max(1, radius)) + 3.4), 6, 18);
}

type Blend = 'bubble' | 'wave' | 'band' | 'halo' | 'sag' | 'grey' | 'glow';
const BLENDS: readonly Blend[] = ['bubble', 'wave', 'band', 'halo', 'sag', 'grey', 'glow'];

const TILT_COS = Math.cos(0.38);
const TILT_SIN = Math.sin(0.38);
const LAG_K = 410;
const LAG_C = 20;
const LAG_TAU = 0.045;
/** Dot radius as a share of the gap between rings, so small orbs keep readable dots. */
const DOT_SHARE = 0.504;
const MIN_DOT = 0.75;

interface DrawBounds {
  /** Nothing is drawn farther than this from (mx, my). 0 means no limit. */
  limit: number;
  mx: number;
  my: number;
  /** Dots that trail far behind thin out, so a tail ends in the air and never at the canvas edge. */
  fadeTail?: boolean;
}

class Core {
  dots: Dot[];
  rings: number;
  readonly p: Record<Blend, Body> = {
    bubble: body(0, 2.6, 0.8), wave: body(0, 2.6, 0.8), band: body(0, 2.6, 0.8), halo: body(0, 2.2, 0.7),
    sag: body(0, 2.6, 0.8), grey: body(0, 2.6, 0.8), glow: body(0, 1.6, 0.5),
  };
  readonly sq = body(0, 5, 0.45);
  spin = 0;
  /** Unit direction of the last travel. Stretch and squash run along it. */
  ux = 0;
  uy = 1;
  t = 0;
  /** Seconds since the last landing. */
  ripple = 9;
  /** Voice or word energy, 0 to 1. Decays by itself. */
  energy = 0;
  /** Smoothed energy while listening. */
  level = 0;
  talk = false;
  private buf = new Float32Array(0);

  constructor(rings: number) {
    this.rings = rings;
    this.dots = makeDots(rings);
  }

  setRings(rings: number): void {
    if (rings === this.rings) return;
    this.rings = rings;
    this.dots = makeDots(rings);
  }

  aim(state: OrbState): void {
    const p = this.p;
    for (const k of BLENDS) p[k].t = 0;
    this.talk = state === 'listening';
    if (state === 'listening') p.wave.t = 1;
    if (state === 'thinking') p.bubble.t = 1;
    if (state === 'going') p.bubble.t = 0.12;
    if (state === 'landed') p.glow.t = 0.45;
    if (state === 'speaking') p.band.t = 1;
    if (state === 'ask') p.halo.t = 1;
    if (state === 'done') p.glow.t = 0.2;
    if (state === 'cant') { p.sag.t = 1; p.grey.t = 1; }
  }

  /** Advance by h seconds (at most 1/60). vx, vy is the velocity the dots trail behind, in radii per second. */
  step(h: number, spinBoost: number, vx: number, vy: number): void {
    const p = this.p;
    const n = Math.max(1, Math.round(h * 240));
    const hs = h / n;
    for (let i = 0; i < n; i++) {
      for (const k of BLENDS) stepBody(p[k], hs);
      stepBody(this.sq, hs);
    }
    const want = this.talk ? 0.35 + 0.65 * this.energy : 0;
    this.level += (want - this.level) * Math.min(1, h * 12);
    this.energy *= Math.exp(-h * 6);
    this.ripple += h;
    this.t += h;
    this.spin += h * (0.28 + 0.9 * p.bubble.x + 0.5 * p.halo.x + spinBoost);
    for (const d of this.dots) {
      const tx = -vx * LAG_TAU * d.w;
      const ty = -vy * LAG_TAU * d.w;
      d.lvx += (-LAG_K * (d.lx - tx) - LAG_C * d.lvx) * h; d.lx += d.lvx * h;
      d.lvy += (-LAG_K * (d.ly - ty) - LAG_C * d.lvy) * h; d.ly += d.lvy * h;
    }
  }

  /** Put the dots where they would settle at a steady velocity. For still frames. */
  settle(vx: number, vy: number): void {
    for (const d of this.dots) {
      d.lx = -vx * LAG_TAU * d.w; d.ly = -vy * LAG_TAU * d.w;
      d.lvx = 0; d.lvy = 0;
    }
  }

  draw(c: CanvasRenderingContext2D, pal: Palette, cx: number, cy: number, R: number, stretch: number, bounds: DrawBounds, alpha: number): void {
    const p = this.p;
    const t = this.t;
    const su = 1 + stretch + this.sq.x * 0.5;
    const sn = 1 - 0.5 * stretch - this.sq.x * 0.25;
    const bubble = p.bubble.x, wave = p.wave.x, band = p.band.x, halo = p.halo.x, sag = p.sag.x;
    const grey = clamp01(p.grey.x);
    const glow = Math.max(0, p.glow.x);
    const rip = 0.11 * Math.exp(-this.ripple * 3.2);
    const { limit, mx, my } = bounds;

    this.drawGlow(c, pal, cx, cy, R, glow, grey, bounds, alpha);

    const calm = clamp01(1 - bubble - wave - band - halo - sag);
    const breath = 0.018 * calm * Math.sin(t * 1.3);
    const shimmer = Math.max(0.012, 0.3 / R);
    const dotR = (R * DOT_SHARE) / (this.rings - 1);
    const fade = limit > 0 ? Math.max(1.5, limit * 0.06) : 0;
    // A small orb needs a bolder ring and band than the design drew at full size, or they are lost.
    const small = clamp01((40 - R) / 25);
    // The ring is half as wide again as the orb. Where the canvas is tight it pulls in just enough to stay whole.
    const ringDot = Math.max(MIN_DOT, dotR * 1.12 * (1 + 0.4 * small));
    const ringW = limit > 0 ? clamp((limit - 0.75 - fade - ringDot) / R, 1.2, 1.5) : 1.5;
    const ringH = ringW * (0.46 / 1.5);
    const dots = this.dots;
    if (this.buf.length < dots.length * 7) this.buf = new Float32Array(dots.length * 7);
    const buf = this.buf;

    for (let i = 0; i < dots.length; i++) {
      const d = dots[i]!;
      const lon = d.lon + this.spin;
      const x = d.cl * Math.cos(lon), y = d.sl, z = d.cl * Math.sin(lon);
      const y2 = y * TILT_COS - z * TILT_SIN, z2 = y * TILT_SIN + z * TILT_COS;
      const pop = bubble * Math.max(0, Math.sin(d.n + t * 3.1) * Math.sin(d.n * 1.7 + t * 2.3));
      const word = band * this.energy * Math.exp(-y2 * y2 * 5);
      const rad = 1 + breath + shimmer * Math.sin(t * 1.6 + d.n) + 0.2 * pop
        + wave * this.level * 0.13 * Math.sin(7 * y2 - t * 9)
        + 0.16 * word
        + rip * Math.sin(9 * (1 - y2) - this.ripple * 13);
      let px = x * rad, py = y2 * rad, pz = z2;
      let ring = 0;
      if (halo > 0.001) {
        if (d.halo) {
          ring = clamp01(halo);
          const a = d.ring + t * 0.9;
          px += (ringW * Math.cos(a) - px) * halo;
          py += (ringH * Math.sin(a) - py) * halo;
          pz += (Math.sin(a) - pz) * halo;
        } else {
          px *= 1 - 0.24 * halo;
          py *= 1 - 0.24 * halo;
        }
      }
      py += sag * 0.2 * (0.6 + 0.4 * Math.sin(d.n * 3));
      px *= 1 + 0.06 * sag;
      const along = (px * this.ux + py * this.uy) * su;
      const across = (-px * this.uy + py * this.ux) * sn;
      px = along * this.ux - across * this.uy;
      py = along * this.uy + across * this.ux;

      const sx = cx + (px + d.lx) * R, sy = cy + (py + d.ly) * R;
      const depth = (pz + 1) / 2;
      const size = Math.max(MIN_DOT, dotR * (0.5 + 0.62 * depth) * (1 + 0.6 * pop) * (1 + 0.45 * word) * (1 + 0.4 * small * ring));
      let al = (pz > 0 ? 0.55 + 0.45 * pz : 0.17 + 0.15 * small * ring) * alpha;
      if (limit > 0) al *= clamp01((limit - 0.75 - Math.hypot(sx - mx, sy - my) - size) / fade);
      if (bounds.fadeTail) al *= 1 - clamp01((Math.hypot(d.lx, d.ly) - 0.3) / 0.7);

      const m = clamp01(((px + py) * 0.5 + 1) / 2);
      const from = m < 0.5 ? pal.a : pal.b, to = m < 0.5 ? pal.b : pal.c;
      const u = m < 0.5 ? m * 2 : (m - 0.5) * 2;
      const o = i * 7;
      buf[o] = sx; buf[o + 1] = sy; buf[o + 2] = size; buf[o + 3] = al;
      for (let ch = 0; ch < 3; ch++) {
        const tone = from[ch]! + (to[ch]! - from[ch]!) * u;
        buf[o + 4 + ch] = tone + (pal.grey[ch]! - tone) * grey;
      }
      // The sign of the size marks the far side, which is painted first.
      if (pz <= 0) buf[o + 2] = -size;
    }

    for (let pass = 0; pass < 2; pass++) {
      for (let o = 0; o < dots.length * 7; o += 7) {
        const size = buf[o + 2]!;
        if ((pass === 0) !== (size < 0) || buf[o + 3]! <= 0.004) continue;
        c.fillStyle = `rgba(${Math.round(buf[o + 4]!)},${Math.round(buf[o + 5]!)},${Math.round(buf[o + 6]!)},${buf[o + 3]!.toFixed(3)})`;
        c.beginPath();
        c.arc(buf[o]!, buf[o + 1]!, Math.abs(size), 0, TWO_PI);
        c.fill();
      }
    }
  }

  private drawGlow(c: CanvasRenderingContext2D, pal: Palette, cx: number, cy: number, R: number, glow: number, grey: number, bounds: DrawBounds, alpha: number): void {
    const inner = R * 0.2;
    const outer = R * (1.7 + 0.25 * glow);
    const strength = (0.2 + 0.3 * glow) * (1 - 0.7 * grey) * alpha;
    const room = bounds.limit > 0 ? bounds.limit - Math.hypot(cx - bounds.mx, cy - bounds.my) : outer;
    const edge = Math.min(outer, room);
    if (edge <= inner || strength <= 0) return;
    const rgb = `${pal.b[0]},${pal.b[1]},${pal.b[2]}`;
    const g = c.createRadialGradient(cx, cy, inner, cx, cy, edge);
    if (edge >= outer) {
      g.addColorStop(0, `rgba(${rgb},${strength.toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
    } else {
      // The design's glow reaches past a small canvas. Keep its falloff and ease it out before the edge.
      const steps = 6;
      for (let i = 0; i <= steps; i++) {
        const r = inner + ((edge - inner) * i) / steps;
        const u = clamp01((r / edge - 0.62) / 0.38);
        const window = 1 - u * u * (3 - 2 * u);
        const a = strength * (1 - (r - inner) / (outer - inner)) * window;
        g.addColorStop(i / steps, `rgba(${rgb},${Math.max(0, a).toFixed(3)})`);
      }
    }
    c.fillStyle = g;
    c.beginPath();
    c.arc(cx, cy, edge, 0, TWO_PI);
    c.fill();
  }
}

/* ------------------------------------------------------------------ */
/* Shared plumbing                                                     */
/* ------------------------------------------------------------------ */

type Win = Window & typeof globalThis;

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

function motionQuery(win: Win | null): MediaQueryList | null {
  try {
    return win && typeof win.matchMedia === 'function' ? win.matchMedia('(prefers-reduced-motion: reduce)') : null;
  } catch {
    return null;
  }
}

function pixelRatio(win: Win | null): number {
  return clamp(win?.devicePixelRatio || 1, 1, 3);
}

/* ------------------------------------------------------------------ */
/* OrbEngine                                                           */
/* ------------------------------------------------------------------ */

export interface OrbEngineOptions {
  /** CSS pixels. Default 44. */
  size?: number;
  colors?: ThemeStops;
  /** The neutral the "cant" grey takes its tint from. Default is the brand ink. */
  ink?: string;
  /** False: nothing is scheduled until start(). Draw frames yourself with tick(). Default true. */
  autoplay?: boolean;
}

/** Orb radius as a share of the canvas, per state, so that nothing a state does can reach the edge. */
const RADIUS: Record<OrbState, number> = {
  idle: 0.4, listening: 0.385, thinking: 0.36, going: 0.31, landed: 0.385, speaking: 0.385, ask: 0.295, done: 0.39, cant: 0.36,
};

/** In a small canvas the asking orb gives up a little of its own size, so its ring keeps its full width. */
function radiusFor(state: OrbState, size: number): number {
  const share = state === 'ask' ? RADIUS.ask - 0.045 * clamp01((64 - size) / 44) : RADIUS[state];
  return size * share;
}

/** While going the orb stays in its canvas, so the trip is imagined: up and to the right, again and again. */
const HEADING_X = 0.5;
const HEADING_Y = -0.866;
const TRIP_LAG = 2.2;
const TRIP_DWELL = 0.14;
const STILL_FADE_MS = 180;
const PARK_MS = 250;
const WORD_BEATS = [0.21, 0.19, 0.25, 0.18, 0.23];

export class OrbEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly win: Win | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly mq: MediaQueryList | null;
  private readonly core: Core;
  private pal: Palette;
  private stops: ThemeStops;
  private ink: string;
  private size: number;
  private current: OrbState = 'idle';

  private readonly x = body(0, 2.2, 0.62);
  private readonly y = body(0, 2.2, 0.62);
  private readonly r = body(0, 3, 0.7);
  private readonly trip = body(0, 2.2, 0.62);
  private readonly go = body(0, 2.6, 0.8);
  private dwell = 0;
  private stretch = 0;
  private fedAt = -1e9;
  private beatAt = 0;
  private beat = 0;
  private shotAt = -1e9;

  private running = false;
  private destroyed = false;
  private raf = 0;
  private parkTimer = 0;
  private last = 0;

  private reduced = false;
  private stillFrom: HTMLCanvasElement | null = null;
  private stillTo: HTMLCanvasElement | null = null;
  private fade = 1;
  private fadeRaf = 0;
  private fadeLast = 0;

  constructor(canvas: HTMLCanvasElement, opts: OrbEngineOptions = {}) {
    this.canvas = canvas;
    this.win = (canvas.ownerDocument?.defaultView as Win | null | undefined) ?? (typeof window !== 'undefined' ? window : null);
    this.ctx = context2d(canvas);
    this.size = clampSize(opts.size ?? 44);
    this.stops = opts.colors ?? themeStops(DEFAULT_THEME);
    this.ink = opts.ink ?? INK;
    this.pal = paletteOf(this.stops, this.ink);
    this.core = new Core(ringsFor(radiusFor('idle', this.size)));
    rest(this.r, radiusFor('idle', this.size));
    canvas.style.width = `${this.size}px`;
    canvas.style.height = `${this.size}px`;

    this.mq = motionQuery(this.win);
    this.reduced = !!this.mq?.matches;
    this.mq?.addEventListener?.('change', this.onMotion);
    canvas.ownerDocument?.addEventListener('visibilitychange', this.onVisibility);

    if (this.reduced) this.stillTo = this.renderStill();
    this.paint();
    if (opts.autoplay !== false) this.start();
  }

  get state(): OrbState {
    return this.current;
  }

  setState(s: OrbState): void {
    if (this.destroyed || !STATES.includes(s)) return;
    const prev = this.current;
    this.current = s;
    this.core.aim(s);
    this.r.t = radiusFor(s, this.size);
    this.go.t = s === 'going' ? 1 : 0;
    // A repeat of the same state within a quarter of a second is a duplicate, not a new event.
    const fresh = prev !== s || this.core.t - this.shotAt > 0.25;
    if (fresh) {
      this.shotAt = this.core.t;
      if (s === 'going' && prev !== 'going') { rest(this.trip, 0); this.trip.t = 1; this.dwell = 0; }
      if (s === 'landed') {
        if (prev !== 'going') { this.core.ux = 0; this.core.uy = 1; }
        this.core.ripple = 0;
        this.core.sq.v -= 5;
      }
      if (s === 'done') { this.core.p.glow.v += 9; this.r.v -= this.size * 0.5; }
      if (s === 'cant') this.x.v += this.r.x * 6;
      if (s === 'speaking') this.beatAt = this.core.t + 0.08;
    }
    if (this.reduced) this.changeStill(prev !== s);
    else if (!this.running) this.paint();
  }

  /** Voice or word energy, 0 to 1. It lifts the orb at once and dies away by itself. */
  setLevel(level: number): void {
    if (this.destroyed || !(level >= 0)) return;
    this.core.energy = Math.max(this.core.energy, clamp01(level));
    this.fedAt = this.core.t;
  }

  setColors(c: ThemeStops): void {
    if (this.destroyed) return;
    this.stops = c;
    this.pal = paletteOf(c, this.ink);
    this.refresh();
  }

  resize(size: number): void {
    if (this.destroyed) return;
    this.size = clampSize(size);
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;
    this.core.setRings(ringsFor(radiusFor('idle', this.size)));
    rest(this.r, radiusFor(this.current, this.size));
    rest(this.x, 0);
    rest(this.y, 0);
    this.refresh();
  }

  start(): void {
    if (this.destroyed) return;
    this.running = true;
    this.wake();
  }

  stop(): void {
    this.running = false;
    this.halt();
    if (this.fade < 1) { this.fade = 1; this.paint(); }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.stop();
    this.destroyed = true;
    this.mq?.removeEventListener?.('change', this.onMotion);
    this.canvas.ownerDocument?.removeEventListener('visibilitychange', this.onVisibility);
    this.stillFrom = this.stillTo = null;
  }

  /** Advance the orb's own clock by dtMs and draw one frame. Deterministic: it never reads the wall clock. */
  tick(dtMs: number): void {
    if (this.destroyed) return;
    this.advance(Math.max(0, dtMs) || 0);
    this.paint();
  }

  /* ---- loop ---- */

  private loop = (now: number): void => {
    this.raf = 0;
    if (!this.running || this.destroyed || this.reduced) return;
    if (!this.canvas.isConnected) { this.park(); return; }
    const dt = this.last ? Math.min(50, now - this.last) : 1000 / 60;
    this.last = now;
    this.advance(dt);
    this.paint();
    this.raf = this.win!.requestAnimationFrame(this.loop);
  };

  private wake(): void {
    if (!this.running || this.destroyed || this.reduced || this.raf || this.parkTimer || !this.ctx) return;
    const win = this.win;
    if (!win || typeof win.requestAnimationFrame !== 'function') return;
    if (this.canvas.ownerDocument?.hidden) return;
    if (!this.canvas.isConnected) { this.park(); return; }
    this.last = 0;
    this.raf = win.requestAnimationFrame(this.loop);
  }

  /** Off the page there is nothing to draw. Look again now and then, without keeping the engine alive for it. */
  private park(): void {
    const win = this.win;
    if (!win || this.parkTimer) return;
    const ref: { deref(): OrbEngine | undefined } = typeof WeakRef === 'function' ? new WeakRef(this) : { deref: () => this };
    this.parkTimer = win.setTimeout(() => {
      const engine = ref.deref();
      if (!engine) return;
      engine.parkTimer = 0;
      engine.wake();
    }, PARK_MS);
  }

  private halt(): void {
    const win = this.win;
    if (this.raf) win?.cancelAnimationFrame(this.raf);
    if (this.fadeRaf) win?.cancelAnimationFrame(this.fadeRaf);
    if (this.parkTimer) win?.clearTimeout(this.parkTimer);
    this.raf = this.fadeRaf = this.parkTimer = 0;
  }

  private onVisibility = (): void => {
    if (this.canvas.ownerDocument?.hidden) {
      const fading = this.fade < 1;
      this.halt();
      if (fading) { this.fade = 1; this.paint(); }
    } else this.wake();
  };

  private onMotion = (): void => {
    const reduced = !!this.mq?.matches;
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    this.halt();
    this.fade = 1;
    this.stillFrom = null;
    if (reduced) {
      this.stillTo = this.renderStill();
      this.paint();
    } else {
      this.stillTo = null;
      this.settleLive();
      this.paint();
      this.wake();
    }
  };

  /* ---- physics ---- */

  private advance(dtMs: number): void {
    if (this.reduced) {
      if (this.fade < 1) this.fade = Math.min(1, this.fade + dtMs / STILL_FADE_MS);
      return;
    }
    let left = dtMs / 1000;
    while (left > 1e-6) {
      const h = Math.min(left, 1 / 60);
      this.sim(h);
      left -= h;
    }
  }

  private sim(h: number): void {
    const core = this.core;
    const trip = this.trip;
    if (this.current === 'going' && Math.abs(trip.x - trip.t) < 0.012 && Math.abs(trip.v) < 0.2) {
      this.dwell += h;
      if (this.dwell > TRIP_DWELL) { rest(trip, 0); trip.t = 1; this.dwell = 0; }
    }
    if (this.current === 'speaking' && core.t - this.fedAt > 0.32 && core.t >= this.beatAt) {
      // Nobody is feeding word energy, so keep time for ourselves, about one word every 210 ms.
      core.energy = 1;
      this.beatAt = core.t + WORD_BEATS[this.beat++ % WORD_BEATS.length]!;
    }
    const n = Math.max(1, Math.round(h * 240));
    const hs = h / n;
    for (let i = 0; i < n; i++) {
      stepBody(this.x, hs); stepBody(this.y, hs); stepBody(this.r, hs); stepBody(trip, hs); stepBody(this.go, hs);
    }
    const R = Math.max(1, this.r.x);
    const pace = trip.v * clamp01(this.go.x);
    const lean = clamp(pace * 0.035, -0.14, 0.14) * R;
    this.x.t = HEADING_X * lean;
    this.y.t = HEADING_Y * lean;
    const vx = HEADING_X * pace * TRIP_LAG + this.x.v / R;
    const vy = HEADING_Y * pace * TRIP_LAG + this.y.v / R;
    const speed = Math.hypot(vx, vy);
    if (speed > 0.5) { core.ux = vx / speed; core.uy = vy / speed; }
    this.stretch = Math.min(0.26, Math.abs(pace) * 0.07 + (Math.hypot(this.x.v, this.y.v) / R) * 0.0085);
    core.step(h, Math.min(2.2, speed * 0.8), vx, vy);
  }

  /* ---- drawing ---- */

  private fit(target: HTMLCanvasElement): CanvasRenderingContext2D | null {
    const c = target === this.canvas ? this.ctx : context2d(target);
    if (!c) return null;
    const dpr = pixelRatio(this.win);
    const px = Math.round(this.size * dpr);
    if (target.width !== px || target.height !== px) { target.width = px; target.height = px; }
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, this.size, this.size);
    return c;
  }

  private paint(): void {
    const c = this.fit(this.canvas);
    if (!c) return;
    if (!this.reduced) { this.drawLive(c); return; }
    const to = this.stillTo;
    if (!to) return;
    const s = this.size;
    if (this.fade < 1 && this.stillFrom) {
      c.globalAlpha = 1 - this.fade;
      c.drawImage(this.stillFrom, 0, 0, s, s);
      // Adding the two layers is a true cross-fade: drawing one over the other would dip in the middle.
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = this.fade;
    }
    c.drawImage(to, 0, 0, s, s);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
  }

  private drawLive(c: CanvasRenderingContext2D): void {
    const half = this.size / 2;
    this.core.draw(c, this.pal, half + this.x.x, half + this.y.x, Math.max(1, this.r.x), this.stretch, { limit: half, mx: half, my: half, fadeTail: true }, 1);
  }

  private refresh(): void {
    if (this.reduced) { this.fade = 1; this.stillFrom = null; this.stillTo = this.renderStill(); }
    this.paint();
  }

  /* ---- reduced motion: one still shape per state, cross-faded ---- */

  private scratch(): HTMLCanvasElement | null {
    return this.canvas.ownerDocument?.createElement('canvas') ?? null;
  }

  /** Pose the orb as the state looks at its most telling moment, with nothing moving. */
  private settleLive(): void {
    const core = this.core;
    const s = this.current;
    core.aim(s);
    for (const k of BLENDS) rest(core.p[k], core.p[k].t);
    rest(core.sq, 0);
    rest(this.x, 0); rest(this.y, 0); rest(this.trip, 0); rest(this.go, s === 'going' ? 1 : 0);
    rest(this.r, radiusFor(s, this.size));
    core.ripple = 9; core.energy = 0; core.level = 0;
    core.ux = 0; core.uy = 1;
    this.stretch = 0;
    core.settle(0, 0);
  }

  private renderStill(): HTMLCanvasElement | null {
    const target = this.scratch();
    const c = target && this.fit(target);
    if (!target || !c) return null;
    const core = this.core;
    const s = this.current;
    this.settleLive();
    core.t = 2.4;
    core.spin = 0.7;
    const R = this.r.x;
    if (s === 'listening') core.level = 0.85;
    if (s === 'speaking') core.energy = 0.9;
    if (s === 'landed') { core.sq.x = -0.34; core.ripple = 0.1; }
    if (s === 'done') core.p.glow.x = 0.8;
    if (s === 'going') {
      const pace = 3.8;
      core.ux = HEADING_X; core.uy = HEADING_Y;
      this.stretch = 0.26;
      this.x.x = HEADING_X * 0.13 * R; this.y.x = HEADING_Y * 0.13 * R;
      core.settle(HEADING_X * pace * TRIP_LAG, HEADING_Y * pace * TRIP_LAG);
    }
    this.drawLive(c);
    return target;
  }

  private changeStill(changed: boolean): void {
    if (!changed && this.fade >= 1) return;
    const win = this.win;
    const from = this.scratch();
    const fc = from && this.fit(from);
    if (from && fc && this.canvas.width > 0) {
      fc.setTransform(1, 0, 0, 1, 0, 0);
      fc.drawImage(this.canvas, 0, 0);
    }
    this.stillFrom = from;
    this.stillTo = this.renderStill();
    const animate = this.running && !!win && typeof win.requestAnimationFrame === 'function' && !this.canvas.ownerDocument?.hidden && this.canvas.isConnected;
    this.fade = animate && this.stillFrom ? 0 : 1;
    this.paint();
    if (this.fade < 1 && !this.fadeRaf) {
      this.fadeLast = 0;
      this.fadeRaf = win!.requestAnimationFrame(this.fadeLoop);
    }
  }

  private fadeLoop = (now: number): void => {
    this.fadeRaf = 0;
    if (this.destroyed || !this.reduced || this.fade >= 1) return;
    const dt = this.fadeLast ? Math.min(50, now - this.fadeLast) : 1000 / 60;
    this.fadeLast = now;
    this.fade = Math.min(1, this.fade + dt / STILL_FADE_MS);
    this.paint();
    if (this.fade < 1) this.fadeRaf = this.win!.requestAnimationFrame(this.fadeLoop);
    else this.stillFrom = null;
  };
}

function clampSize(size: number): number {
  return clamp(Number.isFinite(size) ? size : 44, 8, 1024);
}

/* ------------------------------------------------------------------ */
/* OrbFlight                                                           */
/* ------------------------------------------------------------------ */

export interface OrbFlightOptions {
  colors?: ThemeStops;
  ink?: string;
  /** False: nothing is scheduled. Step the flight yourself with tick(). Default true. */
  autoplay?: boolean;
}

type FlightPhase = 'idle' | 'flying' | 'landed' | 'fading';

/** The flying orb's own canvas travels with it, so only this small square is ever repainted. */
const FLIGHT_CANVAS = 420;
const FLIGHT_HOLD = 0.42;
const FLIGHT_FADE = 0.22;
const FLIGHT_RIPPLE = 0.6;
const FLIGHT_FAILSAFE_MS = 3200;
const STILL_RIPPLE = 0.5;
const LANDED_SCALE = 1.15;

export class OrbFlight {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly core = new Core(9);
  private pal: Palette;
  private ink: string;
  private readonly autoplay: boolean;

  private readonly x = body(0, 2.2, 0.62);
  private readonly y = body(0, 2.2, 0.62);
  private readonly r = body(20, 3, 0.7);
  private base = 20;
  private phase: FlightPhase = 'idle';
  private clock = 0;
  private alpha = 1;
  private ring = 9;
  private still = false;
  private waiters: (() => void)[] = [];
  private raf = 0;
  private last = 0;
  private failsafe = 0;
  private destroyed = false;

  constructor(opts: OrbFlightOptions = {}) {
    this.ink = opts.ink ?? INK;
    this.pal = paletteOf(opts.colors ?? themeStops(DEFAULT_THEME), this.ink);
    this.autoplay = opts.autoplay !== false;
  }

  setColors(c: ThemeStops): void {
    this.pal = paletteOf(c, this.ink);
  }

  /** Fly from one viewport box to another. A call during a flight sends the same orb to the new place. */
  fly(from: Box, to: Box): Promise<void> {
    if (this.destroyed || typeof document === 'undefined' || !this.ensure()) return Promise.resolve();
    const win = window as Win;
    const spot = landingSpot(to, win, (this.phase === 'idle' ? flightBase(from) : this.base) * LANDED_SCALE);
    if (motionQuery(win)?.matches) {
      this.showStill(from, spot);
      return Promise.resolve();
    }
    if (document.hidden) {
      this.finish();
      return Promise.resolve();
    }
    const done = new Promise<void>((resolve) => { this.waiters.push(resolve); });
    const core = this.core;
    if (this.phase === 'idle') {
      this.base = flightBase(from);
      const sx = from.x + from.w / 2, sy = from.y + from.h / 2;
      rest(this.x, sx); rest(this.y, sy); rest(this.r, this.base);
      for (const k of BLENDS) rest(core.p[k], 0);
      rest(core.sq, 0);
      core.settle(0, 0);
      core.ripple = 9;
      // A sideways push at take-off bends the path into a slight arc, on the upper side when there is one.
      const dx = spot.x - sx, dy = spot.y - sy;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        let nx = dy / dist, ny = -dx / dist;
        if (ny > 0 || (ny === 0 && nx < 0)) { nx = -nx; ny = -ny; }
        const push = Math.min(dist * 2, 1700);
        this.x.v = nx * push; this.y.v = ny * push;
      }
    }
    this.x.t = spot.x; this.y.t = spot.y;
    this.r.t = this.base * 1.25;
    core.aim('going');
    this.phase = 'flying';
    this.still = false;
    this.alpha = 1;
    this.ring = 9;
    this.clock = 0;
    this.show();
    this.draw();
    if (this.autoplay) {
      win.clearTimeout(this.failsafe);
      this.failsafe = win.setTimeout(() => this.finish(), FLIGHT_FAILSAFE_MS);
      document.addEventListener('visibilitychange', this.onVisibility);
      if (!this.raf) { this.last = 0; this.raf = win.requestAnimationFrame(this.loop); }
    }
    return done;
  }

  /** Advance the flight by dtMs and draw one frame. Deterministic: it never reads the wall clock. */
  tick(dtMs: number): void {
    if (this.destroyed || !this.active()) return;
    this.advance(Math.max(0, dtMs) || 0);
    if (this.active()) this.draw();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.finish();
    this.destroyed = true;
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
  }

  private active(): boolean {
    return this.phase !== 'idle';
  }

  private ensure(): boolean {
    if (this.canvas) return !!this.ctx;
    const canvas = document.createElement('canvas');
    const ctx = context2d(canvas);
    if (!ctx) return false;
    canvas.setAttribute('data-openidiom-ui', '');
    canvas.setAttribute('aria-hidden', 'true');
    const s = canvas.style;
    s.position = 'fixed'; s.left = '0'; s.top = '0';
    s.width = `${FLIGHT_CANVAS}px`; s.height = `${FLIGHT_CANVAS}px`;
    s.margin = '0'; s.padding = '0'; s.border = '0'; s.background = 'none';
    s.pointerEvents = 'none'; s.zIndex = '2147483647'; s.display = 'none';
    document.documentElement.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = ctx;
    return true;
  }

  private show(): void {
    if (this.canvas) this.canvas.style.display = 'block';
  }

  private loop = (now: number): void => {
    this.raf = 0;
    if (this.destroyed || !this.active()) return;
    const dt = this.last ? Math.min(50, now - this.last) : 1000 / 60;
    this.last = now;
    this.advance(dt);
    if (!this.active()) return;
    this.draw();
    this.raf = requestAnimationFrame(this.loop);
  };

  private onVisibility = (): void => {
    if (document.hidden) this.finish();
  };

  private advance(dtMs: number): void {
    let left = dtMs / 1000;
    while (left > 1e-6 && this.active()) {
      const h = Math.min(left, 1 / 60);
      this.sim(h);
      left -= h;
    }
  }

  private sim(h: number): void {
    const core = this.core;
    this.clock += h;
    this.ring += h;
    if (this.still) {
      this.alpha = clamp01(1 - this.clock / STILL_RIPPLE);
      if (this.clock >= STILL_RIPPLE) this.finish();
      return;
    }
    const n = Math.max(1, Math.round(h * 240));
    const hs = h / n;
    for (let i = 0; i < n; i++) { stepBody(this.x, hs); stepBody(this.y, hs); stepBody(this.r, hs); }
    const R = Math.max(1, this.r.x);
    const speed = Math.hypot(this.x.v, this.y.v);
    if (speed > 30) { core.ux = this.x.v / speed; core.uy = this.y.v / speed; }
    // The design tuned its tail on short hops. Cap what the dots feel so a long flight does not smear across the page.
    const felt = Math.min(speed, 2300) / (speed || 1);
    core.step(h, Math.min(2.2, speed / 380), (this.x.v * felt) / R, (this.y.v * felt) / R);

    if (this.phase === 'flying') {
      const dx = this.x.x - this.x.t, dy = this.y.x - this.y.t;
      if ((dx * dx + dy * dy < 9 && speed * speed < 2500) || this.clock > 2.4) this.land();
    } else if (this.phase === 'landed') {
      if (this.clock >= FLIGHT_HOLD) { this.phase = 'fading'; this.clock = 0; }
    } else if (this.phase === 'fading') {
      this.alpha = clamp01(1 - this.clock / FLIGHT_FADE);
      if (this.clock >= FLIGHT_FADE) this.finish();
    }
  }

  private land(): void {
    const core = this.core;
    this.phase = 'landed';
    this.clock = 0;
    this.ring = 0;
    this.r.t = this.base * LANDED_SCALE;
    core.aim('landed');
    core.ripple = 0;
    core.sq.v -= 5;
  }

  /** Reduced motion: no flight. The orb shows where it landed, with one ring, and fades. */
  private showStill(from: Box, spot: { x: number; y: number }): void {
    const core = this.core;
    this.settleWaiters();
    this.base = flightBase(from);
    rest(this.x, spot.x); rest(this.y, spot.y); rest(this.r, this.base * LANDED_SCALE);
    core.aim('landed');
    for (const k of BLENDS) rest(core.p[k], core.p[k].t);
    rest(core.sq, 0);
    core.settle(0, 0);
    core.ripple = 9;
    core.ux = 0; core.uy = 1;
    this.phase = 'fading';
    this.still = true;
    this.clock = 0;
    this.alpha = 1;
    this.show();
    this.draw();
    if (this.autoplay && !this.raf) { this.last = 0; this.raf = requestAnimationFrame(this.loop); }
  }

  private settleWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  private finish(): void {
    this.phase = 'idle';
    this.still = false;
    if (typeof window !== 'undefined') {
      if (this.raf) cancelAnimationFrame(this.raf);
      clearTimeout(this.failsafe);
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    this.raf = 0;
    this.failsafe = 0;
    if (this.canvas) this.canvas.style.display = 'none';
    this.settleWaiters();
  }

  private draw(): void {
    const canvas = this.canvas, c = this.ctx;
    if (!canvas || !c) return;
    const S = FLIGHT_CANVAS, half = S / 2;
    const dpr = pixelRatio(window as Win);
    const px = Math.round(S * dpr);
    if (canvas.width !== px || canvas.height !== px) { canvas.width = px; canvas.height = px; }
    // Whole pixels for the canvas, the remainder inside it: the dots stay sharp wherever the orb is.
    const left = Math.round(this.x.x - half), top = Math.round(this.y.x - half);
    canvas.style.transform = `translate(${left}px,${top}px)`;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, S, S);
    const cx = this.x.x - left, cy = this.y.x - top;
    const R = Math.max(1, this.r.x);
    const core = this.core;
    const speed = Math.hypot(this.x.v, this.y.v);
    const stretch = this.still ? 0 : Math.min(0.3, (speed / 2600) * (22 / R));
    const bounds = { limit: half, mx: half, my: half };
    if (this.still) this.drawRing(c, cx, cy, R * 1.9, 0.5 * this.alpha);
    else if (this.ring < FLIGHT_RIPPLE) {
      const u = this.ring / FLIGHT_RIPPLE;
      this.drawRing(c, cx, cy, R * (1.2 + 1.5 * (1 - (1 - u) * (1 - u))), 0.6 * (1 - u) * (1 - u) * this.alpha);
    }
    core.draw(c, this.pal, cx, cy, R, stretch, bounds, this.alpha);
  }

  /** The ripple: a ring of dots in the orb's own colours, widening and thinning out. */
  private drawRing(c: CanvasRenderingContext2D, cx: number, cy: number, radius: number, alpha: number): void {
    if (alpha <= 0.004) return;
    const pal = this.pal;
    const count = 30;
    const size = Math.max(1, this.base * 0.07);
    for (let i = 0; i < count; i++) {
      const a = (TWO_PI * i) / count + 0.3;
      const ux = Math.cos(a), uy = Math.sin(a);
      const m = clamp01(((ux + uy) * 0.5 + 1) / 2);
      const from = m < 0.5 ? pal.a : pal.b, to = m < 0.5 ? pal.b : pal.c;
      const u = m < 0.5 ? m * 2 : (m - 0.5) * 2;
      const rgb = [0, 1, 2].map((ch) => Math.round(from[ch]! + (to[ch]! - from[ch]!) * u));
      c.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})`;
      c.beginPath();
      c.arc(cx + ux * radius, cy + uy * radius, size, 0, TWO_PI);
      c.fill();
    }
  }
}

/** The flying orb's radius at rest, from the box it leaves: about the size of the orb in the pill. */
function flightBase(from: Box): number {
  return clamp(Math.min(from.w, from.h) * 0.42 || 20, 10, 28);
}

/** Where the orb comes to rest: just above the start of the words, so it points at them without covering them. */
function landingSpot(to: Box, win: Win, radius: number): { x: number; y: number } {
  const pad = 30;
  const vw = win.innerWidth || 0, vh = win.innerHeight || 0;
  // Clear of the line by a little more than the squash on landing widens it.
  const lift = radius + 6;
  let x = to.x + Math.min(16, to.w / 2);
  let y = to.y - lift;
  if (y < pad) y = to.y + to.h + lift;
  if (vw > pad * 2) x = clamp(x, pad, vw - pad);
  if (vh > pad * 2) y = clamp(y, pad, vh - pad);
  return { x, y };
}

/* ------------------------------------------------------------------ */
/* <openidiom-orb>                                                         */
/* ------------------------------------------------------------------ */

/**
 * Registers the optional custom element. Attributes: state, size, theme.
 * Does nothing where custom elements are unavailable (a content script's world) or the tag is taken.
 */
export function defineOrbElement(tag = 'openidiom-orb'): void {
  const registry = typeof customElements !== 'undefined' ? customElements : null;
  if (!registry || typeof HTMLElement === 'undefined' || registry.get(tag)) return;

  class OpenIdiomOrbElement extends HTMLElement {
    static observedAttributes = ['state', 'size', 'theme'];
    private engine: OrbEngine | null = null;

    connectedCallback(): void {
      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      const canvas = document.createElement('canvas');
      canvas.style.display = 'block';
      this.style.display ||= 'inline-block';
      this.style.lineHeight = '0';
      if (!this.hasAttribute('role') && !this.hasAttribute('aria-label') && !this.hasAttribute('aria-hidden')) this.setAttribute('aria-hidden', 'true');
      root.replaceChildren(canvas);
      this.engine?.destroy();
      this.engine = new OrbEngine(canvas, { size: this.sizeValue(), colors: themeStops(this.getAttribute('theme') ?? DEFAULT_THEME) });
      const state = this.getAttribute('state');
      if (state) this.engine.setState(state as OrbState);
    }

    disconnectedCallback(): void {
      // Nothing of the engine outlives the element: a new one starts if it is put back.
      this.engine?.destroy();
      this.engine = null;
    }

    attributeChangedCallback(name: string, _old: string | null, value: string | null): void {
      const engine = this.engine;
      if (!engine) return;
      if (name === 'state') engine.setState((value ?? 'idle') as OrbState);
      if (name === 'size') engine.resize(this.sizeValue());
      if (name === 'theme') engine.setColors(themeStops(value ?? DEFAULT_THEME));
    }

    get state(): OrbState {
      const attr = this.getAttribute('state') as OrbState | null;
      return this.engine?.state ?? (attr && STATES.includes(attr) ? attr : 'idle');
    }
    set state(value: OrbState) {
      this.setAttribute('state', value);
    }

    setLevel(level: number): void {
      this.engine?.setLevel(level);
    }

    private sizeValue(): number {
      const n = parseFloat(this.getAttribute('size') ?? '');
      return n > 0 ? n : 44;
    }
  }

  try {
    registry.define(tag, OpenIdiomOrbElement);
  } catch {
    // An invalid tag name, or another script defined it first. Either way there is nothing to add.
  }
}
