/** The Claude connector: the MCP messages, the screen's stream and what each side is refused. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createOpenIdiomConnector, serveNode, withConnector } from '@openidiom/server';
import type { ConnectorOptions, NodeServer } from '@openidiom/server';
import { startFromEnv } from '../src/start';
import { waitFor } from './helpers';

type Json = Record<string, any>;
const closers: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function start(extra: Partial<ConnectorOptions> = {}): Promise<{ url: string; node: NodeServer; log: string[]; relay: { size: number } }> {
  const log: string[] = [];
  const connector = createOpenIdiomConnector({ app: '<!doctype html><p>app</p>', reader: '<!doctype html><p>reader</p>', name: 'Test CRM', about: 'Deals.', secret: 'test-secret-not-real', relay: { answerMs: 300, connectMs: 60 }, log: (l) => log.push(l), ...extra });
  const node = await serveNode(withConnector(async () => new Response('the app'), connector), { port: 0 });
  closers.push(() => node.close(500), () => connector.close());
  return { url: node.url, node, log, relay: connector.relay };
}

async function rpc(url: string, method: string, params: Json = {}, id: unknown = 1): Promise<Json> {
  const res = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}
const call = async (url: string, name: string, args: Json = {}): Promise<Json> => (await rpc(url, 'tools/call', { name, arguments: args })).result;

/** What the page in the chat does: holds the stream open and answers what comes. */
async function screen(at: string, key: string, onCall: (m: Json) => string | null): Promise<{ status: number; close(): void; seen: Json[] }> {
  const ctl = new AbortController();
  const seen: Json[] = [];
  const res = await fetch(at, { headers: { authorization: `Bearer ${key}` }, signal: ctl.signal });
  closers.push(() => ctl.abort());
  if (res.ok && res.body) {
    void (async () => {
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += value;
        const events = buffer.split('\n\n');
        buffer = events.pop()!;
        for (const e of events.filter((x) => x.startsWith('data: '))) {
          const m = JSON.parse(e.slice(6)) as Json;
          seen.push(m);
          const text = onCall(m);
          if (text !== null) await fetch(at, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ call: m.call, text }) });
        }
      }
    })().catch(() => undefined);
  }
  return { status: res.status, close: () => ctl.abort(), seen };
}

