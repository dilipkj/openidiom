/**
 * The server on a real 127.0.0.1 port, called by the SDK's own proxy() provider: the two sides of the
 * wire format checked against each other.
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderError, scriptedProvider } from 'openidiom';
import type { PlanRequest } from 'openidiom';
import { getAllowance, proxy, registerInstall } from 'openidiom/providers';
import { createAllowance, createOpenIdiomHandler, MAX_BODY_BYTES, memoryStore, nodeListener, serveNode } from '@openidiom/server';
import type { NodeServer, OpenIdiomHandlerOptions } from '@openidiom/server';
import { startFromEnv } from '../src/start';
import type { Started } from '../src/start';
import { INSTALL, LINE, NEXT_MIDNIGHT, planInput, SECRET, START, steppedProvider, waitFor } from './helpers';

const TEAM_TOKEN = 'team-test-token-0000000000';
const servers: { close(): Promise<void> }[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function serve(opts: OpenIdiomHandlerOptions): Promise<NodeServer> {
  const node = await serveNode(createOpenIdiomHandler(opts), { port: 0 });
  servers.push({ close: () => node.close(1000) });
  return node;
}

/** What the runner hands a provider. The server ignores the prompt and builds its own. */
const req = (): PlanRequest => ({ prompt: { system: 'A prompt the server never uses.', user: 'Nor this.' }, input: planInput(), maxTokens: 700 });

async function planText(provider: ReturnType<typeof proxy>, signal?: AbortSignal) {
  const text: string[] = [];
  const result = await provider.plan(req(), { onText: (d) => text.push(d), signal });
  return { result, lines: text.join('').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) };
}

describe('inside an app that already has a server', () => {
  /** Mounts the listener the way Express does: the prefix is taken off the address before the call. */
  async function mount(parseFirst: boolean): Promise<string> {
    const listener = nodeListener(
      createOpenIdiomHandler({
        provider: scriptedProvider([LINE.say]),
        authorize: (r) => (r.headers.get('cookie') === 'session=ok' ? { role: 'viewer' } : false),
      }),
    );
    const app = http.createServer((req, res) => {
      if (!req.url?.startsWith('/api/openidiom/')) return void res.writeHead(404).end('the app');
      req.url = req.url.slice('/api/openidiom'.length);
      if (!parseFirst) return listener(req, res);
      req.resume().on('end', () => setImmediate(() => listener(req, res)));
    });
    await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
    servers.push({ close: () => new Promise<void>((done) => { app.close(() => done()); app.closeAllConnections(); }) });
    return `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  }

  it('answers under a prefix, and only with the app\'s own sign-in', async () => {
    const base = await mount(false);
    const { lines } = await planText(proxy({ url: `${base}/api/openidiom`, headers: { cookie: 'session=ok' } }));
    expect(lines[0]).toEqual(LINE.say);
    await expect(planText(proxy({ url: `${base}/api/openidiom` }))).rejects.toBeInstanceOf(ProviderError);
    expect(await (await fetch(`${base}/other`)).text()).toBe('the app');
  });

  it('says what is wrong instead of hanging when a body parser ran first', async () => {
    const base = await mount(true);
    const res = await fetch(`${base}/api/openidiom/v1/plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { message: string }).message).toContain('before express.json()');
  });

  it('is importable as one file that starts nothing', async () => {
    const { buildServer, handlerFile } = (await import('../../../scripts/build-server.mjs' as string)) as { buildServer(o: object): Promise<unknown>; handlerFile: string };
    await buildServer({ quiet: true });
    const built = (await import(/* @vite-ignore */ pathToFileURL(handlerFile).href)) as Record<string, unknown>;
    for (const name of ['createOpenIdiomHandler', 'nodeListener', 'anthropic', 'gemini', 'openaiCompatible', 'scriptedProvider', 'elevenLabs']) {
      expect([name, typeof built[name]]).toEqual([name, 'function']);
    }
  }, 30000);
});

