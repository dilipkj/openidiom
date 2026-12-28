import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProviderError, scriptedProvider } from 'openidiom';
import { costMicros, createAllowance, createOpenIdiomHandler, fileStore, memoryStore, priceOf } from '@openidiom/server';
import type { CounterStore, OpenIdiomHandlerOptions } from '@openidiom/server';
import { INSTALL, IP, LINE, lines, NEXT_MIDNIGHT, OTHER_INSTALL, OTHER_IP, planInput, planRequest, request, SECRET, START, steppedProvider, waitFor } from './helpers';

const AT_CAPACITY = 'At capacity. Add your own key to keep going.';
const install = (n: number) => `install-test-${String(n).padStart(4, '0')}-abcd`;

interface Setup {
  perInstall?: number;
  perIp?: number;
  usdPerDay?: number;
  enabled?: boolean;
  store?: CounterStore;
  clock?: { now: Date };
  handler?: Partial<OpenIdiomHandlerOptions>;
  usage?: { input: number; output: number };
}

function setup(opts: Setup = {}) {
  const clock = opts.clock ?? { now: START };
  const store = opts.store ?? memoryStore();
  const allowance = createAllowance({
    secret: SECRET,
    store,
    perInstall: opts.perInstall,
    perIp: opts.perIp,
    usdPerDay: opts.usdPerDay,
    enabled: opts.enabled,
    now: () => clock.now,
  });
  const provider = scriptedProvider([LINE.highlight, LINE.say], { model: 'claude-haiku-5-5', usage: opts.usage ?? { input: 812, output: 37 }, delayMs: 0 });
  const log: string[] = [];
  const handler = createOpenIdiomHandler({ provider, allowance, log: (l) => log.push(l), now: () => clock.now, ...opts.handler });
  /** Registers an install and returns its token. */
  const register = async (id = INSTALL, ip = IP): Promise<string> => {
    const res = await handler(request('/v1/register', { install: id }), { ip });
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: string }).token;
  };
  /** Runs one plan to the end, and waits until its cost is counted. */
  const plan = async (token: string, ip = IP, headers?: Record<string, string>) => {
    const before = log.length;
    const res = await handler(planRequest(planInput(), { token, headers }), { ip });
    const body = res.status === 200 ? await lines(res) : await res.json();
    await waitFor(() => log.length > before);
    return { res, body };
  };
  return { allowance, store, provider, handler, log, clock, register, plan };
}

function allowanceHeaders(res: Response) {
  return {
    remaining: res.headers.get('x-openidiom-allowance-remaining'),
    limit: res.headers.get('x-openidiom-allowance-limit'),
    reset: res.headers.get('x-openidiom-allowance-reset'),
  };
}

