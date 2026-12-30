/**
 * Zero setup: `OpenIdiom.auto()` and the bookmarklet on a page that declares nothing. A small two-page
 * app with awkward markup is served from 127.0.0.1 and driven in headless Chromium. The model is a
 * scripted stand-in behind the proxy wire format, so nothing here talks to anything outside this
 * machine.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AskResult, ControlInfo, PlanInput, Snapshot } from '../src/types';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const FIXTURES = path.join(ROOT, 'packages/sdk/test/fixtures/auto');

interface Handle {
  ask(text: string): Promise<AskResult>;
  decide(approve: boolean, how: 'click' | 'word'): Promise<boolean>;
  on(event: string, fn: (payload: unknown) => void): () => void;
  readonly pending: { title: string; detail: string; clickOnly: boolean } | null;
  readonly adapter: { snapshot(): Promise<Snapshot> };
}
type Win = Window & {
  __openidiomBookmarklet?: { config?: Record<string, unknown>; toggle?(): void; handle?(): Handle | null };
  __done?: AskResult[];
};

type Line = Record<string, unknown>;
let browser: Browser;
let server: http.Server;
let base = '';
let scratch = '';
let finder = '';
const asks: PlanInput[] = [];
const spoken: string[] = [];

/** Silence as a WAV file, which every browser build can decode. */
function quietWav(seconds: number): Buffer {
  const size = Math.round(8000 * seconds) * 2;
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + size, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(size, 40);
  return Buffer.concat([head, Buffer.alloc(size)]);
}

const pages: Page[] = [];

const control = (snap: Snapshot, label: RegExp): string => snap.controls.find((c) => label.test(c.label))?.id ?? 'c999';
const passage = (snap: Snapshot, text: RegExp): string | undefined => snap.passages.find((p) => text.test(p.text))?.id;
const pageNamed = (snap: Snapshot, name: RegExp): string => snap.pages.find((p) => name.test(p.name))?.id ?? 'nowhere';

/** The stand-in model: one fixed plan per kind of ask, written against whatever the page showed. */
function plan(input: PlanInput): Line[] {
  const { ask, snapshot: snap } = input;
  if (/export/i.test(ask)) {
    const id = control(snap, /^Export invoices$/);
    return [id === 'c999' ? { do: 'go', page: pageNamed(snap, /^Export invoices$/) } : { do: 'press', control: id }];
  }
  if (/invoice/i.test(ask)) {
    const p = passage(snap, /next invoice/);
    return p
      ? [{ do: 'highlight', chunk: p, quote: 'The next invoice is $240', note: 'here' }, { do: 'say', text: 'The next invoice is 240 dollars.' }]
      : [{ do: 'go', page: pageNamed(snap, /^Billing$/) }, { do: 'say', text: 'Opening billing.' }];
  }
  if (/win rate/i.test(ask)) {
    const p = passage(snap, /win rate/);
    return p
      ? [{ do: 'highlight', chunk: p, quote: '41 percent' }, { do: 'say', text: 'The win rate is 41 percent.' }]
      : [{ do: 'go', page: pageNamed(snap, /^Reports$/) }, { do: 'say', text: 'Opening reports.' }];
  }
  if (/save/i.test(ask)) return [{ do: 'fill', control: control(snap, /^Plan$/), value: 'Team' }, { do: 'press', control: control(snap, /^Save profile$/) }];
  if (/preview/i.test(ask)) return [{ do: 'press', control: control(snap, /^Preview$/) }, { do: 'say', text: 'Previewed.' }];
  if (/delete/i.test(ask)) return [{ do: 'press', control: control(snap, /^Delete account$/) }];
  if (/invite/i.test(ask)) return [{ do: 'press', control: control(snap, /^Invite a member$/) }];
  if (/mute/i.test(ask)) return [{ do: 'press', control: control(snap, /^Mute alerts$/), to: 'on' }];
  if (/password/i.test(ask)) return [{ do: 'fill', control: control(snap, /password/i), value: 'letmein' }, { do: 'say', text: 'I cannot touch that.' }];
  return [{ do: 'say', text: 'Nothing scripted for that.' }];
}

