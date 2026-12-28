import type { Box, OrbState } from '../types';
import { DEFAULT_THEME, themeStops } from './tokens';
import type { ThemeStops } from './tokens';

/*
 * The orb: one solid colour, printed as dots like a halftone. Dots grow towards the viewer and towards the
 * lower right, and only the near side is drawn. Each state is a shape the same dots can take, and a change
 * of state walks every dot from the one shape to the other.
 *
 * Every moving thing is a body on a spring: frequency in Hz and damping ratio.
 * Travel 2.2 Hz, ratio 0.62: about 8% overshoot, the small thump of something arriving.
 * Landing squash 5 Hz, ratio 0.45: a quick wobble that dies in two cycles.
 * Each dot also trails the orb on its own small spring, which is where the tail comes from.
 */

const TWO_PI = Math.PI * 2;
const STATES: readonly OrbState[] = ['idle', 'listening', 'thinking', 'going', 'landed', 'speaking', 'ask', 'done', 'cant', 'pointing', 'building'];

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

/** The grey the orb turns when it cannot do something. */
const GREY: RGB = [0x87, 0x90, 0x98];

function colorOf(stops: readonly string[] | undefined): RGB {
  return parseColor(stops?.[1]) ?? parseColor(themeStops(DEFAULT_THEME)[1])!;
}

/* ------------------------------------------------------------------ */
/* The shapes the dots take                                            */
/* ------------------------------------------------------------------ */

/** A dot's fixed place on the sphere, and three numbers of its own between 0 and 1. */
export interface Dot {
  lat: number; flat: number; y: number; angle: number;
  u: number; v: number; rand: number;
}

const grids = new Map<number, Dot[]>();

/** Rows of dots from pole to pole, evenly spaced on the sphere. */
export function grid(rows: number): Dot[] {
  const had = grids.get(rows);
  if (had) return had;
  const dots: Dot[] = [];
  for (let row = 0; row < rows; row++) {
    const lat = Math.PI * ((row + 0.5) / rows - 0.5);
    const flat = Math.cos(lat);
    const count = Math.round(2 * rows * flat);
    for (let k = 0; k < count; k++) {
      const i = dots.length;
      dots.push({
        lat, flat, y: Math.sin(lat), angle: (k / count) * TWO_PI,
        u: (i * 0.618033989) % 1, v: (i * 0.754877666) % 1, rand: (i * 0.43857923) % 1,
      });
    }
  }
  grids.set(rows, dots);
  return dots;
}

/** Rows for an orb of this radius: few and bold when it is small, fine when it is large. */
export function rowsFor(radius: number): number {
  if (radius < 13) return 9;
  if (radius < 28) return 11;
  if (radius < 62) return 15;
  return radius < 110 ? 25 : 33;
}

/** Dots are sized for 33 rows. Fewer rows get bigger dots, a touch bolder still when there are very few. */
export function dotScale(rows: number): number {
  return (rows <= 11 ? 38.5 : 33) / rows;
}

/**
 * sphere: at rest. bands: listening. digits: reading. coil: reading, held still. ring: waiting for a yes.
 * check: done. halves: it cannot. wave: speaking. reach: pointing at something. bars: building a view.
 */
export type Shape = 'sphere' | 'bands' | 'digits' | 'coil' | 'ring' | 'check' | 'halves' | 'wave' | 'reach' | 'bars';

/** What a shape needs besides the dot: the clock, how far the sphere has turned, and how loud it is. */
export interface Beat { t: number; spin: number; level: number }