describe('install tokens', () => {
  it('registers an install, then plans with its token', async () => {
    const s = setup();
    const res = await s.handler(request('/v1/register', { install: INSTALL }), { ip: IP });
    expect(res.status).toBe(200);
    expect(allowanceHeaders(res)).toEqual({ remaining: '20', limit: '20', reset: NEXT_MIDNIGHT });
    const { token } = (await res.json()) as { token: string };
    expect(token).toMatch(/^openidiom1\.install-test-0001-abcd\.[A-Za-z0-9_-]{43}$/);

    const { res: planned, body } = await s.plan(token);
    expect(planned.status).toBe(200);
    expect(allowanceHeaders(planned)).toEqual({ remaining: '19', limit: '20', reset: NEXT_MIDNIGHT });
    expect(body).toEqual([
      { do: 'highlight', chunk: 'p1', quote: 'closes on March 3' },
      { do: 'say', text: 'The Acme renewal closes on March 3.' },
      { do: '_end', stop: 'end', usage: { input: 812, output: 37 }, model: 'claude-haiku-5-5' },
    ]);

    const left = await s.handler(request('/v1/allowance', undefined, { token }), { ip: IP });
    expect(left.status).toBe(200);
    expect(await left.json()).toEqual({ remaining: 19, limit: 20, reset: NEXT_MIDNIGHT });
    expect(allowanceHeaders(left).remaining).toBe('19');
  });

  it('says what is left on a refused plan as well, and does not count it', async () => {
    const s = setup();
    const token = await s.register();
    for (const body of ['{"ask":', { ask: 42 }]) {
      const res = await s.handler(planRequest(body, { token }), { ip: IP });
      expect(res.status).toBe(400);
      expect(allowanceHeaders(res)).toEqual({ remaining: '20', limit: '20', reset: NEXT_MIDNIGHT });
    }
    const plain = await s.handler(planRequest(JSON.stringify(planInput()), { token, headers: { 'content-type': 'text/plain' } }), { ip: IP });
    expect(plain.status).toBe(415);
    expect(allowanceHeaders(plain).remaining).toBe('20');
  });

  it('refuses install ids that are too short, too long or have other characters', async () => {
    const s = setup();
    for (const id of ['short-id', 'x'.repeat(65), 'install test 0001 abcd', 'install.test.0001.abcd', 42]) {
      const res = await s.handler(request('/v1/register', { install: id }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad_request', message: 'The install id must be 16 to 64 letters, digits, - or _.' });
    }
    expect((await s.handler(request('/v1/register', { install: 'x'.repeat(64) }))).status).toBe(200);
    expect((await s.handler(request('/v1/register', 'x'.repeat(5000)))).status).toBe(413);
  });

  it('answers 401 for a tampered token, a token from another secret, and a plan with no token', async () => {
    const s = setup();
    const token = await s.register();
    const [prefix, id, mac] = token.split('.');
    const flipped = `${prefix}.${id}.${mac.slice(0, -2)}${mac.endsWith('AA') ? 'BB' : 'AA'}`;
    const otherId = `${prefix}.${OTHER_INSTALL}.${mac}`;
    const foreign = await createAllowance({ secret: 'another-test-secret-0123456789abcdef', store: memoryStore() }).register(INSTALL);

    for (const bad of [flipped, otherId, foreign!, `${token}.extra`, 'openidiom1.not-a-token']) {
      const res = await s.handler(planRequest(planInput(), { token: bad }), { ip: IP });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'unauthorized', message: 'This install token is not valid. Register again.' });
      expect((await s.handler(request('/v1/allowance', undefined, { token: bad }))).status).toBe(401);
    }
    const none = await s.handler(planRequest(), { ip: IP });
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'unauthorized', message: 'Register for a free allowance token first.' });
    expect(s.provider.requests).toHaveLength(0);
  });
});

