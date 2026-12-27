/**
 * Pictures for the say-so card: what is about to happen, seen before it is read. There are no icons in them.
 * It is always the orb, made of the same dots and lit by the same colors, acting out the thing it asks about.
 */
import { makeDots, parseColor } from './orb';
import type { RGB } from './orb';
import { DEFAULT_THEME, themeStops } from './tokens';

export type ArtKind = 'edit' | 'send' | 'remove' | 'leaves' | 'wait';

export const ART_CSS = `
.art{position:relative;flex:none;height:108px;margin:-8px -10px 12px;border-radius:18px 18px 12px 12px;background:var(--pap);overflow:hidden}
.art canvas{display:block;width:100%;height:100%}
@media (max-width:480px),(max-height:560px){.art{height:72px}}
`;

const TAU = Math.PI * 2;
const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const mix = (a: number, b: number, u: number): number => a + (b - a) * u;
/** 0 before `a`, 1 after `b`, smooth between. */
export const ease = (a: number, b: number, n: number): number => { const u = clamp01((n - a) / (b - a)); return u * u * (3 - 2 * u); };
const fract = (n: number): number => n - Math.floor(n);
/** The same number for the same dot every time, 0 to 1. */
export const chance = (i: number, salt = 0): number => fract(Math.sin(i * 127.1 + salt * 311.7) * 43758.5453);

/** One dot, in units where the picture is 108 high and (0, 0) is its middle. */
export interface Speck {
  x: number; y: number; r: number;
  /** Where it falls in the theme's colors, 0 to 1. */
  hue: number;
  alpha: number;
  /** 1 is not yet, or no longer, lit. */
  grey?: number;
}

/** A dot of an orb, about to be drawn. px, py run from -1 to 1 across it, pz is how near it is. */
export interface OrbDot extends Speck { i: number; px: number; py: number; pz: number }

export interface Brush {
  /** Half the width of the picture. */
  half: number;
  dot(s: Speck): void;
  glow(x: number, y: number, r: number, strength: number): void;
  /** The orb, as the bar draws it. `each` may move a dot, dim it, or return false to leave it out. */
  orb(x: number, y: number, r: number, o?: { spin?: number; rings?: number; grey?: number; alpha?: number; glow?: number; each?: (d: OrbDot) => boolean | void }): void;
}

/** Draws the picture at t seconds. push goes to 1 while the button is held. */
export type Scene = (b: Brush, t: number, push: number) => void;

/** The rows of a record, as dots: how long each is, and how far down. */
const ROWS: [length: number, y: number][] = [[118, -24], [150, 0], [84, 24]];