beforeAll(async () => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'openidiom-auto-'));
  const bundle = path.join(scratch, 'openidiom-bookmarklet.js');
  await build({
    entryPoints: [path.join(ROOT, 'packages/sdk/src/web/bookmarklet.ts')],
    bundle: true, format: 'iife', outfile: bundle, target: 'es2022', logLevel: 'silent',
  });
  finder = (await build({ entryPoints: [path.join(ROOT, 'packages/sdk/src/web/discover.ts')], bundle: true, format: 'iife', globalName: 'finder', write: false, target: 'es2022', logLevel: 'silent' })).outputFiles[0]!.text;
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/v1/plan' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        const input = JSON.parse(body) as PlanInput;
        asks.push(input);
        const lines = [...plan(input), { do: '_end', stop: 'end', usage: { input: 1, output: 1 }, model: 'stand-in' }];
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
      });
      return;
    }
    if (url.pathname === '/v1/speak' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        spoken.push((JSON.parse(body) as { text: string }).text);
        res.writeHead(200, { 'content-type': 'audio/wav' }).end(quietWav(0.4));
      });
      return;
    }
    if (url.pathname === '/api/invoices') {
      res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="invoices.csv"' }).end('id,amount\n1,240\n');
      return;
    }
    if (url.pathname === '/no-model/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true,"model":false}');
      return;
    }
    if (url.pathname === '/openidiom-bookmarklet.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      fs.createReadStream(bundle).pipe(res);
      return;
    }
    // The router's own address serves the app, the way a single-page app's server does.
    const name = url.pathname.startsWith('/spa/') ? 'app.html' : path.basename(url.pathname);
    const file = path.join(FIXTURES, name);
    if (!name.endsWith('.html') || !fs.existsSync(file)) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) => server.close(() => done()));
  fs.rmSync(scratch, { recursive: true, force: true });
});

afterEach(async () => {
  for (const p of pages.splice(0)) await p.context().close();
  asks.length = 0;
  spoken.length = 0;
});

/** What pressing the bookmark does: set the choices, add the script. A second press toggles. */
async function press(page: Page, config: Record<string, unknown> = { server: base }): Promise<void> {
  await page.evaluate((cfg) => {
    const w = window as Win;
    if (w.__openidiomBookmarklet?.toggle) {
      w.__openidiomBookmarklet.toggle();
      return;
    }
    w.__openidiomBookmarklet = { config: cfg };
    const s = document.createElement('script');
    s.src = '/openidiom-bookmarklet.js';
    document.documentElement.appendChild(s);
  }, config);
}

async function open(file = '/app.html', config?: Record<string, unknown>): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  pages.push(page);
  await page.goto(base + file);
  await press(page, config);
  await ready(page);
  return page;
}

/** The bookmark on a page whose browser has a stand-in for Chrome's LanguageModel in the given state. */
async function openBuiltin(state: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  pages.push(page);
  await page.addInitScript((given) => {
    if (given === 'missing') {
      delete (window as unknown as { LanguageModel?: unknown }).LanguageModel;
      return;
    }
    const seen = { prompts: [] as string[], system: [] as string[] };
    let now = given === 'refuses' ? 'downloadable' : given;
    Object.assign(window, {
      __nano: seen,
      LanguageModel: {
        availability: async () => now,
        create: async (o: { initialPrompts?: { content: string }[] }) => {
          if (given === 'refuses') throw new DOMException('Requires a user gesture', 'NotAllowedError');
          now = 'available';
          if (o.initialPrompts) seen.system.push(o.initialPrompts[0]!.content);
          return {
            promptStreaming(input: string) {
              seen.prompts.push(input);
              return new ReadableStream({
                start(c) {
                  c.enqueue('```json\n[{"do": "say",\n"text": "The built-in');
                  c.enqueue(' model says hello."}]\n```');
                  c.close();
                },
              });
            },
            destroy() {},
          };
        },
      },
    });
  }, state);
  await page.goto(base + '/app.html');
  await press(page, { builtin: true });
  await ready(page);
  return page;
}

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as Win).__openidiomBookmarklet?.handle?.());
  await page.evaluate(() => {
    const w = window as Win;
    w.__done = [];
    w.__openidiomBookmarklet!.handle!()!.on('done', (r) => w.__done!.push(r as AskResult));
  });
}

const ask = (page: Page, text: string): Promise<AskResult> =>
  page.evaluate((t) => (window as Win).__openidiomBookmarklet!.handle!()!.ask(t), text);