describe('daily caps', () => {
  it('stops one install at its cap with 429, a body and headers', async () => {
    const s = setup({ perInstall: 2 });
    const token = await s.register();
    expect((await s.plan(token)).res.status).toBe(200);
    const second = await s.plan(token);
    expect(allowanceHeaders(second.res).remaining).toBe('0');

    const third = await s.plan(token);
    expect(third.res.status).toBe(429);
    expect(third.body).toEqual({ error: 'allowance_exhausted', scope: 'install', message: AT_CAPACITY, reset: NEXT_MIDNIGHT });
    expect(allowanceHeaders(third.res)).toEqual({ remaining: '0', limit: '2', reset: NEXT_MIDNIGHT });
    expect(s.provider.requests).toHaveLength(2);
    expect(s.log.at(-1)).toMatch(/ POST \/v1\/plan 429 \d+ms left=0$/);

    // Another install from the same address still has room.
    expect((await s.plan(await s.register(OTHER_INSTALL))).res.status).toBe(200);
  });

  it('stops one network address at its cap, whatever installs it uses', async () => {
    const s = setup({ perInstall: 10, perIp: 3 });
    for (let n = 1; n <= 3; n++) expect((await s.plan(await s.register(install(n)))).res.status).toBe(200);
    const fourth = await s.plan(await s.register(install(4)));
    expect(fourth.res.status).toBe(429);
    expect(fourth.body).toEqual({ error: 'allowance_exhausted', scope: 'ip', message: AT_CAPACITY, reset: NEXT_MIDNIGHT });
    expect(allowanceHeaders(fourth.res)).toEqual({ remaining: '0', limit: '10', reset: NEXT_MIDNIGHT });
    // The refused ask was not counted against the install.
    expect((await s.plan(await s.register(install(4)), OTHER_IP)).res.status).toBe(200);
  });

  it('reads the address from x-forwarded-for only when told to trust the proxy', async () => {
    const plain = setup({ perIp: 1 });
    expect((await plain.plan(await plain.register(install(1)), IP, { 'x-forwarded-for': '198.51.100.1' })).res.status).toBe(200);
    expect((await plain.plan(await plain.register(install(2)), IP, { 'x-forwarded-for': '198.51.100.2' })).res.status).toBe(429);

    const behind = setup({ perIp: 1, handler: { trustProxy: true } });
    expect((await behind.plan(await behind.register(install(1)), IP, { 'x-forwarded-for': '198.51.100.1, 10.0.0.1' })).res.status).toBe(200);
    expect((await behind.plan(await behind.register(install(2)), IP, { 'x-forwarded-for': '198.51.100.2' })).res.status).toBe(200);
    const again = await behind.plan(await behind.register(install(3)), IP, { 'x-forwarded-for': '198.51.100.1' });
    expect(again.res.status).toBe(429);
    expect(again.body).toMatchObject({ scope: 'ip' });
  });

  it('stops the whole service once the day has cost the dollar cap', async () => {
    // 6,000 input and 1,000 output tokens of Haiku cost 0.0006 + 0.0005 = 0.0011 dollars.
    const s = setup({ usdPerDay: 0.001, usage: { input: 6000, output: 1000 } });
    const token = await s.register();
    expect((await s.plan(token)).res.status).toBe(200);
    expect(await s.store.get('2026-12-18:usd')).toBe(1100);

    const next = await s.plan(await s.register(OTHER_INSTALL));
    expect(next.res.status).toBe(429);
    expect(next.body).toEqual({ error: 'allowance_exhausted', scope: 'service', message: AT_CAPACITY, reset: NEXT_MIDNIGHT });
    expect(allowanceHeaders(next.res)).toEqual({ remaining: '0', limit: '20', reset: NEXT_MIDNIGHT });
    const left = await s.handler(request('/v1/allowance', undefined, { token }), { ip: IP });
    expect(await left.json()).toEqual({ remaining: 0, limit: 20, reset: NEXT_MIDNIGHT });
  });

  it('starts every count again at midnight UTC', async () => {
    const clock = { now: new Date('2026-12-18T23:59:30.000Z') };
    const s = setup({ perInstall: 1, perIp: 1, usdPerDay: 0.0001, clock, usage: { input: 1000, output: 0 } });
    const token = await s.register();
    expect((await s.plan(token)).res.status).toBe(200);
    expect((await s.plan(token)).body).toMatchObject({ scope: 'service' });
    expect(await s.store.get('2026-12-18:usd')).toBe(100);

    clock.now = new Date('2026-12-19T00:00:05.000Z');
    const fresh = await s.plan(token);
    expect(fresh.res.status).toBe(200);
    expect(allowanceHeaders(fresh.res)).toEqual({ remaining: '0', limit: '1', reset: '2026-12-20T00:00:00.000Z' });
    // Yesterday's counters are gone, not just ignored.
    expect(await s.store.get('2026-12-18:usd')).toBe(0);
    expect(await s.store.get(`2026-12-18:install:${INSTALL}`)).toBe(0);
    expect(await s.store.get(`2026-12-19:install:${INSTALL}`)).toBe(1);
  });

  it('charges an ask the client cut short from an estimate', async () => {
    const stepped = steppedProvider([LINE.highlight, LINE.say]);
    const s = setup({ handler: { provider: stepped.provider } });
    const token = await s.register();
    const client = new AbortController();
    const pending = s.handler(planRequest(planInput(), { token, signal: client.signal }), { ip: IP });
    await stepped.next();
    const reader = (await pending).body!.getReader();
    await reader.read();
    client.abort();
    await waitFor(() => s.log.some((l) => l.includes('/v1/plan')));
    expect(stepped.state.aborted).toBe(true);
    // No usage came back from the aborted call: about a token for every 3 characters of prompt and output.
    const [, input, output] = /in=(\d+) out=(\d+) left=19$/.exec(s.log.find((l) => l.includes('/v1/plan'))!)!.map(Number);
    expect(input).toBeGreaterThan(100);
    expect(output).toBe(Math.ceil(JSON.stringify(LINE.highlight).length / 3 + 1 / 3));
    expect(await s.store.get('2026-12-18:usd')).toBe(costMicros('claude-haiku-5-5', { input, output }));
  });
});

