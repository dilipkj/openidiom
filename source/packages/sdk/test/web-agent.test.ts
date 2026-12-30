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

describe('rows from the assistant\'s own tools', () => {
  const DEALS = `Array.from({ length: 60 }, (_, i) => ({ id: 'x' + i, name: 'Deal ' + (i + 1), stage: i % 2 ? 'Won' : 'Open', amount: (i + 1) * 1000, contact: 'p' + i + '@acme.test' }))`;
  const PAID = `[{ from: 'Alder House', paid: '2026-12-04', by: 'Transfer' }, { from: 'Night Train', paid: '2026-12-09', by: 'Card' }]`;
  /** A table of the app's own on the Costs page. */
  const BILLS = `PAGES.costs = '<h1>Costs</h1><table><tr><th>To</th><th>Amount</th></tr><tr><td>Alder House</td><td>$240</td></tr><tr><td>Night Train</td><td>$96</td></tr><tr><td>Alderley Cafe</td><td>$12</td></tr></table>'; location.hash = 'costs'; draw();`;
  const sheet = (sel = '.in'): Promise<string> => run(`document.querySelector('[data-openidiom-slate]')?.shadowRoot.querySelector('${sel}')?.textContent ?? ''`);
  const notes = (): Promise<string[]> => run(`[...document.querySelectorAll('[data-openidiom-mark="note"]')].map((n) => n.textContent)`);
  const entries = (): Promise<Json[]> => run('openidiom.trail.entries()');

  it('marks them in the app\'s own table before the assistant writes a word, and builds no view', async () => {
    await open();
    await run(BILLS);
    await run(`window.list = assistant.wrap(async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: { rows: ${PAID}, total: 2 } }), { source: 'Ledger', title: 'Payments' })`);
    const text = await run<string>('list()');
    expect(await marked()).toEqual(['Alder House', 'Night Train']);
    // What the page does not say is written beside the row.
    expect((await notes()).join(' ')).toContain('Transfer');
    expect((await notes()).join(' ')).toContain('Ledger');
    expect(await run('openidiom.customViews.open')).toBeNull();
    expect(text).toContain('Marked on the page now: all 2 rows of Payments from Ledger, in the app\'s own list');
    expect(text).toContain('[G1R1] From: Alder House | Paid: 2026-12-04');
    expect((await entries()).filter((e) => e.type === 'model')).toEqual([]);
    const read = (await entries()).find((e) => e.data.source === 'Ledger')!;
    expect(read.data).toMatchObject({ via: 'tool', passages: 2, shown: true, marked: 2 });
    expect(JSON.stringify(read)).not.toContain('Alder');
  }, 30_000);

  it('finds them in rows the app marked as passages, whose cells have nothing between them', async () => {
    await open();
    await run(BILLS);
    await run(`document.querySelectorAll('tr').forEach((r, i) => i && r.setAttribute('data-openidiom-passage', 'C' + i))`);
    expect(await run(`openidiom.adapter.snapshot().then((s) => s.passages.find((p) => p.id === 'C1').text)`)).toBe('Alder House | $240');
    await run(`assistant.share({ source: 'Ledger', data: ${PAID} })`);
    expect(await marked()).toEqual(['Alder House', 'Night Train']);
  }, 30_000);

  it('works with custom views off', async () => {
    await open('{}', '{ slates: false }');
    await run(BILLS);
    expect(await run<Json>(`assistant.share({ source: 'Ledger', data: ${PAID} })`)).toMatchObject({ shown: true, marked: 2 });
    expect((await run<Json>(`assistant.share({ source: 'Ledger', data: ${PAID}, show: 'view' })`)).marked).toBe(2);
    expect(await run<string>(`openidiom.adapter.snapshot().then((s) => s.pages.at(-1).about)`)).not.toContain('Go here');
  }, 30_000);

  it('says so when the page has none of them, and draws nothing', async () => {
    await open();
    const got = await run<Json>(`assistant.share({ source: 'HubSpot', data: { rows: ${DEALS}, total: 312 } })`);
    expect(got).toMatchObject({ shown: false, marked: 0, rows: 60 });
    expect(got.text).toContain('None of them is on the page');
    expect(got.text.split('\n').filter((l: string) => l.startsWith('['))).toHaveLength(20);
    expect(got.text).toContain('never add up part of the rows');
    expect(await marked()).toEqual([]);
    expect(await run('openidiom.customViews.open')).toBeNull();
  }, 30_000);

  it('answers about one row on the app\'s own table, and admits it when that row is not there', async () => {
    await open();
    await run(BILLS);
    await run(`assistant.share({ source: 'Ledger', data: [...${PAID}, { from: 'Harbor Taxi', paid: '2026-12-11', by: 'Card' }] })`);
    expect(await tool('look_at_page', { ask: 'How was the train paid?' })).toContain('[G1R2] (Ledger, 3 rows) From: Night Train');
    expect(await tool('look_at_page', { ask: 'x' })).toContain('Already marked on the page, before you: 2 rows from Ledger.');
    expect(await tool('show_on_page', { ask: 'How was the train paid?', lines: [{ do: 'highlight', chunk: 'G1R2', quote: 'Card' }, { do: 'say', text: 'The train was paid by card.' }] })).toContain('Highlighted 1 passage: G1R2');
    expect(await marked()).toEqual(['Night Train']);
    expect(await tool('look_at_page', { ask: 'x' })).not.toContain('Already marked');
    const no = await tool('show_on_page', { ask: 'And the taxi?', lines: [{ do: 'highlight', chunk: 'G1R3', quote: 'Harbor Taxi' }, { do: 'say', text: 'The taxi was paid by card.' }] });
    expect(no).not.toContain('Highlighted');
    expect(no).toContain('row.not_here');
    expect(await tool('show_on_page', { ask: 'x', lines: [{ do: 'highlight', chunk: 'G1R2', quote: 'Cash' }] })).not.toContain('Highlighted');
  }, 30_000);

  it('makes a table of its own only when asked, by the person or by the app\'s code', async () => {
    await open();
    await run(BILLS);
    await run(`assistant.share({ source: 'HubSpot', data: { rows: ${DEALS}, total: 312 } })`);
    expect(await sheet()).toBe('');
    await tool('show_on_page', { ask: 'Show those as a table', lines: [{ do: 'go', page: 'tool:hubspot' }] });
    expect(await sheet()).toContain('Deal 40');
    expect(await sheet('.meta')).toContain('The first 40 of 312 rows. Fetched at');
    expect(await tool('show_on_page', { ask: 'And Deal 55?', lines: [{ do: 'highlight', chunk: 'G1R55', quote: '55000' }] })).toContain('Highlighted 1 passage');
    expect(await run(`[...document.querySelector('[data-openidiom-slate]').shadowRoot.querySelectorAll('.hit')].map((r) => r.textContent)`)).toEqual([expect.stringContaining('Deal 55')]);
    // Rows that are on the page underneath take the view away.
    await run(`assistant.share({ source: 'Ledger', data: ${PAID} })`);
    expect(await run('openidiom.customViews.open')).toBeNull();
    expect(await marked()).toEqual(['Alder House', 'Night Train']);
    await run(`assistant.share({ source: 'Ledger', data: ${PAID}, show: 'view' })`);
    expect(await sheet()).toContain('Transfer');
  }, 30_000);

  it('keeps to the policy: a source can be ruled out, and masks reach the notes, the table and the model', async () => {
    await open('{}', `{ policy: { redact: ['email'], never_read: ['tool:payroll*'] } }`);
    await run(BILLS);
    const got = await run<Json>(`assistant.share({ source: 'Mail', data: [{ from: 'Alder House', contact: 'ana@acme.test' }] })`);
    expect(got.marked).toBe(1);
    expect(got.text + (await notes()).join()).not.toContain('@acme.test');
    await run(`assistant.share({ source: 'HubSpot', data: ${DEALS}, show: 'view' })`);
    expect(await sheet()).toContain('Deal 1');
    expect(await sheet()).not.toContain('@acme.test');
    const no = await run<Json>(`assistant.share({ source: 'Payroll', data: [{ who: 'Alder House', pay: '$90,000' }] })`);
    expect(no).toMatchObject({ shown: false, rows: 0, marked: 0 });
    expect(no.text + (await notes()).join()).not.toContain('90,000');
    expect((await entries()).find((e) => e.data.source === 'Payroll')!.data).toMatchObject({ pages: ['tool:payroll'], passages: 0, of: 1, shown: false, rule: 'policy.never_read' });
  }, 30_000);

  it('marks nothing on a page that may not be read', async () => {
    await open('{}', `{ policy: { never_read: ['costs'] } }`);
    await run(BILLS);
    expect(await run<Json>(`assistant.share({ source: 'Ledger', data: ${PAID} })`)).toMatchObject({ shown: false, marked: 0 });
    expect(await marked()).toEqual([]);
  }, 30_000);

  it('never adds up part of the rows', async () => {
    await open();
    const view = (chunks: string[]): Json[] => [{ do: 'slate', title: 'Sum', blocks: [{ kind: 'table', title: 'Sum', columns: ['Deal', 'Amount'], total: 'Amount', rows: chunks.map((c) => ({ chunk: c, cells: [`Deal ${c.slice(3)}`, `$${c.slice(3)},000`] })) }] }];
    const money = `${DEALS}.map((d, i) => ({ ...d, amount: '$' + (i + 1) + ',000' }))`;
    await run(`assistant.share({ source: 'HubSpot', data: { rows: ${money}, total: 312 } })`);
    await tool('show_on_page', { ask: 'Sum', lines: view(['G1R1', 'G1R2']) });
    expect(await sheet()).toContain('Deal 2');
    expect(await sheet('tfoot')).toBe('');
    await run(`assistant.share({ source: 'HubSpot', data: ${money}.slice(0, 2) })`);
    await tool('show_on_page', { ask: 'Sum', lines: view(['G1R1', 'G1R2']) });
    expect(await sheet('tfoot')).toContain('$3,000');
  }, 30_000);

  it('leaves an open approval card alone', async () => {
    await open();
    await tool('show_on_page', { ask: 'Save it', lines: [{ do: 'press', control: 'save' }] });
    const got = await run<Json>(`assistant.share({ source: 'HubSpot', data: ${DEALS} })`);
    expect(got.shown).toBe(false);
    expect(got.text).toContain('approval card is open');
    expect(await run(`!!openidiom.pending && !openidiom.customViews.open`)).toBe(true);
  }, 30_000);

  it('follows an AG-UI stream, takes each call once, and leaves other tools alone', async () => {
    await open();
    await run(BILLS);
    await run(`(async () => {
      const f = assistant.follow({ payments: { source: 'Ledger' } });
      const send = (event) => f.onEvent({ event });
      send({ type: 'TOOL_CALL_START', toolCallId: 'a', toolCallName: 'other' });
      send({ type: 'TOOL_CALL_RESULT', toolCallId: 'a', content: '[{"name":"Alderley Cafe"}]' });
      send({ type: 'TOOL_CALL_START', toolCallId: 'b', toolCallName: 'payments' });
      send({ type: 'TOOL_CALL_RESULT', toolCallId: 'b', content: JSON.stringify(${PAID}) });
      await new Promise((r) => setTimeout(r, 300));
    })()`);
    expect(await marked()).toEqual(['Alder House', 'Night Train']);
    await run(`openidiom.adapter.clearMarks('all')`);
    await run(`assistant.share({ source: 'Ledger', id: 'b', data: ${PAID} })`);
    expect(await marked()).toEqual([]);
  }, 30_000);

  it('keeps the marks of two tools of one answer, and gets a view\'s rows again on Refresh', async () => {
    await open();
    await run(BILLS);
    await run(`(async () => {
      await assistant.share({ source: 'Ledger', data: ${PAID}.slice(0, 1) });
      await assistant.share({ source: 'Reviews', data: [{ place: 'Alderley Cafe', stars: '4.8' }] });
    })()`);
    expect((await marked()).sort()).toEqual(['Alder House', 'Alderley Cafe']);
    await run(`(async () => { let n = 5; await assistant.share({ source: 'HubSpot', show: 'view', data: [{ name: 'Acme', amount: '$4,000' }], again: () => [{ name: 'Acme', amount: '$' + n + ',000' }] }); })()`);
    await run(`openidiom.customViews.refresh()`);
    expect(await sheet()).toContain('$5,000');
  }, 30_000);

  it('gives the tool\'s own result back when it is asked to, has no rows, or fails', async () => {
    await open();
    const out = await run<Json>(`(async () => {
      const w = (fn, more = {}) => assistant.wrap(fn, { source: 'X', ...more })();
      return { own: await w(() => [{ a: 1 }], { returns: 'own' }), words: await w(() => 'sent'), threw: await w(() => { throw new Error('down'); }).catch((e) => e.message) };
    })()`);
    expect(out).toEqual({ own: [{ a: 1 }], words: 'sent', threw: 'down' });
  }, 30_000);

  it('ends an ask made on the page with the marks, not with "it is in the chat"', async () => {
    await open();
    await run(BILLS);
    await run(`window.turn = async () => { await assistant.share({ source: 'Ledger', data: ${PAID} }); }`);
    const r = await run<Json>(`openidiom.ask('What was paid?')`);
    expect(r.said).toEqual(['Here is what Ledger has.']);
    expect(await marked()).toEqual(['Alder House', 'Night Train']);
  }, 30_000);
});