/** Where a dot goes in a shape, and its size. All three are in radii. Size 0 is a dot on the far side. */
export function place(shape: Shape, d: Dot, { t, spin, level }: Beat, out: [number, number, number]): void {
  const { sin, cos } = Math;
  const { u, v, lat, y, flat, angle } = d;
  const breath = sin(t * 1.55);
  const put = (x: number, h: number, r: number): void => { out[0] = x; out[1] = h; out[2] = r; };
  switch (shape) {
    case 'coil': {
      const a = t * 1.45 + angle;
      const coil = lat * 2 + a * 3 - t * 2.6;
      return put((0.92 + 0.21 * cos(coil)) * cos(a), 0.53 * sin(2 * a) + 0.24 * sin(coil), 0.022 + 0.011 * cos(coil - 0.8));
    }
    case 'ring': {
      const a = angle + 0.21 * t;
      const tube = lat * 2 + 0.48 * sin(t + a * 3);
      const r = 0.83 + 0.13 * cos(tube) + 0.03 * breath;
      return put(r * cos(a), r * sin(a), 0.019 + 0.01 * sin(tube));
    }
    case 'bars': {
      const column = Math.floor(u * 5);
      const height = 1.72 * [0.49, 0.85, 0.62, 1, 0.77][column]! * (0.93 + 0.07 * sin(t * 3.3 - column * 1.25));
      return put((column - 2) * 0.417 + 0.13 * cos(angle), 0.81 - v * height, 0.019 + 0.012 * sin(angle));
    }
    case 'check': {
      const first = u < 0.36;
      const q = first ? u / 0.36 : (u - 0.36) / 0.64;
      const wide = 0.11 * sin(angle) + 0.02 * sin(u * 8 - t * 2);
      return put(
        (first ? -0.89 + q * 0.61 : -0.28 + q * 1.21) + wide,
        (first ? 0.02 + q * 0.61 : 0.63 - q * 1.26) + (first ? -wide : wide),
        0.018 + 0.011 * cos(angle),
      );
    }
    case 'reach':
      if (u < 0.47) {
        const q = u / 0.47;
        const r = 0.15 + 0.07 * sin(t * 3) + 0.04 * cos(angle);
        if (q > 0.66) return put(0.88 + r * cos(TWO_PI * v), -0.43 + r * sin(TWO_PI * v), 0.018);
        return put(-0.5 + q * 2.08, 0.07 + 0.17 * sin(q * 6) - q * 0.55 + (0.18 - q * 0.21) * cos(angle), 0.012 + 0.008 * sin(v * TWO_PI + t * 7));
      }
  }

  const a = angle + spin;
  const tilt = 0.32 * sin(t * 0.64);
  const z = cos(a) * flat;
  const dx = sin(a) * flat;
  const dy = y * cos(tilt) - z * sin(tilt);
  const depth = y * sin(tilt) + z * cos(tilt);
  if (depth <= 0) return put(dx, dy, 0);
  const dot = (0.015 + 0.025 * depth + 0.009 * dy + 0.006 * dx) * Math.min(1, depth * 14);
  const r = 1 + 0.018 * breath + 0.032 * sin(3 * lat + 2 * a + 1.6 * t) * flat + 0.017 * sin(6 * dy - 2 * t);
  const x = (dx * 0.97 + dy * 0.243) * r;
  const h = (dy * 0.97 - dx * 0.243) * r;
  switch (shape) {
    // The digits are drawn over it. The dots themselves shrink away where they are.
    case 'digits': return put(x, h, 0);
    case 'bands': {
      const pulse = 0.5 + 0.5 * cos(10 * h - 4 * t);
      const deep = 0.17 + 0.09 * level;
      return put(x * (1 - deep + deep * pulse), h * 1.05, dot * (0.42 - 0.2 * level + (0.81 + 0.3 * level) * pulse));
    }
    case 'wave': {
      const loud = 0.52 + 0.2 * sin(t * 5) + 0.12 * cos(t * 8) + 0.2 * level;
      const wave = 0.45 + 0.76 * (0.5 + 0.5 * cos(x * 17 + sin(t * 4) * 2)) ** 2 * loud;
      return put(x * 1.22, h * wave + 0.056 * sin(t * 7 + 6 * x), dot);
    }
    case 'reach': return put(-0.57 + x * 0.52, 0.13 + h * 0.52, dot * 0.92);
    case 'halves': {
      const side = Math.sign(x);
      return put(x * 0.86 + side * (0.12 + 0.05 * breath), h * 0.86 + 0.055 * side * sin(t * 2), dot * 1.1);
    }
    default: return put(x, h, dot);
  }
}

const SHAPES: Record<OrbState, Shape> = {
  idle: 'sphere', going: 'sphere', landed: 'sphere', listening: 'bands', thinking: 'digits', speaking: 'wave',
  ask: 'ring', done: 'check', cant: 'halves', pointing: 'reach', building: 'bars',
};

/* ------------------------------------------------------------------ */
/* The orb itself: its dots, the walk between shapes, how it is drawn  */
/* ------------------------------------------------------------------ */

/** Seconds a change of shape takes. */
const MORPH = 0.27;
const LAG_K = 410;
const LAG_C = 20;
const LAG_TAU = 0.045;
const TURN = 0.49;

