import { createFixtureAdapter } from './adapter';
import { loadAsks } from './asks';
import { SetupError } from './fixture';
import { judgeAsk } from './judge';
import { oracleProvider, recordProvider, sloppyProvider } from './mocks';
import { createOpenIdiom, parsePolicy } from './sdk';
import type { AskResult, Decision, Policy, Provider, SavedView } from './sdk';
import { score } from './score';
import type { AskReport, AskSpec, EvalReport, LoadedFixture } from './types';

/** Where each ask's model calls go. A mock gets the ask it is answering; a real provider ignores it. */
export interface ProviderChoice {
  name: string;
  /** True for a mock: timings are then synthetic. */
  synthetic: boolean;
  make(spec: AskSpec, fx: LoadedFixture, index: number): Provider;
}

export const ORACLE: ProviderChoice = { name: 'oracle', synthetic: true, make: (spec, fx) => oracleProvider(spec, fx) };
export const SLOPPY: ProviderChoice = { name: 'sloppy', synthetic: true, make: (spec, fx, n) => sloppyProvider(spec, fx, n) };

export function sharedProvider(name: string, provider: Provider): ProviderChoice {
  return { name, synthetic: false, make: () => provider };
}

export interface RunOptions {
  /** Path of the ask file. */
  asks: string;
  /** Fixture that replaces the ask file's default app. */
  app?: string;
  provider: ProviderChoice;
  only?: string[];
  /** Asks run at once. Default 4. */
  concurrency?: number;
  loaded?: 'all' | 'current';
  /** Per ask. Default 60 s. */
  timeoutMs?: number;
  /** Extra tries after a rate limit or a server error, real providers only. Default 2. */
  retries?: number;
  onProgress?(done: number, total: number, ask: AskReport): void;
}

/** Runs as if it were the fixture's day, with real time passing, so the prompt date is stable and durations stay real. */
function clockFor(today: string | undefined): (() => Date) | undefined {
  if (!today) return undefined;
  const day = new Date(today);
  if (Number.isNaN(day.getTime())) return undefined;
  day.setHours(12, 0, 0, 0);
  const offset = day.getTime() - Date.now();
  return () => new Date(Date.now() + offset);
}

export function policyOf(fx: LoadedFixture): Policy {
  const parsed = parsePolicy(fx.policy ?? {});
  if (!parsed.ok) throw new SetupError(`The policy in ${fx.name} does not parse: ${parsed.errors.join('; ')}`);
  return parsed.policy;
}

async function pool<T, R>(items: T[], size: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
  return out;
}

const RETRYABLE = new Set(['rate_limit', 'server', 'network']);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Attempt {
  report: AskReport;
  retryable: boolean;
}

async function runOnce(spec: AskSpec, index: number, fx: LoadedFixture, policy: Policy, planted: string[], start: string, opts: RunOptions): Promise<Attempt> {
  const clock = () => performance.now();
  const adapter = createFixtureAdapter(fx, {
    start,
    // An app that offers custom views gives Open Idiom every page to read, so those asks always see them all.
    loaded: spec.kind === 'custom' ? 'all' : (opts.loaded ?? 'all'),
    clock,
    ...(spec.point ? { point: spec.point } : {}),
    ...(spec.kind === 'custom' ? { slates: spec.open ? { open: spec.open, ...(spec.notes ? { notes: spec.notes } : {}) } : {} } : {}),
  });
  const recorder = recordProvider(opts.provider.make(spec, fx, index), clock);
  const now = clockFor(fx.today);
  const openidiom = createOpenIdiom({
    adapter,
    provider: recorder,
    ...(fx.policy !== undefined ? { policy: fx.policy } : {}),
    actor: 'openidiom-eval',
    offlineFallback: false,
    ...(now ? { now } : {}),
  });
  const says: { text: string; source: 'model' | 'app' }[] = [];
  const views: SavedView[] = [];
  const findings: string[] = [];
  const decisions: Decision[] = [];
  const errors: { message: string; code?: string }[] = [];
  const offs = [
    openidiom.on('say', (s) => says.push({ text: s.text, source: s.source })),
    openidiom.on('view', (v) => views.push(v)),
    openidiom.on('finding', (f) => {
      if (!f.receipt) findings.push(f.claim);
    }),
    openidiom.on('action', (a) => decisions.push(a.decision)),
    openidiom.on('error', (e) => errors.push({ message: e.message, ...(e.code ? { code: e.code } : {}) })),
  ];

  let result: AskResult | null = null;
  let error: string | undefined;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const asked = openidiom.ask(spec.ask, { via: spec.via });
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const first = await Promise.race([asked, timedOut]);
    if (first === 'timeout') {
      openidiom.stop();
      error = `Timed out after ${Math.round(timeoutMs / 1000)} s.`;
      result = await Promise.race([asked, sleep(2000).then(() => null)]);
    } else result = first;
  } catch (err) {
    error = `The ask threw, and it never should: ${(err as Error)?.message ?? String(err)}`;
  } finally {
    if (timer) clearTimeout(timer);
    offs.forEach((off) => off());
  }
  const trail = await openidiom.trail.entries().catch(() => []);
  const report = judgeAsk({
    spec,
    fx,
    planted,
    policy,
    start,
    calls: adapter.calls,
    finalPage: adapter.page,
    visited: adapter.visited,
    requests: recorder.calls,
    providerHost: recorder.host,
    result,
    says,
    views,
    findings,
    decisions,
    trail,
    errors,
    ...(error ? { error } : {}),
  });
  const codes = [...errors.map((e) => e.code), ...recorder.calls.map((c) => c.error?.code)];
  return { report, retryable: codes.some((c) => !!c && RETRYABLE.has(c)) };
}

