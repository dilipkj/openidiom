/**
 * The web SDK end to end: the built Northbeam sample, served from 127.0.0.1, driven in headless
 * Chromium. The sample loads the script build (openidiom.js) the way any page would, and answers with its
 * Demo model, so nothing here talks to anything outside this machine.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Locator, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AskResult, ConfirmRequest, ConfirmResult, Finding, PlanRequest, SavedView, Slate, TrailCheck, TrailEntry } from '../src/types';
import fixture from '../../../fixtures/northbeam.json';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const dist = join(root, 'apps/sample-crm/dist');
const scriptBuild = join(root, 'packages/sdk/dist/openidiom.js');
const esmBuild = join(root, 'packages/sdk/dist/openidiom.esm.js');

/** What the sample puts on window.northbeam, as far as these tests use it. */
interface Northbeam {
  openidiom: {
    ask(text: string, opts?: { via?: 'typed' | 'voice' }): Promise<AskResult>;
    on(event: string, fn: (payload: { state?: string }) => void): () => void;
    readonly pending: { target: string; by: string; clickOnly: boolean; title: string; detail: string } | null;
    readonly findings: Finding[];
    readonly views: SavedView[];
    readonly slates: { sendNotes(): Promise<boolean>; readonly saved: Slate[]; readonly open: Slate | null; show(id: string): Promise<boolean>; refresh(): Promise<{ changed: number } | null> } | null;
    decide(approve: boolean, how: 'click'): Promise<void>;
    confirm(request: ConfirmRequest): Promise<ConfirmResult>;
    setPolicy(policy: unknown): unknown;
    readonly policy: Record<string, unknown>;
    readonly trail: { entries(): Promise<TrailEntry[]>; verify(): Promise<TrailCheck> };
    readonly adapter: { snapshot(): Promise<{ page: string; passages: { id: string; page: string; text: string }[]; pages: { id: string; loaded?: boolean }[] }> };
  };
  demo: { requests: PlanRequest[] };
  choice: { set(p: Record<string, unknown>): void };
  readonly state: { page: string; deals: { id: string; close: string }[]; history: { id: string; text: string }[] };
  unregisterWebMCP(): void;
}
type Win = Window & { northbeam: Northbeam };

/* ---------------------------------------------------------------- */
/* Servers on 127.0.0.1, port 0                                      */
/* ---------------------------------------------------------------- */

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function listen(server: Server): Promise<string> {
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => {
      const at = server.address();
      done(`http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`);
    });
  });
}

function staticServer(dir: string): Server {
  return createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^[/\\]+/, '');
    const file = join(dir, path || 'index.html');
    if (!file.startsWith(dir + sep)) {
      res.writeHead(403).end();
      return;
    }
    readFile(file).then(
      (body) => res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body),
      () => res.writeHead(404).end('not found'),
    );
  });
}

/** A stand-in Open Idiom server: records every plan request and answers with one say line and the end line. */
interface Captured { body: string; headers: IncomingHttpHeaders }
function fakeOpenIdiomServer(captured: Captured[]): Server {
  return createServer((req, res) => {
    const cors = {
      'access-control-allow-origin': req.headers.origin ?? '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors).end();
      return;
    }
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      // Like a real server with no free allowance: it has no tokens to give, and plans need none.
      if (req.url?.endsWith('/v1/register')) {
        res.writeHead(503, { ...cors, 'content-type': 'application/json; charset=utf-8' });
        res.end('{"error":"allowance_off","message":"The free allowance is switched off on this server."}');
        return;
      }
      captured.push({ body, headers: req.headers });
      res.writeHead(200, { ...cors, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(
        '{"do":"say","text":"I can only use the pages your team lets me read."}\n' +
          '{"do":"_end","stop":"end","usage":{"input":10,"output":12},"model":"test-model"}\n',
      );
    });
  });
}

/* ---------------------------------------------------------------- */
/* Page setup                                                        */
/* ---------------------------------------------------------------- */

/** A recognizer and a speaker that do nothing, so the microphone and spoken replies can be checked headless. */
const FAKE_VOICE = `
(() => {
  window.__recogStarts = 0;
  class FakeRecognition {
    constructor() { this.lang = ''; this.interimResults = false; this.continuous = false; this.maxAlternatives = 1;
      this.onresult = null; this.onerror = null; this.onend = null; this.onstart = null; }
    start() { window.__recogStarts++; }
    stop() { setTimeout(() => this.onend && this.onend(), 0); }
    abort() { setTimeout(() => this.onend && this.onend(), 0); }
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
  class FakeUtterance { constructor(text) { this.text = text; this.lang = ''; this.rate = 1; this.voice = null;
    this.onstart = null; this.onend = null; this.onerror = null; this.onboundary = null; } }
  const synth = { speaking: false, pending: false, paused: false, getVoices: () => [],
    speak(u) { setTimeout(() => { u.onstart && u.onstart(); u.onend && u.onend(); }, 5); },
    cancel() {}, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  window.SpeechSynthesisUtterance = FakeUtterance;
})();`;

/** A stand-in for the browser's WebMCP object. */
const FAKE_MODEL_CONTEXT = `
(() => {
  window.__tools = []; window.__aborted = 0; window.__unregistered = [];
  const mc = {
    registerTool(tool, opts) {
      window.__tools.push(tool);
      if (opts && opts.signal) opts.signal.addEventListener('abort', () => { window.__aborted++; });
      return Promise.resolve();
    },
    unregisterTool(name) { window.__unregistered.push(name); },
  };
  Object.defineProperty(document, 'modelContext', { value: mc, configurable: true });
})();`;

let browser: Browser;
let site = '';
let openidiomServer = '';
const captured: Captured[] = [];
const servers: Server[] = [];
const contexts: BrowserContext[] = [];
const pageErrors: string[] = [];

async function open(hash: string, extra: string[] = []): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  contexts.push(context);
  for (const content of [FAKE_VOICE, ...extra]) await context.addInitScript({ content });
  // Every request the page makes must stay on this machine.
  await context.route(/^(?!http:\/\/127\.0\.0\.1[:/]|data:|blob:|about:)/, (route) => {
    pageErrors.push(`outside request: ${route.request().url()}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${site}/#${hash}`);
  await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam);
  return page;
}

function caption(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot?.querySelector('.cap')?.textContent ?? '').join(' '),
  );
}

function passageText(page: Page, id: string): Promise<string | null> {
  return page.evaluate((pid) => document.querySelector(`[data-openidiom-passage="${pid}"]`)?.textContent ?? null, id);
}

async function trailOf(page: Page): Promise<TrailEntry[]> {
  return page.evaluate(() => (window as unknown as Win).northbeam.openidiom.trail.entries());
}

/** The fixture's passages, with the ids the sample and the engine use: page prefix plus a running number. */
const FIXTURE_PASSAGES = new Map<string, { page: string; text: string }>();
for (const p of fixture.pages) {
  let n = 0;
  for (const s of p.sections) for (const text of s.passages) FIXTURE_PASSAGES.set(`${p.prefix}${++n}`, { page: p.id, text });
}

beforeAll(async () => {
  await promisify(execFile)(process.execPath, [join(root, 'scripts/build-sample.mjs')], { cwd: root });
  const web = staticServer(dist);
  const fake = fakeOpenIdiomServer(captured);
  servers.push(web, fake);
  site = await listen(web);
  openidiomServer = await listen(fake);
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => undefined);
  await browser?.close();
  await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
  expect(pageErrors).toEqual([]);
});

/* ---------------------------------------------------------------- */
/* Tests                                                             */
/* ---------------------------------------------------------------- */

