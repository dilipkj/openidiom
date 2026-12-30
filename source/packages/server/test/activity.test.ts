import { mkdtemp, readFile, rm, stat, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createActivity } from '../src/activity';
import type { ActivityAsk, ActivityOptions, ActivityVisits } from '../src/activity';
import { createAllowance } from '../src/allowance';
import { memoryStore } from '../src/store';
import { activityFile } from '../src/activity-file';
import { createOpenIdiomHandler } from '../src/handler';
import type { OpenIdiomHandlerOptions } from '../src/handler';
import { startFromEnv } from '../src/start';
import { DEV_PAGE, IP, OTHER_IP, START, request } from './helpers';

const PASSWORD = 'not a real pass wörd';
const KEY = encodeURIComponent(PASSWORD);
const VISIT = 'a'.repeat(32);
const DAY = 24 * 60 * 60 * 1000;
let clock = START.getTime();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

function server(more: Partial<ActivityOptions> = {}, handler: OpenIdiomHandlerOptions = {}) {
  clock = START.getTime();
  const log: string[] = [];
  const activity = createActivity({ password: PASSWORD, now: () => new Date(clock), ...more });
  const run = createOpenIdiomHandler({ allowedOrigins: [DEV_PAGE], activity, log: (l) => log.push(l), ...handler });
  const send = (entries: unknown[], visit = VISIT, token?: string, ip = IP) => run(request('/v1/activity', { visit, entries }, { origin: DEV_PAGE, token }), { ip });
  const read = (token: string | undefined = KEY, ip = IP, origin?: string) => run(request('/v1/admin', undefined, { token, origin }), { ip });
  const got = async () => (await (await read()).json()) as { asks: ActivityAsk[]; visits: ActivityVisits };
  const asks = async (): Promise<ActivityAsk[]> => (await got()).asks;
  const visits = async (): Promise<ActivityVisits> => (await got()).visits;
  return { run, send, read, asks, visits, log };
}
let seq = 0;
const e = (ask: string, type: string, data: object = {}) => ({ ask, seq: ++seq, type, data });
const asked = (id: string, text: string) => e(id, 'ask', { text, page: 'deals', actor: 'Maya Example', role: 'admin', url: 'https://crm.example.test/deals?who=maya' });

