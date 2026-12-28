import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Box, OrbState } from '../src/types';
import type * as OrbModule from '../src/web/orb';
import { defineOrbElement } from '../src/web/orb';
import type * as TokensModule from '../src/web/tokens';
import { INK, PAPER, THEMES } from '../src/web/tokens';

/* The orb runs in headless Chromium, bundled the way a page would load it. Pixels are read back and compared. */

interface Px {
  grab(c: HTMLCanvasElement): Uint8ClampedArray;
  inked(d: Uint8ClampedArray): number;
  changed(a: Uint8ClampedArray, b: Uint8ClampedArray): number;
  coarse(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number): number;
  same(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean;
  edge(d: Uint8ClampedArray, w: number): number;
}

interface RafLog { requested: number; pending: Set<number> }

declare global {
  interface Window {
    OpenIdiomOrb: typeof OrbModule & typeof TokensModule;
    px: Px;
    rafLog: RafLog;
    timeouts: number;
    hide(hidden: boolean): void;
    flags: Record<string, boolean>;
  }
}

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const STATES: OrbState[] = ['idle', 'listening', 'thinking', 'going', 'landed', 'speaking', 'ask', 'done', 'cant'];

/** Pixel helpers, run in the page. Colour only counts where a pixel is solid enough for it to show. */
const PX = `
window.px = {
  grab: (c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data,
  inked: (d) => { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++; return n / (d.length / 4); },
  changed: (a, b) => {
    let n = 0;
    for (let i = 0; i < a.length; i += 4) {
      const da = Math.abs(a[i + 3] - b[i + 3]);
      const dc = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      if (da > 40 || (dc > 90 && (a[i + 3] > 40 || b[i + 3] > 40))) n++;
    }
    return n / (a.length / 4);
  },
  coarse: (a, b, w) => {
    const B = Math.max(4, Math.round(w / 11)), n = Math.ceil(w / B);
    const blocks = (d) => {
      const out = new Float64Array(n * n);
      for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) out[Math.floor(y / B) * n + Math.floor(x / B)] += d[(y * w + x) * 4 + 3] / 255;
      return out.map((v) => v / (B * B));
    };
    const p = blocks(a), q = blocks(b);
    let m = 0;
    for (let i = 0; i < p.length; i++) m = Math.max(m, Math.abs(p[i] - q[i]));
    return m;
  },
  same: (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; },
  edge: (d, w) => {
    let m = 0;
    for (let k = 0; k < w; k++) for (const [x, y] of [[k, 0], [k, w - 1], [0, k], [w - 1, k]]) m = Math.max(m, d[(y * w + x) * 4 + 3]);
    return m;
  },
};
window.flags = {};
`;

/** Counts frame requests and keeps track of the ones still waiting, so a second loop or a leftover frame shows up. */
const RAF = `
window.rafLog = { requested: 0, pending: new Set() };
const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
window.requestAnimationFrame = (cb) => { const id = raf((t) => { rafLog.pending.delete(id); cb(t); }); rafLog.requested++; rafLog.pending.add(id); return id; };
window.cancelAnimationFrame = (id) => { rafLog.pending.delete(id); caf(id); };
window.timeouts = 0;
const st = window.setTimeout.bind(window);
window.setTimeout = (fn, ms, ...rest) => { window.timeouts++; return st(fn, ms, ...rest); };
let hidden = false;
Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
window.hide = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
`;

let browser: Browser;
let kit = '';
const pages = new Map<Page, string[]>();

beforeAll(async () => {
  const out = await build({
    stdin: { contents: "export * from './orb'; export * from './tokens';", resolveDir: path.join(ROOT, 'packages/sdk/src/web'), sourcefile: 'orb-kit.ts', loader: 'ts' },
    bundle: true, format: 'iife', globalName: 'OpenIdiomOrb', write: false, target: 'es2022', logLevel: 'silent',
  });
  kit = out.outputFiles[0]!.text;
  // The orb lab page loads this file.
  fs.mkdirSync(path.join(ROOT, '.e2e/orb'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '.e2e/orb/orb.js'), kit);
  browser = await chromium.launch();
}, 60000);

afterAll(async () => {
  await browser?.close();
});

afterEach(async () => {
  const open = [...pages];
  pages.clear();
  await Promise.all(open.map(([p]) => p.close()));
  for (const [, errors] of open) expect(errors).toEqual([]);
});

async function open(opts: BrowserContextOptions & { clock?: boolean } = {}): Promise<Page> {
  const { clock, ...ctx } = opts;
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1, ...ctx });
  const errors: string[] = [];
  pages.set(page, errors);
  page.on('pageerror', (e) => errors.push(e.message));
  if (clock) {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
  }
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#F3F4F6"></body></html>');
  await page.addScriptTag({ content: PX + RAF });
  await page.addScriptTag({ content: kit });
  return page;
}

