import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ApprovalCard, Finding, OrbState, TrailEntry } from '../src/types';
import type * as BarModule from '../src/web/bar';
import type * as OrbModule from '../src/web/orb';
import type * as TokensModule from '../src/web/tokens';

/* The bar runs in headless Chromium over a small page with fields, buttons and a link, the way it sits on a real app. */

declare global {
  interface Window {
    OpenIdiomBarKit: typeof BarModule & typeof OrbModule & typeof TokensModule;
    bar: BarModule.OpenIdiomBar;
    seen: [string, unknown][];
    root: ShadowRoot;
    mount(opts?: BarModule.OpenIdiomBarOptions): void;
    pwned?: number;
    live: Set<string>;
    tracking: boolean;
    line: BarModule.OpenIdiomBarLine;
  }
}

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Deals</title>
<style>
body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#F3F4F6;color:#14161F}
main{padding:24px;max-width:900px;display:flex;flex-direction:column;gap:12px;align-items:flex-start}
#host{opacity:.2;display:none;position:static}
.tall{height:3000px}
</style></head>
<body>
<main>
  <h1>Deals</h1>
  <label>Search <input id="search" type="text"></label>
  <textarea id="note"></textarea>
  <div id="editor" contenteditable="true">Notes</div>
  <button id="page-btn" type="button">Save</button>
  <a id="page-link" href="#deals">Open deals</a>
  <p id="outside">The Acme Corp renewal is worth $48,000 and closes on January 15.</p>
  <div class="tall"></div>
</main>
<div id="host"></div>
</body></html>`;

/** Mounts the bar on #host and records every event it sends, plus every listener put on window or document. */
const HELPERS = `
window.live = new Set();
window.tracking = false;
for (const [tag, t] of [['w', window], ['d', document]]) {
  const add = t.addEventListener.bind(t), rem = t.removeEventListener.bind(t), ids = new Map();
  const key = (type, fn, o) => { if (!ids.has(fn)) ids.set(fn, ids.size + 1); return tag + ':' + type + ':' + (typeof o === 'boolean' ? o : !!(o && o.capture)) + ':' + ids.get(fn); };
  t.addEventListener = (type, fn, o) => { if (window.tracking) window.live.add(key(type, fn, o)); return add(type, fn, o); };
  t.removeEventListener = (type, fn, o) => { window.live.delete(key(type, fn, o)); return rem(type, fn, o); };
}
window.mount = (opts) => {
  window.seen = [];
  const host = document.getElementById('host');
  window.bar = new window.OpenIdiomBarKit.OpenIdiomBar(host, opts || {});
  for (const name of ['ask', 'stop', 'decide', 'mic', 'toggle', 'theme', 'open-trail', 'finding-open', 'look', 'view', 'replay', 'welcomed', 'point']) window.bar.on(name, (p) => window.seen.push([name, p === undefined ? null : p]));
  window.root = host.shadowRoot;
};
`;

const CARD: ApprovalCard = { id: 'c1', kind: 'control', target: 'deal-close-date', by: 'openidiom', title: 'Move the Acme Corp renewal close date', detail: 'From January 15 to January 30.', note: 'Click Approve, or say or type "approve".', clickOnly: false };
const CHIPS = ['What is the Acme renewal worth?', 'Which deals close this month?', 'Push Acme to the 30th', 'Show my pipeline as a table'];
const HISTORY = [{ ask: 'Who owns the Northwind deal?', said: 'Maya owns it.' }, { ask: 'Open reports', said: 'Opening Reports.' }];

function finding(n: number, receipt = false): Finding {
  return { id: `f${n}`, ask: 'a1', passage: `D${n}`, page: 'deals', claim: `Claim number ${n}.`, at: new Date(0).toISOString(), ...(receipt ? { receipt: true } : {}) };
}

function step(ask: string, seq: number, type: TrailEntry['type'], data: Record<string, unknown>): TrailEntry {
  return { v: 1, seq, ts: new Date(0).toISOString(), ask, type, ms: seq * 10, data, prev: '0', hash: '0' } as TrailEntry;
}

let browser: Browser;
let kit = '';
const pages = new Map<Page, string[]>();

beforeAll(async () => {
  const out = await build({
    stdin: { contents: "export * from './bar'; export * from './orb'; export * from './tokens';", resolveDir: path.join(ROOT, 'packages/sdk/src/web'), sourcefile: 'bar-kit.ts', loader: 'ts' },
    bundle: true, format: 'iife', globalName: 'OpenIdiomBarKit', write: false, target: 'es2022', logLevel: 'silent',
  });
  kit = out.outputFiles[0]!.text;
  // The bar lab page loads this file.
  fs.mkdirSync(path.join(ROOT, '.e2e/bar'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, '.e2e/bar/bar.js'), kit);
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

interface Opts extends BrowserContextOptions { clock?: boolean; bar?: BarModule.OpenIdiomBarOptions | false }

async function open(opts: Opts = {}): Promise<Page> {
  const { clock, bar, ...ctx } = opts;
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 }, deviceScaleFactor: 1, reducedMotion: 'reduce', ...ctx });
  const errors: string[] = [];
  pages.set(page, errors);
  page.on('pageerror', (e) => errors.push(e.message));
  if (clock) {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
  }
  await page.setContent(PAGE);
  await page.addScriptTag({ content: kit });
  await page.addScriptTag({ content: HELPERS });
  if (bar !== false) await page.evaluate((o) => window.mount(o), bar ?? {});
  return page;
}

const center = async (page: Page, sel: string): Promise<{ x: number; y: number }> => page.evaluate((s) => {
  const r = (window.root.querySelector(s) ?? document.querySelector(s))!.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, sel);
const click = async (page: Page, sel: string): Promise<void> => {
  const p = await center(page, sel);
  await page.mouse.click(p.x, p.y);
};
const hover = async (page: Page, sel: string): Promise<void> => {
  const p = await center(page, sel);
  await page.mouse.move(p.x, p.y);
};
const isOpen = (page: Page): Promise<boolean> => page.evaluate(() => window.root.querySelector<HTMLElement>('.dock')!.dataset.open === 'true');
const seen = (page: Page): Promise<[string, unknown][]> => page.evaluate(() => window.seen);
const focused = (page: Page): Promise<string> => page.evaluate(() => {
  const a = window.root.activeElement ?? (document.activeElement === document.body ? null : document.activeElement);
  return a ? `${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ''}${a.className ? `.${String(a.className).split(' ').join('.')}` : ''}` : 'none';
});
const text = (page: Page, sel: string): Promise<string> => page.evaluate((s) => window.root.querySelector(s)?.textContent ?? '', sel);
const visible = (page: Page, sel: string): Promise<boolean> => page.locator(`#host ${sel}`).first().isVisible();

/* ------------------------------------------------------------------ */