describe('the activity page', () => {
  it('says how each ask ended, newest first', async () => {
    const { send, asks } = server();
    await send([asked('1', 'When does Acme renew?'), e('1', 'done', { stop: 'end', ms: 900, verified: 1 })]);
    clock += 1000;
    await send([asked('2', 'What is our refund rule?'), e('2', 'done', { stop: 'end', ms: 700, verified: 0, went: 0 })]);
    clock += 1000;
    await send([asked('3', 'Send the quote'), e('3', 'approval', { target: 'send-quote', decision: 'asked' }), e('3', 'done', { asked: 1 })]);
    await send([e('3', 'approval', { target: 'send-quote', decision: 'approved' }), e('3', 'ran', { control: 'send-quote' })]);
    clock += 1000;
    await send([asked('4', 'Email everyone'), e('4', 'action', { do: 'press', verdict: 'block', rule: 'policy.never' }), e('4', 'done', { blocked: 1 })]);
    clock += 1000;
    await send([asked('5', 'Delete it'), e('5', 'approval', { target: 'del', decision: 'asked' }), e('5', 'approval', { target: 'del', decision: 'declined' }), e('5', 'done', {})]);
    clock += 1000;
    await send([asked('6', 'scroll down'), e('6', 'instant', { name: 'scroll' })]);
    await send([e('x-1', 'approval', { target: 'archive', decision: 'asked' })]);
    expect((await asks()).map((a) => [a.text, a.outcome, a.about, a.rule])).toEqual([
      [null, 'waiting', 'archive', ''],
      ['Delete it', 'declined', 'del', ''],
      ['Email everyone', 'blocked', '', 'policy.never'],
      ['Send the quote', 'changed', 'send-quote', ''],
      ['What is our refund rule?', 'unanswered', '', ''],
      ['When does Acme renew?', 'answered', '', ''],
    ]);
  });

  it('counts a quote that was not on the page as a miss, and a keyword match as no answer', async () => {
    const { send, asks } = server();
    await send([asked('1', 'a'), e('1', 'action', { do: 'highlight', verdict: 'block', rule: 'quote.not_found' }), e('1', 'done', {})]);
    await send([asked('2', 'b'), e('2', 'done', { verified: 1, keyword: true })]);
    expect((await asks()).map((a) => a.outcome)).toEqual(['unanswered', 'unanswered']);
  });

  it('lists the rows an assistant handed over, with the rule that kept them out', async () => {
    const { send, asks } = server();
    const rows = (source: string, more: object) => e('', 'read', { via: 'tool', source, pages: [`tool:${source.toLowerCase()}`], passages: 2, of: 312, shown: false, marked: 0, ...more });
    await send([rows('HubSpot', { shown: true, marked: 2 }), rows('Ledger', {}), rows('Payroll', { rule: 'policy.never_read' })]);
    // What an ask or another assistant read is not listed, and nor is anything else that belongs to no ask.
    await send([e('look', 'read', { via: 'assistant', pages: ['deals'] }), e('1', 'read', { pages: ['deals'] }), e('', 'share', { via: 'tool' }), e('', 'read', { pages: ['deals'] })]);
    expect((await asks()).map((a) => [a.rows, a.page, a.outcome, a.rule])).toEqual([
      [{ source: 'Payroll', of: 312, marked: 0 }, 'tool:payroll', 'blocked', 'policy.never_read'],
      [{ source: 'Ledger', of: 312, marked: 0 }, 'tool:ledger', 'unshown', ''],
      [{ source: 'HubSpot', of: 312, marked: 2 }, 'tool:hubspot', 'shown', ''],
    ]);
  });

  it('lists a command that a rule or a card stopped, and counts an ask over two pages once', async () => {
    const { send, asks } = server();
    await send([e('1', 'instant', { name: 'scroll down' }), e('1', 'done', {})]);
    await send([e('2', 'instant', { name: 'open payroll' }), e('2', 'action', { do: 'go', verdict: 'block', rule: 'nav.never' }), e('2', 'done', { blocked: 1 })]);
    await send([e('3', 'instant', { name: 'open checkout' }), e('3', 'approval', { target: 'checkout', decision: 'asked' }), e('3', 'approval', { target: 'checkout', decision: 'declined' })]);
    await send([asked('4', 'When is it due?'), e('4', 'action', { do: 'go', verdict: 'allow' })]);
    await send([e('5', 'ask', { text: 'When is it due?', page: 'billing', resumes: '4' }), e('5', 'done', { verified: 1 })], `${VISIT}2`);
    expect((await asks()).map((a) => [a.text, a.outcome, a.about, a.rule])).toEqual([
      ['When is it due?', 'answered', '', ''],
      ['open checkout', 'declined', 'checkout', ''],
      ['open payroll', 'blocked', '', 'nav.never'],
    ]);
  });

  it('counts pages read ahead, and says when an answer came over from the page before', async () => {
    const { send, read } = server();
    const all = async () => (await (await read()).json()) as { asks: ActivityAsk[]; ahead: number };
    expect((await all()).ahead).toBe(0);
    await send([e('', 'read', { via: 'ahead', pages: ['u2', 'u3'], asked: ['https://crm.example.test/team?who=maya'] }), e('', 'read', { via: 'ahead', pages: ['u2'] }), e('', 'read', { via: 'ahead', pages: [] })]);
    await send([asked('1', 'When is it due?'), e('1', 'action', { do: 'go', verdict: 'allow' })]);
    await send([e('2', 'ask', { text: 'When is it due?', page: 'billing', resumes: '1' }), e('2', 'read', { via: 'kept', pages: ['billing'], lines: 2 }), e('2', 'done', { verified: 1 })], `${VISIT}2`);
    await send([asked('3', 'Who leads?'), e('3', 'done', { verified: 1 })]);
    const got = await all();
    expect(got.ahead).toBe(3);
    expect(got.asks.map((a) => [a.text, a.outcome, a.kept])).toEqual([['Who leads?', 'answered', undefined], ['When is it due?', 'answered', true]]);
    expect(JSON.stringify(got)).not.toContain('maya');
  });

  it('keeps each entry once, and never who asked, the address, a quote or an unknown field', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-activity-'));
    dirs.push(dir);
    const file = join(dir, 'activity.jsonl');
    const { send, asks, log } = server({ store: activityFile(file) });
    const entries = [asked('1', 'When?'), e('1', 'action', { do: 'highlight', verdict: 'allow', quote: 'closes on March 3', extra: 'x' }), e('1', 'model', { host: 'api.example.test' }), e('1', 'done', { verified: 1 })];
    expect((await send(entries)).status).toBe(204);
    expect((await send(entries)).status).toBe(204);
    expect(await asks()).toHaveLength(1);
    const kept = await readFile(file, 'utf8');
    // The visit itself, the ask, the refused quote's action and how it ended. The model's entry is not kept.
    expect(kept.trim().split('\n').map((l) => (JSON.parse(l) as { type: string }).type)).toEqual(['open', 'ask', 'action', 'done']);
    for (const word of ['Maya', 'maya', 'admin', 'March', 'extra', 'api.example', IP]) expect(kept).not.toContain(word);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(log.join('\n')).not.toContain('When?');
    // A line cut short does not cost the others, before it or after it.
    await appendFile(file, '{"at":"2026');
    const again = server({ store: activityFile(file) });
    expect(await again.asks()).toHaveLength(1);
    await again.send([asked('9', 'Later?')]);
    expect(await server({ store: activityFile(file) }).asks()).toHaveLength(2);
  });

  it('counts visits, and the ones that joined two ways of working', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-activity-'));
    dirs.push(dir);
    const file = join(dir, 'activity.jsonl');
    const { send, asks, visits } = server({ store: activityFile(file) });
    const at = (n: number) => String(n).repeat(32);
    // Looked and left. Sent twice, as a page that did not hear back does.
    await send([], at(1));
    await send([], at(1));
    // Asked and read the answer.
    await send([asked('1', 'When does Acme renew?'), e('1', 'done', { verified: 1 })], at(2));
    // Pointed at two things as they asked, by voice.
    await send([e('1', 'ask', { text: 'Which of these is late?', via: 'voice' }), e('1', 'done', { verified: 1, pointed: 2 })], at(3));
    // Asked for a view.
    await send([asked('1', 'Show the renewals'), e('1', 'done', { views: 1 })], at(4));
    // Asked for a change and said no.
    await send([asked('1', 'Delete it'), e('1', 'approval', { target: 'del', decision: 'asked' }), e('1', 'approval', { target: 'del', decision: 'declined' })], at(5));
    // Saw a card and walked away from it.
    await send([asked('1', 'Save it'), e('1', 'approval', { target: 'save', decision: 'asked' })], at(6));
    // The app's own code asked. Nobody did.
    await send([e('1', 'ask', { text: 'Show the renewals', by_code: true }), e('1', 'done', { views: 1 })], at(7));
    const want = { opened: 7, asked: 5, joined: 3, pointed: 1, spoke: 1, views: 1, cards: 2, decided: 1 };
    expect(await visits()).toEqual(want);
    expect(await asks()).toHaveLength(6);
    // The same after a restart, and a visit that goes on is not a new one.
    const again = server({ store: activityFile(file) });
    await again.send([], at(1));
    expect(await again.visits()).toEqual(want);
  });

  it('takes a page this server serves without a token, only where anyone may register', async () => {
    const from = (site: string, token?: string) => {
      const req = request('/v1/activity', { visit: VISIT, entries: [] }, { origin: DEV_PAGE, token });
      req.headers.set('sec-fetch-site', site);
      return req;
    };
    const allowance = (enabled = true) => createAllowance({ enabled, secret: 's'.repeat(32), store: memoryStore() });
    const anyone = server({}, { allowance: allowance(), authorize: () => false });
    expect((await anyone.run(from('same-origin'))).status).toBe(204);
    expect((await anyone.run(from('cross-site'))).status).toBe(401);
    expect((await anyone.run(from('same-origin', 'wrong'))).status).toBe(401);
    expect((await anyone.visits()).opened).toBe(1);
    for (const closed of [server({}, { authorize: () => false }), server({}, { allowance: allowance(false), authorize: () => false })]) expect((await closed.run(from('same-origin'))).status).toBe(401);
  });

  it('lets go of what is too old or too much', async () => {
    const { send, asks } = server({ days: 7, most: 10 });
    await send([asked('old', 'old')]);
    clock += 7 * DAY + 1;
    expect(await asks()).toEqual([]);
    for (let i = 0; i < 14; i++) { clock += 1000; await send([asked(`n${i}`, `n${i}`)]); }
    const left = await asks();
    expect(left.length).toBeLessThanOrEqual(10);
    expect(left[0]!.text).toBe('n13');
  });

  it('opens with the password only, slows down guessing, and never answers another site', async () => {
    const { read } = server();
    expect((await read()).status).toBe(200);
    expect((await read(KEY, IP, DEV_PAGE)).status).toBe(403);
    expect((await read(KEY, IP, 'https://evil.example')).status).toBe(403);
    for (let i = 0; i < 10; i++) expect((await read(i ? 'wrong' : '')).status).toBe(401);
    expect((await read()).status).toBe(429);
    expect((await read(KEY, OTHER_IP)).status).toBe(200);
    clock += 61_000;
    expect((await read()).status).toBe(200);
  });

  it('takes entries only from who may ask, and turns away what is not a trail', async () => {
    const { run, send, asks } = server({}, { authorize: (req) => req.headers.get('authorization') === 'Bearer team' });
    expect((await send([asked('1', 'a')])).status).toBe(401);
    expect((await run(request('/v1/activity', { visit: VISIT, entries: [] }, { origin: 'https://evil.example', token: 'team' }))).status).toBe(403);
    expect((await send([asked('1', 'a')], 'short', 'team')).status).toBe(400);
    expect((await send(Array.from({ length: 101 }, () => asked('1', 'a')), VISIT, 'team')).status).toBe(400);
    expect((await send([null, 7, { ask: '1', seq: 1, type: '__proto__' }, { ask: '1', seq: -1, type: 'ask' }], VISIT, 'team')).status).toBe(204);
    expect(await asks()).toEqual([]);
    expect((await send([asked('1', 'a')], VISIT, 'team')).status).toBe(204);
    for (let i = 0; i < 120; i++) await send([], VISIT, 'team');
    expect((await send([], VISIT, 'team')).status).toBe(429);
  });

  it('serves a page with no data in it, and is off until it is asked for', async () => {
    const { run } = server();
    const res = await run(request('/admin'));
    expect(res.headers.get('content-security-policy')).toMatch(/default-src 'none'; script-src 'sha256-[^']+'; style-src 'sha256-/);
    expect(await res.text()).toContain('Admin password');
    expect((await run(request('/admin', {}))).status).toBe(405);
    const off = createOpenIdiomHandler({});
    for (const path of ['/admin', '/v1/admin']) expect((await off(request(path))).status).toBe(503);
    expect(() => createActivity({ password: 'short' })).toThrow(/12 characters/);
  });

  it('starts from the environment and keeps the log across a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'openidiom-activity-'));
    dirs.push(dir);
    const env = { OPENIDIOM_PORT: '0', OPENIDIOM_DATA_DIR: dir, OPENIDIOM_ALLOWED_ORIGINS: DEV_PAGE, OPENIDIOM_ADMIN_PASSWORD: PASSWORD };
    const log: string[] = [];
    const one = await startFromEnv(env, (l) => log.push(l));
    await fetch(`${one.node.url}/v1/activity`, { method: 'POST', headers: { origin: DEV_PAGE, 'content-type': 'application/json' }, body: JSON.stringify({ visit: VISIT, entries: [asked('1', 'Still here?')] }) });
    await one.stop();
    const two = await startFromEnv(env, () => undefined);
    const got = (await (await fetch(`${two.node.url}/v1/admin`, { headers: { authorization: `Bearer ${KEY}` } })).json()) as { asks: ActivityAsk[]; settings: Record<string, unknown> };
    await two.stop();
    expect(got.asks[0]!.text).toBe('Still here?');
    expect(got.settings.Model).toBe('claude-haiku-5-5');
    expect(log.join('\n')).toContain('Activity page at /admin');
    expect(log.join('\n')).not.toContain(PASSWORD);
    await expect(startFromEnv({ ...env, OPENIDIOM_ADMIN_PASSWORD: 'short' }, () => undefined)).rejects.toThrow(/OPENIDIOM_ADMIN_PASSWORD/);
  });
});