const SCENES: Record<ArtKind, Scene> = {
  /** Lines of a record. The orb runs along one, and what it passes is lit. */
  edit(b, t) {
    const p = fract(t / 4.2);
    const left = -75;
    const run = ease(0.06, 0.4, p);
    const back = ease(0.8, 0.98, p);
    const head = mix(mix(left - 12, left + 162, run), left - 12, back);
    const lift = -Math.sin(Math.PI * back) * 26;
    ROWS.forEach(([length, y], row) => {
      const n = Math.round(length / 4.6);
      for (let i = 0; i < n; i++) {
        for (let k = 0; k < 2; k++) {
          const x = left + i * 4.6 + k * 2.3;
          const id = row * 200 + i * 2 + k;
          const mine = row === 1;
          const lit = mine ? ease(-4, 10, head - x) * (back > 0 ? 1 - ease(0, 0.6, back) : 1) : 0;
          const near = mine ? Math.exp(-((x - head) ** 2) / 260) * (1 - back) : 0;
          const up = (chance(id) - 0.5) * 20 * near;
          b.dot({
            x, y: y + (k ? 2.3 : -2.3) + up + Math.sin(t * 1.7 + id) * 0.35,
            r: 1.15 + 0.5 * lit + 0.5 * near, hue: (x - left) / 150, grey: 1 - lit, alpha: mix(0.55, 0.95, lit),
          });
        }
      }
    });
    b.orb(head, lift, 17, { spin: t * 0.5 + head * 0.05, rings: 9 });
  },

  /** It leaves, with a tail of its own dust. */
  send(b, t) {
    const bob = Math.sin(t * 2.1);
    const hx = 46 + bob * 3;
    const hy = -13 - bob * 2.5;
    for (let i = 0; i < 190; i++) {
      const q = fract(i / 190 + t * (0.3 + 0.12 * chance(i, 1)));
      const wide = (chance(i, 2) - 0.5) * (30 * (1 - q) + 26 * q * q) * (1 - 0.35 * q);
      const x = hx - 6 - q * (150 + 30 * chance(i, 3));
      const y = hy + 4 + 46 * q ** 1.7 + wide;
      b.dot({ x, y, r: mix(1.8, 0.55, q), hue: 1 - q * 0.95, alpha: 0.85 * (1 - q) ** 1.3 * ease(0, 0.06, q) });
    }
    b.orb(hx, hy, 25, { spin: t * 1.3, each: (d) => {
      // Stretched the way it is going, and thinner across.
      const along = d.px * 0.95 - d.py * 0.3;
      d.x += along * 2.6;
      d.y -= along * 0.9;
    } });
  },

  /** It comes apart and does not come back. Holding the button is what blows it away. */
  remove(b, t, push) {
    const front = 0.12 + 0.2 * Math.sin(t * 1.1) - push * 1.6;
    b.orb(-24, 0, 36, { spin: t * 0.1, glow: 1 - push, each: (d) => {
      const loose = ease(front - 0.35, front + 0.75, d.px + (chance(d.i, 4) - 0.5) * 0.5);
      if (loose <= 0) return;
      const age = fract(t * (0.22 + 0.16 * chance(d.i, 5)) + chance(d.i, 6));
      const go = age * loose;
      d.x += go * (70 + 60 * chance(d.i, 7));
      d.y += go * ((chance(d.i, 8) - 0.62) * 54) + Math.sin(age * 7 + d.i) * 2.5 * go;
      d.r *= 1 - 0.62 * go;
      d.alpha = mix(d.alpha, 0.95 * (1 - age) ** 1.2, loose) * (1 - push * loose * 0.75);
      d.hue = clamp01(d.hue + go * 0.5);
    } });
  },

  /** Lines of the page cross over, and gather somewhere else. */
  leaves(b, t) {
    const ox = 66;
    [0, 1, 2, 3, 4].forEach((row) => {
      const n = [13, 15, 12, 15, 8][row]!;
      const y = (row - 2) * 14;
      for (let i = 0; i < n; i++) {
        const x = -108 + i * 4.8;
        b.dot({ x, y, r: 1.3, hue: 0, grey: 1, alpha: 0.5 });
        for (let k = 0; k < 2; k++) {
          const id = row * 40 + i * 2 + k;
          const q = fract(t * 0.24 + chance(id, 9));
          const u = ease(0, 1, q);
          const bend = Math.sin(Math.PI * u) * (chance(id, 10) - 0.5) * 20;
          b.dot({ x: mix(x, ox - 16, u), y: mix(y, (chance(id, 11) - 0.5) * 22, u) + bend, r: mix(1.3, 1.7, u), hue: u * 0.6, grey: 1 - ease(0.1, 0.5, u), alpha: 0.9 * ease(0, 0.12, q) * (1 - ease(0.9, 1, q)) });
        }
      }
    });
    b.orb(ox, 0, 27 + Math.sin(t * 2.4) * 0.6, { spin: t * 0.6 });
  },

  /** Nothing moves on until it is told. The ring it wears when it asks, held open. */
  wait(b, t) {
    const ring = (near: boolean): void => {
      for (let i = 0; i < 84; i++) {
        const a = (TAU * i) / 84 + t * 0.35;
        const s = Math.sin(a);
        if ((s > 0) !== near) continue;
        const wide = 64 + Math.sin(t * 1.6 + i * 0.7) * 1.2 + (i % 2) * 5;
        const x = Math.cos(a) * wide;
        b.dot({ x, y: s * wide * 0.27 - x * 0.12, r: 1.25 + 0.5 * s, hue: (Math.cos(a) + 1) / 2, alpha: near ? 0.95 : 0.35 });
      }
    };
    ring(false);
    b.orb(0, 0, 28 + Math.sin(t * 1.6) * 0.8, { spin: t * 0.4 });
    ring(true);
  },
};

/** Frames between looks at the theme, which can change under it. */
const THEME_EVERY = 60;

/** A picture that plays. `push` is for a button that is held: the picture goes along with it. */
export interface Picture { el: HTMLCanvasElement; push(on: boolean): void }