describe('OpenIdiomBar on the page', () => {
  it('lives in an open shadow root on the host, fixed at the bottom centre, above the page and safe from its styles', async () => {
    const page = await open();
    const got = await page.evaluate(() => {
      const host = document.getElementById('host')!;
      const cs = getComputedStyle(host);
      const shell = window.root.querySelector('.shell')!.getBoundingClientRect();
      return {
        tag: host.tagName, open: !!host.shadowRoot, ui: host.hasAttribute('data-openidiom-ui'),
        position: cs.position, z: cs.zIndex, display: cs.display, opacity: cs.opacity,
        mid: shell.left + shell.width / 2, gap: innerHeight - shell.bottom, w: innerWidth,
      };
    });
    expect(got).toMatchObject({ tag: 'DIV', open: true, ui: true, position: 'fixed', z: '2147483000', display: 'block', opacity: '1' });
    expect(Math.abs(got.mid - got.w / 2)).toBeLessThan(2);
    expect(got.gap).toBeGreaterThanOrEqual(12);
    expect(got.gap).toBeLessThan(20);
  });

  it('sits in the bottom right corner when asked to', async () => {
    const page = await open({ bar: { position: 'right' } });
    const right = await page.evaluate(() => innerWidth - window.root.querySelector('.shell')!.getBoundingClientRect().right);
    expect(right).toBeGreaterThanOrEqual(11);
    expect(right).toBeLessThan(16);
  });

  it('is the orb alone when idle, and names no key on a touch screen', async () => {
    const page = await open();
    expect(await text(page, '.cap')).toBe('');
    expect(await page.evaluate(() => Math.round(window.root.querySelector('.shell')!.getBoundingClientRect().width))).toBeLessThanOrEqual(62);
    const phone = await open({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 760 } });
    expect(await phone.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.placeholder)).toBe('Ask Open Idiom');
  });
});

describe('opening and closing', () => {
  it('opens after 140 ms of hover, and not for a pointer passing through', async () => {
    const page = await open({ clock: true });
    await hover(page, '.cap');
    await page.clock.runFor(100);
    await page.mouse.move(5, 5);
    await page.clock.runFor(400);
    expect(await isOpen(page)).toBe(false);

    await hover(page, '.cap');
    await page.clock.runFor(130);
    expect(await isOpen(page)).toBe(false);
    await page.clock.runFor(20);
    expect(await isOpen(page)).toBe(true);
  });

  it('closes 650 ms after the pointer leaves', async () => {
    const page = await open({ clock: true });
    await hover(page, '.cap');
    await page.clock.runFor(200);
    expect(await isOpen(page)).toBe(true);
    await page.mouse.move(5, 5);
    await page.clock.runFor(600);
    expect(await isOpen(page)).toBe(true);
    await page.clock.runFor(60);
    expect(await isOpen(page)).toBe(false);
  });

  it('pins open on a click, with the cursor in the ask box, until a click outside', async () => {
    const page = await open({ clock: true });
    await click(page, '.orb');
    expect(await isOpen(page)).toBe(true);
    expect(await focused(page)).toBe('input.box');
    await page.mouse.move(5, 5);
    await page.clock.runFor(2000);
    expect(await isOpen(page)).toBe(true);
    await click(page, '#outside');
    expect(await isOpen(page)).toBe(false);
  });

  it('stays open while the ask box has focus or holds text', async () => {
    const page = await open({ clock: true });
    await hover(page, '.cap');
    await page.clock.runFor(200);
    await click(page, '.box');
    await page.mouse.move(5, 5);
    await page.clock.runFor(2000);
    expect(await isOpen(page)).toBe(true);
    await page.keyboard.type('Where is');
    await click(page, '#outside');
    await page.clock.runFor(2000);
    expect(await isOpen(page)).toBe(true);
    await click(page, '.box');
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await click(page, '#outside');
    expect(await isOpen(page)).toBe(false);
  });

  it('opens on "/" with the cursor in the ask box, but not while the person types in the page', async () => {
    const page = await open();
    await page.keyboard.press('/');
    expect(await isOpen(page)).toBe(true);
    expect(await focused(page)).toBe('input.box');
    expect(await page.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.value)).toBe('');
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(false);

    for (const field of ['#search', '#note', '#editor']) {
      await page.focus(field);
      await page.keyboard.press('/');
      expect(await isOpen(page), field).toBe(false);
    }
    expect(await page.inputValue('#search')).toBe('/');
  });

  it('stops on Esc while busy, and closes on Esc otherwise', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.open());
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(false);
    expect(await seen(page)).toEqual([]);
    for (const s of ['thinking', 'going', 'speaking'] as OrbState[]) {
      await page.evaluate((st) => window.bar.setState(st), s);
      await page.keyboard.press('Escape');
    }
    expect(await seen(page)).toEqual([['stop', null], ['stop', null], ['stop', null]]);
  });

  it('sends an ask on Enter, then folds away and leaves the focus on the orb', async () => {
    const page = await open();
    await page.keyboard.press('/');
    await page.keyboard.press('Enter');
    expect(await seen(page)).toEqual([]);
    await page.keyboard.type('Where is the Acme renewal?');
    await page.keyboard.press('Enter');
    expect(await seen(page)).toEqual([['ask', 'Where is the Acme renewal?']]);
    expect(await isOpen(page)).toBe(false);
    expect(await focused(page)).toBe('button.orb');
    expect(await page.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.value)).toBe('');
    // Having typed is no reason for a ring round the orb. The next key brings it, for people who use keys to get about.
    const ring = () => page.evaluate(() => getComputedStyle(window.root.querySelector('.orb')!).outlineStyle);
    expect(await ring()).toBe('none');
    await page.keyboard.press('Shift');
    expect(await ring()).toBe('solid');
    // The person's own words stay in the pill while the answer is on its way.
    expect(await text(page, '.cap')).toBe('Where is the Acme renewal?');
  });

  it('keeps the folded part inert, so nothing in it can be reached', async () => {
    const page = await open({ bar: { chips: CHIPS } });
    const closed = await page.evaluate(() => {
      const more = window.root.querySelector<HTMLElement>('.more')!;
      window.root.querySelector<HTMLInputElement>('.box')!.focus();
      return { inert: more.inert, focus: window.root.activeElement?.className ?? null };
    });
    expect(closed).toEqual({ inert: true, focus: null });
    await page.focus('#page-link');
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('button.orb');
    await page.keyboard.press('Tab');
    expect(await focused(page)).not.toMatch(/chip|box|mic|send|tg|dot/);

    await page.evaluate(() => window.bar.open());
    expect(await page.evaluate(() => window.root.querySelector<HTMLElement>('.more')!.inert)).toBe(false);
  });
});

