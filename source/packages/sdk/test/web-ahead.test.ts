/**
 * Pages read before they are opened, and an answer that lives through a page load. A small app of whole
 * pages, and one that draws itself, are served from 127.0.0.1 and driven in headless Chromium. The model
 * is a scripted stand-in, so nothing here talks to anything outside this machine.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AskResult, PlanInput, TrailEntry } from '../src/types';
import { mayAct } from '../src/web/ahead';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
type Handle = { ask(t: string): Promise<AskResult>; adapter: { snapshot(): Promise<{ pages: { id: string; name: string; loaded: boolean; ahead?: boolean }[] }> }; trail: { entries(): Promise<TrailEntry[]> } };
type Win = Window & { oi: Handle; dones: AskResult[]; ran?: number };

let browser: Browser;
let server: http.Server;
let base = '';
let script = '';
let amount = '$240';
let team = '';
let refuse = false;
let cut = false;
const asks: PlanInput[] = [];
const ahead: string[] = [];
const visits: string[] = [];
const open: Page[] = [];

const NAV = '<header><nav><a href="/home">Home</a> <a href="/billing">Billing</a> <a href="/team">Team</a> <a href="/payroll">Payroll</a> <a href="/login-needed">Vault</a> <a href="/bare">Bare</a> <a href="/items/3/archive">Old items</a> <a href="/bye">Sign out</a></nav></header>';
const page = (title: string, body: string, own = true): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body>${NAV}<main><h1>${title}</h1>${body}</main><script>window.ran = (window.ran || 0) + 1; fetch('/ran?${title}')</script>${own ? '<script src="/app.js"></script>' : ''}</body></html>`;
const HASH = `<!doctype html><html lang="en"><head><title>Hash app</title></head><body><nav><a href="#/home">Home</a> <a href="#/billing">Billing</a></nav><main id="v"></main>
<script>const P={home:'<h1>Home</h1><p>Welcome to the small app, where nothing much happens.</p>',billing:'<h1>Billing</h1><p>The next invoice is $240 and is due on January 3.</p>'};
const d=()=>{document.getElementById('v').innerHTML='<p>Loading...</p>';setTimeout(()=>{document.getElementById('v').innerHTML=P[location.hash.slice(2)||'home']},80)};addEventListener('hashchange',d);d()</script><script src="/app.js"></script></body></html>`;

function plan({ ask, snapshot: s }: PlanInput): object[] {
  const want = /team/i.test(ask) ? { text: /leads the team/, quote: 'Noor leads the team', say: 'Noor leads the team.', page: /^Team$/ }
    : { text: /next invoice/, quote: '', say: '', page: /^Billing$/ };
  const p = s.passages.find((x) => want.text.test(x.text));
  if (!p) return [{ do: 'go', page: s.pages.find((x) => want.page.test(x.name))?.id }, { do: 'say', text: 'Opening it.' }];
  const sum = /\$\d+/.exec(p.text)?.[0] ?? '';
  return [...(p.page === s.page ? [] : [{ do: 'go', page: p.page }]), { do: 'highlight', chunk: p.id, quote: want.quote || `The next invoice is ${sum}` }, { do: 'say', text: want.say || `The next invoice is ${sum}.` },
    // Real models end with these two.
    { do: 'finding', chunk: p.id, claim: want.say || `The next invoice is ${sum}.` }, { do: 'ink', shape: 'circle', chunk: p.id, quote: want.quote || sum }];
}

beforeAll(async () => {
  script = (await build({
    stdin: { contents: `import { auto } from './auto'; import { proxy } from './index';
      window.dones = []; window.oi = auto({ provider: proxy({ url: location.origin }), welcome: false, voice: { speak: false }, ...JSON.parse(sessionStorage.getItem('cfg') || '{}') });
      window.oi.on('done', (r) => window.dones.push(r));`, resolveDir: path.join(ROOT, 'packages/sdk/src/web'), loader: 'ts' },
    bundle: true, format: 'iife', target: 'es2022', write: false, logLevel: 'silent',
  })).outputFiles[0]!.text;
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const html = (t: string): void => void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(t);
    if (url.pathname === '/v1/plan') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c));
      req.on('end', () => {
        const input = JSON.parse(body) as PlanInput;
        asks.push(input);
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        const lines = [...(refuse && input.snapshot.pages.some((x) => x.ahead) ? [{ do: '_blocked', rule: 'id.page', reason: 'No such page.' }] : []), ...plan(input), cut && asks.length === 1 ? { do: '_end', stop: 'max_tokens', model: 'stand-in' } : { do: '_end', stop: 'end', usage: { input: 1, output: 1 }, model: 'stand-in' }];
        // One line at a time, the way a model writes.
        lines.forEach((l, i) => setTimeout(() => { res.write(JSON.stringify(l) + '\n'); if (i === lines.length - 1) res.end(); }, 60 * (i + 1)));
      });
      return;
    }
    if (url.pathname === '/app.js') return void res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(script);
    if (url.pathname === '/ran') return void res.writeHead(204).end();
    (req.headers['x-openidiom'] === 'ahead' ? ahead : visits).push(url.pathname);
    if (url.pathname === '/billing') return html(page('Billing', `<p>The next invoice is ${amount} and is due on January 3.</p>`));
    if (url.pathname === '/team') return html(page('Team', team));
    if (url.pathname === '/payroll') return html(page('Payroll', '<p>Sam Rivera is paid $9,100 every month, before tax.</p>'));
    if (url.pathname === '/login-needed') return void res.writeHead(302, { location: '/login' }).end();
    if (url.pathname === '/bare') return html(page('Bare', '<p>This page was left without Open Idiom on purpose by the app.</p>', false));
    if (url.pathname === '/hash') return html(HASH);
    return html(page('Home', '<p>Welcome back. Nothing here needs your attention today.</p><form action="/home"><button>Save</button></form>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => {
  amount = '$240';
  team = '<p>Noor leads the team, and four people work in it.</p>';
  refuse = cut = false;
  for (const list of [asks, ahead, visits]) list.length = 0;
});
afterEach(async () => {
  for (const p of open.splice(0)) await p.context().close();
});

async function start(cfg: object = {}, at = '/home'): Promise<Page> {
  const p = await (await browser.newContext()).newPage();
  open.push(p);
  await p.addInitScript((c) => { if (!sessionStorage.getItem('cfg')) sessionStorage.setItem('cfg', c); }, JSON.stringify(cfg));
  await p.goto(base + at);
  return p;
}
const loaded = (p: Page): Promise<string[]> => p.evaluate(async () => (await (window as unknown as Win).oi.adapter.snapshot()).pages.filter((x) => x.ahead).map((x) => x.name));
/** Reaches for the bar, as a person does, and waits for the reading that sets off. */
async function reach(p: Page, names: string[]): Promise<void> {
  await p.evaluate(() => document.querySelector('[data-openidiom-ui]:not(iframe)')!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true })));
  await expect.poll(() => loaded(p)).toEqual(names);
}
/** Asks, and waits for the answer, which may come on another document. */
async function ask(p: Page, text: string, url?: string): Promise<AskResult> {
  await p.evaluate((t) => { (window as unknown as Win).dones = []; void (window as unknown as Win).oi.ask(t); }, text);
  if (url) await p.waitForURL(url);
  await p.waitForFunction(() => (window as unknown as Win).dones?.length > 0);
  return p.evaluate(() => (window as unknown as Win).dones.at(-1)!);
}
const marked = (p: Page): Promise<string[]> => p.evaluate(() => [...(CSS.highlights.get('openidiom-hl') ?? [])].map(String));

