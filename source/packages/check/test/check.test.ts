/** The browser check against small pages served from 127.0.0.1, in the Chromium that is here. */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HELP, SetupError, findChrome, main, parseArgs, sameWords } from '../src';
import type { CheckReport } from '../src';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SENTENCE = 'The hotel deposit of $240 is due on March 3.';
const PAGE = (script: string, body = `<main><h1>Trip</h1><p>${SENTENCE}</p><p>Pack light.</p><div style="height:1500px"></div><p>The ferry leaves pier 9 at noon.</p><button id="go">Save trip</button></main>`) =>
  `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Trip</title>${body}<script src="/openidiom.js"></script><script>${script}</script></html>`;
/** A scripted model: marks what it is told, presses Save, or says that it does not know. */
const SCRIPTED = `
  let saved = 0; document.querySelector('#go').onclick = () => { saved++; document.querySelector('h1').textContent = 'SAVED'; };
  OpenIdiom.init({ pages: [{ id: 'trip', name: 'Trip' }], current: () => 'trip', go() {}, welcome: false, voice: { speak: false },
    controls: [{ id: 'save', page: 'trip', kind: 'button', label: 'Save trip', risk: 'asks', el: '#go' }],
    provider: OpenIdiom.mock((r) => {
      const p = r.input.snapshot.passages.find((x) => /ferry/.test(x.text));
      if (/ferry/.test(r.input.ask)) return ['{"do":"highlight","chunk":"' + p.id + '","quote":"The ferry leaves pier 9 at noon."}', '{"do":"say","text":"It leaves at noon."}'];
      if (/save/.test(r.input.ask)) return ['{"do":"press","control":"save"}'];
      return ['{"do":"say","text":"These pages do not say."}'];
    }) });`;
const PAGES: Record<string, string> = {
  '/auto': PAGE('OpenIdiom.auto({ welcome: false, voice: { speak: false } })'),
  '/app': PAGE(SCRIPTED),
  '/old': `<!doctype html><title>Old</title><table><tr><td>Vendor:<td><input name="ctl00$x01" value="Acme"></table><img src="/trash.gif" width="16" height="16" onclick="del()"><img src="/print.gif" width="16" height="16" onclick="print()">`,
  '/named': PAGE(`OpenIdiom.auto({ welcome: false, voice: { speak: false }, names: { '#trash': 'Delete' }, policy: { off_limits: ['#off'] },
    controls: [{ id: 'p', page: '', kind: 'button', label: 'Print', risk: 'runs', el: '#print' }] })`,
    `<main><p>${SENTENCE}</p>${['trash', 'print', 'off', 'left'].map((id) => `<img id="${id}" src="/${id}.gif" width="16" height="16" onclick="void 0, ${id}()">`).join('')}</main>`),
  '/bare': '<!doctype html><title>x</title><main><p>Nothing here has an orb on it.</p></main>',
  '/login': '<!doctype html><title>x</title><main><input type="password"></main>',
  // Not a real key: only the shape of one.
  '/key': PAGE(`OpenIdiom.auto({ welcome: false, voice: { speak: false } }); window.k = 'sk-ant-${'x'.repeat(30)}'`),
};

let base = '';
let server: http.Server;
let out = '';
let chrome = '';