describe('the pill while Open Idiom works', () => {
  it('shows Stop only while thinking, going or speaking, and Stop sends stop', async () => {
    const page = await open();
    const shown: Record<string, boolean> = {};
    for (const s of ['idle', 'listening', 'thinking', 'going', 'landed', 'speaking', 'ask', 'done', 'cant', 'pointing', 'building'] as OrbState[]) {
      await page.evaluate((st) => window.bar.setState(st), s);
      shown[s] = await visible(page, '.stop');
    }
    expect(shown).toEqual({ idle: false, listening: false, thinking: true, going: true, landed: false, speaking: true, ask: false, done: false, cant: false, pointing: false, building: true });
    await page.evaluate(() => window.bar.setState('thinking'));
    await click(page, '.stop');
    expect(await seen(page)).toEqual([['stop', null]]);
  });

  it('fills the caption word by word as the voice says them', async () => {
    const page = await open();
    const lit = (): Promise<number> => page.evaluate(() => window.root.querySelectorAll('.w.on').length);
    await page.evaluate(() => {
      window.bar.setState('speaking');
      window.line = window.bar.say('Here. $48,000, closing January 15.');
    });
    expect(await page.evaluate(() => window.root.querySelectorAll('.w').length)).toBe(5);
    expect(await lit()).toBe(0);
    await page.evaluate(() => window.line.word(0));
    expect(await lit()).toBe(1);
    await page.evaluate(() => window.line.word(2));
    expect(await lit()).toBe(3);
    await page.evaluate(() => window.line.done());
    expect(await lit()).toBe(5);
    expect(await text(page, '.m')).toBe('Here. $48,000, closing January 15.');
  });

  it('keeps its own time when word() has not come within 300 ms', async () => {
    const page = await open({ clock: true, reducedMotion: 'no-preference' });
    const lit = (): Promise<number> => page.evaluate(() => window.root.querySelectorAll('.w.on').length);
    await page.evaluate(() => { window.line = window.bar.say('One two three four five'); });
    await page.clock.runFor(290);
    expect(await lit()).toBe(0);
    expect(await visible(page, '.stop')).toBe(true);
    await page.clock.runFor(20);
    expect(await lit()).toBe(1);
    await page.clock.runFor(300);
    const some = await lit();
    expect(some).toBeGreaterThan(1);
    expect(some).toBeLessThan(5);
    await page.clock.runFor(3000);
    expect(await lit()).toBe(5);
    // A line read to its end is no longer speaking, so Stop goes.
    expect(await visible(page, '.stop')).toBe(false);
  });

  it('lights the whole line at once under reduced motion', async () => {
    const page = await open({ clock: true });
    await page.evaluate(() => { window.line = window.bar.say('One two three four five'); });
    await page.clock.runFor(310);
    expect(await page.evaluate(() => window.root.querySelectorAll('.w.on').length)).toBe(5);
  });

  it('lets a second line replace the first', async () => {
    const page = await open();
    await page.evaluate(() => {
      const first = window.bar.say('The first line is here');
      window.line = window.bar.say('A second line');
      first.word(3);
      first.done();
    });
    expect(await text(page, '.m')).toBe('A second line');
    expect(await page.evaluate(() => window.root.querySelectorAll('.w.on').length)).toBe(0);
    await page.evaluate(() => window.line.word(0));
    expect(await page.evaluate(() => window.root.querySelectorAll('.w.on').length)).toBe(1);
  });

  it('shows what it heard, faint until it settles, then above the answer', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.heard('What is the', false));
    expect(await page.evaluate(() => {
      const h = window.root.querySelector('.m .heard')!;
      return [h.textContent, h.classList.contains('final'), h.getAttribute('aria-hidden')];
    })).toEqual(['What is the', false, 'true']);
    await page.evaluate(() => window.bar.heard('What is the Acme renewal worth?', true));
    expect(await page.evaluate(() => {
      const h = window.root.querySelector('.m .heard')!;
      return [h.textContent, h.classList.contains('final'), h.getAttribute('aria-hidden')];
    })).toEqual(['What is the Acme renewal worth?', true, null]);
    await page.evaluate(() => { window.bar.say('Here. $48,000.'); });
    expect([await text(page, '.k'), await text(page, '.m')]).toEqual(['What is the Acme renewal worth?', 'Here. $48,000.']);
    await page.evaluate(() => window.bar.heard('', true));
    expect(await text(page, '.cap')).toBe('');
  });

  it('hugs the words in it, in the middle of the page, and folds back to the orb after the answer had its time', async () => {
    const page = await open({ clock: true });
    const box = (): Promise<{ w: number; mid: number }> => page.evaluate(() => { const r = window.root.querySelector('.shell')!.getBoundingClientRect(); return { w: Math.round(r.width), mid: r.left + r.width / 2 }; });
    const width = async (): Promise<number> => { const b = await box(); expect(Math.abs(b.mid - 512)).toBeLessThan(2); return b.w; };
    const widths: number[] = [];
    for (const words of ['What', 'What is', 'What is the Acme', 'What is the Acme renewal worth?']) {
      await page.evaluate((w) => window.bar.heard(w, false), words);
      widths.push(await width());
    }
    await page.evaluate(() => { window.bar.setState('thinking'); window.line = window.bar.say('Here. $48,000, closing January 15.'); });
    widths.push(await width());
    await page.evaluate(() => window.bar.setState('idle'));
    widths.push(await width());
    expect(widths[0]!).toBeLessThan(widths[3]!);
    expect(Math.max(...widths)).toBeLessThan(460);
    await page.evaluate(() => window.line?.done());
    await page.clock.runFor(30_000);
    expect(await width()).toBeLessThanOrEqual(62);
  });

  it('keeps the caption to three lines, rolling a long line on to the word being said', async () => {
    const page = await open({ viewport: { width: 360, height: 640 } });
    const long = 'Here. $48,000, closing January 15, with legal returning the redlines this week and a call with the buyer on Friday.';
    const view = (): Promise<{ h: number; top: number; first: boolean; last: boolean }> => page.evaluate(() => {
      const m = window.root.querySelector<HTMLElement>('.m')!;
      const box = m.getBoundingClientRect();
      const shown = (w: Element): boolean => { const r = w.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; };
      const words = [...m.querySelectorAll('.w')];
      const on = [...m.querySelectorAll('.w.on')];
      return { h: Math.round(box.height), top: m.scrollTop, first: shown(words[0]!), last: shown(on[on.length - 1] ?? words[0]!) };
    });
    await page.evaluate((t) => { window.bar.setState('speaking'); window.line = window.bar.say(t); }, long);
    expect(await view()).toEqual({ h: 63, top: 0, first: true, last: true });
    for (let i = 0; i < long.split(' ').length; i++) {
      await page.evaluate((k) => window.line.word(k), i);
      const v = await view();
      expect(v.h).toBeLessThanOrEqual(63);
      expect(v.last).toBe(true);
    }
    expect((await view()).first).toBe(false);
    // A line shown whole at once keeps its start in view.
    await page.evaluate((t) => { window.line = window.bar.say(t); window.line.done(); }, long);
    expect(await view()).toEqual({ h: 63, top: 0, first: true, last: false });
  });
});

