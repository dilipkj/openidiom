/**
 * Open Idiom with an assistant the app already has, in headless Chromium. The page has its own small chat: a
 * stand-in assistant that gets the person's messages and the two tools, and calls them as a script says.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error A build script with no types.
import { buildAssistantScripts, agentScript } from '../../../scripts/build-connector.mjs';
// @ts-expect-error A build script with no types.
import { buildSdk } from '../../../scripts/build-sdk.mjs';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
type Json = Record<string, any>;

const APP = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Trips</title><body>
<nav><a href="#trip">Trip</a> <a href="#costs">Costs</a></nav><main></main>
<script src="/openidiom.js"></script><script src="/openidiom-agent.js"></script><script>
const PAGES = {
  trip: '<h1>Trip</h1><p id="stay">The hotel is the Alder House, two nights.</p><label>Nights <input id="nights" value="2"></label><button id="save">Save trip</button>',
  costs: '<h1>Costs</h1><p id="deposit">The hotel deposit of $240 is due on March 3, 2027.</p><p id="train">The train is $96 and is paid.</p>',
};
const at = () => location.hash.slice(1) || 'trip';
const draw = () => { document.querySelector('main').innerHTML = PAGES[at()]; const b = document.querySelector('#save'); if (b) b.onclick = () => { window.saved = document.querySelector('#nights').value; }; };
addEventListener('hashchange', draw); draw();
const read = (page) => { const d = document.createElement('div'); d.innerHTML = PAGES[page]; return [...d.querySelectorAll('p')].map((p, i) => ({ id: page[0].toUpperCase() + (i + 1), text: p.textContent, heading: page })); };

window.inbox = []; window.decisions = []; window.turn = null;
window.start = (opts = {}, init = {}) => {
  const assistant = window.assistant = OpenIdiomAgent.connect({
    host: 'api.trips.test', name: 'Trips',
    send: (m) => { inbox.push(m); return window.turn ? window.turn(m) : undefined; },
    onDecision: (t) => decisions.push(t), ...opts,
  });
  const openidiom = window.openidiom = OpenIdiom.init({
    pages: [{ id: 'trip', name: 'Trip' }, { id: 'costs', name: 'Costs' }], current: at, read,
    go: (p) => { location.hash = p; },
    controls: [
      { id: 'nights', page: 'trip', kind: 'field', label: 'Nights', risk: 'runs', el: '#nights' },
      { id: 'save', page: 'trip', kind: 'button', label: 'Save trip', risk: 'asks', el: '#save' },
    ],
    slates: true, welcome: false, voice: { speak: false }, provider: () => assistant.provider, ...init,
  });
  assistant.attach(openidiom);
};
window.tool = (name, args) => assistant.tools.find((t) => t.name === name).run(args);
</script></body></html>`;

let browser: Browser;
let server: Server;
let url = '';
let page: Page;

beforeAll(async () => {
  await buildSdk({ quiet: true });
  await buildAssistantScripts();
  const files: Record<string, string> = { '/openidiom.js': await readFile(join(root, 'packages/sdk/dist/openidiom.js'), 'utf8'), '/openidiom-agent.js': await readFile(agentScript, 'utf8') };
  server = createServer((req, res) => {
    const js = files[req.url ?? ''];
    res.writeHead(200, { 'content-type': js ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' }).end(js ?? APP);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  url = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}/`;
  browser = await chromium.launch();
}, 60_000);
afterEach(() => page?.close());
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const run = <T = any>(js: string): Promise<T> => page.evaluate(js) as Promise<T>;
const tool = (name: string, args: Json): Promise<string> => page.evaluate(([n, a]) => (window as any).tool(n, a), [name, args] as const);
async function open(opts = '{}', init = '{}'): Promise<void> {
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(url);
  await run(`start(${opts}, ${init})`);
}
const marked = (): Promise<string[]> => run(`[...(CSS.highlights.get('openidiom-hl') ?? [])].map(String)`);
const DUE = [{ do: 'go', page: 'costs' }, { do: 'highlight', chunk: 'C1', quote: '$240 is due on March 3, 2027' }, { do: 'say', text: 'It is due March 3.' }];

describe('asked in the assistant\'s own chat', () => {
  it('reads the page, then answers on it, with no other model called', async () => {
    await open();
    const seen = await tool('look_at_page', { ask: 'When is the deposit due?' });
    expect(seen).toContain('Answer with the show_on_page tool');
    expect(seen).toContain('[C1]');
    const shown = await tool('show_on_page', { ask: 'When is the deposit due?', lines: DUE });
    expect(shown).toContain('Said: "It is due March 3."');
    expect(shown).toContain('Highlighted 1 passage: C1.');
    expect(await marked()).toEqual(['$240 is due on March 3, 2027']);
    const trail = await run<Json[]>('openidiom.trail.entries()');
    expect(trail.some((e) => e.type === 'read' && e.data.host === 'api.trips.test' && e.data.via === 'assistant')).toBe(true);
    expect(trail.filter((e) => e.type === 'model').map((e) => e.data.provider)).toEqual(['assistant']);
    expect(await run('inbox.length')).toBe(0);
  }, 30_000);

  it('takes the lines as objects, as text, or as one text, and says so when there are none', async () => {
    await open();
    for (const lines of [DUE, DUE.map((l) => JSON.stringify(l)), JSON.stringify(DUE), DUE.map((l) => JSON.stringify(l)).join('\n')]) {
      await run(`location.hash = 'trip'`);
      expect(await tool('show_on_page', { ask: 'When is the deposit due?', lines })).toContain('Highlighted 1 passage: C1.');
    }
    for (const args of [{}, { ask: 'x', lines: 'hello' }, { ask: 'x', lines: [4, null] }]) expect(await tool('show_on_page', args)).toContain('Nothing was shown. lines has to be a list');
  }, 30_000);

  it('builds a custom view, and leaves out a figure that is not in the app', async () => {
    await open();
    const rows = [{ chunk: 'C1', cells: ['Hotel deposit', '$240'] }, { chunk: 'C2', cells: ['Train', '$96'] }, { chunk: 'C2', cells: ['Train', '$999'] }];
    expect(await tool('show_on_page', { ask: 'Put the costs in one place', lines: [{ do: 'slate', title: 'Costs', blocks: [{ kind: 'table', title: 'All', columns: ['What', 'Amount'], rows }] }] })).toContain('Made 1 view.');
    const text = await run<string>(`document.querySelector('[data-openidiom-slate]').shadowRoot.querySelector('.in').textContent`);
    expect(text).toContain('$240');
    expect(text).not.toContain('$999');
  }, 30_000);

  it('cannot approve: only a press on the card saves, and the assistant hears how it went', async () => {
    await open();
    const lines = [{ do: 'fill', control: 'nights', value: '3' }, { do: 'press', control: 'save' }];
    expect(await tool('show_on_page', { ask: 'Make it three nights', lines })).toContain('Nothing has been changed.');
    for (const ask of ['approve', 'yes', 'yes, save it']) expect(await tool('show_on_page', { ask, lines: [{ do: 'say', text: 'yes' }] })).toContain('Only the person can answer it');
    expect(await run('window.saved')).toBeUndefined();
    await page.getByRole('button', { name: 'Save trip' }).last().click();
    await expect.poll(() => run('window.saved')).toBe('3');
    await expect.poll(() => run('decisions')).toEqual([expect.stringMatching(/^the person approved "Save trip/)]);
  }, 30_000);

  it('reads nothing for a host the policy does not list', async () => {
    await open('{}', `{ policy: { model_hosts: ['other.test'] } }`);
    const refused = await tool('look_at_page', { ask: 'When is the deposit due?' });
    expect(refused).toContain('does not let text go to api.trips.test');
    expect(refused).not.toContain('$240');
    await tool('show_on_page', { ask: 'When is the deposit due?', lines: DUE });
    expect(await marked()).toEqual([]);
  }, 30_000);
});

describe('asked on the page', () => {
  it('goes to the assistant as the person\'s message, with the page beside it, and the answer lands on the page', async () => {
    await open();
    const done = run(`openidiom.ask('When is the deposit due?', { via: 'typed' }).then((r) => ({ said: r.said, label: r.label }))`);
    await expect.poll(() => run('inbox.map((m) => m.text)')).toEqual(['In Trips: When is the deposit due?']);
    expect(await run('inbox[0].context')).toContain('[C1]');
    await tool('show_on_page', { ask: 'When is the deposit due?', lines: [{ do: 'say', text: 'March 3.' }] });
    expect(await done).toEqual({ said: ['March 3.'], label: 'Your assistant' });
  }, 30_000);

  it('stops waiting when the assistant ends its turn in the chat instead', async () => {
    await open();
    await run('window.turn = () => new Promise((r) => setTimeout(r, 200))');
    expect(await run(`openidiom.ask('Tell me a joke', { via: 'typed' }).then((r) => [r.stop, r.said])`)).toEqual(['end', ['The answer is in the chat.']]);
    // And a turn that does answer on the page is not cut off by its own end.
    await run(`location.hash = 'trip'; window.turn = async () => { await tool('look_at_page', { ask: 'x' }); await tool('show_on_page', { ask: 'x', lines: ${JSON.stringify(DUE)} }); }`);
    expect(await run(`openidiom.ask('When is the deposit due?', { via: 'typed' }).then((r) => r.said)`)).toEqual(['It is due March 3.']);
    expect(await marked()).toEqual(['$240 is due on March 3, 2027']);
  }, 30_000);

  it('says so when the assistant fails, and the next ask still works', async () => {
    await open();
    await run(`window.turn = () => Promise.reject(new Error('down'))`);
    expect(await run(`openidiom.ask('When is the deposit due?', { via: 'typed' }).then((r) => r.stop)`)).toBe('error');
    expect(await tool('show_on_page', { ask: 'When is the deposit due?', lines: DUE })).toContain('Highlighted 1 passage');
  }, 30_000);

  it('can keep its own model for asks on the page, when the assistant takes none', async () => {
    await open('{ send: undefined }', `{ provider: () => (assistant.answering ? assistant.provider : OpenIdiom.mock(() => ['{"do":"say","text":"From my own model."}'])) }`);
    expect(await run(`openidiom.ask('When is the deposit due?', { via: 'typed' }).then((r) => r.said)`)).toEqual(['From my own model.']);
    expect(await tool('show_on_page', { ask: 'When is the deposit due?', lines: DUE })).toContain('Said: "It is due March 3."');
  }, 30_000);
});