describe('the kill switch', () => {
  it('answers 503 allowance_off for register, allowance and install-token plans', async () => {
    const store = memoryStore();
    const token = (await createAllowance({ secret: SECRET, store }).register(INSTALL))!;
    const s = setup({ store, enabled: false });

    const reg = await s.handler(request('/v1/register', { install: INSTALL }));
    expect(reg.status).toBe(503);
    expect(await reg.json()).toMatchObject({ error: 'allowance_off' });
    const left = await s.handler(request('/v1/allowance', undefined, { token }));
    expect(left.status).toBe(503);
    const planned = await s.handler(planRequest(planInput(), { token }), { ip: IP });
    expect(planned.status).toBe(503);
    expect(await planned.json()).toEqual({
      error: 'allowance_off',
      message: 'The free allowance is switched off on this server. Add your own key to keep going.',
    });
    // Switched off is never the same as open: a plan with no token is refused too.
    expect((await s.handler(planRequest(), { ip: IP })).status).toBe(503);
    expect(s.provider.requests).toHaveLength(0);
  });

  it('leaves the team path working while the allowance is off', async () => {
    const s = setup({ enabled: false, handler: { authorize: (req) => req.headers.get('authorization') === 'Bearer team-test-token-0000000000' } });
    const res = await s.handler(planRequest(planInput(), { token: 'team-test-token-0000000000' }), { ip: IP });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-openidiom-allowance-remaining')).toBeNull();
    expect((await lines(res)).at(-1)).toMatchObject({ do: '_end', stop: 'end' });
  });

  it('answers 503 for the allowance endpoints on a server without the allowance', async () => {
    const handler = createOpenIdiomHandler({ provider: scriptedProvider([]) });
    expect((await handler(request('/v1/register', { install: INSTALL }))).status).toBe(503);
    expect((await handler(request('/v1/allowance', undefined, { token: 'openidiom1.x.y' }))).status).toBe(503);
    expect((await handler(planRequest(planInput(), { token: `openidiom1.${INSTALL}.abc` }))).status).toBe(503);
  });
});

describe('prices', () => {
  it('prices Haiku, Sonnet and Opus per million tokens, and anything else like the dearest', () => {
    expect(costMicros('claude-haiku-5-5', { input: 100_000, output: 100_000 })).toBe(60_000);
    // A prompt over 100,000 tokens costs five times as much on this model.
    expect(costMicros('claude-haiku-5-5', { input: 1_000_000, output: 1_000_000 })).toBe(3_000_000);
    expect(priceOf('claude-sonnet-5-6')).toEqual({ input: 2, output: 10 });
    expect(priceOf('claude-opus-5-6')).toEqual({ input: 4, output: 20 });
    // Not a date behind a known name, so another model.
    expect(priceOf('claude-opus-5-9')).toEqual({ input: 10, output: 50 });
    expect(costMicros('claude-sonnet-5-5', { input: 1_000_000, output: 1_000_000 })).toBe(12_000_000);
    expect(costMicros('claude-opus-5-5', { input: 1_000_000, output: 1_000_000 })).toBe(24_000_000);
    expect(costMicros('some-other-model', { input: 1000, output: 100 })).toBe(15_000);
    expect(priceOf('claude-haiku-5-5-20261201')).toEqual({ input: 0.1, output: 0.5 });
    // A typical ask: 812 tokens in, 37 out on Haiku is 81.2 + 18.5 micro-dollars, rounded up.
    expect(costMicros('claude-haiku-5-5', { input: 812, output: 37 })).toBe(100);
  });
});