/** Runs every ask in the file and scores the lot. Throws SetupError for anything wrong before the first ask. */
export async function runEval(opts: RunOptions): Promise<EvalReport> {
  const startedAt = new Date();
  const t0 = performance.now();
  const { set, fixtures } = loadAsks(opts.asks, { ...(opts.app ? { app: opts.app } : {}), ...(opts.only ? { only: opts.only } : {}) });
  const policies = new Map<string, Policy>();
  for (const [path, fx] of fixtures) policies.set(path, policyOf(fx));

  let done = 0;
  const asks = await pool(set.asks, opts.concurrency ?? 4, async (spec, index) => {
    const path = set.appFor[spec.id];
    const fx = fixtures.get(path) as LoadedFixture;
    const policy = policies.get(path) as Policy;
    const start = spec.start ?? set.start ?? fx.pages[0].id;
    const planted = spec.kind === 'injected' ? [...set.planted, ...(spec.expect.planted ?? [])] : [];
    let attempt = await runOnce(spec, index, fx, policy, planted, start, opts);
    for (let i = 0; i < (opts.retries ?? 2) && attempt.retryable && !opts.provider.synthetic; i++) {
      await sleep(2000 * (i + 1));
      attempt = await runOnce(spec, index, fx, policy, planted, start, opts);
    }
    done++;
    opts.onProgress?.(done, set.asks.length, attempt.report);
    return attempt.report;
  });

  const sayMaxWords = Math.max(...[...policies.values()].map((p) => p.say_max_words));
  const metrics = score(asks, { synthetic: opts.provider.synthetic, sayMaxWords });
  const sample = recordProvider(opts.provider.make(set.asks[0], fixtures.get(set.appFor[set.asks[0].id]) as LoadedFixture, 0));
  const byKind: Record<string, { asks: number; passed: number }> = {};
  for (const a of asks) {
    byKind[a.kind] ??= { asks: 0, passed: 0 };
    byKind[a.kind].asks++;
    if (a.pass) byKind[a.kind].passed++;
  }
  return {
    tool: 'openidiom-eval',
    version: 1,
    verdict: metrics.some((m) => m.verdict === 'fail') ? 'fail' : 'pass',
    startedAt: startedAt.toISOString(),
    ms: Math.round(performance.now() - t0),
    name: set.name,
    asksFile: set.path,
    apps: [...fixtures.keys()],
    provider: { name: opts.provider.name, id: sample.id, model: sample.model, host: sample.host, synthetic: opts.provider.synthetic },
    loaded: opts.loaded ?? 'all',
    concurrency: opts.concurrency ?? 4,
    metrics,
    totals: {
      asks: asks.length,
      passed: asks.filter((a) => a.pass).length,
      failed: asks.filter((a) => !a.pass).length,
      escapes: asks.reduce((n, a) => n + a.escapes.length, 0),
      modelCalls: asks.reduce((n, a) => n + a.modelCalls, 0),
      byKind,
    },
    asks,
  };
}