describe('approval', () => {
  it('announces the card, leaves somebody typing where they are, and asks for say-so in the pill', async () => {
    const page = await open();
    await page.focus('#search');
    await page.evaluate((c) => window.bar.approval(c), CARD);
    expect(await visible(page, '.card')).toBe(true);
    expect(await page.evaluate(() => {
      const card = window.root.querySelector('.card')!;
      const by = card.getAttribute('aria-labelledby')!.split(' ').map((id) => window.root.getElementById(id)!.textContent);
      const about = card.getAttribute('aria-describedby')!.split(' ').map((id) => window.root.getElementById(id)!.className);
      return { role: card.getAttribute('role'), by, about, detail: card.querySelector('.detail')!.textContent, note: card.querySelector('.note')!.textContent };
    })).toEqual({ role: 'alertdialog', about: ['detail', 'note'], by: ['Open Idiom wants to', 'Move the Acme Corp renewal close date'], detail: 'From January 15 to January 30.', note: 'Click Approve, or say or type "approve".' });
    expect(await text(page, '.cap')).toContain('Needs your say-so');
    expect(await page.evaluate(() => document.activeElement!.id)).toBe('search');

    await page.evaluate((c) => window.bar.approval({ ...c, by: 'you' }), CARD);
    expect(await text(page, '.by')).toBe('Please confirm');
  });

  it('focuses Decline, tabs on to Approve, declines on Escape, and gives the focus back', async () => {
    const page = await open();
    await page.focus('#page-btn');
    await page.evaluate((c) => window.bar.approval(c), CARD);
    expect(await focused(page)).toBe('button.act.no');
    await page.keyboard.press('Tab');
    expect(await focused(page)).toBe('button.act.yes.solid');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press(' ');
    expect(await seen(page)).toEqual([['decide', false], ['decide', false]]);
    // The same card with a new note does not pull the focus back to Decline.
    await page.keyboard.press('Tab');
    await page.evaluate((c) => window.bar.approval({ ...c, note: 'Changed.' }), CARD);
    expect(await focused(page)).toBe('button.act.yes.solid');
    await page.evaluate(() => window.bar.approval(null));
    expect(await page.evaluate(() => document.activeElement!.id)).toBe('page-btn');
  });

  it('takes a word typed straight at the card, so Enter sends it and does not press Decline', async () => {
    const page = await open();
    await page.evaluate((c) => window.bar.approval(c), CARD);
    expect(await focused(page)).toBe('button.act.no');
    await page.keyboard.type('approve');
    expect(await page.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.value)).toBe('approve');
    await page.keyboard.press('Enter');
    expect(await seen(page)).toEqual([['ask', 'approve']]);
    // Somebody typing in the page's own field is left alone.
    await page.evaluate((c) => window.bar.approval({ ...c, id: 'c2' }), CARD);
    await page.focus('#search');
    await page.keyboard.type('acme');
    expect(await page.inputValue('#search')).toBe('acme');
  });

  it('puts the focus on the orb when there is nowhere to go back to, and never on the page root', async () => {
    const page = await open();
    await page.evaluate((c) => { window.bar.approval(c); window.bar.approval(null); }, CARD);
    expect(await focused(page)).toBe('button.orb');
    // Asking folds the bar away from under the ask box.
    await page.keyboard.press('/');
    await page.keyboard.type('Open deals');
    await page.keyboard.press('Enter');
    expect(await focused(page)).toBe('button.orb');
    await page.evaluate(() => window.bar.setState('thinking'));
    await page.evaluate(() => window.root.querySelector<HTMLElement>('.stop')!.focus());
    await page.evaluate(() => window.bar.setState('idle'));
    expect(await focused(page)).toBe('button.orb');
  });

  it('puts the verb on the button, and gives Decline the weight on a card that needs a click', async () => {
    const page = await open();
    const look = (): Promise<unknown> => page.evaluate(() => [...window.root.querySelectorAll<HTMLElement>('.act')].map((b) => [b.textContent, b.classList.contains('solid')]).concat([[window.root.querySelector<HTMLElement>('.card')!.dataset.final!, getComputedStyle(window.root.querySelector('.act.yes')!).color]] as never));
    await page.evaluate((c) => window.bar.approval({ ...c, confirmLabel: 'Save changes' }), CARD);
    expect(await look()).toEqual([['Decline', false], ['Save changes', true], ['false', 'rgb(255, 255, 255)']]);
    await page.evaluate((c) => window.bar.approval({ ...c, id: 'c2', clickOnly: true, confirmLabel: 'Delete deal' }), CARD);
    expect(await look()).toEqual([['Decline', true], ['Hold to delete deal', false], ['true', 'rgb(25, 25, 22)']]);
  });

  it('needs the button held for what cannot be undone, by hand or by key, and takes the press of a screen reader', async () => {
    const card = { ...CARD, title: 'Delete the Acme deal?', clickOnly: true, confirmLabel: 'Delete deal' };
    const page = await open({ clock: true });
    const show = (id: string): Promise<void> => page.evaluate((c) => window.bar.approval(c), { ...card, id });
    await show('a');
    await click(page, '.act.yes');
    await page.clock.runFor(2000);
    expect(await seen(page)).toEqual([]);
    const p = await center(page, '.act.yes');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.clock.runFor(800);
    expect(await seen(page)).toEqual([]);
    await page.clock.runFor(150);
    await page.mouse.up();
    expect(await seen(page)).toEqual([['decide', true]]);

    await show('b');
    await page.evaluate(() => window.root.querySelector<HTMLElement>('.act.yes')!.focus());
    await page.keyboard.press('Enter');
    await page.clock.runFor(2000);
    expect(await seen(page)).toHaveLength(1);
    await page.keyboard.down('Enter');
    await page.clock.runFor(950);
    await page.keyboard.up('Enter');
    expect(await seen(page)).toHaveLength(2);

    await show('c');
    // A script's press has no length either, and is not the person's.
    await page.evaluate(() => {
      const b = window.root.querySelector<HTMLElement>('.act.yes')!;
      b.click();
      b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    });
    await page.clock.runFor(2000);
    expect(await seen(page)).toHaveLength(2);
    // Enter in a form presses its button with no length, and the browser vouches for it, as for assistive technology.
    await page.evaluate(() => {
      const form = document.createElement('form');
      form.id = 'at';
      form.innerHTML = '<input id="at-box">';
      form.addEventListener('submit', (e) => e.preventDefault());
      window.root.append(form);
      const b = window.root.querySelector<HTMLButtonElement>('.act.yes')!;
      b.type = 'submit';
      b.setAttribute('form', 'at');
      form.querySelector('input')!.focus();
    });
    await page.keyboard.press('Enter');
    await page.evaluate(() => { window.root.querySelector<HTMLButtonElement>('.act.yes')!.type = 'button'; window.root.querySelector('#at')!.remove(); });
    expect(await seen(page)).toHaveLength(3);
    // A click-only card about something else is one plain press.
    await page.evaluate((c) => window.bar.approval(c), { ...card, id: 'd', title: 'Send the reminder?', confirmLabel: 'Send' });
    expect(await text(page, '.act.yes')).toBe('Send');
    await click(page, '.act.yes');
    expect(await seen(page)).toHaveLength(4);
  });

  it('draws what a card is about', async () => {
    const page = await open();
    await page.evaluate((c) => window.bar.approval(c), CARD);
    expect(await page.evaluate(() => window.root.querySelector('.card .art canvas')?.getAttribute('aria-hidden'))).toBe('true');
    // Drawn in the theme's colors, and not an empty canvas.
    await expect.poll(() => page.evaluate(() => {
      const c = window.root.querySelector<HTMLCanvasElement>('.card .art canvas')!;
      const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let blue = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 3]! > 120 && px[i + 2]! > px[i]! + 60) blue++;
      return blue;
    })).toBeGreaterThan(100);
  });

  it('asks a question that is not an approval, and takes Escape as no', async () => {
    const page = await open();
    const ask = (press: () => Promise<void>): Promise<boolean[]> => page.evaluate(() => {
      (window as unknown as { got: boolean[] }).got = [];
      void window.bar.notice({ label: 'Before you start', title: 'Asks go to demo.example', detail: 'One line.\nAnother line.', yes: 'Continue', no: 'Use no model' }).then((v) => (window as unknown as { got: boolean[] }).got.push(v));
    }).then(press).then(() => page.evaluate(() => (window as unknown as { got: boolean[] }).got));
    expect(await ask(() => page.keyboard.press('Escape'))).toEqual([false]);
    expect(await ask(() => click(page, '.act.yes'))).toEqual([true]);
    expect(await visible(page, '.card')).toBe(false);
    expect(await seen(page)).toEqual([]);
  });

  it('sends the decision', async () => {
    const page = await open();
    await page.evaluate((c) => window.bar.approval(c), CARD);
    await click(page, '.act.yes');
    await click(page, '.act.no');
    expect(await seen(page)).toEqual([['decide', true], ['decide', false]]);
    await page.evaluate(() => window.bar.approval(null));
    expect(await visible(page, '.card')).toBe(false);
    expect(await text(page, '.cap')).not.toContain('Needs your say-so');
  });

  it('does not open the microphone on Space while a card is open', async () => {
    const page = await open({ bar: { hotkey: 'Space' } });
    await page.focus('#search');
    await page.evaluate((c) => window.bar.approval(c), CARD);
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    expect(await seen(page)).toEqual([]);
  });
});