interface DrawBounds {
  /** Nothing is drawn farther than this from (mx, my). 0 means no limit. */
  limit: number;
  mx: number;
  my: number;
}

class Core {
  dots: Dot[];
  rows: number;
  /** Trail offset and its velocity for each dot: x, y, vx, vy, in radii. */
  private lag: Float32Array;
  /** Where each dot was when a change of shape cut into another: x, y, size. */
  private held: Float32Array | null = null;
  private seen: Float32Array;
  shape: Shape = 'sphere';
  private was: Shape = 'sphere';
  /** 0 to 1 through the change of shape. */
  private walk = 1;
  /** How much of the digits shows, 0 to 1. */
  private digits = 0;
  /** 1 is grey. */
  private grey = 0;
  private greyTo = 0;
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
  /** Smoothed energy. */
  level = 0;

  constructor(rows: number) {
    this.rows = rows;
    this.dots = grid(rows);
    this.lag = new Float32Array(this.dots.length * 4);
    this.seen = new Float32Array(this.dots.length * 3);
  }

  setRows(rows: number): void {
    if (rows === this.rows) return;
    this.rows = rows;
    this.dots = grid(rows);
    this.lag = new Float32Array(this.dots.length * 4);
    this.seen = new Float32Array(this.dots.length * 3);
    this.held = null;
    this.walk = 1;
  }

  aim(state: OrbState): void {
    const to = SHAPES[state];
    this.greyTo = state === 'cant' ? 1 : 0;
    if (to === this.shape) return;
    // Cutting in half way: start from where the dots are, not from where they were headed.
    this.held = this.walk < 1 ? this.seen.slice() : null;
    this.was = this.shape;
    this.shape = to;
    this.walk = 0;
  }

  /** End every change where it was going. */
  arrive(still = false): void {
    if (still && this.shape === 'digits') this.shape = 'coil';
    this.walk = 1;
    this.held = null;
    this.digits = this.shape === 'digits' ? 1 : 0;
    this.grey = this.greyTo;
  }

  /** Advance by h seconds (at most 1/60). vx, vy is the velocity the dots trail behind, in radii per second. */
  step(h: number, spinBoost: number, vx: number, vy: number): void {
    const n = Math.max(1, Math.round(h * 240));
    for (let i = 0; i < n; i++) stepBody(this.sq, h / n);
    this.walk = Math.min(1, this.walk + h / MORPH);
    if (this.walk === 1) this.held = null;
    const toward = (now: number, to: number): number => (now < to ? Math.min(to, now + h / 0.2) : Math.max(to, now - h / 0.2));
    this.digits = toward(this.digits, this.shape === 'digits' ? 1 : 0);
    this.grey = toward(this.grey, this.greyTo);
    this.level += (this.energy - this.level) * Math.min(1, h * 12);
    this.energy *= Math.exp(-h * 6);
    this.ripple += h;
    this.t += h;
    this.spin += h * (TURN + spinBoost);
    const lag = this.lag;
    for (let i = 0; i < this.dots.length; i++) {
      const w = -LAG_TAU * (0.13 + this.dots[i]!.rand * 0.75);
      const o = i * 4;
      lag[o + 2]! += (LAG_K * (vx * w - lag[o]!) - LAG_C * lag[o + 2]!) * h;
      lag[o]! += lag[o + 2]! * h;
      lag[o + 3]! += (LAG_K * (vy * w - lag[o + 1]!) - LAG_C * lag[o + 3]!) * h;
      lag[o + 1]! += lag[o + 3]! * h;
    }
  }

  /** Put the dots where they would settle at a steady velocity. For still frames. */
  settle(vx: number, vy: number): void {
    this.dots.forEach((d, i) => {
      const w = -LAG_TAU * (0.13 + d.rand * 0.75);
      this.lag.set([vx * w, vy * w, 0, 0], i * 4);
    });
  }

