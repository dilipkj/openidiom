import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Box } from '../src/types';
import type * as DomModule from '../src/web/dom';
import type * as MarksModule from '../src/web/marks';

/*
 * The page reader and the marks run in headless Chromium against fixture pages served on
 * 127.0.0.1, bundled the way a content script would load them.
 */

interface Line { left: number; top: number; right: number; bottom: number }

interface ReadKit {
  squash(s: string): string;
  collapse(s: string): string;
  /** The text of the range a person can see: skipped and hidden nodes left out. */
  shown(r: Range | null, skip: string): string;
  rnd(seed: number): () => number;
  /** The document's HTML without Open Idiom's own nodes. */
  snapshot(): string;
  /** Resolves once the page has stopped scrolling. */
  still(): Promise<void>;
  frames(n: number): Promise<void>;
  lines(r: Range): Line[];
  rect(el: Element | null): Line | null;
}

declare global {
  interface Window {
    OpenIdiomRead: typeof DomModule & typeof MarksModule;
    readKit: ReadKit;
    readMarks: MarksModule.Marks;
    /** A range for the first passage that holds the quote. */
    readQuote(q: string): Range;
  }
}

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const FIXTURES = path.join(ROOT, 'packages/sdk/test/fixtures/web');
const SHOTS = path.join(ROOT, '.e2e/web-read');
const ALL_FIXTURES = ['read-article.html', 'read-table.html', 'read-lists.html', 'read-long.html', 'read-skip.html', 'read-links.html', 'read-dark.html'];
/** What the reader leaves out of read-skip.html, for the round-trip oracle. */
const SKIPPED = 'script,style,noscript,template,textarea,select,option,svg,[aria-hidden="true"],[inert],[data-openidiom="off"],[data-openidiom-ui],.private-notes';

const KIT = `
window.readKit = {
  squash: (s) => s.replace(/\\s+/g, ''),
  collapse: (s) => s.replace(/\\s+/g, ' ').trim(),
  shown(r, skip) {
    if (!r) return '';
    let out = '';
    const c = r.commonAncestorContainer;
    const w = document.createTreeWalker(c.nodeType === 3 ? c.parentNode : c, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!r.intersectsNode(n)) continue;
      const el = n.parentElement;
      if (!el || el.closest(skip) || !el.checkVisibility({ visibilityProperty: true })) continue;
      out += n.data.slice(n === r.startContainer ? r.startOffset : 0, n === r.endContainer ? r.endOffset : n.data.length);
    }
    return out;
  },
  rnd(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },
  snapshot() {
    const c = document.documentElement.cloneNode(true);
    c.querySelectorAll('[data-openidiom-ui]').forEach((n) => n.remove());
    return c.outerHTML;
  },
  async still() {
    let last = -1, same = 0;
    for (let i = 0; i < 400 && same < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const at = scrollX + ',' + scrollY;
      same = at === last ? same + 1 : 0;
      last = at;
    }
  },
  async frames(n) { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); },
  lines(r) {
    const out = [];
    for (const b of r.getClientRects()) {
      if (b.width < 1 || b.height < 1) continue;
      const last = out[out.length - 1];
      if (last && Math.min(last.bottom, b.bottom) - Math.max(last.top, b.top) > b.height / 2) {
        last.left = Math.min(last.left, b.left); last.right = Math.max(last.right, b.right);
        last.top = Math.min(last.top, b.top); last.bottom = Math.max(last.bottom, b.bottom);
      } else out.push({ left: b.left, top: b.top, right: b.right, bottom: b.bottom });
    }
    return out;
  },
  rect(el) {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  },
};
`;

let browser: Browser;
let server: http.Server;
let base = '';
let scratch = '';
let bundle = '';
let releaseSlow: (() => void) | null = null;
const pages = new Map<Page, string[]>();

beforeAll(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'openidiom-read-'));
  bundle = path.join(scratch, 'read.js');
  await build({
    stdin: { contents: "export * from './dom'; export * from './marks';", resolveDir: path.join(ROOT, 'packages/sdk/src/web'), sourcefile: 'read-kit.ts', loader: 'ts' },
    bundle: true, format: 'iife', globalName: 'OpenIdiomRead', outfile: bundle, target: 'es2022', logLevel: 'silent',
  });
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/slow.html') {
      // Half a page now, the rest when the test says so.
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write('<!doctype html><html><head><meta charset="utf-8"><title>Slow</title></head><body><h1>A page still loading</h1><p id="early">Early text is already here.</p>' + ' '.repeat(4096));
      releaseSlow = () => res.end('<p>Late text arrives afterwards.</p></body></html>');
      return;
    }
    const name = path.basename(url.pathname);
    const file = path.join(FIXTURES, name);
    if (/^read-[a-z-]+\.html$/.test(name) && fs.existsSync(file)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60000);

afterAll(async () => {
  releaseSlow?.();
  await browser?.close();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
});

afterEach(async () => {
  const open = [...pages];
  pages.clear();
  await Promise.all(open.map(([p]) => p.close()));
  for (const [, errors] of open) expect(errors).toEqual([]);
});

async function blank(opts: BrowserContextOptions = {}): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, ...opts });
  const errors: string[] = [];
  pages.set(page, errors);
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}

async function open(name: string, opts: BrowserContextOptions = {}): Promise<Page> {
  const page = await blank(opts);
  await page.goto(`${base}/${name}`);
  await page.addScriptTag({ content: KIT });
  await page.addScriptTag({ path: bundle });
  return page;
}

/** Puts a Marks on the page and returns a range for a quote found in the passages. */
const SETUP = `
  window.readMarks = new window.OpenIdiomRead.Marks({ ink: '#C2356F' });
  window.readQuote = (q) => {
    const reading = window.OpenIdiomRead.readPage();
    const p = reading.passages.find((x) => x.text.includes(q));
    if (!p) throw new Error('no passage for ' + q);
    const at = p.text.indexOf(q);
    return reading.rangeFor(p.id, { start: at, end: at + q.length });
  };
`;
async function marked(name: string, opts: BrowserContextOptions = {}): Promise<Page> {
  const page = await open(name, opts);
  await page.addScriptTag({ content: SETUP });
  return page;
}

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();
const inside = (b: Box, vw: number, vh: number): boolean => b.x >= 0 && b.y >= 0 && b.x + b.w <= vw + 0.5 && b.y + b.h <= vh + 0.5;
const overlaps = (a: Line, b: Line): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/* ------------------------------------------------------------------ */