describe('the MCP side', () => {
  it('says hello, lists its tools and hands over the pages with a policy that names only this server', async () => {
    const { url } = await start();
    const hello = (await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result;
    expect(hello).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'openidiom' }, capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } });
    expect((await rpc(url, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25');

    const { tools } = (await rpc(url, 'tools/list')).result as { tools: Json[] };
    expect(tools.map((t) => t.name)).toEqual(['open_app', 'open_document', 'look', 'show']);
    for (const t of tools) expect(t).toMatchObject({ title: expect.any(String), annotations: { destructiveHint: false }, inputSchema: { type: 'object' } });
    expect(tools[0]!._meta).toEqual({ ui: { resourceUri: 'ui://openidiom/app.html', visibility: ['model'] }, 'ui/resourceUri': 'ui://openidiom/app.html' });
    // Nothing that approves, under any name.
    expect(JSON.stringify(tools.map((t) => t.name))).not.toMatch(/approve|confirm|decide/);

    const page = (await rpc(url, 'resources/read', { uri: 'ui://openidiom/app.html' })).result.contents[0];
    expect(page).toMatchObject({ mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><p>app</p>', _meta: { ui: { csp: { connectDomains: [url], resourceDomains: [] }, permissions: { microphone: {} } } } });
    expect((await rpc(url, 'resources/read', { uri: 'ui://openidiom/other.html' })).error.code).toBe(-32002);
    expect((await rpc(url, 'tools/call', { name: 'approve' })).error.code).toBe(-32602);
    expect((await rpc(url, 'nothing/here')).error.code).toBe(-32601);
  });

  it('leaves out the tool for a page it was not given, and names the public address it was told', async () => {
    const { url } = await start({ app: undefined, publicUrl: 'https://openidiom.example.test/' });
    const { tools } = (await rpc(url, 'tools/list')).result as { tools: Json[] };
    expect(tools.map((t) => t.name)).toEqual(['open_document', 'look', 'show']);
    const opened = await call(url, 'open_document', { title: 'Notes', text: 'Hello.' });
    expect(opened.structuredContent.at).toBe(`https://openidiom.example.test/mcp/screen/${opened.structuredContent.screen}`);
  });

  it('answers notifications with 202, a stream request with 405 and broken bodies plainly', async () => {
    const { url } = await start();
    const post = (body: string) => fetch(`${url}/mcp`, { method: 'POST', body });
    expect((await post(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).status).toBe(202);
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
    expect((await post('{')).status).toBe(400);
    expect((await post('x'.repeat(300 * 1024))).status).toBe(413);
    const batch = (await (await post(JSON.stringify([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'x' }]))).json()) as Json[];
    expect(batch).toEqual([{ jsonrpc: '2.0', id: 'a', result: {} }]);
    const pre = await fetch(`${url}/mcp/screen/${'A'.repeat(22)}`, { method: 'OPTIONS' });
    expect([pre.status, pre.headers.get('access-control-allow-origin')]).toEqual([204, '*']);
    expect(await (await fetch(`${url}/other`)).text()).toBe('the app');
  });
});

describe('the screen', () => {
  it('gets what Claude sends, and its answer goes back as the tool result', async () => {
    const { url, log } = await start();
    const { screen: id, key, at } = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    const s = await screen(at!, key!, (m) => (m.type === 'look' ? `You asked ${m.ask}` : `Got ${m.lines.length}`));
    expect((await call(url, 'look', { screen: id, ask: 'What is  the\u200b renewal worth?' })).content[0].text).toBe('You asked What is the renewal worth?');
    const lines = [{ do: 'say', text: 'Hi.' }];
    expect((await call(url, 'show', { screen: id, ask: 'x', lines })).content[0].text).toBe('Got 1');
    // Some models send the list as text.
    expect((await call(url, 'show', { screen: id, ask: 'x', lines: JSON.stringify(lines) })).content[0].text).toBe('Got 1');
    expect(s.seen[1]).toMatchObject({ type: 'show', ask: 'x', lines });
    // The log says that something happened, never what or on which screen.
    expect(log.join('\n')).not.toContain(id);
    expect(log.join('\n')).not.toContain('renewal');
  });

  it('cannot be listened to, or answered for, with the id alone', async () => {
    const { url } = await start();
    const { screen: id, at } = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    const other = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    for (const key of ['', id!, other.key!]) expect((await screen(at!, key, () => null)).status).toBe(403);
    expect((await fetch(at!, { method: 'POST', body: '{}' })).status).toBe(403);
    // The words Claude reads name the screen. The key is only for the page.
    const again = await call(url, 'open_app');
    expect(again.content[0].text).toContain(again.structuredContent.screen);
    expect(again.content[0].text).not.toContain(again.structuredContent.key);
  });

  it('says so when it is closed, slow, or was never there', async () => {
    const { url, relay } = await start();
    const { screen: id, key, at } = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    expect(await call(url, 'look', { screen: id })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('not open any more') }] });
    const s = await screen(at!, key!, () => null);
    expect(await call(url, 'look', { screen: id })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('did not answer in time') }] });
    s.close();
    await waitFor(() => relay.size === 0);
    expect((await call(url, 'look', { screen: 'nope' })).isError).toBe(true);
  });

  it('waits a moment for a screen that is still loading, and a newer one takes over', async () => {
    const { url, relay } = await start({ relay: { answerMs: 500, connectMs: 1000 } });
    const { screen: id, key, at } = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    const early = call(url, 'look', { screen: id });
    await new Promise((r) => setTimeout(r, 40));
    await screen(at!, key!, () => 'first');
    expect((await early).content[0].text).toBe('first');
    await screen(at!, key!, () => 'second');
    expect((await call(url, 'look', { screen: id })).content[0].text).toBe('second');
    expect(relay.size).toBe(1);
  });

  it('refuses lines that are not actions, too many of them, and a document that is empty or too long', async () => {
    const { url } = await start();
    const { screen: id } = (await call(url, 'open_app')).structuredContent as Record<string, string>;
    for (const lines of [undefined, [], ['say'], 'say hi', Array(41).fill({ do: 'say' })]) expect((await call(url, 'show', { screen: id, ask: 'x', lines })).isError).toBe(true);
    expect((await call(url, 'show', { screen: id, lines: [{ do: 'say' }] })).isError).toBe(true);
    for (const text of ['  ', 'x'.repeat(120_001)]) expect((await call(url, 'open_document', { title: 'T', text })).isError).toBe(true);
  });

  it('stops taking new screens when it is full', async () => {
    const { url } = await start({ relay: { maxScreens: 1 } });
    const [a, b] = [(await call(url, 'open_app')).structuredContent, (await call(url, 'open_app')).structuredContent] as Record<string, string>[];
    expect((await screen(a!.at!, a!.key!, () => null)).status).toBe(200);
    expect((await screen(b!.at!, b!.key!, () => null)).status).toBe(503);
  });
});

describe('from the environment', () => {
  it('serves the folder in OPENIDIOM_CONNECTOR_DIR, and names what is wrong with it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-connector-'));
    closers.push(() => rm(dir, { recursive: true, force: true }));
    const env = { OPENIDIOM_PORT: '0', OPENIDIOM_CONNECTOR_DIR: dir };
    const quiet = (): void => undefined;
    await expect(startFromEnv(env, quiet)).rejects.toThrow('no app.html');
    await writeFile(join(dir, 'app.html'), '<p>mine</p>');
    await writeFile(join(dir, 'connector.json'), '{"name":"Mine","connectDomains":["http://plain.example.test"]}');
    await expect(startFromEnv(env, quiet)).rejects.toThrow('connectDomains');
    await writeFile(join(dir, 'connector.json'), '{"name":"Mine","connectDomains":["https://api.example.test"]}');
    await expect(startFromEnv({ ...env, OPENIDIOM_PUBLIC_URL: 'example.test/x' }, quiet)).rejects.toThrow('OPENIDIOM_PUBLIC_URL');
    const started = await startFromEnv(env, quiet);
    closers.push(() => started.stop());
    const { url } = started.node;
    expect((await rpc(url, 'tools/list')).result.tools[0].title).toBe('Open Mine');
    expect((await rpc(url, 'resources/read', { uri: 'ui://openidiom/app.html' })).result.contents[0]._meta.ui.csp.connectDomains).toEqual([url, 'https://api.example.test']);
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});