  draw(c: CanvasRenderingContext2D, rgb: RGB, cx: number, cy: number, R: number, stretch: number, bounds: DrawBounds, alpha: number): void {
    const { ux, uy, lag, seen, held } = this;
    const { limit, mx, my } = bounds;
    const su = 1 + stretch + this.sq.x * 0.5;
    const sn = 1 - 0.65 * stretch - this.sq.x * 0.3;
    const rip = 0.11 * Math.exp(-this.ripple * 3.2);
    const fade = Math.max(1.5, limit * 0.08);
    const scale = dotScale(this.rows);
    const beat: Beat = this;
    const to: [number, number, number] = [0, 0, 0];
    const from: [number, number, number] = [0, 0, 0];
    c.fillStyle = `rgba(${rgb.map((v, i) => Math.round(v + (GREY[i]! - v) * this.grey)).join(',')},${alpha.toFixed(3)})`;
    c.beginPath();
    for (let i = 0; i < this.dots.length; i++) {
      const d = this.dots[i]!;
      place(this.shape, d, beat, to);
      if (this.walk < 1) {
        if (held) { from[0] = held[i * 3]!; from[1] = held[i * 3 + 1]!; from[2] = held[i * 3 + 2]!; } else place(this.was, d, beat, from);
        // Dots do not set off together: the last leaves about a fifth of the way in.
        const k = clamp01(this.walk * 1.22 - d.rand * 0.22);
        const m = k * k * (3 - 2 * k);
        for (let n = 0; n < 3; n++) to[n] = from[n]! + (to[n]! - from[n]!) * m;
      }
      const [x, y, r] = to;
      seen[i * 3] = x; seen[i * 3 + 1] = y; seen[i * 3 + 2] = r;
      if (r <= 0) continue;
      const bump = 1 + rip * Math.sin(9 * (1 - y) - this.ripple * 13);
      const along = (x * ux + y * uy) * su * bump;
      const across = (-x * uy + y * ux) * sn * bump;
      const sx = cx + (along * ux - across * uy + lag[i * 4]!) * R;
      const sy = cy + (along * uy + across * ux + lag[i * 4 + 1]!) * R;
      let size = r * R * scale;
      // Close to the edge of the canvas a dot shrinks to nothing, so nothing is ever cut off.
      if (limit > 0) size *= clamp01((limit - 0.75 - Math.hypot(sx - mx, sy - my) - size) / fade);
      if (size < 0.12) continue;
      c.moveTo(sx + size, sy);
      c.arc(sx, sy, size, 0, TWO_PI);
    }
    c.fill();
    if (this.digits > 0.01) this.drawDigits(c, cx, cy, R, this.digits * alpha);
  }

  /** Reading: ones and noughts falling through the circle, brightest at the head of each column. */
  private drawDigits(c: CanvasRenderingContext2D, cx: number, cy: number, R: number, alpha: number): void {
    const large = R > 45;
    const fs = R * (large ? 0.165 : 0.34);
    const lines = large ? 15 : 8;
    const t = this.t;
    c.save();
    c.beginPath();
    c.arc(cx, cy, R, 0, TWO_PI);
    c.clip();
    c.font = `bold ${fs}px ui-monospace,Menlo,Consolas,monospace`;
    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    for (let i = -lines; i <= lines; i++) {
      const x = i * fs * 0.81;
      if (Math.abs(x) > R + fs) continue;
      for (let j = 0; j < lines; j++) {
        c.globalAlpha = alpha * (1 - (j / lines) * 0.88);
        const y = ((t * (3 + ((i + lines) % 4)) + j + i * 0.43 + 50) % lines) - lines / 2 + 0.5;
        c.fillText((Math.floor(t * 2) + i * 5 + j) % 3 ? '0' : '1', cx + x, cy + y * fs);
      }
    }
    c.restore();
  }

  /** One thin line widening from where the orb came down. */
  drawLanding(c: CanvasRenderingContext2D, rgb: RGB, cx: number, cy: number, R: number, max: number, alpha: number): void {
    if (this.ripple >= 0.5) return;
    const radius = R * (1 + 1.8 * this.ripple);
    const a = 0.48 * (1 - this.ripple * 2) * alpha * clamp01((max - 1 - radius) / 3);
    if (a > 0.004) strokeRing(c, rgb, cx, cy, radius, a);
  }
}

function strokeRing(c: CanvasRenderingContext2D, rgb: RGB, cx: number, cy: number, radius: number, alpha: number): void {
  c.strokeStyle = `rgba(${rgb.join(',')},${alpha.toFixed(3)})`;
  c.lineWidth = 1;
  c.beginPath();
  c.arc(cx, cy, radius, 0, TWO_PI);
  c.stroke();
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
  /** False: nothing is scheduled until start(). Draw frames yourself with tick(). Default true. */
  autoplay?: boolean;
}

