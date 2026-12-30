/** The activity page from both ends in headless Chromium: an app that asks, and the page its developer opens. Nothing leaves this machine. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActivity, createOpenIdiomHandler, serveNode } from '@openidiom/server';
import type { NodeServer } from '@openidiom/server';
import { scriptedProvider } from '../src/testing';
import type { OpenIdiomHandle } from '../src/web';
import { withStatic } from '../../server/src/static';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
type Win = { app: OpenIdiomHandle; saved: number };
const PASSWORD = 'not a real password';
const APP = `<!doctype html><meta charset="utf-8"><title>Orders</title><main><h1>Orders</h1>
<p id="p1">Order 1042 ships on March 3 from the Leeds warehouse.</p><button id="save">Save order</button></main>
<script src="openidiom.js"></script><script>
window.saved = 0;
window.app = OpenIdiom.init({
  app: 'Orders', pages: [{ id: 'orders', name: 'Orders', about: 'Open orders' }], current: () => 'orders', go() {},
  controls: [{ id: 'save-order', page: 'orders', kind: 'button', label: 'Save order', risk: 'asks', el: '#save', run: () => { window.saved++; } }],
  provider: OpenIdiom.proxy({ url: location.origin }), activity: { url: location.origin }, actor: 'Maya Example', welcome: false,
});
</script>`;

let browser: Browser;
let node: NodeServer;
let dir: string;
const errors: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openidiom-orders-'));
  await build({ entryPoints: [join(root, 'packages/sdk/src/web/index.ts')], outfile: join(dir, 'openidiom.js'), bundle: true, format: 'iife', globalName: 'OpenIdiom', platform: 'browser', external: ['@anthropic-ai/sdk'], logLevel: 'silent' });
  await writeFile(join(dir, 'index.html'), APP);
  const provider = scriptedProvider((req) => {
    if (req.input.ask.includes('Save the order')) return [{ do: 'press', control: 'save-order' }];
    const chunk = req.input.snapshot.passages.find((p) => p.text.includes('1042'))?.id ?? '';
    if (req.input.ask.includes('When does 1042')) return [{ do: 'highlight', chunk, quote: 'ships on March 3' }, { do: 'say', text: 'It ships on March 3.' }];
    return [{ do: 'say', text: 'I could not find that here.' }];
  });
  const api = createOpenIdiomHandler({ provider, allowedOrigins: ['*'], authorize: () => true, activity: createActivity({ password: PASSWORD }) });
  node = await serveNode(withStatic(api, { dir }), { port: 0 });
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await node?.close(500);
  await rm(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

async function open(path: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  await page.goto(node.url + path);
  return page;
}

describe('the activity page', () => {
  it('shows the developer what was asked, with one password', async () => {
    const app = await open('/');
    const ask = (text: string) => app.evaluate((q) => (window as unknown as Win).app.ask(q), text);
    await ask('When does 1042 ship?');
    await ask('Who is the driver?');
    await ask('Save the order');
    const sent = app.waitForResponse((r) => r.url().endsWith('/v1/activity') && r.request().postData()!.includes('"approved"'));
    await app.getByRole('button', { name: 'Approve' }).or(app.getByRole('button', { name: 'Save order' }).last()).first().click();
    expect((await sent).status()).toBe(204);
    expect(await app.evaluate(() => (window as unknown as Win).saved)).toBe(1);

    const admin = await open('/admin');
    await admin.getByLabel('Admin password').fill('wrong password here');
    await admin.getByRole('button', { name: 'Open' }).click();
    await admin.getByText('That is not the password.').waitFor();
    await admin.getByLabel('Admin password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Open' }).click();
    await admin.getByText('When does 1042 ship?').waitFor();
    const rows = () => admin.locator('#list li').evaluateAll((all) => all.map((li) => [li.children[0]!.textContent, li.children[1]!.textContent]));
    expect(await rows()).toEqual([['Save the order', 'Approved and done'], ['Who is the driver?', 'No answer'], ['When does 1042 ship?', 'Answered']]);
    expect(await admin.locator('main').innerText()).not.toContain('Maya');
    // One visit. The asks came from code, so nobody is counted as asking. The person did approve.
    expect(await admin.locator('#sum dl').evaluateAll((all) => all.map((d) => [d.children[1]!.textContent, d.children[0]!.textContent]))).toEqual([['Opened it', '1'], ['Asked', '0'], ['Joined moves up', '0'], ['Decided', '0']]);
    await admin.getByRole('button', { name: /^No answer/ }).click();
    expect(await rows()).toEqual([['Who is the driver?', 'No answer']]);

    // What somebody typed is shown as words, never run.
    await ask('<img src=x onerror=alert(1)>');
    await app.waitForTimeout(1800);
    await admin.reload();
    await admin.getByText('<img src=x onerror=alert(1)>').waitFor();
    expect(await admin.locator('img').count()).toBe(0);
    await admin.setViewportSize({ width: 360, height: 700 });
    expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }, 30_000);

  it("lists rows from the app's own assistant, without what they say", async () => {
    const app = await open('/');
    const sent = app.waitForResponse((r) => r.url().endsWith('/v1/activity') && r.request().postData()!.includes('Payroll'));
    await app.evaluate(async () => {
      const { app: a } = window as unknown as Win;
      a.setPolicy({ version: 1, never_read: ['tool:payroll*'] });
      await a.give({ source: 'Warehouse', data: [{ order: 'Order 1042', driver: 'Priya Example' }] });
      await a.give({ source: 'Payroll', data: [{ who: 'Priya Example', pay: '$90,000' }] });
    });
    const body = (await sent).request().postData()!;
    expect(body).not.toMatch(/Priya|90,000|1042/);

    const admin = await open('/admin');
    await admin.getByLabel('Admin password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Open' }).click();
    const row = (name: string) => admin.locator('#list li').filter({ hasText: name });
    await row('Rows from Warehouse').waitFor();
    expect(await row('Rows from Warehouse').innerText()).toMatch(/Shown on the page[\s\S]*1 of 1 marked · as tool:warehouse/);
    await admin.getByRole('button', { name: /^Blocked/ }).click();
    expect(await row('Rows from Payroll').innerText()).toMatch(/Blocked by a rule[\s\S]*rule: policy\.never_read/);
    expect(await row('Rows from Warehouse').count()).toBe(0);
  }, 30_000);

  it('counts pages read ahead without their addresses, and leaves the steps of the last ask in the bar', async () => {
    const app = await open('/');
    const sent = app.waitForResponse((r) => r.url().endsWith('/v1/activity') && r.request().postData()!.includes('"ahead"'));
    await app.evaluate(async () => {
      const { app: a } = window as unknown as Win;
      await a.ask('When does 1042 ship?');
      await a.trail.append('', 'read', { via: 'ahead', pages: ['u2', 'u3'], asked: ['https://orders.example.test/team?who=priya', 'https://orders.example.test/billing'] });
    });
    expect((await sent).request().postData()).not.toMatch(/priya|orders\.example/);
    await app.getByRole('button', { name: /^Ask / }).click();
    await app.getByRole('button', { name: 'Settings' }).click();
    await app.getByRole('button', { name: 'Trail' }).click();
    await app.getByText('Read 2 pages ahead').waitFor();
    expect(await app.getByText('You asked: When does 1042 ship?').count()).toBe(1);

    const admin = await open('/admin');
    await admin.getByLabel('Admin password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Open' }).click();
    await admin.getByText('Pages read ahead, before anyone opened them: 2').waitFor();
  }, 30_000);

  it('tells the person in the bar, and only while it is on', async () => {
    const app = await open('/');
    const note = app.getByText('The people who run this app can see what you ask here.');
    const settings = async () => {
      await app.getByRole('button', { name: /^Ask / }).click();
      await app.getByRole('button', { name: 'Settings' }).click();
      await app.getByRole('button', { name: 'Color and ink' }).waitFor();
    };
    await settings();
    await note.waitFor();
    await app.evaluate(() => {
      (window as unknown as Win).app.destroy();
      (window as unknown as { OpenIdiom: { init(c: object): void } }).OpenIdiom.init({ app: 'Orders', pages: [{ id: 'orders', name: 'Orders' }], current: () => 'orders', go() {}, welcome: false });
    });
    await settings();
    expect(await note.count()).toBe(0);
  });

  it('counts without the words when the app asks for that, and stops when the server has it off', async () => {
    const app = await open('/');
    const start = (url: string) => app.evaluate((to) => {
      const w = window as unknown as Win & { OpenIdiom: { init(c: object): OpenIdiomHandle; proxy(c: object): unknown } };
      w.app.destroy();
      w.app = w.OpenIdiom.init({ app: 'Orders', pages: [{ id: 'orders', name: 'Orders' }], current: () => 'orders', go() {}, welcome: false, provider: w.OpenIdiom.proxy({ url: location.origin }), activity: { url: to, words: false } });
    }, url);
    await start(node.url);
    const sent = app.waitForRequest((r) => r.url().endsWith('/v1/activity') && r.postData()!.includes('"done"'));
    await app.evaluate(() => (window as unknown as Win).app.ask('When does 1042 ship?'));
    const body = (await sent).postData()!;
    expect(body).toContain('"page":"orders"');
    for (const word of ['1042', 'ship', 'March']) expect(body).not.toContain(word);
    const settings = async () => {
      await app.getByRole('button', { name: /^Ask / }).click();
      await app.getByRole('button', { name: 'Settings' }).click();
      await app.getByRole('button', { name: 'Color and ink' }).waitFor();
    };
    await settings();
    await app.getByText('The people who run this app count how it is used. They do not see what you ask.').waitFor();

    let calls = 0;
    await app.route('**/off/v1/activity', (route) => {
      calls++;
      return route.fulfill({ status: 503, json: { error: 'activity_off', message: 'Off.' } });
    });
    const off = app.waitForResponse((r) => r.url().includes('/off/'));
    await start(`${node.url}/off`);
    await off;
    await app.evaluate(() => (window as unknown as Win).app.ask('When does 1042 ship?'));
    await app.waitForTimeout(1800);
    expect(calls).toBe(1);
    await settings();
    expect(await app.getByText('The people who run this app').count()).toBe(0);
  });
});
