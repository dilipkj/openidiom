import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashOf } from 'openidiom';
import { createAllowance } from '../src/allowance';
import { createOpenIdiomHandler } from '../src/handler';
import type { OpenIdiomHandlerOptions } from '../src/handler';
import { SHARE_CAPS, createShares, shareFiles, shareMemory } from '../src/shares';
import type { SharesOptions } from '../src/shares';
import { startFromEnv } from '../src/start';
import { memoryStore } from '../src/store';
import { DEV_PAGE, INSTALL, IP, OTHER_IP, SECRET, START, request } from './helpers';

const PASS = 'pass-word-not-real';
const OWNER = 'owner-word-not-real';
const DAY = 24 * 60 * 60 * 1000;
let clock = START.getTime();

function server(more: SharesOptions = {}, handler: OpenIdiomHandlerOptions = {}) {
  clock = START.getTime();
  const store = more.store ?? shareMemory();
  const shares = createShares({ store, page: '<!doctype html><script>go()</script>', now: () => new Date(clock), ...more });
  const log: string[] = [];
  const run = createOpenIdiomHandler({ allowedOrigins: [DEV_PAGE], shares, log: (l) => log.push(l), ...handler });
  const call = async (method: string, path: string, body?: unknown, token?: string, ip = IP, headers?: Record<string, string>) => run(request(path, body, { method, token, headers }), { ip });
  const make = async (extra: Record<string, unknown> = {}, ip = IP, token?: string) => call('POST', '/v1/shares', { pass: await hashOf(PASS), owner: await hashOf(OWNER), body: 'AAAA', ...extra }, token, ip);
  return { run, call, make, store, log };
}
const idOf = async (res: Response): Promise<string> => ((await res.json()) as { id: string }).id;

describe('shared views', () => {
  it('keeps a copy, gives it to who has the pass, and lets only the owner renew it or turn it off', async () => {
    const { call, make } = server();
    expect(await (await call('GET', '/v1/shares')).json()).toEqual({ on: true, days: [1, 7, 30] });
    const res = await make({ days: 7 });
    expect(res.status).toBe(201);
    const { id, until } = (await res.json()) as { id: string; until: string };
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Date.parse(until)).toBe(clock + 7 * DAY);
    expect(await (await call('GET', `/v1/shares/${id}`, undefined, PASS)).json()).toEqual({ body: 'AAAA', until });
    // The pass opens it and nothing more.
    expect((await call('PUT', `/v1/shares/${id}`, { body: 'BBBB' }, PASS)).status).toBe(404);
    expect((await call('DELETE', `/v1/shares/${id}`, undefined, PASS)).status).toBe(404);
    expect((await call('GET', `/v1/shares/${id}/notes`, undefined, PASS)).status).toBe(404);
    expect((await call('PUT', `/v1/shares/${id}`, { body: 'BBBB' }, OWNER)).status).toBe(200);
    expect(await (await call('GET', `/v1/shares/${id}`, undefined, PASS)).json()).toEqual({ body: 'BBBB', until });
    expect((await call('DELETE', `/v1/shares/${id}`, undefined, OWNER)).status).toBe(204);
    expect((await call('GET', `/v1/shares/${id}`, undefined, PASS)).status).toBe(404);
  });

  it('says the same thing about a link that is wrong, turned off or past its day', async () => {
    const { call, make, store } = server();
    const id = await idOf(await make({ days: 1 }));
    const none = await call('GET', `/v1/shares/${'A'.repeat(22)}`, undefined, PASS);
    const wrong = await call('GET', `/v1/shares/${id}`, undefined, 'another-word');
    const bare = await call('GET', `/v1/shares/${id}`);
    clock += DAY + 1;
    const late = await call('GET', `/v1/shares/${id}`, undefined, PASS);
    const texts = await Promise.all([none, wrong, bare, late].map(async (r) => `${r.status} ${await r.text()}`));
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toMatch(/^404 /);
    // The next link made clears out what is over.
    clock += 60_000;
    await make();
    expect(await store.get(id)).toBeNull();
  });

  it('takes notes from who has the pass and hands them to the owner once, in order', async () => {
    const { call, make } = server();
    const id = await idOf(await make());
    const sent = await Promise.all(['Tm90ZTE', 'Tm90ZTI', 'Tm90ZTM'].map((body) => call('POST', `/v1/shares/${id}/notes`, { body }, PASS)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    const all = (await (await call('GET', `/v1/shares/${id}/notes`, undefined, OWNER)).json()) as { notes: { n: number; body: string }[] };
    expect(all.notes.map((n) => [n.n, n.body])).toEqual([[1, 'Tm90ZTE'], [2, 'Tm90ZTI'], [3, 'Tm90ZTM']]);
    const later = (await (await call('GET', `/v1/shares/${id}/notes?after=2`, undefined, OWNER)).json()) as { notes: { n: number }[] };
    expect(later.notes.map((n) => n.n)).toEqual([3]);
    // Renewing the copy keeps them.
    await call('PUT', `/v1/shares/${id}`, { body: 'BBBB' }, OWNER);
    expect(((await (await call('GET', `/v1/shares/${id}/notes`, undefined, OWNER)).json()) as { notes: unknown[] }).notes).toHaveLength(3);
  });

  it('refuses what is too big, not locked, too long or too many', async () => {
    const { call, make } = server({ most: 3, perDay: 2 });
    expect((await make({ body: 'A'.repeat(SHARE_CAPS.view + 1) })).status).toBe(413);
    for (const bad of [{ body: '{"title":"Acme"}' }, { body: 7 }, { pass: PASS }, { owner: undefined }, { days: 31 }, { days: 0 }, { days: '7' }]) expect((await make(bad)).status, JSON.stringify(bad)).toBe(400);
    const id = await idOf(await make());
    expect((await call('POST', `/v1/shares/${id}/notes`, { body: 'A'.repeat(SHARE_CAPS.note + 1) }, PASS)).status).toBe(413);
    expect((await make()).status).toBe(201);
    expect((await make()).status).toBe(429);
    expect((await make({}, OTHER_IP)).status).toBe(201);
    expect((await make({}, '192.0.2.9')).status).toBe(503);
    clock += DAY;
    expect((await call('PATCH', '/v1/shares')).status).toBe(405);
  });

  it('asks who is calling before a link is made, the way it does for an ask', async () => {
    const shut = server({}, { authorize: () => false });
    expect((await shut.make()).status).toBe(401);
    const allowance = createAllowance({ secret: SECRET, store: memoryStore(), now: () => START });
    const free = server({}, { allowance });
    expect((await free.make()).status).toBe(401);
    expect((await free.make({}, IP, (await allowance.register(INSTALL))!)).status).toBe(201);
  });

  it('answers the page it serves, and no other origin that is not allowed', async () => {
    const { run, call, make } = server();
    const id = await idOf(await make());
    const from = (origin: string, method: string, path: string, body?: unknown) => run(request(path, body, { method, origin, token: PASS, headers: { host: 'share.example.test' } }), { ip: IP });
    expect((await from('https://share.example.test', 'POST', `/v1/shares/${id}/notes`, { body: 'AAAA' })).status).toBe(201);
    expect((await from('https://evil.example.test', 'POST', `/v1/shares/${id}/notes`, { body: 'AAAA' })).status).toBe(403);
    // Its own address is let in for what a guest does, not for making links.
    expect((await from('https://share.example.test', 'POST', '/v1/shares', { body: 'AAAA' })).status).toBe(403);
    const ask = await call('OPTIONS', `/v1/shares/${id}`, undefined, undefined, IP, { origin: DEV_PAGE });
    expect(ask.headers.get('access-control-allow-methods')).toBe('GET, POST, PUT, DELETE, OPTIONS');
  });

  it('serves the page behind a link with a policy that lets it run only itself, and keeps ids out of the log', async () => {
    const { call, make, log } = server();
    const id = await idOf(await make());
    const page = await call('GET', `/view/${id}`);
    expect(page.status).toBe(200);
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/]{43}='/);
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('x-robots-tag')).toContain('noindex');
    // The same page for a link that never was, so it gives nothing away.
    expect(await (await call('GET', `/view/${'A'.repeat(22)}`)).text()).toBe(await page.text());
    await call('GET', `/v1/shares/${id}`, undefined, PASS);
    expect(log.join('\n')).not.toContain(id);
    expect(log.some((l) => l.includes('GET /v1/shares/* 200'))).toBe(true);
  });

  it('is off until it is switched on', async () => {
    const run = createOpenIdiomHandler();
    for (const path of ['/v1/shares', `/view/${'A'.repeat(22)}`]) {
      const res = await run(request(path));
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('sharing_off');
    }
  });
});

