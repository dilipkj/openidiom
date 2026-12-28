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
});