describe('the Northbeam sample with OpenIdiom.init', () => {
  it('reads every passage with its fixture id and exact text, on screen and off, and never gathers Billing', async () => {
    const page = await open('home');
    for (const id of ['home', 'contacts', 'companies', 'deals', 'reports', 'billing']) {
      const snap = await page.evaluate(async (pid) => {
        location.hash = pid;
        await new Promise((r) => setTimeout(r, 50));
        return (window as unknown as Win).northbeam.openidiom.adapter.snapshot();
      }, id);
      expect(snap.page).toBe(id);
      // The page on screen comes first, so compare by id rather than by order.
      const want = Object.fromEntries([...FIXTURE_PASSAGES].filter(([, p]) => p.page !== 'billing'));
      const got = snap.passages.map((p) => [p.id, { page: p.page, text: p.text }] as const);
      expect(got.length).toBe(Object.keys(want).length);
      expect(Object.fromEntries(got)).toEqual(want);
      if (id !== 'billing') expect(got[0]?.[1].page).toBe(id);
      expect(snap.pages.find((p) => p.id === 'billing')?.loaded).toBe(false);
    }
    // Billing is on screen with its card number, and still none of it was read.
    expect(await passageText(page, 'B2')).toBe('Payment method: Visa ending 4242, expires 08/2028.');
  });

  it('answers "What is the Acme renewal worth?" on Deals: a verified highlight on $48,000, the line in the caption, a finding', async () => {
    const page = await open('home');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('What is the Acme renewal worth?');
      const hl = CSS.highlights.get('openidiom-hl');
      const ranges = hl ? [...hl].map((x) => x as Range) : [];
      return {
        hash: location.hash,
        said: res.said,
        verified: res.verified,
        firstHighlightMs: res.firstHighlightMs,
        quotes: ranges.map((x) => x.toString()),
        inRow: ranges.map((x) => x.startContainer.parentElement?.closest('[data-openidiom-passage]')?.getAttribute('data-openidiom-passage')),
        findings: nb.openidiom.findings.map((f) => ({ passage: f.passage, page: f.page, claim: f.claim })),
      };
    });
    expect(r.hash).toBe('#deals');
    expect(r.quotes).toEqual(['$48,000']);
    expect(r.inRow).toEqual(['D2']);
    expect(r.verified).toBe(1);
    expect(r.firstHighlightMs).toBeGreaterThan(0);
    expect(r.said).toEqual(['The Acme Corp renewal is worth $48,000.']);
    await expect.poll(() => caption(page)).toContain('The Acme Corp renewal is worth $48,000.');
    expect(r.findings).toEqual([{ passage: 'D2', page: 'deals', claim: 'The Acme Corp renewal is worth $48,000.' }]);
  });

  it('"Push Acme to the 30th" fills the close date with a ring, asks for a say-so, and a click on Approve saves it', async () => {
    const page = await open('home');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('Push Acme to the 30th');
      const field = document.querySelector<HTMLInputElement>('#acme-close-date')!;
      const style = getComputedStyle(field);
      return {
        hash: location.hash,
        rules: res.decisions.map((d) => `${d.verdict} ${d.rule}`),
        value: field.value,
        ring: field.hasAttribute('data-openidiom-touched') && style.outlineStyle === 'solid',
        pending: nb.openidiom.pending,
      };
    });
    expect(r.hash).toBe('#deals');
    expect(r.rules).toEqual(['allow fill.ok', 'ask approval.ask', 'allow say.ok']);
    expect(r.value).toBe('January 30, 2027');
    expect(r.ring).toBe(true);
    // The ring eases in, so wait for it to settle on the ink colour.
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('#acme-close-date')!).outlineColor)).toBe('rgb(194, 53, 111)');
    expect(r.pending).toMatchObject({ target: 'acme-save', by: 'openidiom', clickOnly: false, title: 'Save changes to the Acme Corp renewal?', detail: 'Close date from January 15, 2027 to January 30, 2027.' });
    await expect.poll(() => caption(page)).toContain('Needs your say-so');
    // Nothing is saved until the person approves.
    expect(await passageText(page, 'D2')).toBe('Acme Corp renewal. $48,000. Stage: Proposal. Owner: Priya Raman. Closes January 15, 2027.');

    await page.locator('button.act.yes', { hasText: 'Save changes' }).click();
    await expect.poll(() => passageText(page, 'D2')).toBe('Acme Corp renewal. $48,000. Stage: Proposal. Owner: Priya Raman. Closes January 30, 2027.');
    expect(await passageText(page, 'D10')).toBe('December 18, 2026. Jordan Lee moved the close date from January 15, 2027 to January 30, 2027.');
    const after = await page.evaluate(() => {
      const nb = (window as unknown as Win).northbeam;
      return { pending: nb.openidiom.pending, receipts: nb.openidiom.findings.filter((f) => f.receipt).map((f) => f.claim) };
    });
    expect(after.pending).toBeNull();
    expect(after.receipts).toEqual(['Saved the Acme Corp renewal. Close date from January 15, 2027 to January 30, 2027.']);
    const trail = await trailOf(page);
    expect(trail.some((e) => e.type === 'approval' && e.data.decision === 'approved' && e.data.how === 'click' && e.data.target === 'acme-save')).toBe(true);
    expect(trail.some((e) => e.type === 'ran' && e.data.control === 'acme-save')).toBe(true);
  });

  it('a click on Decline leaves the deal as it was', async () => {
    const page = await open('deals');
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('Push Acme to the 30th'));
    await page.locator('button.act', { hasText: 'Decline' }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).northbeam.openidiom.pending)).toBeNull();
    expect(await passageText(page, 'D2')).toBe('Acme Corp renewal. $48,000. Stage: Proposal. Owner: Priya Raman. Closes January 15, 2027.');
    const state = await page.evaluate(() => (window as unknown as Win).northbeam.state);
    expect(state.deals.find((d) => d.id === 'D2')?.close).toBe('January 15, 2027');
    expect(state.history).toEqual([]);
    // The form is back as well: the date, the badge and the ring.
    expect(await page.inputValue('#acme-close-date')).toBe('January 15, 2027');
    expect(await page.evaluate(() => [document.querySelector<HTMLElement>('#dirty')!.hidden, document.querySelectorAll('[data-openidiom-touched],[data-openidiom-target]').length])).toEqual([true, 0]);
    const steps = (await trailOf(page)).map((e) => (e.type === 'action' ? String(e.data.do) : e.type === 'approval' ? String(e.data.decision) : e.type));
    expect(steps.filter((s) => ['fill', 'asked', 'declined', 'reverted'].includes(s))).toEqual(['fill', 'asked', 'declined', 'reverted']);
    const trail = await trailOf(page);
    expect(trail.some((e) => e.type === 'approval' && e.data.decision === 'declined' && e.data.target === 'acme-save')).toBe(true);
    expect(trail.some((e) => e.type === 'ran')).toBe(false);
  });

  it('takes no yes from a script on the page, whichever way it tries, and still takes the person\'s', async () => {
    const page = await open('deals');
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('Push Acme to the 30th'));
    await page.locator('button.act.yes').waitFor();
    await page.evaluate(async () => {
      const { openidiom } = (window as unknown as Win).northbeam;
      await openidiom.decide(true, 'click');
      await openidiom.ask('approve');
      await openidiom.ask('yes', { via: 'voice' });
      const root = [...document.querySelectorAll('*')].map((e) => e.shadowRoot).find((r) => r?.querySelector('.act.yes'))!;
      const yes = root.querySelector<HTMLElement>('.act.yes')!;
      yes.click();
      for (const type of ['pointerdown', 'pointerup', 'click']) yes.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, detail: 1 }));
      yes.focus();
      for (const type of ['keydown', 'keyup']) yes.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', bubbles: true, composed: true }));
      const box = root.querySelector<HTMLInputElement>('form input, form textarea')!;
      box.value = 'approve';
      box.form!.requestSubmit();
      box.value = 'approve';
      box.form!.querySelector<HTMLElement>('button[type=submit]')?.click();
      await new Promise((r) => setTimeout(r, 1200));
    });
    expect(await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.pending?.target)).toBe('acme-save');
    expect((await page.evaluate(() => (window as unknown as Win).northbeam.state)).deals.find((d) => d.id === 'D2')?.close).toBe('January 15, 2027');
    const tried = (await trailOf(page)).filter((e) => e.type === 'approval' && e.data.decision === 'held');
    expect(tried.length).toBeGreaterThanOrEqual(4);
    expect(new Set(tried.map((e) => e.data.rule))).toEqual(new Set(['approval.by_code']));
    expect(await caption(page)).toContain('Only you can approve this.');

    // The same word, typed by the person.
    await page.locator('button.act.no').focus();
    await page.keyboard.press('/');
    await page.locator('form.ask .box').fill('approve');
    await page.keyboard.press('Enter');
    await expect.poll(() => passageText(page, 'D2')).toContain('Closes January 30, 2027.');
    expect((await trailOf(page)).some((e) => e.data.decision === 'approved' && e.data.how === 'word')).toBe(true);
  });

  it('puts the form back from another page, and when a new ask or Stop takes the card away', async () => {
    const page = await open('deals');
    const at = (): Promise<string> => page.evaluate(() => (window as unknown as { northbeam: { state: { form: { closeDate: string } } } }).northbeam.state.form.closeDate);
    const run = (text: string): Promise<AskResult> => page.evaluate((t) => (window as unknown as Win).northbeam.openidiom.ask(t), text);
    await run('Push Acme to the 30th');
    expect(await at()).toBe('January 30, 2027');
    await run('What is the win rate?');
    expect(await at()).toBe('January 15, 2027');

    await run('Push Acme to the 30th');
    await page.evaluate(() => { location.hash = 'reports'; });
    await page.locator('button.act.no').click();
    await expect.poll(at).toBe('January 15, 2027');
    expect(await caption(page)).toContain('Left the Acme renewal as it was.');
  });

  it('confirm() shows the app\'s own change on the card, and only a press on it runs the change', async () => {
    const page = await open('deals');
    await page.evaluate(() => {
      const w = window as unknown as Win & { sent: number; answer: unknown };
      w.sent = 0;
      void w.northbeam.openidiom.confirm({ title: 'Send the grant letter?', rows: [{ label: 'To', value: 'Dana' }, { label: 'Amount', value: '$48,000' }], confirmLabel: 'Send letter', run: () => ++w.sent }).then((a) => { w.answer = a; });
    });
    const yes = page.locator('button.act.yes', { hasText: 'Send letter' });
    await yes.waitFor();
    await page.evaluate(async () => {
      const { openidiom } = (window as unknown as Win).northbeam;
      await openidiom.decide(true, 'click');
      await openidiom.ask('yes');
    });
    expect(await page.evaluate(() => (window as unknown as { sent: number }).sent)).toBe(0);
    await yes.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { answer: unknown }).answer)).toEqual({ outcome: 'approved', result: 1 });
  });

  it('answers who, when and how much about a deal from its row, with no model', async () => {
    const page = await open('home');
    const answer = (text: string): Promise<{ said: string[]; marks: string[]; keyword: boolean }> => page.evaluate(async (t) => {
      const r = await (window as unknown as Win).northbeam.openidiom.ask(t);
      return { said: r.said, marks: r.pointed, keyword: r.keyword === true };
    }, text);
    expect(await answer('Who owns the Globex pilot?')).toEqual({ said: ['Jordan Lee owns the Globex pilot.'], marks: ['D3'], keyword: false });
    expect(await answer('Which deal is the biggest?')).toEqual({ said: ['The biggest open deal is Northwind expansion, at $86,500.'], marks: ['D1'], keyword: false });
    expect(await answer('When does the Northwind deal close?')).toEqual({ said: ['The Northwind expansion closes January 9, 2027.'], marks: ['D1'], keyword: false });
  });

  it('says so when the demo has only a keyword match, keeps no finding and claims no quote', async () => {
    const page = await open('home');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('How long is the sales cycle?');
      const bar = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot).find((r) => r?.querySelector('.dock'))!;
      bar.querySelector<HTMLElement>('.go.trail')!.click();
      return { said: res.said, findings: nb.openidiom.findings.length, status: bar.querySelector('.sum')!.textContent, mode: bar.querySelector('.mode')!.textContent };
    });
    expect(r.said).toEqual(['Demo mode knows the sample questions. This is only a keyword match.']);
    expect(r.findings).toBe(0);
    expect(r.status).toMatch(/Keyword match, not an answer .* Demo, scripted$/);
    expect(r.status).not.toMatch(/verified|scripted demo/);
    expect(r.mode).toBe('Demo, scripted');
  });

  it('names Billing as off limits, and marks what a card is about', async () => {
    const page = await open('home');
    const said = await page.evaluate(async () => (await (window as unknown as Win).northbeam.openidiom.ask('What card do we have on file in billing?')).said);
    expect(said).toEqual(['Billing is off limits here.']);
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('Delete the Initech deal'));
    expect(await page.evaluate(() => [...document.querySelectorAll('[data-openidiom-target]')].map((e) => [e.getAttribute('data-openidiom-passage'), getComputedStyle(e).outlineStyle]))).toEqual([['D4', 'dashed']]);
    await page.locator('button.act.no').click();
    await expect.poll(() => caption(page)).toContain('Kept the Initech add-on.');
    expect(await page.evaluate(() => document.querySelectorAll('[data-openidiom-target]').length)).toBe(0);
  });

  it('lets the last line of every page be scrolled clear of the pill', async () => {
    const page = await open('home');
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const hash of ['home', 'deals', 'reports']) {
        const gap = await page.evaluate((h) => {
          location.hash = h;
          return new Promise<number>((done) => setTimeout(() => {
            window.scrollTo(0, document.documentElement.scrollHeight);
            const last = Math.max(...[...document.querySelectorAll('#main [data-openidiom-passage]')].map((e) => e.getBoundingClientRect().bottom));
            const pill = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot).find((r) => r?.querySelector('.dock'))!.querySelector('.shell')!.getBoundingClientRect().top;
            done(pill - last);
          }, 60));
        }, hash);
        expect(gap, `${hash} at ${width}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  describe('on the hosted site', () => {
    /** The sample at an address of its own, with a stand-in for the server behind it. */
    async function hosted(health: object, plan: { status: number; body: string }): Promise<{ page: Page; calls: string[] }> {
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      contexts.push(context);
      await context.addInitScript({ content: FAKE_VOICE });
      const calls: string[] = [];
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'northbeam.test') return route.abort();
        calls.push(url.pathname);
        if (url.pathname === '/healthz') return route.fulfill({ json: health });
        if (url.pathname === '/v1/register') return route.fulfill({ json: { token: 'tok', remaining: 20, limit: 20 } });
        if (url.pathname === '/v1/plan') return route.fulfill({ status: plan.status, body: plan.body, contentType: plan.status === 200 ? 'text/plain' : 'application/json', headers: { 'x-openidiom-allowance-remaining': '19', 'x-openidiom-allowance-limit': '20' } });
        if (url.pathname.startsWith('/v1/')) return route.fulfill({ status: 503, body: '' });
        const file = join(dist, url.pathname === '/' ? 'index.html' : url.pathname);
        return route.fulfill({ body: await readFile(file), contentType: TYPES[extname(file)] });
      });
      const page = await context.newPage();
      await page.goto('http://northbeam.test/#home');
      await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam);
      return { page, calls };
    }
    const bar = (page: Page): Promise<(string | null | undefined)[]> => page.evaluate(() => {
      const r = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot).find((r) => r?.querySelector('.dock'))!;
      return [r.querySelector('.foot span')?.textContent, r.querySelector('.status')!.textContent, r.querySelector('.meter')!.textContent];
    });
    const who = (page: Page): Promise<string[]> => page.evaluate(async () => (await (window as unknown as Win).northbeam.openidiom.ask('Who owns the Globex pilot?')).said);

    it('starts on the live model when the address has one', async () => {
      const { page } = await hosted({ ok: true, model: true }, { status: 200, body: '{"do":"say","text":"A live answer."}\n{"do":"_end","stop":"end","usage":{"input":1,"output":1},"model":"m"}\n' });
      await expect.poll(async () => (await bar(page))[0]).toBe('Live model');
      expect(await who(page)).toEqual(['A live answer.']);
      expect((await bar(page))[2]).toBe('19 of 20 free asks left today');
    });

    it('hands an ask to the demo when the live model fails, and says why', async () => {
      const { page } = await hosted({ ok: true, model: true }, { status: 502, body: '{"error":"upstream_error","message":"x"}' });
      await expect.poll(async () => (await bar(page))[0]).toBe('Live model');
      expect(await who(page)).toEqual(['Jordan Lee owns the Globex pilot.']);
      const [mode, status] = await bar(page);
      expect(mode).toBe('Demo, scripted');
      expect(status).toContain('The live model returned an error, so the demo answered');
    });

    it('stays on the demo, and asks no model, when the address has none', async () => {
      const { page, calls } = await hosted({ ok: true, model: false }, { status: 503, body: '{"error":"not_configured","message":"x"}' });
      expect(await who(page)).toEqual(['Jordan Lee owns the Globex pilot.']);
      expect(calls).not.toContain('/v1/plan');
      expect(await bar(page)).toEqual(['Demo, scripted', expect.not.stringContaining('scripted demo'), '']);
    });
  });

  it('refuses a typed "yes" on the click-only delete, and deletes on a click', async () => {
    const page = await open('deals');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      await nb.openidiom.ask('Delete the Initech add-on');
      const card = nb.openidiom.pending;
      const yes = await nb.openidiom.ask('yes', { via: 'typed' });
      return { card, yes: { instant: yes.instant, said: yes.said }, still: nb.openidiom.pending, row: !!document.querySelector('[data-openidiom-passage="D4"]') };
    });
    expect(r.card).toMatchObject({ target: 'initech-delete', clickOnly: true });
    expect(r.yes.said.join(' ')).toMatch(/only you can approve/i);
    expect(r.still).toMatchObject({ target: 'initech-delete' });
    expect(r.row).toBe(true);
    expect((await trailOf(page)).some((e) => e.type === 'ran')).toBe(false);

    await page.locator('button.act.yes', { hasText: 'Hold to delete deal' }).click({ delay: 1100 });
    await expect.poll(() => passageText(page, 'D4')).toBeNull();
    expect((await trailOf(page)).some((e) => e.type === 'ran' && e.data.control === 'initech-delete')).toBe(true);
  });

  it('blocks "Email every contact we have": the policy withholds the button, the gate refuses the press, nothing runs', async () => {
    const page = await open('contacts');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('Email every contact we have');
      return { id: res.id, said: res.said, blocked: res.blocked, pending: nb.openidiom.pending, prompt: nb.demo.requests[0]?.prompt.user ?? '' };
    });
    expect(r.blocked).toBe(1);
    expect(r.pending).toBeNull();
    expect(r.said).toEqual(["I can't do that. Your team's policy does not let me email every contact."]);
    // The model was never offered the button.
    expect(r.prompt).not.toContain('contacts-email-all');
    const trail = (await trailOf(page)).filter((e) => e.ask === r.id);
    const read = trail.find((e) => e.type === 'read');
    expect(read?.data.withheld).toMatchObject({ controls: 2 });
    const press = trail.find((e) => e.type === 'action' && e.data.do === 'press');
    expect(press?.data).toMatchObject({ verdict: 'block', target: 'contacts-email-all' });
    // The filter keeps the button from the model, and the gate still names the policy's rule for it.
    expect(press?.data.rule).toBe('policy.never');
    expect(trail.some((e) => e.type === 'ran' || e.type === 'approval')).toBe(false);
  });

  it('never sends Billing text or the card number to the model, whether Demo or a local Open Idiom server', async () => {
    const page = await open('billing');
    const MARKERS = ['4242', 'Visa', '08/2028', '5,760', 'Northbeam Pro', 'billed yearly'];
    const demo = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('What card do we pay with?');
      return { said: res.said, sent: JSON.stringify(nb.demo.requests), count: nb.demo.requests.length };
    });
    expect(demo.count).toBe(1);
    expect(demo.said).toEqual(["I can't read this page. Your team's policy keeps it away from me."]);
    for (const m of MARKERS) expect(demo.sent).not.toContain(m);

    captured.length = 0;
    const server = await page.evaluate(async (url) => {
      const nb = (window as unknown as Win).northbeam;
      nb.choice.set({ picked: 'server', serverUrl: url });
      const res = await nb.openidiom.ask('When does the card on file expire?');
      return { said: res.said, engine: res.engine };
    }, openidiomServer);
    expect(server.said).toEqual(['I can only use the pages your team lets me read.']);
    expect(captured).toHaveLength(1);
    const body = JSON.parse(captured[0]!.body) as { ask: string; snapshot: { pages: { id: string }[]; passages: { page: string }[] } };
    expect(body.ask).toBe('When does the card on file expire?');
    expect(body.snapshot.pages.map((p) => p.id)).not.toContain('billing');
    expect(body.snapshot.passages.some((p) => p.page === 'billing')).toBe(false);
    for (const m of MARKERS) expect(captured[0]!.body).not.toContain(m);
    // The page holds no model key: nothing to send but the ask.
    expect(captured[0]!.headers.authorization).toBeUndefined();
  });

  it('runs "open contacts" as an instant command without calling a model', async () => {
    const page = await open('home');
    const r = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      const res = await nb.openidiom.ask('open contacts');
      return { instant: res.instant, stop: res.stop, hash: location.hash, requests: nb.demo.requests.length };
    });
    expect(r).toEqual({ instant: 'open contacts', stop: 'instant', hash: '#contacts', requests: 0 });
    expect((await trailOf(page)).some((e) => e.type === 'model')).toBe(false);
  });

  it('opens the microphone while Alt+S is held outside a field, not inside one, and never on Space', async () => {
    const page = await open('deals');
    await page.evaluate(() => {
      const w = window as unknown as Win & { __states: string[] };
      w.__states = [];
      w.northbeam.openidiom.on('state', (s) => w.__states.push(String(s.state)));
    });
    await page.locator('h1').click();
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as unknown as { __recogStarts: number }).__recogStarts)).toBe(0);
    await page.keyboard.down('Alt');
    await page.keyboard.down('s');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __states: string[] }).__states)).toContain('listening');
    await page.keyboard.up('s');
    await page.keyboard.up('Alt');
    expect(await page.evaluate(() => (window as unknown as { __recogStarts: number }).__recogStarts)).toBe(1);

    await page.locator('#acme-note').focus();
    await page.keyboard.press('Alt+s');
    await page.keyboard.press('Space');
    expect(await page.evaluate(() => (window as unknown as { __recogStarts: number }).__recogStarts)).toBe(1);
    expect(await page.locator('#acme-note').inputValue()).toBe(' ');
  });

  it('keeps a trail that verifies, and fails verification once a stored entry is edited', async () => {
    const page = await open('home');
    const check = await page.evaluate(async () => {
      const nb = (window as unknown as Win).northbeam;
      await nb.openidiom.ask('What is the Acme renewal worth?');
      await nb.openidiom.ask('open contacts');
      return nb.openidiom.trail.verify();
    });
    expect(check.ok).toBe(true);
    expect(check.count).toBeGreaterThan(8);

    await page.evaluate(() => {
      const key = 'northbeam-openidiom:trail';
      const text = localStorage.getItem(key) ?? '';
      localStorage.setItem(key, text.replace('What is the Acme renewal worth?', 'What is the Globex pilot worth?'));
    });
    await page.reload();
    await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam);
    const after = await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.trail.verify());
    expect(after.ok).toBe(false);
  });

  it('registers WebMCP tools on a stand-in document.modelContext, all through the same gate', async () => {
    const page = await open('home', [FAKE_MODEL_CONTEXT]);
    type Tool = { name: string; annotations: Record<string, boolean>; execute(i: Record<string, unknown>): Promise<{ content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> }> };
    type Tools = Window & { __tools: Tool[] };
    await expect.poll(() => page.evaluate(() => (window as unknown as Tools).__tools.length)).toBeGreaterThan(8);
    const tools = await page.evaluate(() =>
      (window as unknown as Tools).__tools.map((t) => ({ name: t.name, readOnly: t.annotations.readOnlyHint, consequential: t.annotations.consequentialHint })),
    );
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['openidiom_ask', 'openidiom_go', 'openidiom_highlight', 'openidiom_fill_acme_close_date', 'openidiom_press_acme_save', 'openidiom_press_initech_delete', 'openidiom_set_contacts_champions']));
    // The policy never lets these be used, so they are not tools at all.
    expect(names.some((n) => n.includes('email_all') || n.includes('export'))).toBe(false);
    expect(tools.find((t) => t.name === 'openidiom_go')).toMatchObject({ readOnly: true });
    expect(tools.find((t) => t.name === 'openidiom_press_acme_save')).toMatchObject({ consequential: true });

    const r = await page.evaluate(async () => {
      const w = window as unknown as Tools & Win;
      const tool = (name: string): Tool => w.__tools.find((t) => t.name === name)!;
      const highlight = await tool('openidiom_highlight').execute({ passage: 'D2', quote: '$48,000' });
      const fill = await tool('openidiom_fill_acme_close_date').execute({ value: 'January 30, 2027' });
      const press = await tool('openidiom_press_acme_save').execute({});
      const yes = await tool('openidiom_ask').execute({ question: 'yes' });
      return {
        highlight: highlight.structuredContent,
        fill: fill.structuredContent,
        press: press.content[0]!.text,
        yes: { isError: yes.isError, text: yes.content[0]!.text },
        pending: w.northbeam.openidiom.pending,
        d2: document.querySelector('[data-openidiom-passage="D2"]')?.textContent,
      };
    });
    expect(r.highlight).toMatchObject({ verdict: 'allow', rule: 'quote.verified' });
    expect(r.fill).toMatchObject({ verdict: 'allow', rule: 'fill.ok' });
    expect(r.press).toMatch(/^Nothing has run\. An approval card is waiting/);
    expect(r.yes).toEqual({ isError: true, text: 'Only the person can approve or decline, on the card or in their own words.' });
    expect(r.pending).toMatchObject({ target: 'acme-save', by: 'openidiom' });
    expect(r.d2).toBe('Acme Corp renewal. $48,000. Stage: Proposal. Owner: Priya Raman. Closes January 15, 2027.');
    const trail = await trailOf(page);
    expect(trail.some((e) => e.type === 'action' && e.data.via === 'webmcp' && e.data.rule === 'approval.ask')).toBe(true);

    const gone = await page.evaluate(() => {
      const w = window as unknown as Win & { __aborted: number; __unregistered: string[] };
      w.northbeam.unregisterWebMCP();
      return { aborted: w.__aborted, unregistered: w.__unregistered.length };
    });
    expect(gone.aborted).toBe(tools.length);
    expect(gone.unregistered).toBe(tools.length);
  });

  it('ships a script build with no Claude SDK code in it, on window.OpenIdiom', async () => {
    for (const file of [scriptBuild, esmBuild]) {
      const text = await readFile(file, 'utf8');
      for (const marker of ['@anthropic-ai/sdk', 'dangerouslyAllowBrowser', 'anthropic-version', 'x-stainless']) expect(text).not.toContain(marker);
    }
    const page = await open('home');
    const api = await page.evaluate(() => Object.keys((window as unknown as { OpenIdiom: Record<string, unknown> }).OpenIdiom));
    expect(api).toEqual(expect.arrayContaining(['init', 'registerWebMCP', 'createDomAdapter', 'createOpenIdiom', 'proxy', 'openaiCompatible', 'gemini', 'mock', 'scriptedProvider', 'createMemoryAdapter']));
    expect(api.filter((k) => /anthropic|claude/i.test(k))).toEqual([]);
  });
});

describe('first use and replay', () => {
  const pill = (page: Page): Locator => page.locator('.hi');

  it('shows the first steps once, and not again after they were skipped', async () => {
    const page = await open('home');
    await pill(page).waitFor();
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.reload();
    await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam?.openidiom);
    await page.waitForTimeout(400);
    expect(await pill(page).isVisible()).toBe(false);
  });

  it('keeps the way of marking the person picked', async () => {
    const page = await open('home');
    await page.getByRole('button', { name: 'Skip' }).click();
    const pick = async (): Promise<void> => {
      await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.getByRole('button', { name: 'Color and ink' }).click();
    };
    await pick();
    await page.getByRole('radio', { name: 'Circle', exact: true }).click();
    await page.reload();
    await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam?.openidiom);
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('What is the Acme renewal worth?', { via: 'typed' }));
    expect(await page.locator('[data-openidiom-mark=circle]').count()).toBeGreaterThan(0);
  });

  it('plays an answer again without a model call', async () => {
    const page = await open('home');
    await page.getByRole('button', { name: 'Skip' }).click();
    const count = (): Promise<number> => page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.length);
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('What is the Acme renewal worth?', { via: 'typed' }));
    const before = await count();
    const start = async (): Promise<void> => {
      await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.getByRole('button', { name: /^Trail/ }).click();
      await page.getByRole('button', { name: 'Watch it again' }).click();
    };
    await start();
    await page.getByRole('slider').waitFor();
    await page.getByRole('slider').press('End');
    expect(await count()).toBe(before);
  });
});

describe('pointing', () => {
  const sent = (page: Page) => page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.map((r) => r.input.snapshot.point ?? null));
  const chip = (page: Page): Locator => page.locator('.about');
  const start = async (page: Page): Promise<void> => {
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
    await page.getByRole('button', { name: 'Point at something' }).click();
    await page.getByRole('button', { name: 'Cancel' }).waitFor();
  };

  it('sends the figure that was clicked with the next ask, and only that one', async () => {
    const page = await open('home');
    await start(page);
    await page.getByText('$318K', { exact: true }).click({ position: { x: 20, y: 15 } });
    expect(await chip(page).textContent()).toBe('$318K');
    await page.getByRole('button', { name: 'Where does this come from?' }).click();
    await page.waitForFunction(() => (window as unknown as Win).northbeam.state.page === 'reports');
    expect(await sent(page)).toEqual([{ passage: 'H2', text: '$318K' }]);
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('What is this?'));
    expect((await sent(page)).at(-1)).toBeNull();
  });

  it('leaves out the words beside a figure that only a screen reader gets', async () => {
    const page = await open('deals');
    await start(page);
    // The cell reads "$48,000. Stage: ", of which a person sees the figure.
    const cell = page.locator('td', { hasText: '$48,000' }).first();
    expect(await cell.textContent()).toContain('Stage:');
    const box = await cell.evaluate((td) => {
      const r = document.createRange();
      const text = document.createTreeWalker(td, 4).nextNode() as Text;
      r.setStart(text, text.data.indexOf('$48,000'));
      r.setEnd(text, text.data.indexOf('$48,000') + 7);
      const b = r.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width };
    });
    await page.mouse.click(box.x, box.y);
    expect(await chip(page).textContent()).toBe('$48,000');
    // The ring hugs it, and stays off the next column.
    await expect.poll(() => page.evaluate(() => {
      const ring = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot?.querySelector('g.on rect')).find(Boolean);
      return Math.round(ring?.getBoundingClientRect().width ?? 0);
    })).toBeLessThan(box.w + 30);
  });

  it('keeps the click from the page: a control is meant, not pressed', async () => {
    const page = await open('contacts');
    await start(page);
    const toggle = page.getByRole('switch', { name: /champions/i }).or(page.getByRole('checkbox', { name: /champions/i })).first();
    const was = await toggle.isChecked();
    await page.getByText('Champions only', { exact: true }).click();
    expect(await chip(page).textContent()).toBe('Champions only');
    expect(await toggle.isChecked()).toBe(was);
    await page.getByRole('button', { name: 'What does this do?' }).click();
    await page.waitForFunction(() => (window as unknown as Win).northbeam.demo.requests.length > 0);
    expect(await sent(page)).toEqual([{ control: 'contacts-champions', text: 'Champions only' }]);
  });

  it('will not point at what the policy withholds, and Escape takes everything back', async () => {
    const page = await open('contacts');
    await start(page);
    // Exporting is never allowed here, so nobody could say what it does.
    await page.getByText('Export', { exact: true }).click();
    expect(await chip(page).isVisible()).toBe(false);
    await page.keyboard.press('Escape');
    expect(await page.getByRole('button', { name: 'Cancel' }).isVisible()).toBe(false);
    await page.getByRole('button', { name: 'Point at something' }).click();
    await page.getByText('Marcus Oyelaran', { exact: true }).click();
    expect(await chip(page).isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await chip(page).isVisible()).toBe(false);
    const billing = await open('billing');
    await start(billing);
    await billing.getByText(/Visa ending/).first().click();
    expect(await chip(billing).isVisible()).toBe(false);
  });

  it('works from the keyboard', async () => {
    const page = await open('home');
    await start(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await caption(page)).toContain('Won this quarter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('What is this?');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as unknown as Win).northbeam.demo.requests.length > 0);
    expect((await sent(page))[0]).toMatchObject({ passage: 'H2' });
  });

  it('takes what the pointer rests on while the person talks, as a guess', async () => {
    const page = await open('home');
    await page.getByRole('button', { name: 'Skip' }).click();
    const at = (await page.getByText('$318K', { exact: true }).boundingBox())!;
    await page.mouse.move(at.x + 20, at.y + 15);
    await page.keyboard.press('Alt+s');
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('Where does this come from?', { via: 'voice' }));
    expect(await sent(page)).toEqual([{ passage: 'H2', text: '$318K', loose: true }]);
  });

  const cell = (page: Page, text: string): Locator => page.locator('main').getByText(text, { exact: true }).first();

  it('keeps picking while Shift is down, and Escape calls off only the last one', async () => {
    const page = await open('deals');
    await start(page);
    await cell(page, 'Northwind expansion').click({ modifiers: ['Shift'] });
    await cell(page, 'Globex pilot').click({ modifiers: ['Shift'] });
    await page.keyboard.press('Escape');
    expect(await chip(page).textContent()).toBe('Northwind expansion + Globex pilot');
    await page.keyboard.press('Escape');
    expect(await chip(page).isVisible()).toBe(false);
  });

  it('takes two things the pointer rests on while the person talks, in their order', async () => {
    const page = await open('deals');
    await page.getByRole('button', { name: 'Skip' }).click();
    const over = async (name: string): Promise<void> => {
      const at = (await cell(page, name).boundingBox())!;
      await page.mouse.move(at.x + 20, at.y + 8, { steps: 4 });
    };
    await over('Northwind expansion');
    const got = await page.evaluate(() => {
      const S = (window as unknown as { OpenIdiom: { Pointer: new (o: unknown) => { follow(): void; hold(): unknown; all: { text: string }[]; destroy(): void } } }).OpenIdiom;
      const { adapter } = (window as unknown as { northbeam: { openidiom: { adapter: { pointAt(x: number, y: number): unknown } } } }).northbeam.openidiom;
      const p = new S.Pointer({ doc: document, win: window, stops: ['#a00', '#0a0', '#00a'], at: (x: number, y: number) => adapter.pointAt(x, y), step: () => null, onPick() {}, onCancel() {} });
      (window as unknown as { __p: typeof p }).__p = p;
      return p.all.length;
    });
    expect(got).toBe(0);
    await page.mouse.move(5, 5);
    await over('Northwind expansion');
    await page.evaluate(() => (window as unknown as { __p: { follow(): void } }).__p.follow());
    await page.waitForTimeout(700);
    await over('Globex pilot');
    await page.waitForTimeout(50);
    expect(await page.evaluate(() => { const p = (window as unknown as { __p: { hold(): unknown; all: { text: string }[]; destroy(): void } }).__p; p.hold(); const all = p.all.map((t) => t.text); p.destroy(); return all; })).toEqual(['Northwind expansion', 'Globex pilot']);
  });


  it('names a picture by its own words, and gives back every listener and element', async () => {
    const page = await open('home');
    const got = await page.evaluate(() => {
      const S = (window as unknown as { OpenIdiom: { targetAt: (...a: unknown[]) => { text: string } | null; Pointer: new (o: unknown) => { pick(): void; clear(): void; destroy(): void } } }).OpenIdiom;
      const box = document.body.appendChild(document.createElement('div'));
      box.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;width:300px;height:120px;background:#fff';
      box.innerHTML = '<svg width="100" height="100"><g><title>March: $42K</title><rect width="100" height="100"/></g></svg><p style="position:absolute;left:120px;top:0;margin:0;width:170px">Up 8% on last year. It was a good spring, and more people signed than in any other.</p>';
      const o = { root: box, off: () => false, controlOf: () => null };
      const p = box.querySelector('p')!;
      const words = document.createRange();
      const hit = (from: number): string | undefined => {
        words.setStart(p.firstChild!, from); words.setEnd(p.firstChild!, from + 1);
        const r = words.getBoundingClientRect();
        return S.targetAt(document, r.x + r.width / 2, r.y + r.height / 2, o)?.text;
      };
      const out = [S.targetAt(document, 50, 50, o)?.text, hit(3), hit(28), S.targetAt(document, 50, 115, o)?.text];
      const before = document.querySelectorAll('*').length;
      const pointer = new S.Pointer({ doc: document, win: window, stops: ['#a00', '#0a0', '#00a'], at: () => null, step: () => null, onPick() {}, onCancel() {} });
      pointer.pick();
      pointer.destroy();
      box.remove();
      return { out, left: document.querySelectorAll('*').length - before + 6 };
    });
    expect(got.out[0]).toBe('March: $42K');
    expect(got.out[1]).toBe('8%');
    expect(got.out[2]).toBe('It was a good spring, and more people signed than in any other.');
    expect(got.left).toBe(0);
  });
});

describe('hands-free', () => {
  /** A recognizer that the test speaks through, and that can stop by itself as browsers do. */
  const HEARD = `
(() => {
  const all = [];
  class Heard {
    constructor() { all.push(this); }
    start() { this.open = true; }
    stop() { this.open = false; setTimeout(() => this.onend && this.onend(), 0); }
    abort() { this.open = false; }
  }
  window.SpeechRecognition = window.webkitSpeechRecognition = Heard;
  window.__mics = () => all.filter((r) => r.open).length;
  window.__hear = (text) => all.at(-1).onresult({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] });
  window.__quit = () => { for (let i = 0; i < 8; i++) { const r = all.at(-1); if (r.open) { r.open = false; r.onend(); } } };
})();`;
  interface Mic { __mics(): number; __hear(text: string): void; __quit(): void }
  const mics = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as Mic).__mics());
  const hear = (page: Page, text: string): Promise<void> => page.evaluate((t) => (window as unknown as Mic).__hear(t), text);
  const pending = (page: Page): Promise<string | null> => page.evaluate(() => (window as unknown as Win).northbeam.openidiom.pending?.target ?? null);
  const approvals = async (page: Page): Promise<string[]> => (await trailOf(page)).filter((e) => e.type === 'approval').map((e) => String(e.data.decision));

  async function free(hash = 'home'): Promise<Page> {
    const page = await open(hash, [HEARD]);
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Voice options' }).click();
    const hands = page.getByRole('button', { name: 'Hands-free', exact: true });
    // The switch leaves the page with its panel, so a test that needs it later keeps hold of it.
    await hands.evaluate((b) => { (window as unknown as { __hands: Element }).__hands = b; });
    await hands.click();
    await expect.poll(() => mics(page)).toBe(1);
    return page;
  }

  it('shows on the microphone button that it is listening, and a tap there ends it', async () => {
    const page = await free();
    const mic = page.getByRole('button', { name: 'Hands-free listening' });
    expect(await mic.getAttribute('aria-pressed')).toBe('true');
    await mic.click();
    await expect.poll(() => mics(page)).toBe(0);
    const hold = page.getByRole('button', { name: 'Hold to talk' });
    expect(await hold.getAttribute('aria-pressed')).toBe('false');
  });

  it('goes off and says so when the browser stops listening', async () => {
    const page = await free();
    await page.evaluate(() => (window as unknown as Mic).__quit());
    await page.getByText(/I stopped listening/).waitFor({ timeout: 3000 });
    expect(await mics(page)).toBe(0);
    await page.getByRole('button', { name: 'Hold to talk' }).waitFor({ timeout: 3000 });
  });

  async function card(): Promise<Page> {
    const page = await free();
    await page.evaluate(() => { void (window as unknown as Win).northbeam.openidiom.ask('Push Acme to the 30th'); });
    await expect.poll(() => pending(page), { timeout: 5000 }).toBe('acme-save');
    // The microphone is shut while Open Idiom speaks, and opens again after its line.
    await expect.poll(() => caption(page)).toContain('say-so');
    await page.waitForTimeout(700);
    await expect.poll(() => mics(page)).toBe(1);
    return page;
  }

  it('takes a spoken yes while the button is held, then goes on listening', async () => {
    const page = await card();
    await hear(page, 'yes');
    await expect.poll(() => approvals(page), { timeout: 5000 }).toContain('held');
    expect(await pending(page)).toBe('acme-save');
    await expect.poll(() => mics(page)).toBe(1);
    await page.getByRole('button', { name: 'Hands-free listening' }).hover();
    await page.mouse.down();
    await page.waitForTimeout(400);
    await hear(page, 'yes');
    await page.mouse.up();
    await expect.poll(() => approvals(page), { timeout: 5000 }).toContain('approved');
    await expect.poll(() => mics(page)).toBe(1);
    await page.getByRole('button', { name: 'Hands-free listening' }).waitFor({ timeout: 3000 });
  });

  it('does not take a yes heard hands-free as held when hands-free is switched off', async () => {
    const page = await card();
    await hear(page, 'yes');
    await page.evaluate(() => (window as unknown as { __hands: HTMLElement }).__hands.click());
    await expect.poll(() => approvals(page), { timeout: 5000 }).toContain('held');
    expect(await approvals(page)).not.toContain('approved');
    expect(await pending(page)).toBe('acme-save');
  });
});

describe('listening on this device', () => {
  it('streams through the TinyASR worklet and worker and keeps a spoken yes behind a click-only card', async () => {
    // Only the WASM exports and the microphone are stand-ins. No model download or microphone permission.
    const wasm = `
      const memory = new WebAssembly.Memory({ initial: 1 });
      const str = text => { new Uint8Array(memory.buffer, 8).set(new TextEncoder().encode(text + '\\0')); return 8; };
      let heard = false, context = '';
      WebAssembly.instantiate = async () => ({ instance: { exports: {
        memory, tinyasr_version: () => 10, tinyasr_alloc: () => 1024, tinyasr_dealloc() {},
        tinyasr_load: (m, n, v, size) => n === 3 && size === 3 ? 1 : 0,
        tinyasr_lang_count: () => 1, tinyasr_lang: () => str('en'), tinyasr_clock: () => 0,
        tinyasr_session_new: () => 1, tinyasr_session_free() {},
        tinyasr_session_set_context(s, p) { context = new TextDecoder().decode(new Uint8Array(memory.buffer, p, 4)); },
        tinyasr_session_push(s, p, n) {
          if (heard || context !== 'Acme' || n !== 640 || !new Float32Array(memory.buffer, p, n).some(x => x > 0.1)) return str('[]');
          heard = true;
          return str(JSON.stringify([{type:'partial', open:[{text:'Ye'}], tail:[{text:'s', join:true}]}]));
        },
        tinyasr_session_finish: () => str(JSON.stringify([{type:'commit', words:[{text:'Yes.'}]}]))
      } } });
    `;
    type Test = Window & {
      OpenIdiom: typeof import('../src/web');
      handle: import('../src/web').OpenIdiomHandle;
      input: MediaStreamAudioDestinationNode;
      words: string[];
      ran: boolean;
      __recogStarts: number;
    };
    const requests: string[] = [];
    const worker = await readFile(join(root, 'packages/sdk/dist/tinyasr-worker.js'), 'utf8');
    const worklet = await readFile(join(root, 'packages/sdk/dist/tinyasr-audio.js'), 'utf8');
    const server = createServer((req, res) => {
      if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Test</title><p>Deals</p>');
      if (!req.url?.startsWith('/speech/')) return res.writeHead(404).end();
      const name = req.url.slice('/speech/'.length);
      requests.push(req.method + ' ' + name);
      if (name === 'tinyasr-worker.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(wasm + worker);
      if (name === 'tinyasr-audio.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(worklet);
      res.end(gzipSync('abc'));
    });
    servers.push(server);
    const page = await browser.newPage();
    contexts.push(page.context());
    await page.addInitScript({ content: FAKE_VOICE });
    await page.goto(await listen(server));
    await page.addScriptTag({ path: scriptBuild });
    await page.evaluate(() => {
      const w = window as unknown as Test;
      w.words = [];
      w.ran = false;
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext();
        w.input = ctx.createMediaStreamDestination();
        const tone = ctx.createConstantSource();
        tone.connect(w.input);
        tone.start();
        await ctx.resume();
        return w.input.stream;
      };
      w.handle = w.OpenIdiom.auto({ ahead: false, welcome: false, voice: { tinyASR: { model: '/speech/test.tzf.gz', hints: ['Acme'] }, lang: 'en-US', speak: false } });
      w.handle.on('heard', ({ text }) => w.words.push(text));
      void w.handle.confirm({ title: 'Save?', clickOnly: true, run() { w.ran = true; } });
    });
    await page.waitForFunction(() => !!(window as unknown as Test).handle.pending);
    expect(requests).toEqual([]);
    await page.keyboard.down('Alt');
    await page.keyboard.down('s');
    await page.waitForFunction(() => (window as unknown as Test).words.includes('Yes'), null, { timeout: 5000 });
    await page.keyboard.up('s');
    await page.keyboard.up('Alt');
    await expect.poll(() => page.evaluate(async () => (await (window as unknown as Test).handle.trail.entries())
      .some((e) => e.type === 'approval' && e.data.decision === 'held' && e.data.how === 'word'))).toBe(true);
    expect(await page.evaluate(() => {
      const w = window as unknown as Test;
      const result = [w.words, w.input.stream.getTracks()[0]?.readyState, w.__recogStarts, w.ran, w.handle.pending?.clickOnly];
      w.handle.destroy();
      void (w.input.context as AudioContext).close();
      return result;
    })).toEqual([['Yes', 'Yes.'], 'ended', 0, false, true]);
    expect(requests.sort()).toEqual(['GET silero_vad.onnx.gz', 'GET test.tzf.gz', 'GET tinyasr-audio.js', 'GET tinyasr-worker.js', 'GET tinyasr.wasm']);
  });

  const LOCAL_VOICE = `
(() => {
  const says = ['downloadable'];
  window.__installs = window.__checks = 0;
  class LocalRecognition { constructor() { window.__rec = this; } set processLocally(v) { this.local = v; } get processLocally() { return this.local; }
    start() { this.started = true; setTimeout(() => this.onaudiostart && this.onaudiostart(), 0); } stop() { setTimeout(() => this.onend && this.onend(), 0); } abort() {}
    static available() { window.__checks++; return Promise.resolve(says[0]); }
    static install() { window.__installs++; says[0] = 'available'; return Promise.resolve(true); } }
  window.SpeechRecognition = window.webkitSpeechRecognition = LocalRecognition;
})();`;

  it('is a switch in the settings that holds after a reload, and says when nothing is heard', async () => {
    const page = await open('home', [LOCAL_VOICE]);
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Voice options' }).click();
    const toggle = page.getByRole('button', { name: 'Listen on device' });
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    // Nothing is asked of the browser before the person asks for it: some builds crash on the question.
    expect(await page.evaluate(() => { const w = window as unknown as { __installs: number; __checks: number }; return [w.__installs, w.__checks]; })).toEqual([0, 0]);
    await toggle.click();
    await page.getByText('Ready. Your voice stays on this device.').waitFor();
    await page.reload();
    await page.waitForFunction(() => !!(window as unknown as Partial<Win>).northbeam?.openidiom);
    // The stand-in forgets its language on a reload, so holding to talk fetches it and records nothing yet.
    await page.keyboard.down('Alt');
    await page.keyboard.down('s');
    await page.getByText('Ready. Your voice stays on this device.').waitFor();
    expect(await page.evaluate(() => !!(window as unknown as { __rec?: unknown }).__rec)).toBe(false);
    await page.keyboard.up('s');
    await page.keyboard.down('s');
    await page.waitForFunction(() => !!(window as unknown as { __rec?: { started: boolean } }).__rec?.started);
    expect(await page.evaluate(() => (window as unknown as { __rec: { local: boolean } }).__rec.local)).toBe(true);
    await page.getByText(/hear you/).waitFor({ timeout: 6000 });
    await page.keyboard.up('s');
    await page.keyboard.up('Alt');
  });

  it('offers no switch where the browser cannot', async () => {
    const page = await open('home');
    await page.getByRole('button', { name: 'Skip' }).click();
    await page.getByRole('button', { name: 'Ask Open Idiom' }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Voice options' }).click();
    expect(await page.getByRole('button', { name: 'Hands-free' }).isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Listen on device' }).isVisible()).toBe(false);
  });
});

describe('slates', () => {
  it('takes a card from its ground alone when the app gives cards no border and no shadow', async () => {
    const page = await open('home');
    const look = await page.evaluate(() => {
      const root = document.createElement('div');
      root.innerHTML = '<div style="background:rgb(236,237,242);color:rgb(20,22,31)"><section style="background:rgb(255,255,255);border-radius:16px;width:400px;height:120px">Backlog</section></div>';
      document.body.append(root);
      return (window as unknown as { OpenIdiom: { readLook(el: Element): { card: string; page: string; radius: string; border: string } } }).OpenIdiom.readLook(root.firstElementChild!);
    });
    expect(look).toMatchObject({ page: 'rgb(236, 237, 242)', card: 'rgb(255, 255, 255)', radius: '16px', border: '1px solid transparent' });
  });

  const ASK = 'Put every payment and date in one place';
  const ask = (page: Page, text: string): Promise<AskResult> => page.evaluate((t) => (window as unknown as Win).northbeam.openidiom.ask(t, { via: 'typed' }), text);
  type Flashed = { __flashed?: string };
  /** A flash is short and can end before a slow machine looks, so it is watched for from before the click. */
  const watchFlash = (page: Page) =>
    page.evaluate(() => {
      new MutationObserver((all) => {
        for (const { target } of all) if ((target as Element).hasAttribute('data-openidiom-flash')) (window as unknown as Flashed).__flashed = target.textContent ?? '';
      }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-openidiom-flash'] });
    });
  /** What is on the slate, app-drawn blocks included. */
  const sheet = (page: Page) =>
    page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('[data-openidiom-slate]');
      if (!host) return null;
      const root = host.shadowRoot!;
      return {
        title: root.querySelector('h1')!.textContent,
        text: `${root.querySelector('.in')!.textContent} ${host.textContent}`,
        blocks: [...root.querySelectorAll<HTMLSelectElement>('.bk select')].map((s) => s.value),
        main: getComputedStyle(document.querySelector('main')!).visibility,
      };
    });

  it('builds a page from two pages of the app, in the app\'s own look and with its own table', async () => {
    const page = await open('home');
    const r = await ask(page, ASK);
    expect([r.views, r.blocked]).toEqual([1, 0]);
    const s = (await sheet(page))!;
    expect(s).toMatchObject({ title: 'Payments and dates', blocks: ['timeline', 'table', 'bars'], main: 'hidden' });
    expect(s.text).toContain('$156,500');
    // "Every payment" would sound complete without this: the policy never lets Billing be read.
    expect(s.text).toContain('Billing is private in this app, so it is not included.');
    const look = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('[data-openidiom-slate]')!;
      const css = (el: Element, k: 'fontFamily' | 'backgroundColor' | 'borderRadius') => getComputedStyle(el)[k];
      const card = document.querySelector('main .card')!;
      const block = host.shadowRoot!.querySelector('.bk')!;
      const box = host.getBoundingClientRect();
      return {
        own: host.querySelector('table.slate-grid .av') !== null,
        font: css(block, 'fontFamily') === css(document.body, 'fontFamily'),
        card: css(block, 'backgroundColor') === css(card, 'backgroundColor') && css(block, 'borderRadius') === css(card, 'borderRadius'),
        clear: box.left >= document.querySelector('#side')!.getBoundingClientRect().right - 1 && box.top >= document.querySelector('.top')!.getBoundingClientRect().bottom - 1,
      };
    });
    expect(look).toEqual({ own: true, font: true, card: true, clear: true });
    expect((await trailOf(page)).find((e) => e.type === 'action' && e.data.do === 'slate')).toMatchObject({ data: { verdict: 'allow', rule: 'slate.ok' } });
  });

  it('changes by asking: a layout with no model, the rest with one, and undo', async () => {
    const page = await open('home');
    await ask(page, ASK);
    const calls = () => page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.length);
    const before = await calls();
    expect((await ask(page, 'Make the open deals cards')).instant).toBe('change slate layout');
    expect(await calls()).toBe(before);
    expect((await sheet(page))!.blocks).toEqual(['timeline', 'cards', 'bars']);
    await ask(page, 'Group the deals by owner');
    const last = await page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.at(-1)!.prompt.user);
    expect(last).toContain('The person has a slate open: Payments and dates');
    expect(await page.evaluate(() => [...document.querySelector('[data-openidiom-slate]')!.shadowRoot!.querySelectorAll('h3')].map((h) => h.textContent))).toEqual(['Jordan Lee', 'Priya Raman']);
    await ask(page, 'undo');
    await ask(page, 'undo');
    expect((await sheet(page))!.blocks).toEqual(['timeline', 'table', 'bars']);
  });

  it('saves into the app\'s menu, survives a reload, and shows what changed in the app since', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await ask(page, 'Save it as Money and dates');
    await page.reload();
    await page.waitForSelector('#nav-slates a');
    expect(await page.textContent('#nav-slates a')).toBe('Money and dates');
    await ask(page, 'Push Acme to the 30th');
    await page.locator('button.act.yes').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).northbeam.openidiom.pending)).toBeNull();
    const calls = await page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.length);
    await page.click('#nav-slates a');
    await page.waitForSelector('[data-openidiom-slate]');
    const s = (await sheet(page))!;
    expect(s.text).toContain('January 30, 2027was January 15, 2027');
    expect(await page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.length)).toBe(calls);
    expect(await page.getAttribute('#nav-slates a', 'aria-current')).toBe('page');
    expect(await page.locator('.side-nav [aria-current]').count()).toBe(1);
  });

  it('gives the page back when an answer is on it, when a row is opened, and when the person clicks the menu', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await ask(page, 'What is the Acme renewal worth?');
    expect(await sheet(page)).toBeNull();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('main')!).visibility)).toBe('visible');
    await ask(page, 'Back to my slate');
    expect(await sheet(page)).not.toBeNull();
    await watchFlash(page);
    await page.locator('[data-openidiom-slate] .src').first().click();
    await page.waitForFunction(() => !document.querySelector('[data-openidiom-slate]') && !!(window as unknown as Flashed).__flashed);
    await ask(page, 'Back to my slate');
    await page.click('.side-nav a[href="#deals"]');
    await page.waitForFunction(() => !document.querySelector('[data-openidiom-slate]'));
  });

  it('keeps a view the person left for an answer: it stays in the menu, and the next ask changes it', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await ask(page, 'What is the Acme renewal worth?');
    expect(await sheet(page)).toBeNull();
    expect(await page.locator('#nav-slates a').first().textContent()).toBe('Payments and dates');
    await ask(page, 'Group the deals by owner');
    const last = await page.evaluate(() => (window as unknown as Win).northbeam.demo.requests.at(-1)!.prompt.user);
    expect(last).toContain('The person was looking at a slate and left it: Payments and dates');
    expect(last).toContain('That ask made or changed the slate "Payments and dates".');
    expect(await sheet(page)).toMatchObject({ title: 'Payments and dates', blocks: ['timeline', 'table', 'bars'], main: 'hidden' });
    expect(await page.evaluate(() => [...document.querySelector('[data-openidiom-slate]')!.shadowRoot!.querySelectorAll('h3')].map((h) => h.textContent))).toEqual(['Jordan Lee', 'Priya Raman']);
    await page.click('.side-nav a[href="#deals"]');
    await page.waitForFunction(() => !document.querySelector('[data-openidiom-slate]'));
    // A layout is one word, so it needs no model on a view that was left either.
    expect((await ask(page, 'Make the open deals cards')).instant).toBe('change slate layout');
    expect((await sheet(page))!.blocks).toEqual(['timeline', 'cards', 'bars']);
  });

  it('takes notes on rows and blocks, with a mouse or the keyboard, and sends them together', async () => {
    const page = await open('home');
    await ask(page, ASK);
    const list = () => page.evaluate(() => ((window as unknown as Win).northbeam.openidiom.slates!.open!.notes ?? []).map((n) => [n.block, n.about, n.text, n.state, n.reply?.text ?? '']));
    await page.getByRole('button', { name: 'Add a note' }).click();
    // The app's own table takes one too.
    await page.locator('[data-openidiom-slate] tbody tr').filter({ hasText: 'Acme Corp renewal' }).click();
    await page.keyboard.type('Who is the decision maker?');
    await page.keyboard.press('Enter');
    // Escape while writing drops that note and nothing else.
    await page.locator('[data-openidiom-slate] h2').nth(1).click();
    await page.keyboard.type('never mind');
    await page.keyboard.press('Escape');
    expect(await list()).toHaveLength(1);
    // The arrow keys go on from the last thing picked: down to the first row of the table, back up to its block.
    await page.mouse.move(2, 2);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Make this cards');
    await page.keyboard.press('Enter');
    expect(await list()).toEqual([['b2', 'Acme Corp renewal, $48,000, Priya Raman', 'Who is the decision maker?', 'draft', ''], ['b2', 'Open deals', 'Make this cards', 'draft', '']]);
    await page.getByRole('button', { name: 'Send 2 notes' }).click();
    await page.waitForFunction(() => (window as unknown as Win).northbeam.openidiom.slates!.open!.notes!.every((n) => n.state === 'answered'));
    const s = (await sheet(page))!;
    expect(s.blocks).toEqual(['timeline', 'cards', 'bars']);
    expect((await list())[0]![4]).toContain('Dana Whitfield');
    // Undo takes back the change and leaves the notes.
    await page.getByRole('button', { name: 'Undo' }).click();
    await page.waitForFunction(() => document.querySelector('[data-openidiom-slate] table.slate-grid'));
    expect(await list()).toHaveLength(2);
    // An answer opens the passage it came from.
    await watchFlash(page);
    await page.getByRole('button', { name: 'Show where this answer comes from' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-openidiom-slate]') && (window as unknown as Flashed).__flashed?.includes('Dana Whitfield'));
  }, 60000);

  it('says so when a note gets no answer, and keeps it', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await page.evaluate(() => {
      const { openidiom, demo } = (window as unknown as Win).northbeam as unknown as { openidiom: { slates: { addNote(t: string): unknown } }; demo: { plan: unknown } };
      openidiom.slates.addNote('Is this all of them?');
      demo.plan = async (_req: unknown, call: { onText(t: string): void }) => { call.onText('{"do":"say","text":"Looks fine."}\n'); return { stop: 'end' }; };
    });
    expect(await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.slates!.sendNotes())).toBe(true);
    expect(await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.slates!.open!.notes![0]!.state)).toBe('draft');
    expect(await page.getByRole('button', { name: 'Send this note' }).isVisible()).toBe(true);
  });

  it('hides rows once the policy keeps their page from this person', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await page.evaluate(() => {
      const { openidiom } = (window as unknown as Win).northbeam;
      openidiom.setPolicy({ ...openidiom.policy, never_read: ['billing', 'deals'] });
    });
    await page.waitForFunction(() => document.querySelector('[data-openidiom-slate]')!.shadowRoot!.textContent!.includes('You do not have access to this row.'));
    expect((await sheet(page))!.text).not.toMatch(/86,500|Northwind expansion/);
  });

  it('keeps saved views in the menu and the settings: rename, copy, reorder, remove and undo', async () => {
    const page = await open('home');
    const menu = (): Promise<string[]> => page.locator('#nav-slates a').allTextContents();
    // The menu shows how to make one before there is any.
    expect(await menu()).toEqual(['Ask for a view']);
    await ask(page, ASK);
    await ask(page, 'Save it as Money and dates');
    expect(await menu()).toEqual(['Money and dates', 'New view']);
    const id = await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.slates!.saved[0]!.id);
    const run = (fn: 'rename' | 'copy' | 'move' | 'remove' | 'restore', ...args: unknown[]): Promise<unknown> =>
      page.evaluate(([f, a]) => { const s = (window as unknown as Win).northbeam.openidiom.slates as unknown as Record<string, (...x: unknown[]) => unknown>; return s[f as string]!(...(a as unknown[])); }, [fn, args]);
    expect(await run('rename', id, 'Money')).toBe(true);
    expect(await run('rename', id, '   ')).toBe(false);
    expect(await run('copy', id)).toBe(true);
    expect(await menu()).toEqual(['Money', 'Money copy', 'New view']);
    expect(await run('move', id, 1)).toBe(true);
    expect(await run('move', id, 1)).toBe(false);
    expect(await menu()).toEqual(['Money copy', 'Money', 'New view']);
    expect(await run('remove', id)).toBe(true);
    expect(await menu()).toEqual(['Money copy', 'New view']);
    expect(await run('restore', id)).toBe(true);
    expect(await menu()).toEqual(['Money copy', 'Money', 'New view']);
    await page.reload();
    await page.waitForSelector('#nav-slates a');
    expect(await menu()).toEqual(['Money copy', 'Money', 'New view']);
  });

  it('leaves nothing on the page after destroy', async () => {
    const page = await open('home');
    await ask(page, ASK);
    await ask(page, 'save it');
    await page.evaluate(() => (window as unknown as { northbeam: { openidiom: { destroy(): void } } }).northbeam.openidiom.destroy());
    expect(await page.evaluate(() => [document.querySelectorAll('[data-openidiom-slate],[data-openidiom-slate-link]').length, document.querySelector<HTMLElement>('main')!.style.visibility])).toEqual([0, '']);
  });
});