const pending = (page: Page): Promise<Handle['pending']> =>
  page.evaluate(() => {
    const p = (window as Win).__openidiomBookmarklet!.handle!()!.pending;
    return p ? { title: p.title, detail: p.detail, clickOnly: p.clickOnly } : null;
  });
/** The person's own press on the card. */
const answer = (page: Page, which: 'yes' | 'no'): Promise<void> => page.locator(`button.act.${which}`).click();
/** What cannot be undone is held down, not clicked. */
const hold = async (page: Page): Promise<void> => {
  await page.locator('button.act.yes').hover();
  await page.mouse.down();
  await expect.poll(() => pending(page)).toBeNull();
  await page.mouse.up();
};
/** What a script on the page can call. It may decline, never approve. */
const decide = (page: Page, approve: boolean, how: 'click' | 'word'): Promise<boolean> =>
  page.evaluate(([a, h]) => (window as Win).__openidiomBookmarklet!.handle!()!.decide(a as boolean, h as 'click' | 'word'), [approve, how] as const);
const log = async (page: Page): Promise<string> => (await page.textContent('#log')) ?? '';
const controls = (page: Page): Promise<ControlInfo[]> =>
  page.evaluate(async () => (await (window as Win).__openidiomBookmarklet!.handle!()!.adapter.snapshot()).controls);
const pageNames = (page: Page): Promise<string[]> =>
  page.evaluate(async () => (await (window as Win).__openidiomBookmarklet!.handle!()!.adapter.snapshot()).pages.map((p) => p.name));

describe('finding the controls of a page that declared none', () => {
  it('names each control the way a person would, and tells two alike apart', async () => {
    const page = await open();
    const found = await controls(page);
    const by = (label: string): ControlInfo | undefined => found.find((c) => c.label === label);

    expect(by('Display name')).toMatchObject({ kind: 'field', value: 'Sam Rivera' });
    expect(by('Plan')).toMatchObject({ kind: 'choice', options: ['Starter', 'Team'], value: 'Starter' });
    expect(by('Weekly digest')).toMatchObject({ kind: 'toggle', value: 'off' });
    expect(by('Save profile')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'change' });
    expect(by('Delete account')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'delete' });
    expect(by('Invite a member')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'send' });
    expect(by('Mute alerts')).toMatchObject({ kind: 'toggle', value: 'off', risk: 'asks' });
    expect(by('Tier one')).toMatchObject({ kind: 'choice', options: ['Tier one'] });
    expect(by('Refresh list')).toMatchObject({ kind: 'button', risk: 'asks' });
    expect(by('Menu')).toMatchObject({ kind: 'button' });
    expect(by('Edit')).toBeDefined();
    expect(by('Edit (second)')).toBeDefined();
    expect(by('Save profile')?.about).toBe('In "Profile".');
    expect(by('Edit')?.about).toBe('In "Members".');
    // A name attribute is the last resort for a field nobody labelled.
    expect(by('unnamed thing')).toMatchObject({ kind: 'field' });
  });

  it('leaves out secrets, off-limits fields, read-only fields and anything a person cannot see', async () => {
    const page = await open();
    const labels = (await controls(page)).map((c) => c.label);
    for (const never of ['Password', 'Card number', 'Notes for support', 'Account id', 'Hidden by display', 'Hidden by visibility', 'Hidden by attribute']) {
      expect(labels).not.toContain(never);
    }
    expect(labels.every((l) => l.length > 0)).toBe(true);
    // Open Idiom's own bar is on the page by now and is never one of the page's controls.
    expect(labels.some((l) => /approve|decline|microphone|hands-free/i.test(l))).toBe(false);
  });

  it('keeps a control id from one ask to the next', async () => {
    const page = await open();
    const first = await controls(page);
    await ask(page, 'anything');
    const second = await controls(page);
    expect(second.map((c) => [c.id, c.label])).toEqual(first.map((c) => [c.id, c.label]));
  });
});