/* ------------------------------------------------------------------ */

describe('theme tokens', () => {
  const lum = (hex: string): number => {
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
  };
  const contrast = (a: string, b: string): number => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };

  it('has six themes of three stops, each with an accent of at least 4.5:1 on white', () => {
    const ids = Object.keys(THEMES);
    expect(ids).toEqual(['cobalt', 'vermilion', 'oxide', 'olive', 'petrol', 'juniper']);
    for (const id of ids) {
      const t = THEMES[id]!;
      expect(t.stops).toHaveLength(3);
      for (const c of [...t.stops, t.accent]) expect(c).toMatch(/^#[0-9A-F]{6}$/i);
      expect(contrast(t.accent, '#FFFFFF'), `${id} accent`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(INK, PAPER)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('OrbEngine', () => {
  it('draws all nine states, each one visibly different from idle', async () => {
    const page = await open();
    const result = await page.evaluate((states) => {
      const K = window.OpenIdiomOrb;
      const size = 120;
      const marks = [9, 24, 48];
      const film = (s: string): Uint8ClampedArray[] => {
        const c = document.createElement('canvas');
        document.body.append(c);
        const e = new K.OrbEngine(c, { size, autoplay: false });
        e.tick(500);
        e.setState(s as OrbState);
        const frames: Uint8ClampedArray[] = [];
        for (let i = 1; i <= 48; i++) {
          e.tick(1000 / 60);
          if (marks.includes(i)) frames.push(window.px.grab(c));
        }
        e.destroy();
        c.remove();
        return frames;
      };
      const idle = film('idle');
      return states.map((s) => {
        const f = film(s);
        return {
          s,
          inked: Math.min(...f.map((d) => window.px.inked(d))),
          changed: Math.max(...f.map((d, k) => window.px.changed(d, idle[k]!))),
          coarse: Math.max(...f.map((d, k) => window.px.coarse(d, idle[k]!, size))),
        };
      });
    }, STATES);
    for (const r of result) {
      expect(r.inked, `${r.s} draws something`).toBeGreaterThan(0.1);
      if (r.s === 'idle') continue;
      // Not a few dots nudged: a share of the orb changes, and so does its overall shape or weight.
      expect(r.changed, `${r.s} pixels`).toBeGreaterThan(0.05);
      expect(r.coarse, `${r.s} shape`).toBeGreaterThan(0.04);
    }
  });

  it('sizes its backing store to its size times the device pixel ratio', async () => {
    for (const dpr of [1, 2]) {
      const page = await open({ deviceScaleFactor: dpr });
      const got = await page.evaluate(() => {
        const c = document.createElement('canvas');
        document.body.append(c);
        const e = new window.OpenIdiomOrb.OrbEngine(c, { size: 44, autoplay: false });
        const first = [c.width, c.height, c.style.width, c.style.height, c.getBoundingClientRect().width];
        e.resize(100);
        const second = [c.width, c.height, c.style.width, c.getBoundingClientRect().width];
        e.destroy();
        return { first, second };
      });
      expect(got.first).toEqual([44 * dpr, 44 * dpr, '44px', '44px', 44]);
      expect(got.second).toEqual([100 * dpr, 100 * dpr, '100px', 100]);
    }
  });

  it('listens with the input level', async () => {
    const page = await open();
    const diff = await page.evaluate(() => {
      const make = (): [HTMLCanvasElement, OrbModule.OrbEngine] => {
        const c = document.createElement('canvas');
        document.body.append(c);
        const e = new window.OpenIdiomOrb.OrbEngine(c, { size: 120, autoplay: false });
        e.setState('listening');
        return [c, e];
      };
      const [quietC, quiet] = make();
      const [loudC, loud] = make();
      const out: number[] = [];
      for (let i = 1; i <= 40; i++) {
        loud.setLevel(1);
        quiet.tick(1000 / 60);
        loud.tick(1000 / 60);
        if (i % 10 === 0) out.push(window.px.changed(window.px.grab(quietC), window.px.grab(loudC)));
      }
      return out;
    });
    expect(Math.max(...diff)).toBeGreaterThan(0.05);
  });

  it('keeps one frame loop going, and stops asking for frames once destroyed', async () => {
    const page = await open({ clock: true });
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.id = 'orb';
      document.body.append(c);
      const e = new window.OpenIdiomOrb.OrbEngine(c, { size: 44 });
      e.start();
      e.start();
      for (const s of ['thinking', 'going', 'speaking', 'idle'] as const) e.setState(s);
      (window as unknown as { engine: OrbModule.OrbEngine }).engine = e;
    });
    await page.clock.runFor(1000);
    const running = await page.evaluate(() => ({ requested: window.rafLog.requested, pending: window.rafLog.pending.size }));
    // About 60 frames in a second from one loop. Two loops would ask for twice as many.
    expect(running.requested).toBeGreaterThan(45);
    expect(running.requested).toBeLessThan(70);
    expect(running.pending).toBe(1);

    // The frame already asked for is called off at once, not left to run.
    expect(await page.evaluate(() => {
      (window as unknown as { engine: OrbModule.OrbEngine }).engine.destroy();
      return window.rafLog.pending.size;
    })).toBe(0);
    const before = await page.evaluate(() => window.rafLog.requested);
    await page.clock.runFor(1000);
    const after = await page.evaluate(() => ({ requested: window.rafLog.requested, pending: window.rafLog.pending.size }));
    expect(after).toEqual({ requested: before, pending: 0 });
  });

  it('pauses while the page is hidden or the canvas is off the page, and picks up again', async () => {
    const page = await open({ clock: true });
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.id = 'orb';
      document.body.append(c);
      (window as unknown as { engine: OrbModule.OrbEngine }).engine = new window.OpenIdiomOrb.OrbEngine(c, { size: 44 });
    });
    const count = (): Promise<number> => page.evaluate(() => window.rafLog.requested);
    await page.clock.runFor(200);

    await page.evaluate(() => window.hide(true));
    let n = await count();
    await page.clock.runFor(1000);
    expect(await count()).toBe(n);
    expect(await page.evaluate(() => window.rafLog.pending.size)).toBe(0);
    await page.evaluate(() => window.hide(false));
    await page.clock.runFor(200);
    expect(await count()).toBeGreaterThan(n + 5);

    await page.evaluate(() => {
      const c = document.getElementById('orb')!;
      (window as unknown as { parked: HTMLElement }).parked = c;
      c.remove();
    });
    await page.clock.runFor(100);
    n = await count();
    await page.clock.runFor(2000);
    expect(await count()).toBe(n);
    await page.evaluate(() => document.body.append((window as unknown as { parked: HTMLElement }).parked));
    // Parked, it looks again every quarter of a second, so it is drawing again soon after it is back.
    await page.clock.runFor(600);
    expect(await count()).toBeGreaterThan(n + 5);
  });

  it('draws one still per state under reduced motion, the same on every frame', async () => {
    const page = await open({ reducedMotion: 'reduce' });
    const result = await page.evaluate((states) => {
      const c = document.createElement('canvas');
      document.body.append(c);
      const e = new window.OpenIdiomOrb.OrbEngine(c, { size: 88, autoplay: false });
      const stills: Record<string, Uint8ClampedArray> = {};
      const steady: Record<string, boolean> = {};
      for (const s of states) {
        e.setState(s as OrbState);
        e.tick(16);
        const a = window.px.grab(c);
        for (let i = 0; i < 30; i++) e.tick(1000 / 60);
        const b = window.px.grab(c);
        steady[s] = window.px.same(a, b);
        stills[s] = b;
      }
      const apart = states.map((s) => [s, window.px.changed(stills[s]!, stills.idle!), window.px.inked(stills[s]!)] as const);
      return { steady, apart };
    }, STATES);
    for (const s of STATES) expect(result.steady[s], `${s} holds still`).toBe(true);
    for (const [s, changed, inked] of result.apart) {
      expect(inked, `${s} draws something`).toBeGreaterThan(0.1);
      if (s !== 'idle') expect(changed, `${s} looks its own`).toBeGreaterThan(0.03);
    }
  });

  it('cross-fades between stills under reduced motion, then stops drawing', async () => {
    const page = await open({ reducedMotion: 'reduce', clock: true });
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.id = 'orb';
      document.body.append(c);
      (window as unknown as { engine: OrbModule.OrbEngine }).engine = new window.OpenIdiomOrb.OrbEngine(c, { size: 88 });
    });
    const grab = (): Promise<number[]> => page.evaluate(() => Array.from(window.px.grab(document.getElementById('orb') as HTMLCanvasElement)));
    const idle = await grab();
    await page.evaluate(() => (window as unknown as { engine: OrbModule.OrbEngine }).engine.setState('thinking'));
    await page.clock.runFor(80);
    const mid = await grab();
    await page.clock.runFor(300);
    const end = await grab();
    const requested = await page.evaluate(() => window.rafLog.requested);
    await page.clock.runFor(1000);
    const later = await grab();
    const cmp = await page.evaluate(([a, b, c, d]) => {
      const u = (x: number[]): Uint8ClampedArray => new Uint8ClampedArray(x);
      return { midFromIdle: window.px.changed(u(b!), u(a!)), midFromEnd: window.px.changed(u(b!), u(c!)), endFromIdle: window.px.changed(u(c!), u(a!)), steady: window.px.same(u(c!), u(d!)) };
    }, [idle, mid, end, later]);
    expect(cmp.endFromIdle).toBeGreaterThan(0.03);
    expect(cmp.midFromIdle).toBeGreaterThan(0.01);
    expect(cmp.midFromEnd).toBeGreaterThan(0.01);
    expect(cmp.steady).toBe(true);
    expect(await page.evaluate(() => window.rafLog.requested)).toBe(requested);
  });

  it('never touches the edge of its canvas, in any state, from 20 to 240 px', async () => {
    const page = await open();
    const worst = await page.evaluate((states) => {
      const out: [string, number, number][] = [];
      for (const size of [20, 44, 240]) {
        for (const s of states) {
          const c = document.createElement('canvas');
          document.body.append(c);
          const e = new window.OpenIdiomOrb.OrbEngine(c, { size, autoplay: false });
          e.tick(300);
          e.setState(s as OrbState);
          let edge = 0;
          for (let i = 1; i <= 90; i++) {
            if (s === 'listening') e.setLevel(1);
            e.tick(1000 / 60);
            if (i % 6 === 0) edge = Math.max(edge, window.px.edge(window.px.grab(c), c.width));
          }
          out.push([s, size, edge]);
          e.destroy();
          c.remove();
        }
      }
      return out;
    }, STATES);
    for (const [s, size, edge] of worst) expect(edge, `${s} at ${size} px touches the edge`).toBeLessThanOrEqual(10);
  });
});

