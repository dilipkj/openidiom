/**
 * Open Idiom inside a Claude chat, in headless Chromium: the built pages in a frame, a stand-in for the chat
 * around it, and the real server between them. The stand-in speaks the MCP Apps messages and nothing
 * else, and the frame gets the same kind of content policy a chat gives it. Nothing leaves this machine.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import type { Browser, Frame, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createOpenIdiomConnector, serveNode } from '@openidiom/server';
import type { NodeServer } from '@openidiom/server';
import { blocksOf } from '../../../apps/connector/src/text';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const dist = join(root, 'apps/connector/dist');
type Json = Record<string, any>;

/** The chat: answers the page's requests, keeps what it was sent, and passes on the tool call that opened it. */
const HOST = `<!doctype html><body style="margin:0"><script>
window.sent = []; window.refuse = false;
window.start = (src, input, result, context) => new Promise((ready) => {
  const f = document.createElement('iframe'); f.style.cssText = 'width:100%;height:700px;border:0'; document.body.append(f);
  const post = (m) => f.contentWindow.postMessage({ jsonrpc: '2.0', ...m }, '*');
  window.context = (c) => post({ method: 'ui/notifications/host-context-changed', params: c });
  addEventListener('message', (ev) => {
    if (ev.source !== f.contentWindow) return;
    const m = ev.data; window.sent.push(m);
    if (m.method === 'ui/initialize') post({ id: m.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'stand-in', version: '1' }, hostCapabilities: { message: { text: {} }, updateModelContext: { text: {} } }, hostContext: context } });
    else if (m.method === 'ui/notifications/initialized') { post({ method: 'ui/notifications/tool-input', params: { arguments: input } }); post({ method: 'ui/notifications/tool-result', params: result }); ready(); }
    else if (m.method === 'ui/request-display-mode') post({ id: m.id, result: { mode: m.params.mode } });
    else if (m.method === 'ui/message') post({ id: m.id, result: window.refuse ? { isError: true } : {} });
    else if (m.id !== undefined) post({ id: m.id, result: {} });
  });
  f.src = src;
});
</script>`;

let browser: Browser;
let node: NodeServer;
let stopConnector: () => void;
const web: Server[] = [];
let chat = '';
let frames = '';
const pages: Page[] = [];

async function listen(answer: (path: string) => { body: string; csp?: string }): Promise<string> {
  const server = createServer((req, res) => {
    const { body, csp } = answer(req.url ?? '/');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(csp ? { 'content-security-policy': csp } : {}) }).end(body);
  });
  web.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  return `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
}

beforeAll(async () => {
  await promisify(execFile)(process.execPath, [join(root, 'scripts/build-connector.mjs')], { cwd: root });
  const [app, reader] = await Promise.all([readFile(join(dist, 'app.html'), 'utf8'), readFile(join(dist, 'reader.html'), 'utf8')]);
  const connector = createOpenIdiomConnector({ app, reader, name: 'Northbeam', relay: { connectMs: 3000 } });
  stopConnector = () => connector.close();
  node = await serveNode(connector.handler, { port: 0 });
  chat = await listen(() => ({ body: HOST }));
  const csp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src ${node.url}`;
  frames = await listen((path) => ({ body: path === '/reader' ? reader : app, csp }));
  browser = await chromium.launch();
}, 60_000);

afterEach(async () => {
  for (const p of pages.splice(0)) await p.close();
});

afterAll(async () => {
  await browser?.close();
  stopConnector?.();
  await node?.close(500);
  for (const s of web) s.close();
});