describe('an older page that says little about its controls', () => {
  interface Seen { controls: { label: string; kind: string; options?: string[] }[]; gaps: { why: string; selector: string; hint?: string }[]; guessed: string[]; frames: number }
  const legacy = async (file: string, names: Record<string, string> = {}): Promise<{ page: Page; seen: Seen }> => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const page = await ctx.newPage();
    pages.push(page);
    await page.goto(base + file);
    await page.addScriptTag({ content: finder });
    const seen = await page.evaluate((n) => {
      const w = window as unknown as { finder: typeof import('../src/web/discover'); survey: import('../src/web/discover').ControlSurvey };
      w.survey = w.finder.surveyControls({ page: 'here', max: 200, names: n });
      const s = w.survey;
      return {
        controls: s.controls.map((c) => ({ label: c.label, kind: c.kind, ...(c.options ? { options: c.options } : {}) })),
        gaps: s.gaps.map(({ why, selector, hint }) => ({ why, selector, ...(hint ? { hint } : {}) })),
        guessed: s.guessed.map((c) => c.label), frames: s.frames,
      };
    }, names);
    return { page, seen };
  };
  /** Uses a found control the way the adapter does. */
  const use = (page: Page, label: string, value?: string | boolean): Promise<unknown> =>
    page.evaluate(([l, v]) => {
      const c = (window as unknown as { survey: import('../src/web/discover').ControlSurvey }).survey.controls.find((x) => x.label === l)!;
      if (v !== undefined) return void c.set!(v as string | boolean);
      if (c.run) return void c.run();
      (c.el as HTMLElement).click();
    }, [label, value] as const);

  const FIELDS = [
    { label: 'Invoice number', kind: 'field' }, { label: 'Vendor', kind: 'field' }, { label: 'Status', kind: 'choice' }, { label: 'Urgent', kind: 'toggle' },
    { label: 'Terms', kind: 'choice', options: ['Net 30', 'Net 60'] }, { label: 'Approve', kind: 'button' }, { label: 'History', kind: 'button' }, { label: 'Notes', kind: 'button' },
    { label: 'Quantity, Paper', kind: 'field' }, { label: 'Quantity, Ink', kind: 'field' },
  ];

  it('names fields from the words beside them, and never guesses at a button', async () => {
    const { seen } = await legacy('/legacy.html');
    expect(seen.controls).toEqual(FIELDS);
    expect(seen.guessed).toEqual(['Invoice number', 'Vendor', 'Status', 'Urgent', 'Terms', 'Quantity, Paper', 'Quantity, Ink']);
    expect(seen.gaps).toEqual([
      { why: 'no-name', selector: 'input[name="ctl00$Main$btnSave"]', hint: 'save.gif' },
      { why: 'no-name', selector: 'img[onclick="del()"]', hint: 'trash.gif' },
      { why: 'dropdown', selector: '#owner', hint: 'owner' },
    ]);
  });

  it('takes names from the app, for a page nobody can change', async () => {
    const { page, seen } = await legacy('/legacy.html', { 'img[onclick="del()"]': 'Delete invoice', '][': 'broken' });
    expect(seen.controls.map((c) => c.label)).toContain('Delete invoice');
    expect(seen.gaps).toHaveLength(2);
    expect(await page.evaluate(() => (window as unknown as { survey: import('../src/web/discover').ControlSurvey }).survey.controls.find((c) => c.label === 'Delete invoice')).then((c) => [c!.risk, c!.intent])).toEqual(['asks', 'delete']);
  });

  it('finds and uses the controls in a same-site frame, and leaves a private one alone', async () => {
    const { page, seen } = await legacy('/legacy-frame.html');
    expect(seen.frames).toBe(1);
    expect(seen.controls.map((c) => c.label)).toEqual(FIELDS.map((f) => f.label));
    await use(page, 'Vendor', 'Globex');
    await use(page, 'Status', 'Paid');
    await use(page, 'Urgent', true);
    await use(page, 'Terms', 'net 60');
    await use(page, 'Approve');
    expect(await page.frames()[1]!.evaluate(() => (window as unknown as { log: string[] }).log)).toEqual(['vendor:Globex', 'status:Paid', 'urgent:true', 'terms:60', 'approve']);
  });

  it('asks Ext JS, Dojo and UI5 what the markup leaves out, and sets values through them', async () => {
    const { page, seen } = await legacy('/toolkits.html');
    expect(seen.controls).toEqual([
      { label: 'Delete', kind: 'button' }, { label: 'Status', kind: 'choice', options: ['Open', 'Paid'] },
      { label: 'Region', kind: 'choice', options: ['North', 'South'] }, { label: 'Due date', kind: 'field' },
      { label: 'Priority', kind: 'choice', options: ['High', 'Low'] }, { label: 'Send', kind: 'button' },
    ]);
    expect(seen.gaps).toEqual([]);
    await use(page, 'Status', 'Paid');
    await use(page, 'Region', 'south');
    await use(page, 'Due date', '1/20/2027');
    await use(page, 'Priority', 'Low');
    await use(page, 'Send');
    expect(await page.evaluate(() => (window as unknown as { log: string[] }).log)).toEqual(['ext:p', 'ext select', 'dijit region:s', 'dijit due:1/20/2027', 'ui5:Low', 'ui5 change', 'tap']);
  });
});