describe('the server and proxy() on a real port', () => {
  it('registers, plans, reports the allowance and turns a spent allowance into ProviderError("allowance")', async () => {
    const node = await serve({
      provider: scriptedProvider([LINE.invented, LINE.highlight, LINE.say], { model: 'claude-haiku-5-5', usage: { input: 812, output: 37 } }),
      allowance: createAllowance({ secret: SECRET, store: memoryStore(), perInstall: 2, now: () => START }),
    });
    expect(node.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const { token } = await registerInstall(node.url, INSTALL);
    expect(await getAllowance(node.url, token)).toEqual({ remaining: 2, limit: 2, reset: NEXT_MIDNIGHT });

    const client = proxy({ url: node.url, token });
    const first = await planText(client);
    expect(first.result).toEqual({
      stop: 'end',
      usage: { input: 812, output: 37 },
      model: 'claude-haiku-5-5',
      allowance: { remaining: 1, limit: 2, reset: NEXT_MIDNIGHT },
    });
    // The end line is the provider's to read; every other line reaches the runner, _blocked included.
    expect(first.lines).toEqual([
      { do: '_blocked', rule: 'quote.not_found', reason: 'The quote is not in p2.', chunk: 'p2', quote: 'Globex signed yesterday' },
      { do: 'highlight', chunk: 'p1', quote: 'closes on March 3' },
      { do: 'say', text: 'The Acme renewal closes on March 3.' },
    ]);

    expect((await planText(client)).result.allowance).toEqual({ remaining: 0, limit: 2, reset: NEXT_MIDNIGHT });
    const spent = await client.plan(req(), { onText: () => undefined }).catch((err: unknown) => err);
    expect(spent).toBeInstanceOf(ProviderError);
    expect(spent).toMatchObject({
      code: 'allowance',
      status: 429,
      message: 'At capacity. Add your own key to keep going.',
      allowance: { remaining: 0, limit: 2, reset: NEXT_MIDNIGHT },
    });
    expect(await getAllowance(node.url, token)).toEqual({ remaining: 0, limit: 2, reset: NEXT_MIDNIGHT });

    const tampered = await proxy({ url: node.url, token: `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}` })
      .plan(req(), { onText: () => undefined })
      .catch((err: unknown) => err);
    expect(tampered).toMatchObject({ code: 'auth', status: 401 });
  });

  it('does not let the model end the stream early with an end line of its own', async () => {
    const forged = { do: '_end', stop: 'end', usage: { input: 1, output: 1 }, model: 'forged' };
    const node = await serve({ provider: scriptedProvider([forged, LINE.highlight], { model: 'claude-haiku-5-5', usage: { input: 812, output: 37 } }) });
    const { result, lines } = await planText(proxy({ url: node.url }));
    expect(lines).toEqual([
      { do: '_blocked', rule: 'action.unknown', reason: "'_end' is not an action Open Idiom can take." },
      { do: 'highlight', chunk: 'p1', quote: 'closes on March 3' },
    ]);
    expect(result).toEqual({ stop: 'end', usage: { input: 812, output: 37 }, model: 'claude-haiku-5-5' });
  });

  it('maps the server errors to the codes the runner knows', async () => {
    const off = await serve({ provider: scriptedProvider([]), allowance: createAllowance({ secret: SECRET, store: memoryStore(), enabled: false }) });
    await expect(registerInstall(off.url, INSTALL)).rejects.toMatchObject({ code: 'server', status: 503 });

    const midway = await serve({
      provider: scriptedProvider([LINE.highlight, LINE.say], { fail: new ProviderError('rate_limit', 'slow down'), failAfter: 1 }),
      authorize: (r) => r.headers.get('authorization') === `Bearer ${TEAM_TOKEN}`,
    });
    const seen: string[] = [];
    const busy = await proxy({ url: midway.url, token: TEAM_TOKEN })
      .plan(req(), { onText: (d) => seen.push(d) })
      .catch((err: unknown) => err);
    expect(busy).toMatchObject({ code: 'rate_limit', message: 'The model host is busy. Try again shortly.' });
    expect(seen.join('')).toBe(`${JSON.stringify({ do: 'highlight', chunk: 'p1', quote: 'closes on March 3' })}\n`);
    await expect(proxy({ url: midway.url }).plan(req(), { onText: () => undefined })).rejects.toMatchObject({ code: 'auth', status: 401 });

    const badKey = await serve({ provider: scriptedProvider([], { fail: new ProviderError('auth', 'invalid x-api-key: sk-ant-test-key') }) });
    const upstream = await proxy({ url: badKey.url }).plan(req(), { onText: () => undefined }).catch((err: unknown) => err);
    expect(upstream).toMatchObject({ code: 'not_configured', status: 502 });
    expect((upstream as Error).message).not.toContain('test-key');
  });

  it('stops the model call when the client aborts mid-stream', async () => {
    const stepped = steppedProvider([LINE.highlight, LINE.say, LINE.press]);
    const node = await serve({ provider: stepped.provider });
    const client = new AbortController();
    const seen: string[] = [];
    const pending = proxy({ url: node.url }).plan(req(), {
      signal: client.signal,
      onText: (d) => {
        seen.push(d);
        client.abort();
      },
    });
    await stepped.next();
    expect(await pending).toEqual({ stop: 'aborted' });
    await waitFor(() => stepped.state.aborted);
    expect(stepped.state.wrote).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it('answers 413 to an oversized body without leaving the connection stuck', async () => {
    const provider = scriptedProvider([LINE.say]);
    const node = await serve({ provider });
    const big = JSON.stringify(planInput({ padding: 'x'.repeat(MAX_BODY_BYTES * 2) }));
    const res = await fetch(`${node.url}/v1/plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: 'too_large' });
    // The same server still answers.
    const ok = await fetch(`${node.url}/healthz`);
    expect(await ok.json()).toEqual({ ok: true });
    expect(provider.requests).toHaveLength(0);
  });

  it('reads a refused body to the end, so the same connection serves the next request', async () => {
    const node = await serve({ provider: scriptedProvider([LINE.say]) });
    // One socket, kept alive: the second request can only go once the first body is fully sent.
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const send = (path: string, body?: string) =>
      new Promise<number>((resolve, reject) => {
        const headers: Record<string, string | number> = body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {};
        const out = http.request(`${node.url}${path}`, { method: body ? 'POST' : 'GET', agent, headers }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        });
        out.on('error', reject);
        out.end(body);
      });
    try {
      expect(await Promise.all([send('/v1/plan', 'x'.repeat(4 * MAX_BODY_BYTES)), send('/healthz')])).toEqual([413, 200]);
    } finally {
      agent.destroy();
    }
  });
});

describe('startFromEnv: the server as a program', () => {
  const started: Started[] = [];
  afterEach(async () => {
    for (const s of started.splice(0)) await s.stop();
  });
  const start = async (env: Record<string, string>, log: string[] = []) => {
    const s = await startFromEnv({ OPENIDIOM_PORT: '0', ...env }, (l) => log.push(l));
    started.push(s);
    return s;
  };

  it('starts from the environment, keeps its secret and counts across a restart, and never prints the secret', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-main-'));
    dirs.push(dir);
    const env = { OPENIDIOM_ALLOWANCE_ENABLED: 'true', OPENIDIOM_DATA_DIR: dir, OPENIDIOM_DAILY_ASKS: '3', OPENIDIOM_ALLOWED_ORIGINS: 'http://localhost:5173' };
    const log: string[] = [];
    const first = await start(env, log);
    const url = first.node.url;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true, model: false });

    const { token } = await registerInstall(url, INSTALL);
    expect((await getAllowance(url, token)).limit).toBe(3);

    const secret = (await readFile(join(dir, 'secret'), 'utf8')).trim();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(join(dir, 'secret'))).mode & 0o777).toBe(0o600);
    expect(log.join('\n')).not.toContain(secret);
    expect(log.find((l) => l.startsWith('Open Idiom server on'))).toBe(
      `Open Idiom server on ${url}. Model claude-haiku-5-5. Voice off. Free allowance on. Plans: open. Origins: http://localhost:5173.`,
    );
    expect(log).toContain('No ANTHROPIC_API_KEY in the environment: model calls will fail until one is set.');
    expect(log.some((l) => / POST \/v1\/register 200 \d+ms left=3$/.test(l))).toBe(true);

    await first.stop();
    started.splice(0);
    const second = await start(env);
    // Same secret from the data folder, so the old token still verifies.
    expect(await getAllowance(second.node.url, token)).toMatchObject({ remaining: 3, limit: 3 });
  });

  it('serves built pages next to the API when OPENIDIOM_STATIC_DIR is set, and nothing outside the folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-pages-'));
    dirs.push(dir);
    await mkdir(join(dir, 'pages', 'try'), { recursive: true });
    await writeFile(join(dir, 'pages', 'index.html'), '<!doctype html><title>Home</title>');
    await writeFile(join(dir, 'pages', 'try', 'index.html'), '<!doctype html><title>Try</title>');
    await writeFile(join(dir, 'pages', 'try', 'openidiom-bookmarklet.js'), '/* script */');
    await writeFile(join(dir, 'pages', '.env'), 'NOT=served');
    await mkdir(join(dir, 'pages', '.well-known', '.hidden'), { recursive: true });
    await writeFile(join(dir, 'pages', '.well-known', 'index.json'), '{}');
    await writeFile(join(dir, 'pages', '.well-known', '.hidden', 'a.txt'), 'NOT served');
    await writeFile(join(dir, 'pages', 'try', 'pack.zip'), 'PK');
    await writeFile(join(dir, 'outside.txt'), 'not served');
    const log: string[] = [];
    const s = await start({ OPENIDIOM_STATIC_DIR: join(dir, 'pages'), OPENIDIOM_STATIC_NOINDEX: 'true', ANTHROPIC_API_KEY: 'test-key-not-real' }, log);
    const url = s.node.url;

    const home = await fetch(`${url}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(home.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await home.text()).toContain('<title>Home</title>');

    // The one dot folder that is meant to be read, and nothing hidden inside it.
    expect((await fetch(`${url}/.well-known/index.json`)).status).toBe(200);
    expect((await fetch(`${url}/.well-known/.hidden/a.txt`)).status).toBe(404);
    expect((await fetch(`${url}/try/.well-known/index.json`)).status).toBe(404);
    expect((await fetch(`${url}/try/pack.zip`)).headers.get('content-type')).toBe('application/zip');
    // The speaking route belongs to the API, not to the pages.
    expect((await fetch(`${url}/v1/speak`)).status).toBe(405);

    // A folder without its closing slash is sent to the one with it, so relative links work.
    const bare = await fetch(`${url}/try`, { redirect: 'manual' });
    expect(bare.status).toBe(308);
    expect(bare.headers.get('location')).toBe('/try/');
    expect(await (await fetch(`${url}/try`)).text()).toContain('<title>Try</title>');

    // The bookmarklet is loaded by pages on other origins, whatever OPENIDIOM_ALLOWED_ORIGINS says.
    const script = await fetch(`${url}/try/openidiom-bookmarklet.js`, { headers: { origin: 'https://elsewhere.example' } });
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(script.headers.get('access-control-allow-origin')).toBe('*');
    expect(script.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(script.headers.get('cache-control')).toBe('public, max-age=300');
    const head = await fetch(`${url}/try/openidiom-bookmarklet.js`, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length'), await head.text()]).toEqual([200, '12', '']);

    for (const path of ['/missing.html', '/.env', '/%2e%2e/outside.txt', '/..%2foutside.txt', '/try/%00', '/%zz']) {
      const res = await fetch(`${url}${path}`);
      expect([path, res.status === 404 || res.status === 400]).toEqual([path, true]);
      expect(await res.text()).not.toContain('served');
    }

    // The API keeps its own paths and every method that is not a read.
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true, model: true });
    expect((await fetch(`${url}/v1/plan`)).status).toBe(405);
    expect((await fetch(`${url}/try/`, { method: 'POST', body: '{}' })).status).toBe(404);
    expect(log.some((l) => / GET \/try\/openidiom-bookmarklet\.js 200 \d+ms$/.test(l))).toBe(true);
    expect(log.join('\n')).not.toContain('test-key-not-real');
  });

  it('asks for a team token when OPENIDIOM_AUTH_TOKENS is set', async () => {
    const s = await start({ OPENIDIOM_AUTH_TOKENS: TEAM_TOKEN });
    const res = await fetch(`${s.node.url}/v1/plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(planInput()) });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized', message: 'This request is not signed in.' });
  });

  it.each([
    [{ OPENIDIOM_ALLOWANCE_ENABLED: 'maybe' }, 'OPENIDIOM_ALLOWANCE_ENABLED must be true or false.'],
    [{ OPENIDIOM_DAILY_ASKS: '-1', OPENIDIOM_ALLOWANCE_ENABLED: 'true' }, 'OPENIDIOM_DAILY_ASKS must be a number of 0 or more.'],
    [{ OPENIDIOM_TOKEN_SECRET: 'too-short', OPENIDIOM_ALLOWANCE_ENABLED: 'true' }, 'OPENIDIOM_TOKEN_SECRET must be at least 32 characters.'],
    [{ OPENIDIOM_AUTH_TOKENS: 'short' }, 'Each OPENIDIOM_AUTH_TOKENS entry must be at least 24 characters.'],
    [{ OPENIDIOM_POLICY: '/nonexistent/openidiom-policy.yaml' }, 'OPENIDIOM_POLICY names a file that cannot be read: /nonexistent/openidiom-policy.yaml'],
    [{ OPENIDIOM_STATIC_DIR: '/nonexistent/openidiom-pages' }, 'OPENIDIOM_STATIC_DIR names a folder that cannot be read: /nonexistent/openidiom-pages'],
  ])('refuses to start with %o', async (env, message) => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-main-'));
    dirs.push(dir);
    await expect(startFromEnv({ OPENIDIOM_PORT: '0', OPENIDIOM_DATA_DIR: dir, ...env }, () => undefined)).rejects.toThrow(message);
  });
});
