/**
 * Sharing a custom view, from both ends in headless Chromium: the sample CRM with a real server beside
 * it, and a second browser that only has the link. Nothing leaves this machine.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createOpenIdiomHandler, createShares, serveNode, shareMemory } from '@openidiom/server';
import type { NodeServer } from '@openidiom/server';
import type { OpenIdiomHandle } from '../src/web';
import { withStatic } from '../../server/src/static';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
type Win = { northbeam: { openidiom: OpenIdiomHandle } };
const ASK = 'Put every payment and date in one place';

let browser: Browser;
let node: NodeServer;
const store = shareMemory();
const contexts: BrowserContext[] = [];
const errors: string[] = [];

beforeAll(async () => {
  await promisify(execFile)(process.execPath, [join(root, 'scripts/build-sample.mjs')], { cwd: root });
  const { buildView } = (await import(pathToFileURL(join(root, 'scripts/build-view.mjs')).href)) as { buildView(): Promise<string> };
  const api = createOpenIdiomHandler({ allowedOrigins: ['*'], shares: createShares({ store, page: await buildView() }) });
  node = await serveNode(withStatic(api, { dir: join(root, 'apps/sample-crm/dist') }), { port: 0 });
  browser = await chromium.launch();
}, 60_000);
afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close();
});
afterAll(async () => {
  await browser?.close();
  await node?.close(500);
  expect(errors).toEqual([]);
});

async function person(url: string, before?: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 860 } });
  contexts.push(context);
  context.setDefaultTimeout(6000);
  if (before) await context.addInitScript(before);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  return page;
}
async function owner(before?: string): Promise<Page> {
  const page = await person(`${node.url}/`, before);
  await page.waitForFunction(() => !!(window as unknown as Win).northbeam?.openidiom);
  await page.evaluate((q) => (window as unknown as Win).northbeam.openidiom.ask(q, { via: 'typed' }), ASK);
  return page;
}
async function link(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Make a link' }).click();
  return page.getByRole('textbox', { name: 'The link' }).inputValue();
}
const open = (page: Page) => page.evaluate(() => (window as unknown as Win).northbeam.openidiom.slates!.open!);

describe('sharing a custom view by link', () => {
  it('starts in a page that has no address of its own', async () => {
    const page = await person('data:text/html,<p>Around it</p>');
    const [sdk, app] = await Promise.all(['openidiom.js', 'app.js'].map((f) => readFile(join(root, 'apps/sample-crm/dist', f), 'utf8')));
    await page.evaluate((code) => {
      const frame = document.createElement('iframe');
      frame.sandbox.add('allow-scripts');
      frame.srcdoc = `<body>${code.map((c) => `<script>${c.replace(/<\/script/gi, '<\\/script')}</script>`).join('')}</body>`;
      document.body.append(frame);
    }, [sdk!, app!]);
    await page.frameLocator('iframe').getByRole('heading', { name: /^Good morning/ }).waitFor();
  });

  it('goes round: a link, a friend with notes, answers beside them, and a link that is off', async () => {
    const page = await owner();
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    // It says what is in it before anything leaves the page.
    await page.getByText(/sees 3 blocks and 13 rows from Deals and Companies/).waitFor();
    expect(await store.list()).toEqual([]);
    await page.getByRole('button', { name: 'Make a link' }).click();
    const url = await page.getByRole('textbox', { name: 'The link' }).inputValue();
    expect(url).toMatch(new RegExp(`^${node.url}/view/[A-Za-z0-9_-]{22}#[A-Za-z0-9_-]{43}$`));
    const id = (await store.list())[0]!.id;
    // The server holds nothing it could read, and never saw the key.
    const kept = JSON.stringify(await store.get(id));
    for (const word of ['Acme', 'Northbeam', 'Payments', url.split('#')[1]!]) expect(kept).not.toContain(word);

    const friend = await person(url);
    await friend.getByRole('heading', { name: 'Payments and dates' }).waitFor();
    expect(await friend.locator('main').innerText()).not.toContain('Show where');
    await friend.getByRole('button', { name: 'Add a note' }).click();
    await friend.locator('tbody tr').filter({ hasText: 'Acme Corp renewal' }).click();
    await friend.keyboard.type('Who is the decision maker?');
    await friend.keyboard.press('Enter');
    await friend.getByRole('button', { name: 'Send this note' }).click();
    await friend.getByRole('textbox', { name: 'Your name' }).fill('Maya');
    await friend.getByRole('button', { name: 'Send', exact: true }).click();
    await friend.getByText('Sent', { exact: true }).waitFor();
    // It is still there when the link is opened again.
    await friend.reload();
    await friend.getByText('Sent', { exact: true }).waitFor();

    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.getByText('Maya left 1 note.').waitFor();
    expect((await open(page)).notes).toMatchObject([{ by: 'Maya', about: 'Acme Corp renewal, $48,000, Priya Raman', state: 'draft' }]);
    // Fetching again brings nothing twice.
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.waitForTimeout(200);
    expect((await open(page)).notes).toHaveLength(1);
    await page.getByRole('button', { name: 'Answer this note' }).click();
    await page.getByRole('button', { name: 'Show them the answers' }).click();
    await page.waitForFunction(async (n) => {
      const all = await (window as unknown as Win).northbeam.openidiom.trail.entries();
      return all.filter((e) => e.type === 'share').length === n;
    }, 3);
    await friend.reload();
    await friend.getByText(/Dana Whitfield/).waitFor();

    await page.getByRole('button', { name: 'Turn the link off' }).click();
    await page.getByRole('button', { name: 'Make a link' }).waitFor();
    expect(await store.list()).toEqual([]);
    await friend.reload();
    await friend.getByText(/turned off or have ended/).waitFor();
    const trail = await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.trail.entries());
    expect(trail.filter((e) => e.type === 'share').map((e) => e.data.did)).toEqual(['made', 'notes', 'updated', 'stopped']);
    expect(JSON.stringify(trail)).not.toContain(url.split('#')[1]);
  }, 40_000);

  it('opens nothing with a key that is cut short or belongs to another view', async () => {
    const page = await owner();
    const url = await link(page);
    const cut = await person(url.slice(0, -4));
    await cut.getByText(/This link is not whole/).waitFor();
    const [front, key] = url.split('#') as [string, string];
    const other = await person(`${front}#${key[0] === 'A' ? 'B' : 'A'}${key.slice(1)}`);
    await other.getByText(/no view here any more/).waitFor();
  });

  it('only opens the box when it is asked for in words, and turns a link off with its view', async () => {
    const page = await owner();
    await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.ask('share this view with Sam', { via: 'typed' }));
    await page.getByRole('button', { name: 'Make a link' }).waitFor();
    const before = (await store.list()).length;
    await page.getByRole('button', { name: 'Make a link' }).click();
    await page.getByRole('textbox', { name: 'The link' }).waitFor();
    expect(await store.list()).toHaveLength(before + 1);
    await page.getByRole('button', { name: 'Remove from my views' }).click();
    await expect.poll(async () => (await store.list()).length).toBe(before);
  });

  it('has no button when the policy rules it out', async () => {
    const page = await owner();
    await page.getByRole('button', { name: 'Share', exact: true }).waitFor();
    await page.evaluate(async () => {
      const { openidiom } = (window as unknown as Win).northbeam;
      openidiom.setPolicy({ ...openidiom.policy, never: [...openidiom.policy.never, 'share_view'] });
      openidiom.slates!.close();
      await openidiom.ask('go back to my view', { via: 'typed' });
    });
    await page.getByRole('button', { name: 'Add a note' }).waitFor();
    expect(await page.getByRole('button', { name: 'Share', exact: true }).count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as Win).northbeam.openidiom.slates!.share())).toBe(false);
  });
});