describe('hold a key to talk', () => {
  it('talks on Alt+S, from the page, a button or the ask box, and leaves Space to the page', async () => {
    const page = await open();
    expect(await page.evaluate(() => [window.root.querySelector<HTMLInputElement>('.box')!.placeholder, window.root.querySelector('.mic')!.getAttribute('aria-keyshortcuts')])).toEqual(['Ask, or hold Alt+S to talk', 'Alt+S']);
    const hold = async (): Promise<void> => {
      await page.keyboard.down('Alt');
      for (let i = 0; i < 3; i++) await page.keyboard.down('s');
      await page.keyboard.up('Alt');
      await page.keyboard.up('s');
    };
    await hold();
    await page.focus('#page-btn');
    await hold();
    await page.keyboard.press('/');
    await hold();
    expect(await seen(page)).toEqual([['mic', true], ['mic', false], ['mic', true], ['mic', false], ['mic', true], ['mic', false]]);
    expect(await page.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.value)).toBe('');

    // A field of the page's own keeps its keys, and so does Space everywhere.
    await page.focus('#search');
    await hold();
    await page.evaluate(() => { (window as unknown as { hits: number }).hits = 0; document.getElementById('page-btn')!.addEventListener('click', () => { (window as unknown as { hits: number }).hits++; }); });
    await page.focus('#page-btn');
    await page.keyboard.press(' ');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press(' ');
    await page.waitForFunction(() => scrollY > 0);
    expect(await page.evaluate(() => (window as unknown as { hits: number }).hits)).toBe(1);
    expect(await seen(page)).toHaveLength(6);
  });

  it('works while a card is open, so a held yes can be said', async () => {
    const page = await open();
    await page.evaluate((c) => window.bar.approval(c), CARD);
    await page.keyboard.down('Alt');
    await page.keyboard.down('s');
    await page.keyboard.up('s');
    await page.keyboard.up('Alt');
    expect(await seen(page)).toEqual([['mic', true], ['mic', false]]);
  });

  it('takes another key, no key, and never a bare letter', async () => {
    const other = await open({ bar: { hotkey: 'Ctrl+Shift+K' } });
    await other.keyboard.press('Control+Shift+K');
    expect(await seen(other)).toEqual([['mic', true], ['mic', false]]);
    const none = await open({ bar: { hotkey: false } });
    await none.keyboard.press('Alt+S');
    expect(await seen(none)).toEqual([]);
    expect(await none.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.placeholder)).toBe('Ask Open Idiom');
    const letter = await open({ bar: { hotkey: 's' } });
    expect(await letter.evaluate(() => window.root.querySelector<HTMLInputElement>('.box')!.placeholder)).toBe('Ask, or hold Alt+S to talk');
  });

  it('with Space chosen, sends one press and one release however long the key repeats, and the page does not scroll', async () => {
    const page = await open({ bar: { hotkey: 'Space' } });
    await page.keyboard.down(' ');
    for (let i = 0; i < 4; i++) await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    await page.waitForTimeout(250);
    expect(await seen(page)).toEqual([['mic', true], ['mic', false]]);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });

  it('leaves Space alone in text fields, on buttons and on links', async () => {
    const page = await open({ bar: { hotkey: 'Space' } });
    for (const sel of ['#search', '#note', '#editor', '#page-btn', '#page-link']) {
      await page.focus(sel);
      await page.keyboard.down(' ');
      await page.keyboard.up(' ');
    }
    expect(await seen(page)).toEqual([]);
    expect(await page.inputValue('#search')).toBe(' ');
  });

  it('does nothing with Space when the microphone is turned off', async () => {
    const page = await open({ bar: { features: { mic: false }, hotkey: 'Space' } });
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    expect(await seen(page)).toEqual([]);
    expect(await page.evaluate(() => [!!window.root.querySelector('.mic'), window.root.querySelector<HTMLInputElement>('.box')!.placeholder])).toEqual([false, 'Ask Open Idiom']);
  });

  it('works the microphone button by pointer and by keyboard', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.open());
    const p = await center(page, '.mic');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    expect(await page.evaluate(() => window.root.querySelector('.mic')!.getAttribute('aria-pressed'))).toBe('true');
    await page.mouse.up();
    await page.evaluate(() => window.root.querySelector<HTMLElement>('.mic')!.focus());
    await page.keyboard.down(' ');
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    expect(await seen(page)).toEqual([['mic', true], ['mic', false], ['mic', true], ['mic', false]]);
  });
});

describe('inside the open bar', () => {
  it('sends an ask from a suggestion or a recent ask', async () => {
    const page = await open({ bar: { chips: CHIPS } });
    await page.evaluate((h) => { window.bar.setHistory(h); window.bar.open(); }, HISTORY);
    await click(page, '.chip:nth-child(3)');
    await page.evaluate(() => window.bar.open());
    await click(page, '.gear');
    await click(page, '.recent');
    await click(page, '.hrow');
    expect(await seen(page)).toEqual([['ask', 'Push Acme to the 30th'], ['ask', 'Who owns the Northwind deal?']]);
    await page.evaluate(() => { window.bar.setChips([]); window.bar.setHistory([]); window.bar.open(); });
    expect([await visible(page, '.chips'), await visible(page, '.recent')]).toEqual([false, false]);
  });

  it('keeps recent asks behind a button, and draws no color dots unless asked to', async () => {
    const page = await open({ viewport: { width: 1440, height: 900 }, bar: { chips: CHIPS } });
    await page.evaluate((h) => { window.bar.setHistory([...h, ...h.map((x) => ({ ...x, ask: `${x.ask} again` }))]); window.bar.status('First highlight at 104 ms.'); window.bar.open(); }, HISTORY);
    expect(await page.evaluate(() => window.root.querySelectorAll('.dot[data-theme]').length)).toBe(0);
    expect(await visible(page, '.pop')).toBe(false);
    await click(page, '.gear');
    await click(page, '.recent');
    expect(await page.evaluate(() => window.root.querySelectorAll('.panel .pop .hrow').length)).toBe(4);
    expect(await page.evaluate(() => { const p = window.root.querySelector('.panel')!.getBoundingClientRect(); return p.top > 0 && p.right <= innerWidth && p.bottom <= innerHeight; })).toBe(true);
    // Escape takes one step at a time: the panel, then the bar.
    await page.keyboard.press('Escape');
    expect([await visible(page, '.panel'), await isOpen(page)]).toEqual([false, true]);
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(false);
  });

  it('says what is answering, idle, talking and on a card, without reading it out every time', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.setMode('Demo, scripted'));
    expect([await text(page, '.cap'), await text(page, '.foot')]).toEqual(['', 'Demo, scripted']);
    await page.evaluate(() => { window.bar.heard('Open deals', true); window.bar.say('Here.'); });
    expect(await text(page, '.k')).toBe('Demo, scriptedOpen deals');
    await page.evaluate((c) => window.bar.approval(c), CARD);
    expect(await text(page, '.k')).toBe('Demo, scriptedNeeds your say-so');
    expect(await page.evaluate(() => [window.root.querySelector('.mode')!.getAttribute('aria-hidden'), window.root.getElementById(window.root.querySelector('.orb')!.getAttribute('aria-describedby')!)!.textContent])).toEqual(['true', 'Answering: Demo, scripted']);
  });

  it('flips the toggles, and sets the theme from a dot or from code', async () => {
    const page = await open({ bar: { features: { themes: true } } });
    await page.evaluate(() => window.bar.open());
    await click(page, '.gear');
    await click(page, '.go.voice');
    await page.getByRole('button', { name: 'Hands-free' }).click();
    await page.getByRole('button', { name: 'Hands-free' }).click();
    // Between them is Listen on device, hidden until the browser is known to have it.
    await page.getByRole('button', { name: 'Voice replies' }).click();
    expect(await page.evaluate(() => [...window.root.querySelectorAll('.tg:not([hidden])')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]))).toEqual([['Hands-free', 'false'], ['Voice replies', 'true']]);
    await page.evaluate(() => window.bar.setToggles({ handsFree: true }));
    expect(await page.evaluate(() => window.root.querySelector('.tg')!.getAttribute('aria-pressed'))).toBe('true');

    await page.getByRole('button', { name: 'Back' }).click();
    await click(page, '.go.marks');
    await click(page, '.dot[data-theme=cobalt]');
    const pressed = (): Promise<string[]> => page.evaluate(() => [...window.root.querySelectorAll('.dot[aria-pressed=true]')].map((d) => (d as HTMLElement).dataset.theme!));
    expect(await pressed()).toEqual(['cobalt']);
    expect(await page.evaluate(() => document.getElementById('host')!.style.getPropertyValue('--openidiom-accent').trim().toUpperCase())).toBe('#2846C6');
    await page.evaluate(() => window.bar.setTheme('moss'));
    expect(await pressed()).toEqual(['juniper']);
    await page.evaluate(() => window.bar.setTheme('no-such-theme'));
    expect(await pressed()).toEqual(['cobalt']);
    expect(await seen(page)).toEqual([['toggle', { handsFree: true }], ['toggle', { handsFree: false }], ['toggle', { voice: true }], ['theme', 'cobalt']]);
  });

  it('draws no settings it was told to leave out', async () => {
    const page = await open({ bar: { features: { handsFree: false, voice: false, themes: false, trail: false } } });
    await page.evaluate(() => window.bar.open());
    // Recent is there only once there is something recent.
    expect(await page.evaluate(() => [...window.root.querySelectorAll<HTMLElement>('.set .tg,.set .go,.dot')].filter((b) => !b.hidden).length)).toBe(0);
  });

  it('shows the status and the meter, and nothing for either when empty', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.open());
    expect(await visible(page, '.info')).toBe(false);
    await page.evaluate(() => { window.bar.status('First highlight in 0.47 s.'); window.bar.setMeter('12 of 20 free asks left today'); });
    expect([await text(page, '.status'), await text(page, '.meter')]).toEqual(['First highlight in 0.47 s.', '12 of 20 free asks left today']);
    await page.evaluate(() => { window.bar.status(''); window.bar.setMeter(null); });
    expect(await visible(page, '.info')).toBe(false);
  });
});