describe('the file store', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });
  const tempDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-store-'));
    dirs.push(dir);
    return dir;
  };

  it('keeps counts and tokens across a restart, and holds no addresses', async () => {
    const dir = await tempDir();
    const path = join(dir, 'data', 'counters.json');

    const first = setup({ store: await fileStore(path) });
    const token = await first.register();
    await first.plan(token);
    await first.plan(token);
    await first.store.flush();

    const saved = await readFile(path, 'utf8');
    expect(JSON.parse(saved)).toEqual({
      v: 1,
      counters: expect.objectContaining({ [`2026-12-18:install:${INSTALL}`]: 2, '2026-12-18:usd': 200 }),
    });
    expect(saved).not.toContain(IP);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(dir, 'data'))).toEqual(['counters.json']);

    const second = setup({ store: await fileStore(path) });
    const left = await second.handler(request('/v1/allowance', undefined, { token }), { ip: IP });
    expect(await left.json()).toEqual({ remaining: 18, limit: 20, reset: NEXT_MIDNIGHT });
    const third = await second.plan(token);
    expect(allowanceHeaders(third.res).remaining).toBe('17');
    await second.store.flush();
    expect(JSON.parse(await readFile(path, 'utf8')).counters['2026-12-18:usd']).toBe(300);
  });

  it('refuses to start over a damaged file instead of overwriting it', async () => {
    const dir = await tempDir();
    const path = join(dir, 'counters.json');
    await writeFile(path, '{ not json');
    await expect(fileStore(path)).rejects.toThrow(/could not be read\. Move it aside/);
    expect(await readFile(path, 'utf8')).toBe('{ not json');
  });
});

describe('an ask the model never answered', () => {
  const left = async (h: ReturnType<typeof setup>['handler'], token: string): Promise<number> => {
    const res = await h(request('/v1/allowance', undefined, { token }), { ip: IP });
    return ((await res.json()) as { remaining: number }).remaining;
  };

  it('is given back when the provider fails', async () => {
    for (const code of ['auth', 'server', 'rate_limit'] as const) {
      const s = setup({ perInstall: 5, handler: { provider: scriptedProvider([], { fail: new ProviderError(code, 'made up') }) } });
      const token = await s.register();
      const { res } = await s.plan(token);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await left(s.handler, token)).toBe(5);
    }
  });

  it('is spent when the model did answer', async () => {
    const s = setup({ perInstall: 5 });
    const token = await s.register();
    await s.plan(token);
    expect(await left(s.handler, token)).toBe(4);
  });

  it('is never taken when no model is set up, and the answer says so', async () => {
    const s = setup({ perInstall: 5, handler: { modelReady: false } });
    const token = await s.register();
    const { res, body } = await s.plan(token);
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ error: 'not_configured' });
    expect(s.provider.requests).toHaveLength(0);
    expect(await left(s.handler, token)).toBe(5);
  });
});

describe('GET /healthz/model', () => {
  const ask = (handler: Partial<OpenIdiomHandlerOptions>) => setup({ handler }).handler(request('/healthz/model'), { ip: IP });

  it('says whether the model really answers, and calls it once for many asks', async () => {
    const s = setup();
    for (let i = 0; i < 3; i++) expect((await s.handler(request('/healthz/model'), { ip: IP })).status).toBe(200);
    expect(s.provider.requests).toHaveLength(1);
  });

  it('answers 503 for no key and for a key the host refuses', async () => {
    const none = await ask({ modelReady: false });
    expect([none.status, await none.json()]).toEqual([503, { ok: false, error: 'not_configured' }]);
    const bad = await ask({ provider: scriptedProvider([], { fail: new ProviderError('auth', 'sk-ant-test-key') }) });
    expect([bad.status, await bad.json()]).toEqual([503, { ok: false, error: 'upstream_auth' }]);
  });
});