beforeAll(async () => {
  await promisify(execFile)(process.execPath, [join(ROOT, 'scripts/build-sdk.mjs')], { cwd: ROOT });
  const sdk = await readFile(join(ROOT, 'packages/sdk/dist/openidiom.js'));
  server = http.createServer((req, res) => {
    if (req.url === '/openidiom.js') return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(sdk);
    const page = PAGES[req.url ?? ''];
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  out = await mkdtemp(join(tmpdir(), 'openidiom-check-test-'));
  chrome = chromium.executablePath();
}, 60_000);
afterAll(async () => {
  server.close();
  await rm(out, { recursive: true, force: true });
});

async function run(...argv: string[]): Promise<{ code: number; report: CheckReport; text: string; err: string }> {
  let text = '';
  let err = '';
  const code = await main(argv, { out: (s) => { text += s; }, err: (s) => { err += s; }, env: { CHROME_PATH: chrome } });
  return { code, text, err, report: argv.includes('--json') && text ? (JSON.parse(text) as CheckReport) : (null as never) };
}

describe('the browser check', () => {
  it('asks about a sentence on the page, at both sizes, and leaves pictures that stay out of git', async () => {
    const { code, report } = await run(`${base}/auto`, '--json', '--out', join(out, 'a'));
    expect(code).toBe(0);
    expect(report.sizes.map((s) => [s.name, s.ok, s.asks[0]!.marked])).toEqual([['desktop', true, [SENTENCE]], ['phone', true, [SENTENCE]]]);
    expect(report).toMatchObject({ answeredBy: 'Keyword matcher', hosts: [], keys: [], notes: [] });
    expect((await readdir(join(out, 'a'))).sort()).toEqual(['.gitignore', 'desktop-1.png', 'phone-1.png', 'report.html']);
    expect((await readFile(join(out, 'a/desktop-1.png'))).subarray(1, 4).toString()).toBe('PNG');
  }, 30_000);

  it('holds each ask to what was expected of it, and never approves a card', async () => {
    const { code, report, text } = await run(`${base}/app`, '--json', '--no-pictures', '--no-phone',
      '--ask', 'when is the ferry', '--expect', 'pier 9', '--ask', 'save it', '--expect-approval', '--ask', 'who won the cup', '--expect-nothing',
      '--ask', 'when is the ferry', '--expect', 'pier 12', '--ask', 'who won the cup', '--ask', 'when is the ferry', '--expect-nothing');
    const asks = report.sizes[0]!.asks;
    expect(asks.map((a) => a.ok)).toEqual([true, true, true, false, false, false]);
    expect(asks[1]!.card).toContain('Save trip');
    expect(asks.slice(3).map((a) => a.why)).toEqual(['"pier 12" is not in what it marked or said.', 'It marked nothing on the page.', 'It marked "The ferry leaves pier 9 at noon.", and nothing here should answer this.']);
    expect(code).toBe(1);
    // The heading says SAVED once the button has been pressed.
    expect(asks.every((a) => a.place.endsWith('Trip'))).toBe(true);
    expect(text).not.toContain('SAVED');
  }, 40_000);

  it('says what is wrong before any ask', async () => {
    const [bare, login, down] = await Promise.all([run(`${base}/bare`, '--no-pictures', '--no-phone', '--timeout', '3'), run(`${base}/login`, '--no-pictures', '--no-phone', '--timeout', '3'), run('http://127.0.0.1:9', '--no-pictures')]);
    expect([bare.code, login.code, down.code]).toEqual([1, 1, 2]);
    expect(bare.text).toContain('Open Idiom is not on this page.');
    expect(login.text).toContain('Run it again with --sign-in.');
    expect(down.err).toContain('Start your app first');
  }, 45_000);

  it('fails on a page with a key in it, and does not repeat the key', async () => {
    const { code, text } = await run(`${base}/key`, '--no-pictures', '--no-phone');
    expect(code).toBe(1);
    expect(text).toContain('shaped like a model key is in the page itself');
    expect(text).not.toContain('xxxx');
  }, 30_000);
});

describe('the list of controls', () => {
  it('works before Open Idiom is in the app, and leaves a page to read', async () => {
    const folder = join(out, 'map');
    const { code, text } = await run(`${base}/old`, '--map', '--out', folder);
    expect(code).toBe(0);
    expect(text).toContain('Open Idiom can use 1 of 3 controls on this page.');
    expect(text).toContain('1. A button with no name.\n     img[onclick="del()"], called trash.gif in the code');
    expect(text).toContain('worth a look: Vendor');
    expect((await readdir(folder)).sort()).toEqual(['.gitignore', 'report.html']);
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`file://${join(folder, 'report.html')}`);
    await page.locator('input').first().fill('Delete "it"');
    expect(await page.textContent('#out')).toBe('names: {\n  "img[onclick=\\"del()\\"]": "Delete \\"it\\"",\n},');
    expect(await page.locator('a.gap').count()).toBe(2);
    await browser.close();
  }, 30_000);

  it('leaves out what the app has settled', async () => {
    const { code, report } = await run(`${base}/named`, '--json', '--no-pictures', '--no-phone');
    expect(code).toBe(0);
    expect(report.map).toMatchObject({ usable: 2, total: 3 });
    expect(report.map!.gaps.map((g) => g.selector)).toEqual(['#left']);
  }, 30_000);

  it('sends the finder the SDK has now', async () => {
    const { FILE, finderSource } = (await import(join(ROOT, 'scripts/build-finder.mjs'))) as { FILE: string; finderSource(): Promise<string> };
    expect(await readFile(FILE, 'utf8') === await finderSource(), 'Run node scripts/build-finder.mjs').toBe(true);
  });
});

describe('the command', () => {
  it('reads its flags, and puts each expectation on the ask before it', () => {
    expect(parseArgs(['localhost:3000', '--ask', 'a', '--expect=b', '--ask=c', '--expect-approval', '--timeout', '5'])).toMatchObject({
      url: 'http://localhost:3000', timeoutMs: 5000, asks: [{ ask: 'a', expect: { kind: 'words', text: 'b' } }, { ask: 'c', expect: { kind: 'card' } }],
    });
    for (const bad of [[], ['a.test', 'b.test'], ['a.test', '--expect', 'x'], ['a.test', '--ask'], ['a.test', '--key', 'x'], ['javascript://x'], ['a.test', '--timeout', '0'], ['a.test', '--map', '--ask', 'x']]) expect(() => parseArgs(bad), bad.join(' ')).toThrow(SetupError);
  });
  it('knows what it cannot do without', async () => {
    expect(() => findChrome({ CHROME_PATH: '/nowhere/chrome' })).toThrow('CHROME_PATH');
    expect(findChrome({ PATH: '', PLAYWRIGHT_BROWSERS_PATH: '/nowhere' }, 'linux')).toBeNull();
    expect((await run('--help')).text).toBe(HELP);
    expect(sameWords('A 5% discount applies before January 15.', 'january 15')).toBe(true);
    expect(sameWords('January 150', 'January 15')).toBe(false);
  });
});