describe('shared views on disk', () => {
  let dir = '';
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('keeps one private file for each, through a restart, and never the words that open it', async () => {
    dir = await mkdtemp(join(tmpdir(), 'openidiom-shares-'));
    const first = server({ store: await shareFiles(dir) });
    const id = await idOf(await first.make());
    expect(await readdir(dir)).toEqual([`${id}.json`]);
    expect((await stat(join(dir, `${id}.json`))).mode & 0o777).toBe(0o600);
    const text = await readFile(join(dir, `${id}.json`), 'utf8');
    expect(text).not.toContain(PASS);
    expect(text).not.toContain(OWNER);
    const again = server({ store: await shareFiles(dir) });
    expect((await again.call('GET', `/v1/shares/${id}`, undefined, PASS)).status).toBe(200);
    expect((await again.call('GET', '/v1/shares/..%2F..%2Fsecret', undefined, PASS)).status).toBe(404);
    await again.call('DELETE', `/v1/shares/${id}`, undefined, OWNER);
    expect(await readdir(dir)).toEqual([]);
  });

  it('is switched on from the environment', async () => {
    dir = await mkdtemp(join(tmpdir(), 'openidiom-shares-'));
    const lines: string[] = [];
    const s = await startFromEnv({ OPENIDIOM_PORT: '0', OPENIDIOM_DATA_DIR: dir, OPENIDIOM_SHARES: 'true', OPENIDIOM_SHARE_MAX_DAYS: '14' }, (l) => lines.push(l));
    try {
      expect(await (await fetch(`${s.node.url}/v1/shares`)).json()).toEqual({ on: true, days: [1, 7, 14] });
      expect(lines.some((l) => l.endsWith(' Sharing on.'))).toBe(true);
    } finally {
      await s.stop();
    }
    await expect(startFromEnv({ OPENIDIOM_PORT: '0', OPENIDIOM_DATA_DIR: dir, OPENIDIOM_SHARES: 'true', OPENIDIOM_SHARE_MAX_DAYS: '0' }, () => undefined)).rejects.toThrow('OPENIDIOM_SHARE_MAX_DAYS');
  });
});