describe('OrbFlight', () => {
  const from: Box = { x: 380, y: 540, w: 44, h: 44 };
  const first: Box = { x: 120, y: 160, w: 90, h: 20 };
  const second: Box = { x: 600, y: 300, w: 90, h: 20 };

  it('adds one fixed canvas, changes course on a second fly(), resolves both, and removes itself', async () => {
    const page = await open();
    const got = await page.evaluate(async ([from, first, second]) => {
      const K = window.OpenIdiomOrb;
      const ui = (): HTMLCanvasElement[] => [...document.querySelectorAll<HTMLCanvasElement>('canvas[data-openidiom-ui]')];
      const fl = new K.OrbFlight({ autoplay: false });
      const before = ui().length;
      const done = { a: false, b: false };
      void fl.fly(from!, first!).then(() => { done.a = true; });
      const c = ui()[0]!;
      const style = getComputedStyle(c);
      const look = { count: ui().length, position: style.position, events: style.pointerEvents, hidden: c.getAttribute('aria-hidden'), shown: style.display };
      for (let i = 0; i < 12; i++) fl.tick(1000 / 60);
      void fl.fly(from!, second!).then(() => { done.b = true; });
      const midCount = ui().length;
      let ticks = 0;
      let landedAt: [number, number] | null = null;
      while (!(done.a && done.b) && ticks < 600) {
        fl.tick(1000 / 60);
        ticks++;
        const m = /translate\((-?[\d.]+)px, ?(-?[\d.]+)px\)/.exec(c.style.transform);
        if (m && c.style.display !== 'none') landedAt = [Number(m[1]) + 210, Number(m[2]) + 210];
        await Promise.resolve();
      }
      const after = { count: ui().length, shown: getComputedStyle(c).display };
      fl.destroy();
      let lateResolved = false;
      await fl.fly(from!, first!).then(() => { lateResolved = true; });
      return { before, look, midCount, done, ticks, landedAt, after, gone: ui().length, lateResolved };
    }, [from, first, second]);
    expect(got.before).toBe(0);
    expect(got.look).toEqual({ count: 1, position: 'fixed', events: 'none', hidden: 'true', shown: 'block' });
    expect(got.midCount).toBe(1);
    expect(got.done).toEqual({ a: true, b: true });
    expect(got.ticks).toBeLessThan(240);
    // It came down just above the start of the second target, clear of the words.
    const [x, y] = got.landedAt!;
    expect(Math.abs(x - (second.x + 16))).toBeLessThan(12);
    expect(y).toBeLessThan(second.y);
    expect(y).toBeGreaterThan(second.y - 50);
    expect(got.after).toEqual({ count: 1, shown: 'none' });
    expect(got.gone).toBe(0);
    expect(got.lateResolved).toBe(true);
  });

  it('flies by itself in real time and resolves', async () => {
    const page = await open();
    const ms = await page.evaluate(async ([from, to]) => {
      const fl = new window.OpenIdiomOrb.OrbFlight();
      const t0 = performance.now();
      await fl.fly(from!, to!);
      const took = performance.now() - t0;
      fl.destroy();
      return took;
    }, [from, first]);
    expect(ms).toBeGreaterThan(200);
    expect(ms).toBeLessThan(3400);
  });

  it('shows only the landing under reduced motion, resolves at once and fades out', async () => {
    const page = await open({ reducedMotion: 'reduce' });
    const at = await page.evaluate(async ([from, to]) => {
      const fl = new window.OpenIdiomOrb.OrbFlight();
      (window as unknown as { fl: OrbModule.OrbFlight }).fl = fl;
      const t0 = performance.now();
      await fl.fly(from!, to!);
      const c = document.querySelector<HTMLCanvasElement>('canvas[data-openidiom-ui]')!;
      return { took: performance.now() - t0, shown: c.style.display, inked: window.px.inked(window.px.grab(c)) };
    }, [from, first]);
    expect(at.took).toBeLessThan(50);
    expect(at.shown).toBe('block');
    expect(at.inked).toBeGreaterThan(0);
    await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>('canvas[data-openidiom-ui]')!.style.display === 'none', undefined, { timeout: 2000 });
    await page.evaluate(() => (window as unknown as { fl: OrbModule.OrbFlight }).fl.destroy());
  });
});

