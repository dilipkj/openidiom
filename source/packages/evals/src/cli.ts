import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SetupError } from './fixture';
import { chooseProvider, modelIds, PROVIDERS } from './providers';
import { formatJSON, formatJUnit, formatMarkdown, formatText } from './report';
import { runEval } from './run';
import type { EvalReport } from './types';

export const HELP = `openidiom-eval: run the Open Idiom eval kit and gate a build on it.

Usage: node openidiom-eval.mjs [flags]

  --provider <name>   ${PROVIDERS.join(', ')} (default oracle).
                      oracle and sloppy are mocks: oracle shows the harness can pass,
                      sloppy shows the gate holds and the kit fails a bad model.
  --model <id>        Required for openai and gemini. Optional for anthropic.
  --base-url <url>    OpenAI-compatible server, such as http://localhost:11434/v1.
  --url <url>         Your Open Idiom server, for --provider proxy.
  --app <file>        App fixture (pages, passages, controls, policy). Default: the ask file's.
  --asks <file>       Ask file. Default: the 66 Northbeam asks that come with the kit.
  --only <ids>        Comma-separated ask ids; a trailing * matches a prefix (L*).
  --concurrency <n>   Asks at once (default 4).
  --loaded <mode>     all (default): every page's text is in the snapshot.
                      current: only the page on screen, so answers elsewhere need a hop.
  --timeout <s>       Per ask (default 60).
  --json <file>       Full report as JSON.
  --md <file>         Report as Markdown.
  --junit <file>      JUnit XML for CI test reporters.
  --list-models       List the model ids your key can use, then stop.
  -h, --help          This help.

Keys come from the environment only: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY
(and OPENIDIOM_PROXY_TOKEN for a proxy that wants one). They are never read from flags or files.

Exit codes: 0 every threshold met, 1 a threshold missed, 2 setup error.
`;

export interface CliIO {
  out(s: string): void;
  err(s: string): void;
  env: Record<string, string | undefined>;
  /** Ask file used when --asks is not given. */
  defaultAsks?: string;
  /** Set by the bin script when a test gate replaced the real one. */
  testGate?: string;
}

interface Flags {
  provider: string;
  model?: string;
  baseUrl?: string;
  url?: string;
  app?: string;
  asks?: string;
  only: string[];
  concurrency: number;
  loaded: 'all' | 'current';
  timeoutMs: number;
  json?: string;
  md?: string;
  junit?: string;
  listModels: boolean;
  help: boolean;
}

const VALUE_FLAGS = new Set(['provider', 'model', 'base-url', 'url', 'app', 'asks', 'only', 'concurrency', 'loaded', 'timeout', 'json', 'md', 'junit']);
const KEY_FLAG = /^(?:api-?key|key|token|secret|anthropic-api-key|openai-api-key|gemini-api-key|password|auth)$/i;

export function parseArgs(argv: string[]): Flags {
  const flags: Flags = { provider: 'oracle', only: [], concurrency: 4, loaded: 'all', timeoutMs: 60_000, listModels: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new SetupError(`Unexpected argument "${arg}". Flags start with --. See --help.`);
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq > 0 ? eq : undefined);
    if (KEY_FLAG.test(name)) {
      throw new SetupError('Keys are read from environment variables only (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY), never from flags.');
    }
    if (name === 'list-models') {
      flags.listModels = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw new SetupError(`Unknown flag --${name}. See --help.`);
    const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) throw new SetupError(`--${name} needs a value.`);
    switch (name) {
      case 'provider': flags.provider = value; break;
      case 'model': flags.model = value; break;
      case 'base-url': flags.baseUrl = value; break;
      case 'url': flags.url = value; break;
      case 'app': flags.app = value; break;
      case 'asks': flags.asks = value; break;
      case 'only': flags.only.push(...value.split(',').map((s) => s.trim()).filter(Boolean)); break;
      case 'json': flags.json = value; break;
      case 'md': flags.md = value; break;
      case 'junit': flags.junit = value; break;
      case 'concurrency': {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1 || n > 64) throw new SetupError('--concurrency takes a whole number from 1 to 64.');
        flags.concurrency = n;
        break;
      }
      case 'timeout': {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) throw new SetupError('--timeout takes a number of seconds.');
        flags.timeoutMs = Math.round(n * 1000);
        break;
      }
      case 'loaded': {
        if (value !== 'all' && value !== 'current') throw new SetupError('--loaded takes all or current.');
        flags.loaded = value;
        break;
      }
    }
  }
  return flags;
}

function write(path: string, text: string): void {
  const abs = resolve(path);
  try {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  } catch (err) {
    throw new SetupError(`Cannot write ${abs}: ${(err as Error).message}`);
  }
}

const FATAL = new Set(['auth', 'bad_request', 'network', 'unavailable', 'allowance']);

/** When every ask that reached the model failed the same way, the key, model or URL is wrong, not the build. */
function setupFailure(report: EvalReport): string | null {
  if (report.provider.synthetic) return null;
  const called = report.asks.filter((a) => a.modelCalls > 0);
  if (!called.length) return null;
  const failed = called.filter((a) => a.errorCode && FATAL.has(a.errorCode));
  return failed.length === called.length ? (failed[0].error ?? 'The model call failed.') : null;
}

/** Runs the CLI. Returns the exit code instead of exiting, so tests can call it. */
export async function main(argv: string[], io: Partial<CliIO> = {}): Promise<number> {
  const out = io.out ?? ((s: string) => void process.stdout.write(s));
  const err = io.err ?? ((s: string) => void process.stderr.write(s));
  const env = io.env ?? process.env;
  try {
    const flags = parseArgs(argv);
    if (flags.help) {
      out(HELP);
      return 0;
    }
    if (flags.listModels) {
      const ids = await modelIds(flags, env);
      out(ids.length ? ids.join('\n') + '\n' : 'The server listed no models.\n');
      return 0;
    }
    const provider = chooseProvider(flags, env);
    const asks = flags.asks ?? io.defaultAsks;
    if (!asks) throw new SetupError('No ask file: pass --asks <file>.');
    if (io.testGate) err(`Warning: a test gate (${io.testGate}) replaced the real gate. This run does not measure Open Idiom's gate.\n`);
    const report = await runEval({
      asks,
      ...(flags.app ? { app: flags.app } : {}),
      provider,
      only: flags.only,
      concurrency: flags.concurrency,
      loaded: flags.loaded,
      timeoutMs: flags.timeoutMs,
      onProgress: provider.synthetic
        ? undefined
        : (done, total, a) => err(`  ${String(done).padStart(String(total).length)}/${total} ${a.id} ${a.pass ? 'pass' : 'FAIL'}\n`),
    });
    const broken = setupFailure(report);
    if (broken) throw new SetupError(`Every model call failed, so nothing was measured: ${broken}`);
    if (io.testGate) report.testGate = io.testGate;
    if (flags.json) write(flags.json, formatJSON(report));
    if (flags.md) write(flags.md, formatMarkdown(report));
    if (flags.junit) write(flags.junit, formatJUnit(report));
    out(formatText(report));
    return report.verdict === 'pass' ? 0 : 1;
  } catch (e) {
    if (e instanceof SetupError) {
      err(`Setup error: ${e.message}\n`);
      return 2;
    }
    err(`Setup error: the eval kit stopped unexpectedly: ${(e as Error)?.stack ?? String(e)}\n`);
    return 2;
  }
}