/** Plays a scene for as long as it is on screen. With reduced motion it is one still frame. */
export function play(scene: Scene): Picture {
  const el = document.createElement('canvas');
  el.setAttribute('aria-hidden', 'true');
  const c = el.getContext('2d');
  const win = document.defaultView!;
  const calm = win.matchMedia('(prefers-reduced-motion:reduce)').matches;
  const dots = new Map<number, ReturnType<typeof makeDots>>();
  let colors: RGB[] = [];
  let grey: RGB = [140, 147, 163];
  let t = 1.45;
  let last = 0;
  let frame = 0;
  let held = false;
  let push = 0;

  const read = (): void => {
    const css = win.getComputedStyle(el);
    const base = themeStops(DEFAULT_THEME);
    colors = [0, 1, 2].map((i) => parseColor(css.getPropertyValue(`--g${i + 1}`)) ?? parseColor(base[i])!);
    grey = parseColor(css.getPropertyValue('--dim')) ?? grey;
  };
  const tint = (hue: number, g: number, a: number): string => {
    const h = clamp01(hue) * 2;
    const from = colors[h < 1 ? 0 : 1]!;
    const to = colors[h < 1 ? 1 : 2]!;
    const v = [0, 1, 2].map((i) => Math.round(mix(mix(from[i]!, to[i]!, h % 1 || (h >= 2 ? 1 : 0)), grey[i]!, clamp01(g))));
    return `rgba(${v.join(',')},${clamp01(a).toFixed(3)})`;
  };

  const paint = (): boolean => {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!c || !w || !h) return false;
    const dpr = Math.min(3, Math.max(1, win.devicePixelRatio || 1));
    const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
    if (el.width !== pw || el.height !== ph) { el.width = pw; el.height = ph; }
    if (frame++ % THEME_EVERY === 0) read();
    const s = ph / 108;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, pw, ph);
    c.setTransform(s, 0, 0, s, pw / 2, ph / 2);
    const b: Brush = {
      half: pw / s / 2,
      dot({ x, y, r, hue, alpha, grey: g = 0 }) {
        if (alpha <= 0.01 || r <= 0) return;
        c.fillStyle = tint(hue, g, alpha);
        c.beginPath();
        c.arc(x, y, r, 0, TAU);
        c.fill();
      },
      glow(x, y, r, strength) {
        const g = c.createRadialGradient(x, y, 0, x, y, r);
        // Falls away like light does. A straight ramp shows its edge as a disc.
        for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, tint(0.5, 0, strength * (1 - i / 8) ** 2.2));
        c.fillStyle = g;
        c.fillRect(x - r, y - r, r * 2, r * 2);
      },
      orb(x, y, r, o = {}) {
        const rings = o.rings ?? 13;
        let all = dots.get(rings);
        if (!all) dots.set(rings, all = makeDots(rings));
        if (o.glow !== 0) b.glow(x, y, r * 2.6, 0.34 * (o.glow ?? 1) * (1 - (o.grey ?? 0)));
        const size = (r * 0.52) / (rings - 1);
        const out: OrbDot[] = [];
        all.forEach((d, i) => {
          const lon = d.lon + (o.spin ?? 0);
          const z = d.cl * Math.sin(lon);
          const px = d.cl * Math.cos(lon);
          const py = d.sl * 0.929 - z * 0.371;
          const pz = d.sl * 0.371 + z * 0.929;
          const dot: OrbDot = {
            i, px, py, pz, x: x + px * r, y: y + py * r, r: Math.max(0.7, size * (0.5 + 0.62 * ((pz + 1) / 2))),
            hue: ((px + py) * 0.5 + 1) / 2, alpha: (pz > 0 ? 0.55 + 0.45 * pz : 0.17) * (o.alpha ?? 1), grey: o.grey ?? 0,
          };
          if (o.each?.(dot) !== false) out.push(dot);
        });
        for (const near of [false, true]) for (const d of out) if (d.pz > 0 === near) b.dot(d);
      },
    };
    // The dust it all hangs in.
    for (let i = 0; i < 44; i++) {
      const y = (chance(i, 20) - 0.5) * 104 + Math.sin(t * 0.4 + i) * 3;
      b.dot({ x: (fract(chance(i, 21) + t * 0.006 * (1 + chance(i, 22))) - 0.5) * 2 * b.half, y, r: 0.5 + 0.6 * chance(i, 23), hue: chance(i, 24), alpha: 0.12 + 0.2 * chance(i, 25) * (1 + Math.sin(t * 1.3 + i * 2)) });
    }
    scene(b, t, push);
    return true;
  };

  const tick = (now: number): void => {
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    push += ((held ? 1 : 0) - push) * Math.min(1, dt * (held ? 4 : 7));
    t += dt * (1 + push * 1.6);
    // Off the screen there is nothing to play, and whoever shows a card again brings a new picture.
    if (el.isConnected && paint() && !calm) win.requestAnimationFrame(tick);
  };
  win.requestAnimationFrame(tick);
  return { el, push: (on) => { held = on; } };
}

export function picture(kind: ArtKind): Picture {
  return play(SCENES[kind]);
}

/** Which picture fits, from the words on the card. */
export function artFor(title: string, button: string): ArtKind {
  const words = `${title} ${button}`;
  if (/\b(?:delete|remove|erase|discard|cancel)\b/i.test(words)) return 'remove';
  if (/\b(?:send|email|e-mail|remind|reminder|message|share|invite|post|publish)\b/i.test(words)) return 'send';
  if (/\b(?:open|export|download|go to|will go to)\b/i.test(words)) return 'leaves';
  return 'edit';
}