describe('defineOrbElement', () => {
  it('does nothing where custom elements are missing', async () => {
    expect(typeof customElements).toBe('undefined');
    expect(() => defineOrbElement()).not.toThrow();
    const page = await open();
    const got = await page.evaluate(() => {
      const keep = window.customElements;
      Object.defineProperty(window, 'customElements', { configurable: true, value: undefined });
      let threw = false;
      try { window.OpenIdiomOrb.defineOrbElement('lab-orb'); } catch { threw = true; }
      Object.defineProperty(window, 'customElements', { configurable: true, value: keep });
      return { threw, defined: !!customElements.get('lab-orb') };
    });
    expect(got).toEqual({ threw: false, defined: false });
  });

  it('can be defined twice, draws an orb, and lets go of it when removed', async () => {
    const page = await open({ clock: true });
    const first = await page.evaluate(() => {
      window.OpenIdiomOrb.defineOrbElement();
      window.OpenIdiomOrb.defineOrbElement();
      window.OpenIdiomOrb.defineOrbElement('openidiom-orb');
      const el = document.createElement('openidiom-orb') as HTMLElement & { state: OrbState };
      el.setAttribute('state', 'thinking');
      el.setAttribute('size', '60');
      document.body.append(el);
      const c = el.shadowRoot!.querySelector('canvas')!;
      const state = el.state;
      el.setAttribute('state', 'ask');
      return { defined: typeof customElements.get('openidiom-orb'), width: c.width, state, next: el.state, hidden: el.getAttribute('aria-hidden') };
    });
    expect(first).toEqual({ defined: 'function', width: 60, state: 'thinking', next: 'ask', hidden: 'true' });
    await page.clock.runFor(200);
    const drawn = await page.evaluate(() => window.px.inked(window.px.grab(document.querySelector('openidiom-orb')!.shadowRoot!.querySelector('canvas')!)));
    expect(drawn).toBeGreaterThan(0.1);

    await page.evaluate(() => document.querySelector('openidiom-orb')!.remove());
    await page.clock.runFor(50);
    const n = await page.evaluate(() => ({ requested: window.rafLog.requested, timeouts: window.timeouts }));
    await page.clock.runFor(1000);
    // Not even a parked engine looking in now and then: nothing is left running.
    expect(await page.evaluate(() => ({ requested: window.rafLog.requested, timeouts: window.timeouts, pending: window.rafLog.pending.size }))).toEqual({ ...n, pending: 0 });

    const back = await page.evaluate(() => {
      const el = document.createElement('openidiom-orb') as HTMLElement & { state: OrbState };
      el.setAttribute('state', 'done');
      document.body.append(el);
      return el.state;
    });
    expect(back).toBe('done');
    await page.clock.runFor(200);
    expect(await page.evaluate(() => window.rafLog.requested)).toBeGreaterThan(n.requested + 5);
  });
});