/** Orb radius as a share of the canvas, per state, so that nothing a state does can reach the edge. */
const RADIUS: Record<OrbState, number> = {
  idle: 0.4, listening: 0.4, thinking: 0.4, going: 0.33, landed: 0.38, speaking: 0.345, ask: 0.435, done: 0.43, cant: 0.39, pointing: 0.37, building: 0.42,
};

function radiusFor(state: OrbState, size: number): number {
  return size * RADIUS[state];
}

/** While going the orb stays in its canvas, so the trip is imagined: up and to the right, again and again. */
const HEADING_X = 0.5;
const HEADING_Y = -0.866;
const TRIP_LAG = 2.2;
const TRIP_DWELL = 0.14;
const STILL_FADE_MS = 180;
const PARK_MS = 250;

export class OrbEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly win: Win | null;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly mq: MediaQueryList | null;
  private readonly core: Core;
  private rgb: RGB;
  private size: number;
  private current: OrbState = 'idle';

  private readonly x = body(0, 2.2, 0.62);
  private readonly y = body(0, 2.2, 0.62);
  private readonly r = body(0, 3, 0.7);
  private readonly trip = body(0, 2.2, 0.62);
  private readonly go = body(0, 2.6, 0.8);
  private dwell = 0;
  private stretch = 0;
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
    this.rgb = colorOf(opts.colors);
    this.core = new Core(rowsFor(radiusFor('idle', this.size)));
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
      if (s === 'done') this.r.v -= this.size * 0.5;
      if (s === 'cant') this.x.v += this.r.x * 6;
    }
    if (this.reduced) this.changeStill(prev !== s);
    else if (!this.running) this.paint();
  }

  /** Voice or word energy, 0 to 1. It lifts the orb at once and dies away by itself. */
  setLevel(level: number): void {
    if (this.destroyed || !(level >= 0)) return;
    this.core.energy = Math.max(this.core.energy, clamp01(level));
  }

  setColors(c: ThemeStops): void {
    if (this.destroyed) return;
    this.rgb = colorOf(c);
    this.refresh();
  }

  resize(size: number): void {
    if (this.destroyed) return;
    this.size = clampSize(size);
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;
    this.core.setRows(rowsFor(radiusFor('idle', this.size)));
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
    const [x, y, R] = [half + this.x.x, half + this.y.x, Math.max(1, this.r.x)];
    this.core.draw(c, this.rgb, x, y, R, this.stretch, { limit: half, mx: half, my: half }, 1);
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
    core.arrive(this.reduced);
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
    if (s === 'speaking') core.level = 0.6;
    if (s === 'landed') { core.sq.x = -0.34; core.ripple = 0.1; }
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
  /** False: nothing is scheduled. Step the flight yourself with tick(). Default true. */
  autoplay?: boolean;
}

type FlightPhase = 'idle' | 'flying' | 'landed' | 'fading';

/** The flying orb's own canvas travels with it, so only this small square is ever repainted. */
const FLIGHT_CANVAS = 420;
const FLIGHT_HOLD = 0.42;
const FLIGHT_FADE = 0.22;
const FLIGHT_FAILSAFE_MS = 3200;
const STILL_RIPPLE = 0.5;
const LANDED_SCALE = 1.15;

export class OrbFlight {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private readonly core = new Core(11);
  private rgb: RGB;
  private readonly autoplay: boolean;

  private readonly x = body(0, 2.2, 0.62);
  private readonly y = body(0, 2.2, 0.62);
  private readonly r = body(20, 3, 0.7);
  private base = 20;
  private phase: FlightPhase = 'idle';
  private clock = 0;
  private alpha = 1;
  private still = false;
  private waiters: (() => void)[] = [];
  private raf = 0;
  private last = 0;
  private failsafe = 0;
  private destroyed = false;

  constructor(opts: OrbFlightOptions = {}) {
    this.rgb = colorOf(opts.colors);
    this.autoplay = opts.autoplay !== false;
  }

  setColors(c: ThemeStops): void {
    this.rgb = colorOf(c);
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
      core.aim('going');
      core.arrive();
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
    core.arrive();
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
    if (this.still) strokeRing(c, this.rgb, cx, cy, R * 1.5, 0.48 * this.alpha);
    else core.drawLanding(c, this.rgb, cx, cy, R, half, this.alpha);
    core.draw(c, this.rgb, cx, cy, R, stretch, bounds, this.alpha);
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