describe('readPage', () => {
  it('reads an article as passages in document order, with headings and biases', async () => {
    const page = await open('read-article.html');
    const r = await page.evaluate(() => {
      const reading = window.OpenIdiomRead.readPage();
      return { passages: reading.passages, headings: reading.headings.map((h) => `${h.localName}:${h.textContent?.trim()}`) };
    });
    expect(r.passages.map((p) => p.id)).toEqual(r.passages.map((_, i) => `P${i + 1}`));
    expect(new Set(r.passages.map((p) => p.page))).toEqual(new Set(['here']));
    const starts = [
      'Example Gazette', 'City', 'Keeping bees on a city roof', 'A year of rooftop hives', 'From the garden desk', 'Getting started',
      'The first hive arrived', 'A colony needs water', 'Comb drawn out', 'Neighbours', 'Not everyone', 'Bees are the best', 'By June',
      'What the bees ate', 'City bees eat', 'We counted', 'The first harvest', 'We took eleven', 'Next spring',
      'More from the garden desk', 'How to start', "A beginner's map", 'Example Gazette is', 'Write to the newsroom',
    ];
    expect(r.passages).toHaveLength(starts.length);
    r.passages.forEach((p, i) => expect(p.text.startsWith(starts[i]!), `${p.id} ${p.text}`).toBe(true));
    for (const p of r.passages) expect(p.text).toBe(p.text.trim());
    // Whitespace inside text nodes stays as it is; the engine normalizes when it matches.
    expect(r.passages[1]!.text).toMatch(/^City\n\s+Garden\n\s+Food\n\s+About us$/);
    expect(r.passages[6]!.text).toContain('smelled of cedar and smoke. We set it');

    expect(r.headings).toEqual([
      'h1:Keeping bees on a city roof', 'h2:Getting started', 'h2:Neighbours', 'h3:What the bees ate', 'h2:The first harvest',
      'h2:More from the garden desk',
    ]);
    const by = (start: string) => r.passages.find((p) => p.text.startsWith(start))!;
    expect(by('Keeping bees').heading).toBeUndefined();
    expect(by('Getting started').heading).toBe('Keeping bees on a city roof');
    expect(by('What the bees ate').heading).toBe('Neighbours');
    expect(by('City bees eat').heading).toBe('What the bees ate');
    expect(by('We took eleven').heading).toBe('The first harvest');
    // An aside and the page footer do not sit under the article's headings.
    expect(by('More from the garden desk').heading).toBeUndefined();
    expect(by('How to start').heading).toBe('More from the garden desk');
    expect(by('Write to the newsroom').heading).toBeUndefined();

    // On screen +1, page chrome -1: the nav is both, the article's own header is not chrome.
    expect(by('City').bias).toBeUndefined();
    expect(by('Example Gazette').bias).toBeUndefined();
    expect(by('A year of rooftop hives').bias).toBe(1);
    expect(by('The first hive arrived').bias).toBe(1);
    expect(by('Next spring').bias).toBeUndefined();
    expect(by('More from the garden desk').bias).toBe(-1);
    expect(by('Write to the newsroom').bias).toBe(-1);
  });

  it('lists the passages whose first block meets the viewport, and follows the scroll', async () => {
    const page = await open('read-article.html');
    const look = () =>
      page.evaluate(() => {
        const r = window.OpenIdiomRead.readPage();
        const truth = r.passages
          .filter((p) => {
            const b = r.elementFor(p.id)!.getBoundingClientRect();
            return b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth;
          })
          .map((p) => p.id);
        return { inView: r.inView, truth, passages: r.passages };
      });
    const top = await look();
    const id = (start: string) => top.passages.find((p) => p.text.startsWith(start))!.id;
    expect(top.inView).toEqual(top.truth);
    expect(top.inView).toContain(id('Keeping bees'));
    expect(top.inView).toContain(id('The first hive arrived'));
    expect(top.inView).not.toContain(id('Write to the newsroom'));

    await page.evaluate(async () => {
      scrollTo(0, document.documentElement.scrollHeight);
      await window.readKit.frames(2);
    });
    const bottom = await look();
    expect(bottom.inView).toEqual(bottom.truth);
    expect(bottom.inView).toContain(id('Write to the newsroom'));
    expect(bottom.inView).not.toContain(id('Keeping bees'));
    const after = (start: string) => bottom.passages.find((p) => p.text.startsWith(start))!;
    expect(after('Write to the newsroom').bias).toBeUndefined();
    expect(after('City').bias).toBe(-1);
    expect(after('The first hive arrived').bias).toBeUndefined();
  });

  it('reads each table row as one passage, cells joined with " | "', async () => {
    const page = await open('read-table.html');
    const r = await page.evaluate(() => {
      const reading = window.OpenIdiomRead.readPage();
      const row = reading.passages.find((p) => p.text.startsWith('Tomato'))!;
      return { texts: reading.passages.map((p) => p.text), first: reading.elementFor(row.id)?.localName };
    });
    expect(r.texts).toEqual([
      'Sowing calendar',
      'When to sow and harvest on a small roof garden',
      'Plant | Sow | Harvest',
      'Tomato | March | August',
      'Runner bean | May | September',
      'Garlic | October | July',
      // An empty cell keeps its place so the columns still line up.
      'Lettuce | | All summer',
      'Each row of the calendar reads as one passage.',
      'Hive | Checked | Notes',
      'North | Monday | Queen seen, calm',
    ]);
    expect(r.first).toBe('td');
  });

  it('merges short list items with " • " and keeps long ones apart', async () => {
    const page = await open('read-lists.html');
    const r = await page.evaluate(() => ({
      texts: window.OpenIdiomRead.readPage().passages.map((p) => p.text),
      narrow: window.OpenIdiomRead.readPage({ maxPassageChars: 40 }).passages.map((p) => p.text),
    }));
    expect(r.texts).toEqual([
      'Hive checklist',
      'Bring',
      'Gloves \u2022 Veil \u2022 Smoker and fuel \u2022 Hive tool',
      'Check',
      'Look for eggs on the middle frames first, because they tell you the queen was laying in the last three days.',
      'Count the frames of capped brood and compare the number with last week, so a slow colony is caught early.',
      'Lift the hive from behind to feel how heavy it is before winter, and feed sugar syrup if it feels light.',
      'Seasons',
      'Spring',
      'Swarm checks \u2022 Add a super',
      'Autumn',
      'Home \u2022 Hives \u2022 Honey',
      'A closing paragraph after the lists.',
    ]);
    // A merged group stays within the passage limit.
    expect(r.narrow.slice(2, 4)).toEqual(['Gloves \u2022 Veil \u2022 Smoker and fuel', 'Hive tool']);
  });

  it('splits a long paragraph at sentence ends, not at abbreviations', async () => {
    const page = await open('read-long.html');
    const r = await page.evaluate(() => {
      const S = window.OpenIdiomRead;
      const reading = S.readPage();
      const of = (id: string) => reading.passages.filter((p) => reading.elementFor(p.id)?.id === id).map((p) => p.text);
      const swarm = of('swarm');
      const run = of('run');
      const small = S.readPage({ maxPassageChars: 200 });
      document.body.innerHTML = '<p>This first sentence is short. Then we talk about bees, e.g. honey bees and wasps too.</p>';
      const abbr = S.readPage({ maxPassageChars: 60 }).passages.map((p) => p.text);
      return { swarm, run, small: small.passages.filter((p) => p.text.length > 30).map((p) => p.text), abbr };
    });
    expect(r.swarm.length).toBe(3);
    for (const t of r.swarm) {
      expect(t.length).toBeLessThanOrEqual(600);
      expect(t).toMatch(/[.!?\u2026]["\u201d']?$/);
    }
    expect(r.swarm[1]).toMatch(/^The scouts of A\. mellifera/);
    // No sentence ends at "e.g.", "A." or "approx.", so none of them starts a piece.
    for (const t of r.small) {
      expect(t.length).toBeLessThanOrEqual(200);
      expect(t).not.toMatch(/(e\.g\.|A\.|approx\.)$/);
    }
    expect(r.run.length).toBe(2);
    expect(r.run[0]!.length).toBeLessThanOrEqual(600);
    expect(collapse(r.run.join(' '))).toMatch(/^a list of what a scout weighs up .* or passes by$/);
    expect(r.abbr).toEqual(['This first sentence is short.', 'Then we talk about bees, e.g. honey bees and wasps too.']);
  });

  it('skips what a person cannot see and what must not be read', async () => {
    const page = await open('read-skip.html');
    const r = await page.evaluate(() => {
      const S = window.OpenIdiomRead;
      const first = S.readPage();
      const p = first.passages.find((x) => x.text.startsWith('Visible one'))!;
      const m = new S.Marks();
      m.highlight(first.rangeFor(p.id, { start: 0, end: 7 })!, 'NOTE-SECRET');
      m.ink(first.rangeFor(p.id, { start: 8, end: 11 })!, 'circle');
      const reading = S.readPage({ offLimits: ['.private-notes', 'p:has(', '###', ''] });
      return {
        texts: reading.passages.map((x) => x.text),
        unguarded: S.readPage().passages.map((x) => x.text).join('\n'),
        note: document.querySelector('[data-openidiom-mark="note"]')?.textContent ?? '',
      };
    });
    const all = r.texts.join('\n');
    const secrets = [
      'HEAD-SCRIPT', 'BODY-SCRIPT', 'STYLE-SECRET', 'NOSCRIPT', 'TEMPLATE', 'DISPLAY-NONE', 'HIDDEN-ATTR', 'ARIA-HIDDEN', 'INERT',
      'VISIBILITY-SECRET', 'ARIA-INLINE', 'PASSWORD', 'TEXTAREA', 'OPTION', 'INPUT-SECRET', 'OFFLIMITS', 'OPENIDIOM-OFF',
      'OVERLAY-SECRET', 'SR-ONLY', 'DETAILS-SECRET', 'DETAILS-TEXT', 'CONTENT-VISIBILITY', 'SVG-SECRET', 'IFRAME', 'LIGHT-DOM',
      'SHADOW-SECRET', 'NOTE-SECRET',
    ];
    for (const s of secrets) expect(all, s).not.toContain(s);
    expect(r.texts.map(collapse)).toEqual([
      'Visible title', 'Visible one and visible two.', 'Visible child of a hidden parent.', 'Visible three and visible four.',
      'Password Notes', 'Open me', 'Visible five, at the end.',
    ]);
    // The note is on the page, and offLimits is what keeps the private notes out.
    expect(r.note).toContain('NOTE-SECRET');
    expect(r.unguarded).toContain('OFFLIMITS-SECRET');
  });

  it('never throws on odd pages', async () => {
    const page = await open('read-article.html');
    const r = await page.evaluate(() => {
      const S = window.OpenIdiomRead;
      const out: Record<string, unknown> = {};
      const texts = (opts?: DomModule.ReadPageOptions) => S.readPage(opts).passages.map((p) => p.text);
      out.detached = texts({ root: document.createElement('div') });
      const ui = document.createElement('div');
      ui.setAttribute('data-openidiom-ui', '');
      ui.innerHTML = '<p>Inside the overlay</p>';
      document.body.append(ui);
      out.inOverlay = texts({ root: ui.firstElementChild! });
      ui.remove();
      const odd = S.readPage({ maxPassages: -5, maxPassageChars: Number.NaN, prefix: '!!', page: '  ', offLimits: [42, null, '###'] as unknown as string[] });
      out.odd = [odd.passages.length, odd.passages[0]?.id, odd.passages[0]?.page];
      out.prefix = S.readPage({ prefix: 'q-' }).passages[0]?.id;

      document.body.innerHTML = '';
      out.empty = texts();
      document.body.innerHTML = '<div>Just a line of text with no headings at all.</div><!-- a comment --><div>  ,;  </div>';
      const plain = S.readPage();
      out.plain = [plain.passages.map((p) => p.text), plain.headings.length, plain.inView];

      document.body.innerHTML =
        '<div role="heading" aria-level="3">A heading by role</div><p>Under it</p>' +
        '<div style="display: contents">Contents is <b>transparent</b></div><p>One <span style="display: block">block span</span> two</p>';
      const roles = S.readPage();
      out.roles = [roles.passages.map((p) => [p.text, p.heading ?? '']), roles.headings.length];

      document.body.innerHTML =
        '<p>Before</p><div id="open">Light text</div><x-card id="closed">Slotted text</x-card><x-empty id="bare">Bare text</x-empty>' +
        '<iframe srcdoc="<p>Inside a frame</p>"></iframe><p>After</p>';
      document.getElementById('open')!.attachShadow({ mode: 'open' }).innerHTML = '<p>Shadow text</p>';
      document.getElementById('closed')!.attachShadow({ mode: 'closed' }).innerHTML = '<div><slot></slot></div>';
      document.getElementById('bare')!.attachShadow({ mode: 'closed' }).innerHTML = '<p>Closed text</p>';
      out.shadow = texts();

      const body = document.body;
      document.documentElement.removeChild(body);
      out.noBody = texts();
      out.noBodyLinks = S.collectLinks().length;
      document.documentElement.append(body);

      document.body.innerHTML = `<p id="big">${'word '.repeat(200000)}</p>`;
      const t0 = performance.now();
      const big = S.readPage({ maxPassages: 100000 });
      out.big = { ms: performance.now() - t0, chars: big.passages.reduce((n, p) => n + p.text.length, 0), count: big.passages.length };
      out.bad = [
        S.readSelection(null as unknown as DomModule.PageReading),
        big.rangeFor('P1', null as unknown as { start: number; end: number }),
        big.rangeFor(undefined as unknown as string, { start: 0, end: 4 }),
        big.elementFor(undefined as unknown as string),
        S.collectLinks({ root: null as unknown as Element, max: Number.NaN }).length,
      ];
      return out;
    });
    expect(r.detached).toEqual([]);
    expect(r.inOverlay).toEqual([]);
    expect(r.odd).toEqual([1, 'P1', 'here']);
    expect(r.prefix).toBe('Q1');
    expect(r.empty).toEqual([]);
    expect(r.plain).toEqual([['Just a line of text with no headings at all.'], 0, ['P1']]);
    expect(r.roles).toEqual([
      [
        ['A heading by role', ''], ['Under it', 'A heading by role'], ['Contents is transparent', 'A heading by role'],
        ['One', 'A heading by role'], ['block span', 'A heading by role'], ['two', 'A heading by role'],
      ],
      1,
    ]);
    expect(r.shadow).toEqual(['Before', 'Slotted text', 'After']);
    expect(r.noBody).toEqual([]);
    expect(r.noBodyLinks).toBe(0);
    const big = r.big as { ms: number; chars: number; count: number };
    // Stops after about 400,000 characters.
    expect(big.chars).toBeGreaterThan(390000);
    expect(big.chars).toBeLessThanOrEqual(400000);
    expect(big.ms).toBeLessThan(1000);
    expect(r.bad).toEqual([undefined, null, null, null, 0]);
  });

  it('reads a page that is still loading', async () => {
    const page = await blank();
    // Present from the first byte, as a content script injected at document start would be.
    await page.addInitScript({ content: `${fs.readFileSync(bundle, 'utf8')}\nwindow.OpenIdiomRead = OpenIdiomRead;` });
    await page.goto(`${base}/slow.html`, { waitUntil: 'commit' });
    await page.waitForSelector('#early', { state: 'attached' });
    const early = await page.evaluate(() => ({ state: document.readyState, texts: window.OpenIdiomRead.readPage().passages.map((p) => p.text) }));
    expect(early.state).toBe('loading');
    expect(early.texts).toEqual(['A page still loading', 'Early text is already here.']);
    releaseSlow?.();
    releaseSlow = null;
    await page.waitForLoadState('load');
    const late = await page.evaluate(() => window.OpenIdiomRead.readPage().passages.map((p) => p.text));
    expect(late).toEqual(['A page still loading', 'Early text is already here.', 'Late text arrives afterwards.']);
  });

  it('reads 5,000 paragraphs in well under a second', async () => {
    const page = await open('read-article.html');
    const r = await page.evaluate(() => {
      const S = window.OpenIdiomRead;
      const html: string[] = [];
      for (let i = 1; i <= 5000; i++) html.push(`<p>Paragraph ${i} is about <b>bees</b>, <a href="/p${i}">honey</a> and a long summer.</p>`);
      document.body.innerHTML = `<main>${html.join('')}</main>`;
      const time = (opts?: DomModule.ReadPageOptions) => {
        const t0 = performance.now();
        const reading = S.readPage(opts);
        return { ms: performance.now() - t0, reading };
      };
      // The first read pays for the browser's style and layout of the new page.
      const cold = time({ maxPassages: 100000 });
      const full = time({ maxPassages: 100000 });
      const top = time();
      scrollTo(0, document.documentElement.scrollHeight / 2);
      const middle = time();
      const firstInView = middle.reading.inView[0];
      const n = (text: string | undefined) => Number(/Paragraph (\d+)/.exec(text ?? '')?.[1] ?? -1);
      const onScreen = n(middle.reading.passages.find((p) => p.id === firstInView)?.text);
      return {
        cold: cold.ms, full: full.ms, top: top.ms, middle: middle.ms,
        counts: [cold.reading.passages.length, top.reading.passages.length, middle.reading.passages.length],
        topIds: [top.reading.passages[0]!.id, top.reading.passages[799]!.id, n(top.reading.passages[799]!.text)],
        onScreen,
        middleFirst: n(middle.reading.passages[0]!.text),
        middleLast: n(middle.reading.passages[799]!.text),
        inView: middle.reading.inView.length,
      };
    });
    console.log(
      `readPage, 5,000 paragraphs: ${r.cold.toFixed(1)} ms first read (with layout), ${r.full.toFixed(1)} ms full read, ` +
        `${r.top.toFixed(1)} ms at the top (800 kept), ${r.middle.toFixed(1)} ms scrolled to the middle`,
    );
    expect(r.cold).toBeLessThan(1000);
    expect(r.full).toBeLessThan(500);
    expect(r.top).toBeLessThan(500);
    expect(r.middle).toBeLessThan(500);
    expect(r.counts).toEqual([5000, 800, 800]);
    expect(r.topIds).toEqual(['P1', 'P800', 800]);
    // Scrolled to the middle, the passages kept are the ones around the screen.
    expect(r.onScreen).toBeGreaterThan(2000);
    expect(r.inView).toBeGreaterThan(5);
    expect(r.middleFirst).toBe(r.onScreen - 200);
    expect(r.middleLast).toBe(r.onScreen + 599);
  });
});

/* ------------------------------------------------------------------ */

describe('rangeFor and elementFor', () => {
  it('maps any part of any passage back to the same text, on every fixture', async () => {
    let total = 0;
    for (const name of ALL_FIXTURES) {
      const page = await open(name);
      const r = await page.evaluate((skip) => {
        const K = window.readKit;
        const reading = window.OpenIdiomRead.readPage({ offLimits: ['.private-notes'] });
        const rnd = K.rnd(7);
        const fails: unknown[] = [];
        let checks = 0;
        const check = (id: string, text: string, a: number, b: number) => {
          const range = reading.rangeFor(id, { start: a, end: b });
          // Joiners (" | ", " • ", spaces between blocks) belong to no node.
          const want = K.squash(text.slice(a, b)).replace(/[|\u2022]/g, '');
          const got = K.squash(K.shown(range, skip));
          checks++;
          if (got !== want && fails.length < 8) fails.push({ id, a, b, want, got });
        };
        for (const p of reading.passages) {
          const L = p.text.length;
          check(p.id, p.text, 0, L);
          for (let k = 0; k < 16; k++) {
            const a = Math.floor(rnd() * L);
            check(p.id, p.text, a, Math.min(L, a + 1 + Math.floor(rnd() * 90)));
          }
          for (const m of p.text.matchAll(/ \| (?:\| )*| \u2022 /g)) {
            const j = m.index;
            check(p.id, p.text, Math.max(0, j - 6), Math.min(L, j + m[0].length + 6));
            check(p.id, p.text, j, j + m[0].length);
            check(p.id, p.text, j + 1, Math.min(L, j + m[0].length + 4));
            check(p.id, p.text, Math.max(0, j - 4), j + 2);
          }
        }
        return { checks, fails, passages: reading.passages.length };
      }, SKIPPED);
      expect(r.fails, name).toEqual([]);
      expect(r.passages, name).toBeGreaterThan(1);
      total += r.checks;
      await page.close();
      pages.delete(page);
    }
    expect(total).toBeGreaterThan(1200);
  });

  it('maps quotes that cross inline elements to exactly their text', async () => {
    const page = await open('read-article.html');
    const r = await page.evaluate(() => {
      const reading = window.OpenIdiomRead.readPage();
      const quotes = [
        'smelled of cedar', 'cedar and smoke', 'and smoke. We set it', 'read the beginner\'s guide twice', "guide twice before",
        'pine box that smelled of cedar and smoke. We set it on the north corner of the roof, where the wind is gentlest, and read the beginner',
        'at least forty kinds', 'than in the farmland outside town.',
      ];
      return quotes.map((q) => {
        const p = reading.passages.find((x) => x.text.includes(q));
        if (!p) return { q, got: 'no passage' };
        const at = p.text.indexOf(q);
        const range = reading.rangeFor(p.id, { start: at, end: at + q.length });
        return { q, got: range ? window.readKit.collapse(range.toString()) : 'null' };
      });
    });
    for (const { q, got } of r) expect(got).toBe(q);
  });

  it('snaps offsets inside a joiner and refuses what it cannot map', async () => {
    const page = await open('read-table.html');
    const r = await page.evaluate(() => {
      const reading = window.OpenIdiomRead.readPage();
      const row = reading.passages.find((p) => p.text === 'Tomato | March | August')!;
      const text = (start: number, end: number, id = row.id) => {
        const range = reading.rangeFor(id, { start, end });
        return range ? window.readKit.collapse(range.toString()) : null;
      };
      return {
        id: row.id,
        startInJoiner: text(7, 14),
        endInJoiner: text(0, 8),
        bothInJoiner: text(7, 8),
        wholeJoiner: text(6, 9),
        acrossJoiner: text(3, 11),
        clamped: text(-5, 9999),
        loose: text(0, 6, ` [${row.id.toLowerCase()}] `),
        empty: text(4, 4),
        backwards: text(9, 3),
        unknown: text(0, 4, 'P999'),
        nan: text(Number.NaN, 4),
      };
    });
    expect(r.startInJoiner).toBe('March');
    expect(r.endInJoiner).toBe('Tomato');
    expect(r.bothInJoiner).toBeNull();
    expect(r.wholeJoiner).toBeNull();
    expect(r.acrossJoiner).toBe('ato Ma');
    expect(r.clamped).toBe('Tomato March August');
    expect(r.loose).toBe('Tomato');
    expect(r.empty).toBeNull();
    expect(r.backwards).toBeNull();
    expect(r.unknown).toBeNull();
    expect(r.nan).toBeNull();
  });

  it('gives null once the text changed or left the page', async () => {
    const page = await open('read-article.html');
    const r = await page.evaluate(() => {
      const reading = window.OpenIdiomRead.readPage();
      const first = reading.passages.find((p) => p.text.startsWith('The first hive'))!;
      const second = reading.passages.find((p) => p.text.startsWith('A colony needs'))!;
      const before = [reading.rangeFor(first.id, { start: 0, end: 9 })?.toString(), reading.elementFor(first.id)?.id];
      document.getElementById('first')!.remove();
      const para = reading.elementFor(second.id)!;
      (para.firstChild as Text).data = 'A colony was rewritten.';
      return {
        before,
        removed: [reading.rangeFor(first.id, { start: 0, end: 9 }), reading.elementFor(first.id)],
        changed: reading.rangeFor(second.id, { start: 0, end: 8 }),
        changedElement: reading.elementFor(second.id)?.localName,
      };
    });
    expect(r.before).toEqual(['The first', 'first']);
    expect(r.removed).toEqual([null, null]);
    expect(r.changed).toBeNull();
    expect(r.changedElement).toBe('p');
  });
});

/* ------------------------------------------------------------------ */

describe('readSelection', () => {
  it('returns the selected text and the passage it starts in, only from text the reading read', async () => {
    const page = await open('read-skip.html');
    const r = await page.evaluate(() => {
      const S = window.OpenIdiomRead;
      const reading = S.readPage({ offLimits: ['.private-notes'] });
      const sel = getSelection()!;
      const pick = (a: Node, ao: number, b: Node, bo: number) => {
        sel.setBaseAndExtent(a, ao, b, bo);
        return S.readSelection(reading);
      };
      const one = document.querySelector('p')!;
      const title = document.querySelector('h1')!.firstChild!;
      const five = Array.from(document.querySelectorAll('p')).at(-1)!.firstChild!;
      const out = {
        ids: reading.passages.map((p) => p.id),
        word: pick(one.firstChild!, 8, one.firstChild!, 11),
        across: pick(title, 8, one.lastChild!, 4),
        skipped: pick(document.querySelector('[data-openidiom="off"] p')!.firstChild!, 0, document.querySelector('[data-openidiom="off"] p')!.firstChild!, 5),
        overSkipped: pick(one.firstChild!, 0, five, 7),
        collapsed: pick(title, 2, title, 2),
        none: (sel.removeAllRanges(), S.readSelection(reading)),
      };
      return out;
    });
    expect(r.word).toEqual({ passage: 'P2', text: 'one' });
    expect(r.across).toEqual({ passage: 'P1', text: 'title Visible one and' });
    expect(r.skipped).toBeUndefined();
    expect(r.overSkipped?.passage).toBe('P2');
    expect(r.overSkipped?.text.startsWith('Visible one and visible two. Visible child of a hidden parent.')).toBe(true);
    expect(r.overSkipped?.text.endsWith('Open me Visible')).toBe(true);
    expect(r.overSkipped?.text).not.toMatch(/SECRET/);
    expect(r.collapsed).toBeUndefined();
    expect(r.none).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */

describe('collectLinks', () => {
  it('collects same-origin http links, nav first, named and capped', async () => {
    const page = await open('read-links.html');
    const r = await page.evaluate(() => ({
      all: window.OpenIdiomRead.collectLinks(),
      two: window.OpenIdiomRead.collectLinks({ max: 2 }).map((l) => l.name),
      none: window.OpenIdiomRead.collectLinks({ max: 0 }),
      origin: location.origin,
    }));
    expect(r.all.map((l) => l.name)).toEqual([
      'Docs', 'Pricing', 'First post', 'Settings', 'A very long link name that goes on well past the sixty chara', 'Cafe menu',
    ]);
    expect(r.all.map((l) => l.id)).toEqual(['N1', 'N2', 'N3', 'N4', 'N5', 'N6']);
    expect(r.all[5]).toEqual({ id: 'N6', name: 'Cafe menu', about: '/caf\u00e9/menu', url: `${r.origin}/caf%C3%A9/menu`, loaded: false });
    expect(r.all[0]!.url).toBe(`${r.origin}/docs`);
    for (const l of r.all) expect(l.name.length).toBeLessThanOrEqual(60);
    expect(r.two).toEqual(['Docs', 'Pricing']);
    expect(r.none).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

describe('Marks', () => {
  it('highlights through the Highlight API without touching the page DOM', async () => {
    const page = await marked('read-article.html');
    const r = await page.evaluate(() => {
        const quote = window.readQuote;
        const K = window.readKit;
        const range = quote('a clear flight path');
        const circle = quote('shallow tray of pebbles');
        const line = quote('a great deal of patience');
        const html = K.snapshot();
        const body = document.body.outerHTML;
        const box = window.readMarks.highlight(range, 'They need room to fly');
        window.readMarks.ink(circle, 'circle');
        window.readMarks.ink(line, 'underline');
        const ui = Array.from(document.querySelectorAll('[data-openidiom-ui]')).map((n) => n.localName);
        const style = document.querySelector('style[data-openidiom-ui]')?.textContent ?? '';
        return {
          sameHtml: K.snapshot() === html,
          sameBody: document.body.outerHTML === body,
          registered: CSS.highlights.get('openidiom-hl')?.has(range) ?? false,
          box, vw: document.documentElement.clientWidth, vh: innerHeight,
          lines: K.lines(range),
          ui,
          style,
          note: document.querySelector('[data-openidiom-mark="note"]')?.textContent,
          circle: document.querySelectorAll('[data-openidiom-mark="circle"] path').length,
          underline: document.querySelectorAll('[data-openidiom-mark="underline"] path').length,
          read: window.OpenIdiomRead.readPage().passages.some((p) => p.text.includes('room to fly')),
        };
    });
    expect(r.sameHtml).toBe(true);
    expect(r.sameBody).toBe(true);
    expect(r.registered).toBe(true);
    expect(inside(r.box, r.vw, r.vh)).toBe(true);
    expect(r.box.w).toBeGreaterThan(50);
    const first = r.lines[0]!;
    expect(Math.abs(r.box.x - first.left)).toBeLessThan(1);
    expect(Math.abs(r.box.y - first.top)).toBeLessThan(1);
    // One overlay and one style element, nothing else.
    expect(r.ui.sort()).toEqual(['div', 'style']);
    expect(r.style).toMatch(/::highlight\(openidiom-hl\)\{background-color:rgba\(255, 181, 74, 0\.5\);\}/);
    expect(r.note).toBe('\u2190 They need room to fly');
    expect(r.circle).toBe(1);
    expect(r.underline).toBeGreaterThanOrEqual(1);
    expect(r.read).toBe(false);
  });

  it('scrolls a quote far down into view, smoothly, and returns where it lands', async () => {
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      const page = await marked('read-article.html', { reducedMotion });
      const r = await page.evaluate(async () => {
        const range = window.readQuote('a small bench for visitors');
        const box = window.readMarks.highlight(range, 'Plans for spring');
        const right = scrollY;
        const animations = document.getAnimations().length;
        await window.readKit.still();
        const lines = window.readKit.lines(range);
        const note = window.readKit.rect(document.querySelector('[data-openidiom-mark="note"]'));
        return { box, right, animations, final: scrollY, lines, note, vh: innerHeight, vw: document.documentElement.clientWidth };
      });
      expect(r.final, reducedMotion).toBeGreaterThan(800);
      if (reducedMotion === 'reduce') {
        expect(r.right).toBe(r.final);
        expect(r.animations).toBe(0);
      } else {
        // The page starts from where it was and glides there.
        expect(r.right).toBeLessThan(r.final);
        expect(r.animations).toBeGreaterThan(0);
      }
      const first = r.lines[0]!;
      const last = r.lines[r.lines.length - 1]!;
      expect(Math.abs(r.box.y - first.top), reducedMotion).toBeLessThan(2);
      expect(Math.abs(r.box.y + r.box.h - last.bottom)).toBeLessThan(2);
      expect(inside(r.box, r.vw, r.vh)).toBe(true);
      // Clear of the top bar and the pill.
      expect(r.box.y).toBeGreaterThanOrEqual(72);
      expect(r.box.y + r.box.h).toBeLessThanOrEqual(r.vh - 104);
      expect(r.note).not.toBeNull();
      for (const l of r.lines) expect(overlaps(r.note!, l)).toBe(false);
    }
  });

  it('scrolls a quote inside a scrolling panel into view, and the note follows the panel', async () => {
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      const page = await marked('read-article.html', { reducedMotion });
      const r = await page.evaluate(async () => {
        const rows = Array.from({ length: 40 }, (_, i) => `<p>Panel row ${i + 1} keeps a note about frame ${i + 1}.</p>`).join('');
        document.body.innerHTML = `<div style="height: 120px">Top bar</div><div id="panel" style="height: 300px; width: 600px; overflow: auto; font: 16px/1.5 sans-serif">${rows}</div><div style="height: 2000px"></div>`;
        const panel = document.getElementById('panel')!;
        const range = window.readQuote('Panel row 35 keeps');
        const box = window.readMarks.highlight(range, 'This one');
        await new Promise((res) => setTimeout(res, 900));
        await window.readKit.frames(2);
        const pr = window.readKit.rect(panel)!;
        const line = window.readKit.lines(range)[0]!;
        const note = () => window.readKit.rect(document.querySelector('[data-openidiom-mark="note"]'))!;
        const before = note();
        panel.scrollTop -= 40;
        await window.readKit.frames(3);
        const after = note();
        panel.scrollTop -= 400;
        await window.readKit.frames(3);
        const hidden = getComputedStyle(document.querySelector('[data-openidiom-mark="note"]')!).visibility;
        return { box, line, pr, panelTop: panel.scrollTop, pageY: scrollY, moved: after.top - before.top, hidden };
      });
      expect(r.pageY, reducedMotion).toBe(0);
      expect(r.line.top).toBeGreaterThanOrEqual(r.pr.top);
      expect(r.line.bottom).toBeLessThanOrEqual(r.pr.bottom);
      expect(Math.abs(r.box.y - r.line.top)).toBeLessThan(2);
      expect(Math.abs(r.moved - 40)).toBeLessThan(1);
      // Scrolled out of its panel, the note hides with the quote.
      expect(r.hidden).toBe('hidden');
    }
  });

  it('puts the note in the right margin when there is room, else where it hides the least, never covering the quote', async () => {
    const sizes = [
      { width: 1280, height: 800, place: 'margin' },
      { width: 760, height: 800, place: 'over' },
      { width: 390, height: 844, place: 'over' },
    ];
    for (const size of sizes) {
      const page = await marked('read-article.html', { viewport: { width: size.width, height: size.height } });
      const r = await page.evaluate(() => {
        const range = window.readQuote('where the wind is gentlest');
        window.readMarks.highlight(range, 'Out of the wind, so the bees stay calm');
        const el = document.querySelector<HTMLElement>('[data-openidiom-mark="note"]')!;
        return {
          note: window.readKit.rect(el)!,
          // Where the note's box starts before its slight tilt.
          noteTop: document.querySelector('div[data-openidiom-ui]')!.getBoundingClientRect().top + el.offsetTop,
          text: el.textContent,
          lines: window.readKit.lines(range),
          column: window.readKit.rect(document.getElementById('first')),
          vw: document.documentElement.clientWidth,
        };
      });
      const first = r.lines[0]!;
      const label = `${size.width}px`;
      for (const l of r.lines) expect(overlaps(r.note, l), label).toBe(false);
      expect(r.note.left, label).toBeGreaterThanOrEqual(0);
      expect(r.note.right, label).toBeLessThanOrEqual(r.vw);
      if (size.place === 'margin') {
        expect(r.text).toMatch(/^\u2190 /);
        expect(r.note.left).toBeGreaterThan(r.column!.right);
        // The note's first line, with the arrow, is level with the quote's first line.
        expect(Math.abs(r.noteTop + 11.5 - (first.top + first.bottom) / 2)).toBeLessThan(1);
      } else {
        const last = r.lines[r.lines.length - 1]!;
        const above = r.text!.startsWith('\u2193 ');
        expect(r.text, label).toMatch(/^[\u2193\u2191] /);
        const gap = above ? first.top - r.note.bottom : r.note.top - last.bottom;
        expect(gap, label).toBeGreaterThanOrEqual(-0.5);
        expect(gap, label).toBeLessThan(8);
      }
    }
  });

  it('circles and underlines with a seeded stroke that draws itself', async () => {
    const page = await marked('read-article.html');
    const r = await page.evaluate(async () => {
      const quote = window.readQuote;
      const m = window.readMarks;
      const K = window.readKit;
      /** Walks every loop of a drawing: how many points fall on the quote's lines, and the closest any comes. */
      const walk = (svg: SVGSVGElement, lines: Line[]) => {
        const sr = svg.getBoundingClientRect();
        let crossings = 0;
        let gap = Infinity;
        for (const loop of Array.from(svg.querySelectorAll('path'))) {
          const len = loop.getTotalLength();
          for (let t = 0; t <= len; t += 1.5) {
            const pt = loop.getPointAtLength(t);
            const x = sr.left + pt.x;
            const y = sr.top + pt.y;
            for (const l of lines) {
              const dx = Math.max(l.left - x, 0, x - l.right);
              const dy = Math.max(l.top - y, 0, y - l.bottom);
              if (dx === 0 && dy === 0) crossings++;
              gap = Math.min(gap, Math.hypot(dx, dy));
            }
          }
        }
        return { crossings, gap };
      };
      const words = quote('shallow tray of pebbles');
      const wrapped = quote('cedar and smoke');
      const long = quote('We set it on the north corner of the roof, where the wind is gentlest, and read the');
      const box = m.ink(words, 'circle');
      m.ink(wrapped, 'circle');
      m.ink(long, 'underline');
      const [circle, twice] = Array.from(document.querySelectorAll<SVGSVGElement>('[data-openidiom-mark="circle"]'));
      const loop = circle!.querySelector('path')!;
      const drawing = { anims: loop.getAnimations().length, dash: loop.style.strokeDasharray };
      const wordLines = K.lines(words);
      const wrappedLines = K.lines(wrapped);
      const one = walk(circle!, wordLines);
      const two = walk(twice!, wrappedLines);
      // Each line of a wrapped quote gets its own loop round it.
      const loops = Array.from(twice!.querySelectorAll('path')).map((p) => K.rect(p)!);
      const len = loop.getTotalLength();
      const start = loop.getPointAtLength(0);
      const end = loop.getPointAtLength(len);
      const underLines = K.lines(long);
      const underBoxes = Array.from(document.querySelectorAll('[data-openidiom-mark="underline"] path')).map((p) => K.rect(p)!);
      const d1 = loop.getAttribute('d');
      await new Promise((res) => setTimeout(res, 700));
      const done = { anims: loop.getAnimations().length, dash: loop.style.strokeDasharray };
      m.clear('all');
      m.ink(words, 'circle');
      const d2 = document.querySelector('[data-openidiom-mark="circle"] path')!.getAttribute('d');
      m.clear('all');
      m.ink(quote('a jar of honey'), 'circle');
      const d3 = document.querySelector('[data-openidiom-mark="circle"] path')!.getAttribute('d');
      const stroke = getComputedStyle(document.querySelector('[data-openidiom-mark="circle"] path')!).stroke;
      m.setInk('#2F86F6');
      const ocean = getComputedStyle(document.querySelector('[data-openidiom-mark="circle"] path')!).stroke;
      m.setInk('red;}body{display:none');
      const kept = getComputedStyle(document.querySelector('[data-openidiom-mark="circle"] path')!).stroke;
      return {
        box, wordLines, wrappedLines, loops, one, two, drawing, done, closed: Math.hypot(start.x - end.x, start.y - end.y), loopLen: len,
        underLines, underBoxes, same: d1 === d2, differs: d1 !== d3, stroke, ocean, kept,
      };
    });
    expect(r.wordLines).toHaveLength(1);
    expect(Math.abs(r.box.x - r.wordLines[0]!.left)).toBeLessThan(1);
    expect(r.box.w).toBeGreaterThan(20);
    // It draws itself: a dash animation now, a plain stroke after about 450 ms.
    expect(r.drawing.anims).toBe(1);
    expect(r.drawing.dash).not.toBe('');
    expect(r.done).toEqual({ anims: 0, dash: '' });
    // A loop round the words that never cuts through them and runs a little past where it began.
    expect(r.one.crossings).toBe(0);
    expect(r.one.gap).toBeGreaterThan(0.5);
    expect(r.closed).toBeLessThan(r.loopLen / 4);
    // A quote that wraps gets one loop per line, each round its own line and clear of both.
    expect(r.wrappedLines).toHaveLength(2);
    expect(r.loops).toHaveLength(2);
    expect(r.two.crossings).toBe(0);
    r.loops.forEach((b, i) => {
      const l = r.wrappedLines[i]!;
      expect(b.left).toBeLessThan(l.left);
      expect(b.right).toBeGreaterThan(l.right);
      expect(b.top).toBeLessThan(l.top);
      expect(b.bottom).toBeGreaterThan(l.bottom);
      expect(b.right - b.left).toBeLessThan(l.right - l.left + 30);
    });
    // One wavy stroke under each line.
    expect(r.underBoxes.length).toBe(r.underLines.length);
    expect(r.underLines.length).toBeGreaterThanOrEqual(2);
    r.underBoxes.forEach((b, i) => {
      const l = r.underLines[i]!;
      expect(b.top).toBeGreaterThan(l.bottom - 1);
      expect(b.top).toBeLessThan(l.bottom + 6);
      expect(Math.abs(b.left - l.left)).toBeLessThan(4);
      expect(Math.abs(b.right - l.right)).toBeLessThan(5);
    });
    // The same quote draws the same shape; another quote another one.
    expect(r.same).toBe(true);
    expect(r.differs).toBe(true);
    expect(r.stroke).toBe('rgb(194, 53, 111)');
    expect(r.ocean).toBe('rgb(29, 78, 216)');
    expect(r.kept).toBe('rgb(29, 78, 216)');
  });

  it('clears highlights, then everything, and destroy leaves nothing behind', async () => {
    const page = await marked('read-article.html');
    const r = await page.evaluate(() => {
      const quote = window.readQuote;
      const m = window.readMarks;
      const count = (sel: string) => document.querySelectorAll(sel).length;
      const state = () => ({
        notes: count('[data-openidiom-mark="note"]'),
        ink: count('[data-openidiom-mark="circle"],[data-openidiom-mark="underline"]'),
        registered: CSS.highlights.has('openidiom-hl'),
        ui: count('[data-openidiom-ui]'),
      });
      const a = quote('cedar and smoke');
      m.highlight(a, 'Smells nice');
      m.highlight(quote('a keeper who moves slowly'), 'Slow');
      m.ink(quote('shallow tray'), 'circle');
      m.ink(quote('first six weeks'), 'underline');
      const marked = state();
      m.clear('highlights');
      const highlightsGone = state();
      m.highlight(a);
      const again = state();
      m.clear('all');
      const allGone = state();
      m.highlight(a, 'Back');
      m.ink(a, 'circle');
      m.destroy();
      const destroyed = state();
      const after = m.highlight(a, 'No more');
      m.ink(a, 'underline');
      m.clear('all');
      m.setInk('#000');
      m.destroy();
      return { marked, highlightsGone, again, allGone, destroyed, after, final: state() };
    });
    expect(r.marked).toEqual({ notes: 2, ink: 2, registered: true, ui: 2 });
    expect(r.highlightsGone).toEqual({ notes: 0, ink: 2, registered: false, ui: 2 });
    expect(r.again).toEqual({ notes: 0, ink: 2, registered: true, ui: 2 });
    expect(r.allGone).toEqual({ notes: 0, ink: 0, registered: false, ui: 2 });
    expect(r.destroyed).toEqual({ notes: 0, ink: 0, registered: false, ui: 0 });
    expect(r.after).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(r.final).toEqual(r.destroyed);
  });

  it('falls back to boxes in the overlay when the Highlight API is missing', async () => {
    const page = await blank();
    await page.goto(`${base}/read-article.html`);
    await page.addScriptTag({ content: 'delete CSS.highlights;' });
    await page.addScriptTag({ content: KIT });
    await page.addScriptTag({ path: bundle });
    await page.addScriptTag({ content: SETUP });
    const r = await page.evaluate(() => {
      const range = window.readQuote(
        'We set it on the north corner of the roof, where the wind is gentlest, and read the',
      );
      const html = window.readKit.snapshot();
      const box = window.readMarks.highlight(range, 'Sheltered');
      const boxes = Array.from(document.querySelectorAll('[data-openidiom-mark="box"]')).map((b) => window.readKit.rect(b)!);
      const same = window.readKit.snapshot() === html;
      window.readMarks.destroy();
      return { gone: 'highlights' in CSS, box, boxes, lines: window.readKit.lines(range), same, left: document.querySelectorAll('[data-openidiom-ui]').length };
    });
    expect(r.gone).toBe(false);
    expect(r.same).toBe(true);
    expect(r.box.w).toBeGreaterThan(0);
    expect(r.boxes.length).toBe(r.lines.length);
    r.boxes.forEach((b, i) => {
      const l = r.lines[i]!;
      expect(Math.abs(b.left - (l.left - 1))).toBeLessThan(1.5);
      expect(Math.abs(b.top - (l.top - 1))).toBeLessThan(1.5);
      expect(Math.abs(b.right - (l.right + 1))).toBeLessThan(1.5);
    });
    expect(r.left).toBe(0);
  });

  it('does nothing for a range that left the page, and drops a mark whose text was removed', async () => {
    const page = await marked('read-article.html');
    const r = await page.evaluate(async () => {
      const quote = window.readQuote;
      const m = window.readMarks;
      const gone = quote('cedar and smoke');
      document.getElementById('first')!.remove();
      const box = m.highlight(gone, 'Gone');
      const ink = m.ink(gone, 'circle');
      const odd = [m.highlight(null as unknown as Range), m.ink({} as Range, 'circle'), m.highlight(document.createRange(), 'Empty')];
      const nothing = document.querySelectorAll('[data-openidiom-mark]').length;
      const kept = quote('a jar of honey');
      m.highlight(kept, 'Stays');
      const later = quote('a keeper who moves slowly');
      m.highlight(later, 'Goes');
      m.ink(later, 'underline');
      const before = document.querySelectorAll('[data-openidiom-mark]').length;
      later.startContainer.parentElement!.remove();
      window.dispatchEvent(new Event('resize'));
      await window.readKit.frames(3);
      const notes = Array.from(document.querySelectorAll('[data-openidiom-mark="note"]')).map((n) => n.textContent);
      return { box, ink, odd, nothing, before, notes, ink2: document.querySelectorAll('[data-openidiom-mark="underline"]').length };
    });
    const zero = { x: 0, y: 0, w: 0, h: 0 };
    expect(r.box).toEqual(zero);
    expect(r.ink).toEqual(zero);
    expect(r.odd).toEqual([zero, zero, zero]);
    expect(r.nothing).toBe(0);
    expect(r.before).toBe(3);
    expect(r.notes).toEqual(['\u2190 Stays']);
    expect(r.ink2).toBe(0);
  });

  it('marks in the style that was picked, and changes the marks already on the page', async () => {
    const page = await marked('read-article.html', { reducedMotion: 'reduce' });
    const r = await page.evaluate(() => {
      const m = window.readMarks;
      const range = window.readQuote('where the wind is gentlest');
      m.highlight(range, 'Sheltered');
      const seen = (): string[] => [...document.querySelectorAll('[data-openidiom-mark]')].map((e) => e.getAttribute('data-openidiom-mark')!).sort();
      const out: Record<string, [string[], number]> = {};
      const filled = (): number => CSS.highlights.get('openidiom-hl')?.size ?? 0;
      for (const style of ['underline', 'circle', 'bracket', 'spotlight', 'highlight'] as const) {
        m.setStyle(style);
        out[style] = [seen(), filled()];
      }
      m.setNotes(false);
      const quiet = seen();
      m.setNotes(true);
      const back = seen();
      m.setStyle('spotlight');
      m.clear('all');
      return { out, quiet, back, left: seen() };
    });
    expect(r.out).toEqual({
      underline: [['note', 'underline'], 0], circle: [['circle', 'note'], 0], bracket: [['bracket', 'note'], 0],
      spotlight: [['note', 'spotlight'], 0], highlight: [['note'], 1],
    });
    expect([r.quiet, r.back, r.left]).toEqual([[], ['note'], []]);
  });

  it('lays notes and ink out again when the window resizes', async () => {
    const page = await marked('read-article.html');
    const at = () =>
      page.evaluate(async () => {
        await window.readKit.frames(3);
        const range = window.readQuote('where the wind is gentlest');
        return {
          first: window.readKit.lines(range)[0]!,
          note: window.readKit.rect(document.querySelector('[data-openidiom-mark="note"]'))!,
          circle: window.readKit.rect(document.querySelector('[data-openidiom-mark="circle"]'))!,
          words: window.readKit.lines(window.readQuote('cedar and smoke'))[0]!,
          text: document.querySelector('[data-openidiom-mark="note"]')!.textContent,
        };
      });
    await page.evaluate(() => {
      const quote = window.readQuote;
      window.readMarks.highlight(quote('where the wind is gentlest'), 'Sheltered');
      window.readMarks.ink(quote('cedar and smoke'), 'circle');
    });
    const wide = await at();
    await page.setViewportSize({ width: 1100, height: 800 });
    const narrower = await at();
    // The column moved left; the note and the loop moved with it.
    const dx = narrower.first.left - wide.first.left;
    expect(dx).toBeLessThan(-50);
    expect(Math.abs(narrower.note.left - wide.note.left - dx)).toBeLessThan(1);
    expect(Math.abs(narrower.circle.left - narrower.words.left - (wide.circle.left - wide.words.left))).toBeLessThan(1);
    expect(narrower.text).toBe(wide.text);
    await page.setViewportSize({ width: 700, height: 800 });
    const small = await at();
    // No room in the margin any more: the note moves over or under the quote.
    expect(small.text).toMatch(/^[\u2193\u2191] /);
    expect(overlaps(small.note, small.first)).toBe(false);
  });

  it('keeps notes and ink readable on a dark page', async () => {
    const page = await marked('read-dark.html');
    const r = await page.evaluate(() => {
      const quote = window.readQuote;
      window.readMarks.highlight(quote('about twenty minutes in the dark'), 'Be patient');
      window.readMarks.ink(quote('red film'), 'circle');
      return {
        note: getComputedStyle(document.querySelector('[data-openidiom-mark="note"]')!).color,
        stroke: getComputedStyle(document.querySelector('[data-openidiom-mark="circle"] path')!).stroke,
        page: getComputedStyle(document.body).backgroundColor,
      };
    });
    const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = (c: number[]) => {
      const f = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
    };
    const contrast = (a: string, b: string) => {
      const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    expect(contrast(r.note, r.page)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(r.stroke, r.page)).toBeGreaterThanOrEqual(4.5);
  });
});

/* ------------------------------------------------------------------ */

describe.skipIf(!process.env.OPENIDIOM_SHOTS)('the look', () => {
  it('saves screenshots of a highlight with a note, a circle and an underline', async () => {
    fs.mkdirSync(SHOTS, { recursive: true });
    const scenes = [
      {
        file: 'light.png', page: 'read-article.html', width: 1280, height: 800, anchor: 'Neighbours', offset: 90,
        hl: 'we turned the entrance to face the courtyard', note: 'Away from the bakery door', circle: 'borrowed veils',
        under: 'window boxes keep going until the first frost',
      },
      {
        file: 'dark.png', page: 'read-dark.html', width: 1280, height: 800, anchor: 'Getting dark enough', offset: 120,
        hl: 'about twenty minutes in the dark', note: 'Give your eyes time', circle: 'red film',
        under: 'one bright screen resets the clock',
      },
      {
        file: 'light-narrow.png', page: 'read-article.html', width: 390, height: 844, anchor: 'Getting started', offset: 40,
        hl: 'where the wind is gentlest', note: 'Out of the wind', circle: 'cedar and smoke',
        under: 'a clear flight path and a keeper who moves slowly',
      },
    ];
    for (const s of scenes) {
      const page = await marked(s.page, { viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2 });
      await page.evaluate(async (s) => {
        const anchor = Array.from(document.querySelectorAll('h2')).find((h) => h.textContent === s.anchor)!;
        scrollTo(0, anchor.getBoundingClientRect().top + scrollY - s.offset);
        await window.readKit.frames(2);
        window.readMarks.highlight(window.readQuote(s.hl), s.note);
        window.readMarks.ink(window.readQuote(s.circle), 'circle');
        window.readMarks.ink(window.readQuote(s.under), 'underline');
        await window.readKit.still();
        await new Promise((res) => setTimeout(res, 700));
      }, s);
      await page.screenshot({ path: path.join(SHOTS, s.file) });
    }
  });
});