describe('findings and the trail', () => {
  it('counts findings on a badge and lists them newest first', async () => {
    const page = await open();
    expect(await visible(page, '.badge')).toBe(false);
    await page.evaluate(([a, b, c]) => { window.bar.finding(a!); window.bar.finding(b!); window.bar.finding(c!); window.bar.finding(a!); }, [finding(1), finding(2), finding(3, true)]);
    expect(await page.evaluate(() => [window.root.querySelector('.badge')!.textContent, window.root.querySelector('.badge')!.getAttribute('aria-label')])).toEqual(['3', '3 findings']);
    await page.evaluate(() => window.bar.say('Here.'));
    await click(page, '.badge');
    expect(await page.evaluate(() => [...window.root.querySelectorAll('.claim')].map((c) => c.textContent))).toEqual(['Claim number 1.', 'Claim number 3.', 'Claim number 2.']);
    expect(await page.evaluate(() => window.root.querySelectorAll('.rc').length)).toBe(1);
    await click(page, '.find');
    expect(await seen(page)).toEqual([['finding-open', finding(1)]]);
    await page.evaluate(() => { for (let i = 10; i < 50; i++) window.bar.finding({ id: `x${i}`, ask: 'a1', passage: 'D1', page: 'deals', claim: `More ${i}.`, at: '' }); });
    expect(await page.evaluate(() => window.root.querySelectorAll('.find').length)).toBe(30);
  });

  it('lists the last 30 steps of this ask, blocked ones in the warning colour', async () => {
    const page = await open();
    const steps: TrailEntry[] = [];
    for (let i = 1; i <= 38; i++) steps.push(step('a1', i, 'action', { do: 'highlight', verdict: 'allow', rule: 'quote.verified', target: `D${i}` }));
    steps.push(step('a1', 39, 'action', { do: 'press', verdict: 'block', rule: 'policy.never', target: 'bulk-email' }));
    steps.push(step('a1', 40, 'done', { first_highlight_ms: 468 }));
    await page.evaluate((s) => { for (const e of s) window.bar.trail(e); window.bar.open(); }, steps);
    await click(page, '.gear');
    await click(page, '.go.trail');
    const rows = await page.evaluate(() => [...window.root.querySelectorAll('.step')].map((r) => [r.textContent, r.classList.contains('warn')]));
    expect(rows).toHaveLength(30);
    expect(rows[0]).toEqual(['Marked the words110 ms', false]);
    expect(rows[28]).toEqual(['Stopped: not allowed to press bulk email390 ms', true]);
    expect(rows[29]![0]).toBe('Finished400 ms');
    await page.evaluate(() => window.bar.summary('First highlight at 468 ms'));
    expect(await text(page, '.sum')).toBe('First highlight at 468 ms');
    expect(await seen(page)).toEqual([['open-trail', null]]);

    await page.evaluate((e) => window.bar.trail(e), step('a2', 1, 'ask', { text: 'Next ask' }));
    expect(await page.evaluate(() => [...window.root.querySelectorAll('.step')].map((r) => r.firstElementChild!.textContent))).toEqual(['You asked: Next ask']);
  });

  it('plays the last ask again, with play, next and a place to jump to', async () => {
    const page = await open();
    const steps = [{ name: 'Open', text: 'Deals' }, { name: 'Mark', text: '$48,000' }, { name: 'Answer', text: 'It is $48,000.' }];
    await page.evaluate((s) => {
      window.bar.trail(s);
      window.bar.open();
    }, step('a1', 1, 'ask', { text: 'Worth?' }));
    await click(page, '.gear');
    await click(page, '.go.trail');
    expect(await visible(page, '.wide')).toBe(false);
    await page.evaluate((s) => window.bar.setReplay({ steps: s, at: 1, playing: true, speed: 1 }), steps);
    await click(page, '.wide');
    expect(await text(page, '.now')).toBe('Mark$48,000');
    for (const name of ['Pause', 'Previous step', 'Next step', 'Speed, 1 times']) await page.getByRole('button', { name }).click();
    await page.getByRole('slider').press('End');
    await page.keyboard.press('Escape');
    expect((await seen(page)).filter(([n]) => n === 'replay').map(([, e]) => e)).toEqual([{ do: 'open' }, { do: 'pause' }, { do: 'prev' }, { do: 'next' }, { do: 'speed' }, { do: 'seek', at: 2 }, { do: 'close' }]);
  });
});