describe('reading the menu ahead', () => {
  it('waits for interest, then asks only for pages that are safe to ask for, and runs none of their scripts', async () => {
    const p = await start({ policy: { never_read: ['/payroll*'] } });
    await p.waitForTimeout(200);
    expect(ahead).toEqual([]);
    await reach(p, ['Billing', 'Team']);
    // Private, archiving and signing out are never asked for. The vault went to a sign-in page and Bare leaves Open Idiom out.
    expect([...ahead].sort()).toEqual(['/bare', '/billing', '/login', '/login-needed', '/team']);
    expect(await p.evaluate(() => [(window as unknown as Win).ran, document.querySelectorAll('iframe').length])).toEqual([1, 0]);
    const read = await p.evaluate(async () => (await (window as unknown as Win).oi.trail.entries()).filter((e) => e.type === 'read').map((e) => e.data));
    expect(read).toEqual([expect.objectContaining({ via: 'ahead', pages: expect.any(Array), asked: expect.any(Array) })]);
    // The address of every page asked for, also where nothing came of it.
    expect((read[0]!.asked as string[]).map((u) => new URL(u).pathname).sort()).toEqual(['/bare', '/billing', '/login-needed', '/team']);
    expect(read[0]!.pages).toHaveLength(2);
  });

  it('does nothing when it is off, or when the policy opens no pages', async () => {
    for (const cfg of [{ ahead: false }, { policy: { verbs: ['highlight', 'say'] } }]) {
      const p = await start(cfg);
      await reach(p, []);
      await p.waitForTimeout(200);
      expect(ahead).toEqual([]);
    }
  });

  it('drops what it read when a form is sent', async () => {
    const p = await start();
    await reach(p, ['Billing', 'Team', 'Payroll']);
    await p.evaluate(() => { document.addEventListener('submit', (e) => e.preventDefault()); document.querySelector('form')!.requestSubmit(); });
    expect(await loaded(p)).toEqual([]);
  });

  it('knows a link that does something from one that shows something', () => {
    for (const [name, url] of [['Sign out', '/x'], ['Items', '/items/3/delete'], ['Items', '/items?action=x'], ['Go', '/users/logOut'], ['New deal', '/deals/form']]) expect(mayAct(name!, `https://a.test${url}`)).toBe(true);
    for (const [name, url] of [['Payments', '/payments'], ['Payroll', '/payroll'], ['News', '/news'], ['Deals', '/deals?stage=open'], ['Settings', '/settings']]) expect(mayAct(name!, `https://a.test${url}`)).toBe(false);
  });
});