describe('acting on found controls', () => {
  it('fills in plain view, then stops at a say-so card before pressing', async () => {
    const page = await open();
    const r = await ask(page, 'change my plan to Team and save');
    expect(r.asked).toBe(1);
    expect(await page.inputValue('select[name=plan]')).toBe('Team');
    expect(await log(page)).toBe('');
    expect(await pending(page)).toEqual({ title: 'Press "Save profile"?', detail: 'In "Profile". Display name: Sam Rivera. Plan: Team.', clickOnly: false });

    await answer(page, 'yes');
    await expect.poll(() => log(page)).toBe('saved:Sam Rivera:Team:off');
  });

  it('does nothing when the person declines', async () => {
    const page = await open();
    await ask(page, 'invite someone');
    expect((await pending(page))?.title).toBe('Press "Invite a member"?');
    await decide(page, false, 'click');
    expect(await pending(page)).toBeNull();
    expect(await log(page)).toBe('');
  });

  it('refuses a spoken yes for a button that deletes', async () => {
    const page = await open();
    await ask(page, 'delete my account');
    expect(await pending(page)).toMatchObject({ title: 'Press "Delete account"?', clickOnly: true });
    for (const how of ['word', 'click'] as const) expect(await decide(page, true, how)).toBe(false);
    expect(await log(page)).toBe('');
    await hold(page);
    await expect.poll(() => log(page)).toBe('deleted');
  });

  it('asks before switching a toggle it found', async () => {
    const page = await open();
    await ask(page, 'mute alerts');
    expect((await pending(page))?.title).toBe('Switch "Mute alerts"?');
    expect(await page.getAttribute('#mute', 'aria-pressed')).toBe('false');
    await answer(page, 'yes');
    await expect.poll(() => page.getAttribute('#mute', 'aria-pressed')).toBe('true');
  });

  it('runs a button the app marked data-openidiom-risk="runs" without a card', async () => {
    const page = await open();
    const r = await ask(page, 'preview it');
    expect(r.asked).toBe(0);
    expect(await pending(page)).toBeNull();
    expect(await log(page)).toBe('previewed');
  });

  it('cannot be talked into a password field: it was never offered, so the line is refused', async () => {
    const page = await open();
    const r = await ask(page, 'set my password');
    expect(r.blocked).toBe(1);
    expect(await page.inputValue('input[name=pw]')).toBe('hunter2');
    const sent = JSON.stringify(asks.at(-1)?.snapshot);
    expect(sent).not.toContain('hunter2');
    expect(sent).not.toContain('4242424242424242');
  });

  it('finds no controls at all when the bookmark is set to show only', async () => {
    const page = await open('/app.html', { server: base, show: true });
    expect(await controls(page)).toEqual([]);
    const r = await ask(page, 'delete my account');
    expect(r.blocked).toBe(1);
    expect(await pending(page)).toBeNull();
  });
});