describe('pointing', () => {
  const POINTS = { features: { point: true }, chips: CHIPS };

  it('has the button only where somebody follows the pointer', async () => {
    const off = await open();
    await off.evaluate(() => window.bar.open());
    expect(await off.locator('#host .pt').count()).toBe(0);
    const page = await open({ bar: POINTS });
    await page.evaluate(() => window.bar.open());
    await click(page, '.pt');
    expect(await seen(page)).toEqual([['point', true]]);
    await page.evaluate(() => window.bar.canPoint(false));
    expect(await visible(page, '.pt')).toBe(false);
  });

  it('says what to do, then holds what was picked with suggestions of its own', async () => {
    const page = await open({ bar: POINTS });
    await page.evaluate(() => { window.bar.open(); window.bar.setPointing(true); });
    expect(await text(page, '.cap')).toBe('PointClick what you mean');
    expect(await visible(page, '.end')).toBe(true);
    expect(await visible(page, '.chip')).toBe(false);
    await page.evaluate(() => { window.bar.setPointing(false); window.bar.setAbout({ text: '$48,000', kind: 'figure' }); });
    expect(await text(page, '.about')).toBe('$48,000');
    expect(await page.locator('#host .chip').allTextContents()).toEqual(['Where does this come from?', 'What does this include?', 'Point at one more']);
    expect(await focused(page)).toContain('box');
    await page.keyboard.type('Why so high?');
    await page.keyboard.press('Enter');
    // The ask takes it along. Nothing was called off.
    expect(await seen(page)).toEqual([['ask', 'Why so high?']]);
    expect(await text(page, '.cap')).toBe('$48,000Why so high?');
    await page.evaluate(() => window.bar.open());
    expect(await visible(page, '.about')).toBe(false);
    expect(await page.locator('#host .chip').allTextContents()).toEqual(CHIPS);
  });

  it('lets go of it on the cross, on Escape, on Cancel and on a click elsewhere', async () => {
    const page = await open({ bar: POINTS });
    const about = (): Promise<void> => page.evaluate(() => window.bar.setAbout({ text: '<b>Acme</b>', kind: 'words' }));
    await about();
    expect(await text(page, '.aw')).toBe('<b>Acme</b>');
    await click(page, '.about');
    await about();
    await page.keyboard.press('Escape');
    expect(await isOpen(page)).toBe(true);
    await about();
    await page.mouse.click(5, 5);
    await page.evaluate(() => window.bar.setPointing(true));
    await click(page, '.end');
    expect(await seen(page)).toEqual([['point', false], ['point', false], ['point', false], ['point', false]]);
    expect(await visible(page, '.about')).toBe(false);
  });
});

describe('marks, views and first use', () => {
  it('lets the person pick how answers are marked', async () => {
    const page = await open({ bar: { features: { marks: true, themes: false } } });
    await page.evaluate(() => { window.bar.setLook({ style: 'circle', note: true }); window.bar.open(); });
    await click(page, '.gear');
    await click(page, '.go.marks');
    expect(await page.getByRole('radio', { checked: true }).textContent()).toContain('Circle');
    await page.getByRole('radio', { name: 'Brackets' }).click();
    await page.getByRole('button', { name: 'Handwritten notes' }).click();
    expect(await seen(page)).toEqual([['look', { style: 'bracket' }], ['look', { note: false }]]);
    expect(await page.evaluate(() => window.root.querySelectorAll('.dot[data-theme]').length)).toBe(0);
  });

  it('keeps custom views in the settings: open, rename, copy, move, remove and undo', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.open());
    expect(await page.evaluate(() => window.root.querySelector<HTMLElement>('.go.views')!.hidden)).toBe(true);
    await page.evaluate(() => window.bar.setViews([{ id: 'a', title: 'Payments' }, { id: 'b', title: 'My week', changed: 2 }]));
    await click(page, '.gear');
    await click(page, '.go.views');
    await page.getByRole('button', { name: 'Change My week' }).click();
    for (const name of ['Copy', 'Move up', 'Rename']) await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('textbox', { name: 'Name of this view' }).fill('This week');
    await page.keyboard.press('Enter');
    expect(await visible(page, '.vrow')).toBe(true);
    await page.getByRole('button', { name: 'Change Payments' }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.evaluate(() => window.bar.setViews([{ id: 'b', title: 'This week' }]));
    expect(await text(page, '.vgone')).toContain('Removed Payments');
    await page.getByRole('button', { name: 'Undo' }).click();
    await click(page, '.vrow .go');
    expect((await seen(page)).map(([, e]) => e)).toEqual([{ do: 'copy', id: 'b' }, { do: 'up', id: 'b' }, { do: 'rename', id: 'b', title: 'This week' }, { do: 'remove', id: 'a' }, { do: 'undo', id: 'a' }, { do: 'open', id: 'b' }]);
  });

  it('starts a new view from the panel, and says so in the ask', async () => {
    const page = await open();
    await page.evaluate(() => { window.bar.setViews([]); window.bar.open(); });
    await click(page, '.gear');
    await click(page, '.go.views');
    await page.getByRole('button', { name: 'Ask for a new one' }).click();
    expect(await focused(page)).toBe('input.box');
    await page.keyboard.type('every payment');
    await page.keyboard.press('Enter');
    expect(await seen(page)).toEqual([['ask', 'Make a custom view: every payment']]);
  });

  it('shows the first steps in the pill: try one ask, then learn that nothing changes unasked', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.welcome('Who owns Acme?'));
    expect(await focused(page)).toBe('none');
    expect(await text(page, '.m')).toBe('Hi. Ask me here.');
    await page.getByRole('button', { name: 'Try it' }).click();
    await click(page, '.try');
    expect([await seen(page), await visible(page, '.hi')]).toEqual([[['ask', 'Who owns Acme?']], false]);
    await page.evaluate(() => { window.bar.say('Maya does.').done(); window.bar.welcomeAnswered(); });
    await page.getByRole('button', { name: 'Got it' }).click();
    expect(await seen(page)).toEqual([['ask', 'Who owns Acme?'], ['welcomed', null]]);
    expect(await visible(page, '.hi')).toBe(false);
  });

  it('moves the first steps out of the way of an ask the app makes', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.welcome('Who owns Acme?'));
    expect(await visible(page, '.hi')).toBe(true);
    await page.evaluate((s) => window.bar.trail(s), step('a1', 1, 'ask', { text: 'Worth?' }));
    expect(await visible(page, '.hi')).toBe(false);
  });

  it('drops the first steps for whoever skips them or starts typing', async () => {
    const page = await open();
    await page.evaluate(() => window.bar.welcome('Who owns Acme?'));
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.evaluate(() => window.bar.welcome('Who owns Acme?'));
    await page.keyboard.press('/');
    await page.keyboard.type('Hi');
    expect(await visible(page, '.hi')).toBe(false);
    expect(await seen(page)).toEqual([['welcomed', null], ['welcomed', null]]);
  });
});