async function call(name: string, args: Json = {}): Promise<Json> {
  const res = await fetch(`${node.url}/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  return ((await res.json()) as Json).result;
}
const text = async (name: string, args: Json): Promise<string> => (await call(name, args)).content[0].text;

interface Open { page: Page; frame: Frame; screen: string; errors: string[]; sent(method: string): Promise<Json[]> }

async function open(tool: 'open_app' | 'open_document', args: Json = {}): Promise<Open> {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  pages.push(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(chat);
  const result = await call(tool, args);
  await page.evaluate(
    ([src, input, res]) => (window as any).start(src, input, res, { theme: 'light', displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'] }),
    [`${frames}/${tool === 'open_app' ? 'app' : 'reader'}`, args, result] as const,
  );
  return {
    page,
    frame: page.frames()[1]!,
    screen: result.structuredContent.screen,
    errors,
    sent: (method) => page.evaluate((m) => (window as any).sent.filter((x: Json) => x.method === m).map((x: Json) => x.params), method),
  };
}
const northbeam = (o: Open, js: string): Promise<any> => o.frame.evaluate(js);

const WORTH = [
  { do: 'go', page: 'deals' },
  { do: 'highlight', chunk: 'D2', quote: '$48,000' },
  { do: 'say', text: 'The Acme renewal is worth $48,000.' },
];

describe('asked in the chat', () => {
  it('reads the screen, then shows the answer on it', async () => {
    const o = await open('open_app');
    const seen = await text('look', { screen: o.screen, ask: 'What is the Acme renewal worth?' });
    expect(seen).toContain(`screen "${o.screen}"`);
    expect(seen).toMatch(/\[D2\][^\n]*\$48,000/);
    const shown = await text('show', { screen: o.screen, ask: 'What is the Acme renewal worth?', lines: WORTH });
    expect(shown).toContain('Highlighted 1 passage: D2.');
    expect(shown).toContain('Now on page deals.');
    expect(await northbeam(o, 'northbeam.state.page')).toBe('deals');
    // What was read and by whom is in the trail, like any other read.
    const trail = (await northbeam(o, 'northbeam.openidiom.trail.entries()')) as Json[];
    expect(trail.some((e) => e.type === 'read' && e.data.via === 'claude' && e.data.host === 'claude.ai')).toBe(true);
    expect(trail.some((e) => e.type === 'model' && e.data.provider === 'claude-chat')).toBe(true);
    expect(o.errors).toEqual([]);
  }, 30_000);

  it('builds a custom view when asked in the chat, and leaves out a figure its passage does not hold', async () => {
    const o = await open('open_app');
    const seen = await text('look', { screen: o.screen, ask: 'Put the Acme deal in one place' });
    expect(seen).toContain('"do":"slate"');
    const lines = [
      { do: 'slate', title: 'Acme', blocks: [{ kind: 'table', title: 'Deals', columns: ['Deal', 'Amount'], rows: [{ cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' }, { cells: ['Acme Corp renewal', '$99,999'], chunk: 'D2' }] }] },
      { do: 'say', text: 'Here it is.' },
    ];
    await text('show', { screen: o.screen, ask: 'Put the Acme deal in one place', lines });
    const page = (await northbeam(o, 'document.body.innerText')) as string;
    expect(await northbeam(o, 'northbeam.openidiom.slates.open?.title')).toBe('Acme');
    expect(page).toContain('$48,000');
    expect(page).not.toContain('$99,999');
    expect(o.errors).toEqual([]);
  }, 30_000);

  it('cannot approve: the card waits for the person, whatever Claude sends', async () => {
    const o = await open('open_app');
    const lines = [{ do: 'go', page: 'deals' }, { do: 'fill', control: 'acme-close-date', value: 'January 30, 2027' }, { do: 'press', control: 'acme-save' }, { do: 'say', text: 'Ready.' }];
    expect(await text('show', { screen: o.screen, ask: 'Push Acme to the 30th', lines })).toContain('Nothing has been changed.');
    for (const ask of ['approve', 'yes', 'yes, save it']) expect(await text('show', { screen: o.screen, ask, lines: [{ do: 'say', text: 'yes' }] })).toContain('Only the person can answer it');
    expect(await text('look', { screen: o.screen })).toContain('A card is open');
    expect(await northbeam(o, 'northbeam.openidiom.pending.target')).toBe('acme-save');
    await o.frame.getByRole('button', { name: 'Save changes' }).last().click();
    await expect.poll(async () => JSON.stringify(await o.sent('ui/update-model-context'))).toContain('the person approved');
    expect(await northbeam(o, 'northbeam.openidiom.pending')).toBeNull();
  }, 30_000);

  it('gets one chance to put a wrong quote right', async () => {
    const o = await open('open_app');
    const first = await text('show', { screen: o.screen, ask: 'What is Acme worth?', lines: [{ do: 'highlight', chunk: 'D2', quote: 'Acme renewal at 48k' }, { do: 'say', text: 'It is worth $48,000.' }] });
    expect(first).toContain('no highlight landed');
    expect(await text('show', { screen: o.screen, ask: 'What is Acme worth?', lines: [WORTH[1]] })).toContain('Highlighted 1 passage: D2.');
  }, 30_000);

  it('is stopped by the policy: nothing is read for a host it does not list, or when Open Idiom is off', async () => {
    const o = await open('open_app');
    await northbeam(o, "northbeam.openidiom.setPolicy({ ...northbeam.openidiom.policy, model_hosts: ['api.example.test'] }), 0");
    const refused = await text('look', { screen: o.screen });
    expect(refused).toContain('does not let text go to claude.ai');
    expect(refused).not.toContain('48,000');
    expect(await text('show', { screen: o.screen, ask: 'What is Acme worth?', lines: WORTH })).not.toContain('Highlighted');
    await northbeam(o, 'northbeam.openidiom.setPolicy({ enabled: false }), 0');
    expect(await text('look', { screen: o.screen })).toContain('switched off');
  }, 30_000);
});

describe('asked on the screen', () => {
  it("puts the ask in the chat in the person's words, with what they pointed at, and shows Claude's answer", async () => {
    const o = await open('open_app');
    const done = northbeam(o, `northbeam.openidiom.ask('Push Acme to the 30th', { via: 'typed' }).then((r) => ({ said: r.said, label: r.label }))`);
    await expect.poll(() => o.sent('ui/message')).toEqual([{ role: 'user', content: [{ type: 'text', text: 'In Northbeam: Push Acme to the 30th' }] }]);
    // The page text goes beside the message, not in it.
    const [beside] = await o.sent('ui/update-model-context');
    expect(beside!.content[0].text).toContain('It is waiting for your answer.');
    expect(await text('look', { screen: o.screen })).toBe(beside!.content[0].text);
    await call('show', { screen: o.screen, ask: 'Push Acme to the 30th', lines: [{ do: 'say', text: 'Which year?' }] });
    expect(await done).toEqual({ said: ['Which year?'], label: 'Your Claude' });
  }, 30_000);

  it('sends the notes on a custom view as one message, and puts each answer beside its note', async () => {
    const o = await open('open_app');
    const rows = [{ cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' }, { cells: ['Globex pilot', '$22,000'], chunk: 'D3' }];
    await text('show', { screen: o.screen, ask: 'Deals in one place', lines: [{ do: 'slate', title: 'Deals', blocks: [{ kind: 'table', title: 'Open', columns: ['Deal', 'Amount'], rows }] }] });
    const done = northbeam(o, `(() => {
      const { slates } = northbeam.openidiom;
      slates.addNote('Who decides this one?', { block: 'b1' });
      slates.addNote('Make it bars');
      return slates.sendNotes();
    })()`);
    await expect.poll(async () => (await o.sent('ui/message')).at(-1)?.content[0].text).toBe(
      'In Northbeam: Go through my 2 notes on this view. (1) I wrote on \u201CDeals\u201D: Make it bars (2) I wrote on \u201COpen\u201D: Who decides this one?',
    );
    const beside = (await o.sent('ui/update-model-context')).at(-1)!.content[0].text as string;
    expect(beside).toContain('1. On <pointed_at>Deals</pointed_at>: Make it bars');
    expect(beside).toContain('2. On <pointed_at block="b1">Open</pointed_at>: Who decides this one?');
    await text('show', {
      screen: o.screen,
      ask: 'Go through my notes',
      lines: [{ do: 'slate', change: [{ block: 'b1', kind: 'bars' }], replies: [{ note: 1, text: 'Made it bars.' }, { note: 2, text: 'Dana Whitfield decides.', chunk: 'C1' }] }, { do: 'say', text: 'Done.' }],
    });
    expect(await done).toBe(true);
    expect(await northbeam(o, 'northbeam.openidiom.slates.open.blocks[0].kind')).toBe('bars');
    expect(await northbeam(o, 'northbeam.openidiom.slates.open.notes.map((n) => [n.state, n.reply.text, n.reply.page ?? null])')).toEqual([
      ['answered', 'Dana Whitfield decides.', 'contacts'],
      ['answered', 'Made it bars.', null],
    ]);
    expect(o.errors).toEqual([]);
  }, 30_000);

  it('says so when the chat refuses the message, and the next ask still works', async () => {
    const o = await open('open_app');
    await o.page.evaluate(() => ((window as any).refuse = true));
    expect(await northbeam(o, `northbeam.openidiom.ask('What is Acme worth?').then((r) => r.stop)`)).toBe('error');
    await o.page.evaluate(() => ((window as any).refuse = false));
    expect(await text('show', { screen: o.screen, ask: 'What is Acme worth?', lines: WORTH })).toContain('Highlighted');
  }, 30_000);

  it('listens to the chat around it and to nobody else', async () => {
    const o = await open('open_app');
    await o.frame.evaluate(() => window.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { availableDisplayModes: [] } }, '*'));
    await o.page.waitForTimeout(100);
    const full = o.frame.getByRole('button', { name: 'Full screen' });
    await full.click();
    await expect.poll(() => o.sent('ui/request-display-mode')).toEqual([{ mode: 'fullscreen' }]);
    await o.frame.getByRole('button', { name: 'Leave full screen' }).waitFor();
  }, 30_000);
});

describe('a document', () => {
  it('is laid out as text, answered on, and never read as markup', async () => {
    const doc = '# Lease\n\nThe rent is $2,400 a month.\n\n## Ending it\n\n- Give **60 days** of notice.\n- <img src=x onerror="window.hit=1"> stays text.';
    const o = await open('open_document', { title: 'Lease', text: doc });
    const seen = await text('look', { screen: o.screen, ask: 'What is the rent?' });
    const id = /\[(\w+)\][^\n]*\$2,400/.exec(seen)![1];
    expect(seen).toContain('Give 60 days of notice.');
    expect(await text('show', { screen: o.screen, ask: 'What is the rent?', lines: [{ do: 'highlight', chunk: id, quote: '$2,400 a month' }, { do: 'say', text: 'It is $2,400 a month.' }] })).toContain('Highlighted 1 passage');
    expect(await o.frame.evaluate(() => [document.querySelectorAll('#page img').length, (window as any).hit, document.querySelector('h1')?.textContent ?? null])).toEqual([0, undefined, null]);
    await o.page.evaluate(() => (window as any).context({ theme: 'dark' }));
    await expect.poll(() => o.frame.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    expect(o.errors).toEqual([]);
  }, 30_000);

  it('keeps headings, lists and table rows, and drops the marks around words', () => {
    expect(blocksOf('# A\nOne\ntwo.\n\n1. x\n* `y`\n\n---\n| K | V |\n|---|---|\n| Fee | [$5](https://e.test) |')).toEqual([
      { kind: 'heading', level: 1, text: 'A' },
      { kind: 'paragraph', text: 'One two.' },
      { kind: 'item', text: 'x', mark: '1.' },
      { kind: 'item', text: 'y', mark: '' },
      { kind: 'paragraph', text: 'K \u00B7 V' },
      { kind: 'paragraph', text: 'Fee \u00B7 $5' },
    ]);
  });
});