describe('links that do something instead of opening a page', () => {
  it('offers a download as a control that waits, never as a page', async () => {
    const page = await open('/billing.html');
    const names = await pageNames(page);
    expect(names).toContain('Account');
    expect(names).toContain('How exports work');
    for (const action of ['Export invoices', 'December statement']) expect(names).not.toContain(action);

    const found = await controls(page);
    expect(found.find((c) => c.label === 'Export invoices')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'export' });
    expect(found.find((c) => c.label === 'December statement')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'export' });
    expect(found.some((c) => c.label === 'How exports work')).toBe(false);
  });

  it('downloads nothing until the person approves the card', async () => {
    const page = await open('/billing.html');
    const files: string[] = [];
    page.on('download', (d) => files.push(d.suggestedFilename()));
    const r = await ask(page, 'export the invoices');
    expect(r.asked).toBe(1);
    expect((await pending(page))?.title).toBe('Download "Export invoices"?');
    await page.waitForTimeout(300);
    expect(files).toEqual([]);

    await answer(page, 'yes');
    await expect.poll(() => files).toEqual(['invoices.csv']);
  });

  it('neither lists nor presses them when Open Idiom only shows', async () => {
    const page = await open('/billing.html', { server: base, show: true });
    expect(await pageNames(page)).not.toContain('Export invoices');
    expect(await controls(page)).toEqual([]);
  });
});