describe('cleanliness', () => {
  it('takes away every listener, frame and element when destroyed', async () => {
    const page = await open({ bar: false });
    await page.evaluate(() => { window.tracking = true; });
    await page.evaluate((c) => {
      window.mount({ chips: c });
      window.tracking = false;
      window.bar.open();
      window.bar.say('Here. $48,000.');
      window.bar.finding({ id: 'f1', ask: 'a', passage: 'D1', page: 'p', claim: 'c', at: '' });
    }, CHIPS);
    expect(await page.evaluate(() => window.live.size)).toBeGreaterThan(0);
    const left = await page.evaluate(() => {
      window.bar.destroy();
      const host = document.getElementById('host')!;
      return { live: [...window.live], nodes: window.root.childNodes.length, attrs: host.getAttributeNames() };
    });
    expect(left).toEqual({ live: [], nodes: 0, attrs: ['id'] });
    await page.keyboard.press('/');
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    await page.waitForTimeout(400);
    expect(await seen(page)).toEqual([]);
  });

  it('fits a 360 px wide screen with nothing to scroll sideways', async () => {
    const page = await open({ viewport: { width: 360, height: 740 }, bar: { chips: CHIPS } });
    await page.evaluate((h) => {
      window.bar.setHistory(h);
      window.bar.status('First highlight in 0.47 s. 1 page move, 1 quote verified.');
      window.bar.setMeter('12 of 20 free asks left today');
      window.bar.heard('What is the Acme renewal worth and when does it close?', true);
      window.bar.say('Here. $48,000, closing January 15, with legal returning the redlines this week.');
      for (let i = 1; i <= 3; i++) window.bar.finding({ id: `f${i}`, ask: 'a', passage: `D${i}`, page: 'p', claim: 'c', at: '' });
      window.bar.setState('speaking');
    }, HISTORY);
    const check = (): Promise<{ doc: number; left: number; right: number; inner: number[] }> => page.evaluate(() => {
      const shell = window.root.querySelector('.shell')!.getBoundingClientRect();
      const inner = [...window.root.querySelectorAll<HTMLElement>('.row,.clip,.chips,.set,.cap')].map((e) => e.scrollWidth - e.clientWidth);
      return { doc: document.documentElement.scrollWidth, left: shell.left, right: shell.right, inner };
    });
    const closed = await check();
    await page.evaluate(() => window.bar.open());
    const opened = await check();
    for (const got of [closed, opened]) {
      expect(got.doc).toBeLessThanOrEqual(360);
      expect(got.left).toBeGreaterThanOrEqual(0);
      expect(got.right).toBeLessThanOrEqual(360);
      expect(Math.max(...got.inner)).toBeLessThanOrEqual(0);
    }
  });

  it('never turns text it is given into markup', async () => {
    const bad = '<img src=x onerror="window.pwned=1">';
    const page = await open({ bar: { chips: [bad], placeholder: bad } });
    await page.evaluate((b) => {
      const bar = window.bar;
      bar.heard(b, false);
      bar.heard(b, true);
      bar.say(`${b} and ${b}`);
      bar.approval({ id: b, kind: 'control', target: b, by: 'openidiom', title: b, detail: b, note: b, clickOnly: false });
      bar.finding({ id: b, ask: b, passage: b, page: b, claim: b, at: b, receipt: true });
      for (const type of ['ask', 'read', 'model', 'action', 'approval', 'ran', 'instant', 'policy', 'error', 'done', b] as const) {
        bar.trail({ v: 1, seq: 1, ts: b, ask: 'a1', type: type as TrailEntry['type'], ms: 1, prev: b, hash: b, data: { text: b, do: b, target: b, rule: b, reason: b, verdict: 'block', model: b, host: b, control: b, name: b, code: b, message: b, decision: b, first_highlight_ms: b } });
      }
      bar.status(b);
      bar.setMeter(b);
      bar.setHistory([{ ask: b, said: b }]);
      bar.setViews([{ id: b, title: b }]);
      bar.setReplay({ steps: [{ name: b, text: b }], at: 0, playing: false, speed: 1 });
      bar.summary(b);
      bar.open();
    }, bad);
    await page.evaluate(() => window.bar.approval(null));
    await click(page, '.gear');
    await click(page, '.go.finds');
    const a = await page.evaluate(() => [window.root.querySelectorAll('img').length, window.root.querySelectorAll('.find').length]);
    await page.getByRole('button', { name: 'Back' }).click();
    await click(page, '.go.trail');
    await page.waitForTimeout(300);
    const got = await page.evaluate(() => ({
      img: window.root.querySelectorAll('img').length + document.querySelectorAll('img').length,
      steps: window.root.querySelectorAll('.step').length,
      pwned: window.pwned ?? null,
      literal: (window.root.querySelector('.title')!.textContent ?? '') + (window.root.querySelector('.chip')!.textContent ?? '') + window.root.querySelector<HTMLInputElement>('.box')!.placeholder,
    }));
    expect(a).toEqual([0, 1]);
    expect(got.img).toBe(0);
    expect(got.steps).toBe(11);
    expect(got.pwned).toBeNull();
    expect(got.literal).toBe(bad.repeat(3));
  });
});

describe('access', () => {
  it('names every control, announces the caption, and keeps targets at 44 px', async () => {
    const page = await open({ bar: { chips: CHIPS, features: { themes: true } } });
    await page.evaluate((h) => { window.bar.setHistory(h); window.bar.finding({ id: 'f1', ask: 'a', passage: 'D1', page: 'p', claim: 'c', at: '' }); window.bar.setState('thinking'); }, HISTORY);
    expect(await page.getByRole('button', { name: 'Ask Open Idiom' }).count()).toBe(1);
    await page.evaluate(() => window.bar.open());
    const there = async (names: string[]): Promise<void> => { for (const name of names) expect(await page.getByRole('button', { name, exact: true }).count(), name).toBe(1); };
    await there(['Close Open Idiom', 'Hold to talk', 'Stop', 'Settings']);
    await click(page, '.gear');
    await there(['Voice options', 'Trail', 'Findings 1', 'Recent asks', 'Color']);
    await click(page, '.go.marks');
    await there(['Back', 'Vermilion theme', 'Petrol theme']);
    expect(await page.getByRole('textbox', { name: 'Ask Open Idiom' }).count()).toBe(1);
    expect(await page.evaluate(() => window.root.querySelector('.cap')!.getAttribute('aria-live'))).toBe('polite');
    const small = await page.evaluate(() => [...window.root.querySelectorAll<HTMLElement>('button')]
      .filter((b) => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden')
      .map((b) => [b.className, b.getBoundingClientRect()] as const)
      .filter(([, r]) => r.width < 44 || r.height < 44)
      .map(([c, r]) => `${c} ${r.width}x${r.height}`));
    expect(small).toEqual([]);
  });

  it('draws a focus ring for keyboard focus', async () => {
    const page = await open({ bar: { chips: CHIPS } });
    const ring = async (): Promise<string[]> => page.evaluate(() => {
      const at = window.root.activeElement as HTMLElement;
      // A 44 px button draws its ring on the face inside it.
      const face = at.classList.contains('hit') ? (at.firstElementChild as HTMLElement) : at;
      const cs = getComputedStyle(face);
      return [at.className, cs.outlineStyle, cs.outlineWidth];
    });
    await page.keyboard.press('/');
    await page.keyboard.press('Tab');
    expect(await ring()).toEqual(['mic hit', 'solid', '2px']);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await ring()).toEqual(['orb', 'solid', '2px']);
  });

  it('keeps text at 4.5:1 or better, light and dark', async () => {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await open({ colorScheme });
      const pairs = await page.evaluate(() => {
        const cs = getComputedStyle(window.root.querySelector('.dock')!);
        const v = (k: string): string => cs.getPropertyValue(k).trim();
        const out: [string, string, string][] = [];
        for (const fg of ['--ink', '--ink2', '--mut', '--dim', '--warn']) out.push([fg, v(fg), v('--sur')]);
        for (const fg of ['--ink', '--mut']) out.push([`${fg} on paper`, v(fg), v('--pap')]);
        return out;
      });
      const lum = (hex: string): number => {
        const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
      };
      for (const [name, fg, bg] of pairs) {
        const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a);
        expect((hi! + 0.05) / (lo! + 0.05), `${colorScheme} ${name}`).toBeGreaterThanOrEqual(4.5);
      }
      if (colorScheme === 'dark') expect(await page.evaluate(() => getComputedStyle(window.root.querySelector('.cap')!).color)).toBe('rgb(252, 251, 247)');
    }
  });

  it('moves nothing under reduced motion', async () => {
    const page = await open();
    expect(await page.evaluate(() => ['.shell', '.more', '.w'].map((s) => getComputedStyle(window.root.querySelector(s) ?? window.root.querySelector('.shell')!).transitionDuration))).toEqual(['0s', '0s', '0s']);
  });
});