describe('an answer on a page that loads whole', () => {
  it('comes from one model call, and is on the new page as soon as that is there', async () => {
    const p = await start();
    await reach(p, ['Billing', 'Team', 'Payroll']);
    // What is left for the next page, written down before that page takes it.
    await p.evaluate(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { set.call(this, k, v); if (k === 'openidiom:resume') set.call(this, 'seen', v); }; });
    const r = await ask(p, 'When is the next invoice?', '**/billing');
    expect(r.said).toEqual(['The next invoice is $240.']);
    expect(await marked(p)).toEqual(['The next invoice is $240']);
    expect(asks).toHaveLength(1);
    const kept = await p.evaluate(() => sessionStorage.getItem('seen')!);
    expect(kept).not.toContain('due on January 3');
    expect(JSON.parse(kept).kept.lines.map((l: { do: string }) => l.do)).toEqual(['highlight', 'say', 'finding', 'ink']);
    expect(r.decisions.map((d) => d.rule)).toContain('finding.ok');
    expect(await p.evaluate(() => sessionStorage.getItem('openidiom:resume'))).toBeNull();
    // The record says where the answer came from, on the ask itself, and claims no model call that did not happen.
    const all = await p.evaluate(async () => (await (window as unknown as Win).oi.trail.entries()).map((e) => ({ ask: e.ask, type: e.type, via: e.data.via })));
    expect(all.filter((e) => e.via === 'kept')).toEqual([{ ask: r.id, type: 'read', via: 'kept' }]);
    expect(all.filter((e) => e.type === 'model' && e.ask === r.id)).toEqual([]);
    expect(all.filter((e) => e.type === 'model')).toHaveLength(1);
    expect(JSON.parse(kept).id).toBe(all.find((e) => e.type === 'ask')!.ask);
  });

  it('is kept when the server refused another line of it, and not when it was cut short', async () => {
    refuse = true;
    const p = await start();
    await reach(p, ['Billing', 'Team', 'Payroll']);
    await ask(p, 'When is the next invoice?', '**/billing');
    expect(asks).toHaveLength(1);

    asks.length = 0;
    refuse = false;
    cut = true;
    const q = await start();
    await reach(q, ['Billing', 'Team', 'Payroll']);
    expect((await ask(q, 'When is the next invoice?', '**/billing')).said).toEqual(['The next invoice is $240.']);
    expect(asks).toHaveLength(2);
  });

  it('is asked again when the page says something else by then', async () => {
    const p = await start();
    await reach(p, ['Billing', 'Team', 'Payroll']);
    amount = '$310';
    const r = await ask(p, 'When is the next invoice?', '**/billing');
    expect(r.said).toEqual(['The next invoice is $310.']);
    expect(await marked(p)).toEqual(['The next invoice is $310']);
    expect(asks).toHaveLength(2);
  });

  it('opens the page and asks again when the copy did not have the answer', async () => {
    team = '<p>Everything about the people who work here is on this page.</p>';
    const p = await start();
    await reach(p, ['Billing', 'Team', 'Payroll']);
    team = '<p>Noor leads the team, and four people work in it.</p>';
    expect((await ask(p, 'Who leads the team?', '**/team')).said).toEqual(['Noor leads the team.']);
    expect(asks).toHaveLength(2);
  });

  it('takes two calls without reading ahead, as before', async () => {
    const p = await start({ ahead: false });
    expect((await ask(p, 'When is the next invoice?', '**/billing')).said).toEqual(['The next invoice is $240.']);
    expect(asks).toHaveLength(2);
  });

  it('goes back and forward in the app with no model', async () => {
    const p = await start();
    await p.click('text=Billing');
    await p.waitForURL('**/billing');
    await p.evaluate(() => void setTimeout(() => (window as unknown as Win).oi.ask('go back'), 20));
    await p.waitForURL('**/home');
    await p.evaluate(() => void setTimeout(() => (window as unknown as Win).oi.ask('go forward'), 20));
    await p.waitForURL('**/billing');
    expect(asks).toEqual([]);
  });
});

describe('an app that draws its own pages', () => {
  it('leaves them alone by default', async () => {
    const p = await start({}, '/hash');
    await reach(p, []);
    expect((await ask(p, 'When is the next invoice?')).said.at(-1)).toBe('The next invoice is $240.');
    expect(asks).toHaveLength(2);
  });

  it("keeps a private address after # out, also with ahead: 'scripts'", async () => {
    const p = await start({ ahead: 'scripts', policy: { never_read: ['/billing*'] } }, '/hash');
    await reach(p, ['Home']);
    await ask(p, 'When is the next invoice?');
    expect(JSON.stringify(asks)).not.toContain('$240');
  });

  it("reads them with ahead: 'scripts', and answers in one call", async () => {
    const p = await start({ ahead: 'scripts' }, '/hash');
    await reach(p, ['Home', 'Billing']);
    expect((await ask(p, 'When is the next invoice?')).said).toEqual(['The next invoice is $240.']);
    expect(await marked(p)).toEqual(['The next invoice is $240']);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.snapshot.pages.find((x) => x.name === 'Billing')).toMatchObject({ loaded: true, ahead: true });
  });
});
