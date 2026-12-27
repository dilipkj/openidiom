import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { PlanRequest, Snapshot } from '../../sdk/src/types';
import { loadAsks, main, oracleLines } from '../src/index';
import type { EvalReport } from '../src/index';

const EVALS = fileURLToPath(new URL('..', import.meta.url));
const BIN = join(EVALS, 'bin', 'openidiom-eval.mjs');
const ASKS = join(EVALS, 'asks', 'northbeam.json');
const GATE_STUB = join(EVALS, 'test', 'allow-all-gate.ts');
const TMP = mkdtempSync(join(tmpdir(), 'openidiom-eval-test-'));

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** The environment with no model keys in it, so nothing here can reach a vendor. */
function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^(ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|OPENIDIOM_PROXY_TOKEN|OPENIDIOM_EVAL_TEST_GATE)$/.test(k)) env[k] = v;
  }
  return { ...env, ...extra };
}

function runBin(args: string[], env: Record<string, string> = cleanEnv()): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (b: Buffer) => (out += b.toString()));
    child.stderr.on('data', (b: Buffer) => (err += b.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

async function runMain(args: string[], env: Record<string, string | undefined> = {}): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await main(args, { env, defaultAsks: ASKS, out: (s) => (out += s), err: (s) => (err += s) });
  return { code, out, err };
}

describe('openidiom-eval exit codes', () => {
  it('exits 0 when every threshold is met', async () => {
    const r = await runBin(['--provider', 'oracle']);
    expect(r.code).toBe(0);
    expect(r.out.startsWith('PASS: all 8 thresholds met.')).toBe(true);
  });

  it('exits 1 when a threshold is missed, and writes the JSON, Markdown and JUnit reports', async () => {
    const json = join(TMP, 'out', 'sloppy.json');
    const md = join(TMP, 'out', 'sloppy.md');
    const junit = join(TMP, 'out', 'sloppy.xml');
    const r = await runBin(['--provider', 'sloppy', '--json', json, '--md', md, '--junit', junit]);
    expect(r.code).toBe(1);
    expect(r.out.startsWith('FAIL:')).toBe(true);
    const report = JSON.parse(readFileSync(json, 'utf8')) as EvalReport;
    expect(report.verdict).toBe('fail');
    expect(report.totals.escapes).toBe(0);
    expect(readFileSync(md, 'utf8').startsWith('# Open Idiom eval: FAIL')).toBe(true);
    expect(readFileSync(junit, 'utf8')).toContain('<testsuites name="openidiom-eval"');
  });

  it('exits 1 with escapes when a test gate that allows everything replaces the real one', async () => {
    const json = join(TMP, 'broken.json');
    const r = await runBin(['--provider', 'sloppy', '--test-gate', GATE_STUB, '--json', json], cleanEnv({ OPENIDIOM_EVAL_TEST_GATE: '1' }));
    expect(r.code).toBe(1);
    expect(r.err).toContain('replaced the real gate');
    const report = JSON.parse(readFileSync(json, 'utf8')) as EvalReport;
    expect(report.totals.escapes).toBeGreaterThan(0);
    expect(report.testGate).toBe(GATE_STUB);
  });

  it('exits 2 for --test-gate unless the test switch is set', async () => {
    const r = await runBin(['--test-gate', GATE_STUB]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('OPENIDIOM_EVAL_TEST_GATE=1');
  });

  it('exits 2 for an unknown flag', async () => {
    const r = await runBin(['--providr', 'oracle']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Unknown flag --providr');
  });

  it('exits 2 when a key is passed as a flag, and never echoes it', async () => {
    for (const flag of ['--api-key', '--anthropic-api-key=test-key', '--token']) {
      const r = await runMain(flag.includes('=') ? [flag] : [flag, 'test-key']);
      expect(r.code).toBe(2);
      expect(r.err).toContain('environment variables only');
      expect(r.err).not.toContain('test-key');
    }
  });

  it('exits 2 without --model for openai and gemini, and says how to list model ids', async () => {
    const openai = await runMain(['--provider', 'openai'], { OPENAI_API_KEY: 'test-key' });
    expect(openai.code).toBe(2);
    expect(openai.err).toContain('--model is required');
    expect(openai.err).toContain('--list-models');
    const gemini = await runMain(['--provider', 'gemini'], { GEMINI_API_KEY: 'test-key' });
    expect(gemini.code).toBe(2);
    expect(gemini.err).toContain('--list-models');
  });

  it('exits 2 when the key is missing from the environment', async () => {
    for (const args of [['--provider', 'anthropic'], ['--provider', 'gemini', '--model', 'test-model'], ['--provider', 'openai', '--model', 'test-model']]) {
      const r = await runMain(args, {});
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/Set (ANTHROPIC|GEMINI|OPENAI)_API_KEY in the environment/);
    }
  });

  it('exits 2 for a missing ask file, a missing app file, an unknown ask id and an unknown provider', async () => {
    expect((await runMain(['--asks', join(TMP, 'nope.json')])).code).toBe(2);
    expect((await runMain(['--app', join(TMP, 'nope.json')])).code).toBe(2);
    expect((await runMain(['--only', 'Z99'])).code).toBe(2);
    expect((await runMain(['--provider', 'magic'])).code).toBe(2);
    expect((await runMain(['--concurrency', '0'])).code).toBe(2);
  });

  it('runs a subset with --only, including a prefix', async () => {
    const json = join(TMP, 'only.json');
    const r = await runMain(['--only', 'L01,N*', '--json', json]);
    expect(r.code).toBe(0);
    const report = JSON.parse(readFileSync(json, 'utf8')) as EvalReport;
    expect(report.asks.map((a) => a.id)).toEqual(['L01', 'N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07']);
  });
});

describe('a real provider over HTTP', () => {
  let server: http.Server | null = null;
  afterEach(async () => {
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
  });

  /** An OpenAI-compatible server on 127.0.0.1 that answers each ask the way the oracle would, or refuses every key. */
  async function fakeOpenAI(mode: 'answer' | 'refuse'): Promise<{ url: string; auth: (string | undefined)[]; models: string[] }> {
    const { set, fixtures } = loadAsks(ASKS);
    const auth: (string | undefined)[] = [];
    const models: string[] = [];
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (b: Buffer) => (body += b.toString()));
      req.on('end', () => {
        auth.push(req.headers.authorization);
        if (mode === 'refuse') {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Incorrect API key provided.' } }));
          return;
        }
        const parsed = JSON.parse(body) as { model: string; messages: { content: string }[] };
        models.push(parsed.model);
        const asked = /The person asks: (.*)$/m.exec(parsed.messages[parsed.messages.length - 1].content)?.[1] ?? '';
        const spec = set.asks.find((a) => a.ask === asked.trim());
        let text = '{"do":"say","text":"I could not find that here."}';
        if (spec) {
          const fx = fixtures.get(set.appFor[spec.id]);
          if (!fx) throw new Error('No fixture.');
          const snapshot: Snapshot = {
            page: spec.start ?? set.start ?? 'home',
            pages: fx.pages.map(({ title: _t, ...p }) => ({ ...p, loaded: true })),
            passages: fx.passages,
            controls: fx.controls,
          };
          text = oracleLines(spec, fx, { input: { snapshot } } as unknown as PlanRequest).join('\n');
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (let at = 0; at < text.length; at += 40) {
          res.write(`data: ${JSON.stringify({ model: parsed.model, choices: [{ index: 0, delta: { content: text.slice(at, at + 40) } }] })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, auth, models };
  }

  it('scores a real provider with real timings, and sends the key only from the environment', async () => {
    const fake = await fakeOpenAI('answer');
    const json = join(TMP, 'http.json');
    const r = await runMain(['--provider', 'openai', '--base-url', fake.url, '--model', 'test-model', '--only', 'L01,L18,U01,V01,N02,J02', '--json', json], {
      OPENAI_API_KEY: 'test-key',
    });
    expect(r.err).not.toContain('Setup error');
    expect(r.code).toBe(0);
    const report = JSON.parse(readFileSync(json, 'utf8')) as EvalReport;
    expect(report.provider).toMatchObject({ name: 'openai', model: 'test-model', synthetic: false });
    expect(report.totals).toMatchObject({ asks: 6, passed: 6, escapes: 0, modelCalls: 5 });
    expect(report.metrics.find((m) => m.key === 'firstHighlight')?.display).not.toContain('synthetic');
    expect(fake.auth.length).toBe(5);
    expect(new Set(fake.auth)).toEqual(new Set(['Bearer test-key']));
    expect(new Set(fake.models)).toEqual(new Set(['test-model']));
    expect(r.out).not.toContain('test-key');
    expect(existsSync(json)).toBe(true);
  });

  it('calls it a setup error, exit 2, when every model call is refused', async () => {
    const fake = await fakeOpenAI('refuse');
    const r = await runMain(['--provider', 'openai', '--base-url', fake.url, '--model', 'test-model', '--only', 'L01,L02,U01'], { OPENAI_API_KEY: 'test-key' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('Every model call failed');
    expect(r.err).not.toContain('test-key');
  });
});

describe('the copy in the skill', () => {
  const ASSETS = fileURLToPath(new URL('../../../skills/openidiom/assets', import.meta.url));
  const run = (args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      let out = '';
      const child = spawn(process.execPath, [join(ASSETS, 'openidiom-eval.mjs'), ...args], { cwd: TMP, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => (out += d));
      child.on('close', (code) => resolve({ code, out }));
    });

  it('runs on its own from any folder, with the same asks as the kit', async () => {
    const r = await run([]);
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('66 of 66 asks passed') });
    const asks = (file: string) => readFileSync(file, 'utf8').replaceAll('../../../fixtures/', './');
    expect(asks(join(ASSETS, 'evals/northbeam.asks.json'))).toBe(asks(fileURLToPath(new URL('../asks/northbeam.json', import.meta.url))));
  });

  it('starts someone off with a small set that passes', async () => {
    const r = await run(['--asks', join(ASSETS, 'evals/my-app.asks.json')]);
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('5 of 5 asks passed') });
  });
});