describe('moving between pages', () => {
  it("presses the app's own link, so a router keeps the ask going in one document", async () => {
    const page = await open();
    const r = await ask(page, 'what is the win rate?');
    expect(r.verified).toBe(1);
    expect(r.said).toEqual(['Opening reports.', 'The win rate is 41 percent.']);
    expect(new URL(page.url()).pathname).toBe('/spa/reports');
    expect(asks.map((a) => a.hop)).toEqual([0, 1]);
  });

  it('carries the ask over a full page load once the bookmark is pressed again', async () => {
    const page = await open();
    // The ask never settles: the document it ran in goes away.
    void ask(page, 'when is the next invoice due?').catch(() => undefined);
    await page.waitForURL('**/billing.html');
    await page.waitForLoadState('domcontentloaded');
    expect(await page.evaluate(() => !!(window as Win).__openidiomBookmarklet)).toBe(false);

    await press(page);
    await ready(page);
    await page.waitForFunction(() => ((window as Win).__done?.length ?? 0) > 0);
    const done = await page.evaluate(() => (window as Win).__done![0]!);
    expect(done.ask).toBe('when is the next invoice due?');
    expect(done.verified).toBe(1);
    expect(done.said).toEqual(['The next invoice is 240 dollars.']);
    // Kept once, used once.
    expect(await page.evaluate(() => sessionStorage.getItem('openidiom:resume'))).toBeNull();
    // The record says that the second is the first one carrying on.
    const entries = await page.evaluate(() => (window as unknown as { __openidiomBookmarklet: { handle(): { trail: { entries(): Promise<{ type: string; ask: string; data: { resumes?: string } }[]> } } } }).__openidiomBookmarklet.handle().trail.entries());
    const both = entries.filter((e) => e.type === 'ask');
    expect(both).toHaveLength(2);
    expect(both.map((e) => e.data.resumes)).toEqual([undefined, both[0]!.ask]);
  });

  // Routers change the address first and draw after, so the page just left is still on screen for a moment.
  for (const [what, query] of [
    ['links such as "#/reports"', 'style=slash'],
    ['links such as "#reports"', 'style=name'],
    ['a page that draws late', 'style=slash&wait=600'],
    ['a page that says it is loading first', 'style=name&wait=600&loading'],
  ] as const) {
    it(`finds the answer behind ${what}`, async () => {
      const page = await open(`/hash.html?${query}`);
      const r = await ask(page, 'what is the win rate?');
      expect(r.said).toEqual(['Opening reports.', 'The win rate is 41 percent.']);
      expect(r.verified).toBe(1);
      expect(asks.map((a) => a.hop)).toEqual([0, 1]);
      expect(asks[1]!.snapshot.passages.map((p) => p.text).join(' ')).not.toContain('first day of each month');
      // The page now holds an element named "reports". The address is still the reports page.
      expect(asks[1]!.snapshot.pages.map((p) => p.name)).toContain('Home');
      const back = await ask(page, 'when is the next invoice due?');
      expect(back.said).toEqual(['Opening billing.', 'The next invoice is 240 dollars.']);
    });
  }

  for (const style of ['slash', 'name']) {
    it(`keeps a private page behind the # from the model (${style})`, async () => {
      const page = await open(`/hash.html?style=${style}`);
      await page.evaluate(() => (window as unknown as { __openidiomBookmarklet: { handle(): { setPolicy(p: object): unknown } } }).__openidiomBookmarklet.handle().setPolicy({ version: 1, never_read: ['/billing*'] }));
      expect((await ask(page, 'when is the next invoice due?')).verified).toBe(0);
      // The person opens it, and asks there.
      await page.getByRole('link', { name: 'Billing' }).click();
      await page.getByText('The next invoice is $240').waitFor();
      expect((await ask(page, 'when is the next invoice due?')).verified).toBe(0);
      expect(JSON.stringify(asks)).not.toContain('$240');
      expect(asks.flatMap((a) => a.snapshot.pages.map((p) => p.name))).not.toContain('Billing');
    });
  }

  it('leaves out links to a spot on the page, and bare links built as buttons', async () => {
    const page = await open('/hash.html?style=name');
    const names = await pageNames(page);
    expect(names).toEqual(['Larkspur hash app', 'Home', 'Reports', 'Billing', 'Wipe data']);
  });

  it("never runs a link's own script when only the fragment changes", async () => {
    const page = await open('/hash.html?style=name');
    const id = await page.evaluate(async () => {
      const a = (window as Win).__openidiomBookmarklet!.handle!()!.adapter as unknown as { snapshot(): Promise<Snapshot>; go(id: string): Promise<void> };
      const to = (await a.snapshot()).pages.find((p) => p.name === 'Wipe data')!.id;
      await a.go(to);
      return to;
    });
    expect(id).toBeTruthy();
    expect(new URL(page.url()).hash).toBe('#wipe');
    expect(await log(page)).toBe('');
  });

  it('carries on when the page it opened never changes', async () => {
    const page = await open('/hash.html?style=slash&still');
    const t0 = Date.now();
    const r = await ask(page, 'what is the win rate?');
    expect(r.verified).toBe(0);
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it('gives a button that pays a click-only card on the page it lands on', async () => {
    const page = await open('/billing.html');
    const found = await controls(page);
    expect(found.find((c) => c.label === 'Pay invoice now')).toMatchObject({ kind: 'button', risk: 'asks', intent: 'pay' });
  });
});

describe('the bookmark, when it answers from an address of its own', () => {
  const FAR = 'https://demo.openidiom.test';
  const CONFIG = { server: FAR, voice: FAR, provider: 'Anthropic' };

  /** The page with a far server that notes every call to it. */
  async function far(): Promise<{ page: Page; calls: string[] }> {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const calls: string[] = [];
    await ctx.route(`${FAR}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (route.request().method() !== 'OPTIONS') calls.push(pathname);
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
      if (pathname === '/healthz') return route.fulfill({ headers, json: { ok: true, model: true } });
      return route.fulfill({ headers, contentType: 'text/plain', body: '{"do":"say","text":"From far away."}\n{"do":"_end","stop":"end","usage":{"input":1,"output":1},"model":"m"}\n' });
    });
    const page = await ctx.newPage();
    pages.push(page);
    await page.goto(`${base}/app.html`);
    await press(page, CONFIG);
    await ready(page);
    return { page, calls };
  }
  const card = (page: Page): Promise<string | null> => page.evaluate(() => {
    const c = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot?.querySelector<HTMLElement>('.card')).find(Boolean);
    return c && !c.hidden ? c.textContent : null;
  });

  it('says where asks go before anything is sent, and sends nothing until Continue', async () => {
    const { page, calls } = await far();
    const text = await card(page);
    expect(text).toContain('Asks on this site go to demo.openidiom.test');
    for (const fact of ['Anthropic', 'ElevenLabs', 'card numbers', 'never read']) expect(text).toContain(fact);
    // An ask made with the notice still up stays here.
    expect((await ask(page, 'when are invoices sent')).engine).toMatch(/offline/i);
    await page.waitForTimeout(100);
    expect(calls).toEqual([]);

    await page.locator('button.act.yes', { hasText: 'Continue' }).click();
    await page.waitForFunction(() => !!(window as Win).__openidiomBookmarklet?.handle?.() && ![...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot).find((r) => r?.querySelector('.dock'))!.querySelector('.card:not([hidden])'));
    expect((await ask(page, 'when is the next invoice')).said).toEqual(['From far away.']);
    expect(calls).toContain('/v1/plan');

    // Told once per site.
    await press(page);
    await press(page);
    await ready(page);
    expect(await card(page)).toBeNull();
  });

  it('calls nobody after "Use no model"', async () => {
    const { page, calls } = await far();
    await page.locator('button.act.no', { hasText: 'Use no model' }).click();
    const r = await ask(page, 'when are invoices sent');
    expect(r.engine).toMatch(/offline/i);
    expect(await page.evaluate(() => [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot).find((r) => r?.querySelector('.dock'))!.querySelector('.mode')!.textContent)).toMatch(/No model|Keyword matcher/);
    expect(calls).toEqual([]);
  });
});

describe('the bookmark', () => {
  it('takes Open Idiom off the page on the second press and puts it back on the third', async () => {
    const page = await open();
    expect(await page.locator('[data-openidiom-ui]').count()).toBeGreaterThan(0);
    await press(page);
    await page.waitForFunction(() => (window as Win).__openidiomBookmarklet?.handle?.() === null);
    expect(await page.locator('[data-openidiom-ui]').count()).toBe(0);
    await press(page);
    await ready(page);
    expect(await page.locator('[data-openidiom-ui]').count()).toBeGreaterThan(0);
  });

  it('falls back to the keyword matcher when no model is chosen, and still shows', async () => {
    const page = await open('/app.html', {});
    const r = await ask(page, 'when are invoices sent');
    expect(r.verified).toBe(1);
    expect(r.engine).toMatch(/offline/i);
    expect(asks).toEqual([]);
  });

  it('does not send asks to a server that says it has no model', async () => {
    const page = await open('/app.html', { server: `${base}/no-model` });
    // Chromium has a stand-in for the built-in model; without it the keyword matcher is what is left.
    await page.evaluate(() => { delete (window as unknown as { LanguageModel?: unknown }).LanguageModel; });
    const r = await ask(page, 'when are invoices sent');
    expect(r.verified).toBe(1);
    expect(r.engine).toMatch(/offline/i);
    expect(asks).toEqual([]);
  });

  it("speaks through the server's natural voice when the bookmark names one, and not through the browser's", async () => {
    const page = await open('/app.html', { server: base, voice: base });
    await page.evaluate(() => {
      const w = window as unknown as { __played: number; __browser: number };
      w.__played = 0;
      w.__browser = 0;
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) { w.__played++; return start.apply(this, a as []); };
      speechSynthesis.speak = () => { w.__browser++; };
    });
    // A real key press, because a page may not play sound before one.
    await page.keyboard.press('Shift');
    const r = await ask(page, 'what is the win rate?');
    await page.waitForFunction(() => (window as unknown as { __played: number }).__played > 1, undefined, { timeout: 5000 });
    // Lines wait for each other, so both are heard.
    expect(spoken).toEqual(r.said);
    expect(await page.evaluate(() => (window as unknown as { __browser: number }).__browser)).toBe(0);
  });

  it("answers with the browser's built-in model, on a prompt small enough for it", async () => {
    const page = await openBuiltin('available');
    const r = await ask(page, 'when is the next invoice');
    expect(r.engine).toMatch(/on-device/);
    expect(JSON.stringify(r.said)).toMatch(/built-in/);
    const seen = await page.evaluate(() => (window as unknown as { __nano: { prompts: string[]; system: string[] } }).__nano);
    expect(seen.system[0]!.length + seen.prompts[0]!.length).toBeLessThan(16000);
    expect(seen.system[0]).not.toMatch(/"do":"view"/);
    expect(asks).toEqual([]);
  });

  it('starts a built-in model this site has not used yet, then answers with it', async () => {
    const page = await openBuiltin('downloadable');
    const r = await ask(page, 'when is the next invoice');
    expect(r.engine).toMatch(/on-device/);
  });

  it('answers with the keyword matcher while the built-in model cannot run', async () => {
    for (const state of ['unavailable', 'refuses', 'missing']) {
      const page = await openBuiltin(state);
      const r = await ask(page, 'when are invoices sent');
      expect(r.engine, state).toMatch(/offline/i);
      expect(r.verified, state).toBe(1);
    }
  });

  it('will not send a page to a model address that is not on this machine', async () => {
    const page = await open('/app.html', { base: 'https://models.example.com/v1', model: 'some-model' });
    const r = await ask(page, 'when are invoices sent');
    expect(r.engine).toMatch(/offline/i);
  });
});
