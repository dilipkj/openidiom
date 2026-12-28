import { relative, resolve } from 'node:path';
import { runCheck } from './check';
import type { AskCheck, CheckReport } from './check';
import { SetupError, findChrome } from './chrome';
import { formatMap } from './map';

export const HELP = `openidiom-check: open your app in a real browser, ask Open Idiom something and see that the answer lands.

Usage: openidiom-check <address> [flags]        such as openidiom-check http://localhost:5173

It opens the address at a desktop and a phone size, clicks the Open Idiom button, types an ask and
checks that words on the page were marked and are on screen. It saves a picture of each step.
With no --ask it asks about a sentence it finds on the page.
It also lists the controls Open Idiom cannot use, and what to do about each.

  --ask <words>       What to ask. Give it as often as you like.
  --expect <words>    For the ask before it: these words must be marked or said.
  --expect-approval   For the ask before it: it must stop at an approval card.
  --expect-nothing    For the ask before it: the app cannot answer, so nothing may be marked.
  --map               Only list the controls. Open Idiom does not have to be in the app yet.
  --sign-in           Opens a window and waits for you to sign in to your app first.
  --no-phone          Only the desktop size.
  --timeout <s>       How long one answer may take (default 30).
  --out <folder>      Where the pictures go (default .openidiom-check). It keeps itself out of git.
  --no-pictures       Take none.
  --json              Print the result as JSON.
  -h, --help          This help.

It never approves anything: a card that opens is declined. Your asks go to whatever model your app
uses, so use a test copy with made-up data. It uses the Chrome, Edge or Chromium that is already
here; set CHROME_PATH to name one. Nothing is downloaded.

Exit codes: 0 all good, 1 something did not land, 2 it could not run.
`;

export interface CheckFlags {
  url: string;
  asks: AskCheck[];
  mapOnly: boolean;
  signIn: boolean;
  phone: boolean;
  timeoutMs: number;
  out: string | null;
  json: boolean;
  help: boolean;
}

export interface CheckIO {
  out(s: string): void;
  err(s: string): void;
  env: Record<string, string | undefined>;
}

export function parseArgs(argv: string[]): CheckFlags {
  const flags: CheckFlags = { url: '', asks: [], mapOnly: false, signIn: false, phone: true, timeoutMs: 30_000, out: '.openidiom-check', json: false, help: false };
  const last = (flag: string): AskCheck => {
    const one = flags.asks.at(-1);
    if (!one) throw new SetupError(`${flag} goes after the --ask it is for.`);
    return one;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const value = (): string => {
      const v = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (!v?.trim()) throw new SetupError(`${name} needs a value.`);
      return v.trim();
    };
    switch (name) {
      case '-h': case '--help': flags.help = true; break;
      case '--ask': flags.asks.push({ ask: value(), expect: { kind: 'shown' } }); break;
      case '--expect': last(name).expect = { kind: 'words', text: value() }; break;
      case '--expect-approval': last(name).expect = { kind: 'card' }; break;
      case '--expect-nothing': last(name).expect = { kind: 'nothing' }; break;
      case '--map': flags.mapOnly = true; break;
      case '--sign-in': flags.signIn = true; break;
      case '--no-phone': flags.phone = false; break;
      case '--no-pictures': flags.out = null; break;
      case '--out': flags.out = value(); break;
      case '--json': flags.json = true; break;
      case '--timeout': {
        const n = Number(value());
        if (!(n > 0 && n <= 600)) throw new SetupError('--timeout takes a number of seconds, up to 600.');
        flags.timeoutMs = n * 1000;
        break;
      }
      default:
        if (arg.startsWith('-')) throw new SetupError(`Unknown flag ${name}. See --help.`);
        if (flags.url) throw new SetupError(`One address at a time: ${flags.url} or ${arg}.`);
        flags.url = arg;
    }
  }
  if (flags.help) return flags;
  if (flags.mapOnly && flags.asks.length) throw new SetupError('--map asks nothing, so leave out --ask.');
  if (!flags.url) throw new SetupError('Give it the address of your app, such as openidiom-check http://localhost:5173. See --help.');
  if (!/^[a-z]+:\/\//i.test(flags.url)) flags.url = `http://${flags.url}`;
  if (!/^(?:https?|file):\/\//i.test(flags.url) || !URL.canParse(flags.url)) throw new SetupError(`${flags.url} is not an address a browser opens.`);
  return flags;
}

export function formatReport(r: CheckReport): string {
  const short = (file: string): string => relative(process.cwd(), file) || file;
  const out = [`Open Idiom check of ${r.url}`, r.browser, ''];
  const mapped = r.map ? [...formatMap(r.map), ...(r.mapPage ? [`  See them on a picture of the page: ${short(r.mapPage)}`] : []), ''] : [];
  if (!r.sizes.length) return `${[...out, ...mapped].join('\n').trimEnd()}\n`;
  let done = 0;
  let good = 0;
  const pictures: string[] = [];
  for (const s of r.sizes) {
    out.push(`${s.name === 'phone' ? 'Phone' : 'Desktop'}, ${s.width} by ${s.height}`);
    out.push(s.why ? `  ✗ ${s.why}` : '  ✓ Open Idiom is on the page');
    done++;
    if (!s.why) good++;
    if (s.picture) pictures.push(s.picture);
    for (const a of s.asks) {
      done++;
      if (a.ok) good++;
      out.push(`  ${a.ok ? '✓' : '✗'} ${a.ask}`);
      if (a.why) out.push(`      ${a.why}`);
      if (a.marked.length) out.push(`      Marked: ${a.marked.map((m) => `"${m}"`).join(', ')}`);
      if (a.view) out.push(`      Opened a custom view: ${a.view}`);
      if (a.card) out.push(`      Stopped at the card: ${a.card} (declined)`);
      if (a.said) out.push(`      Said: ${a.said}`);
      if (a.ok) out.push(`      On ${a.place}, after ${(a.ms / 1000).toFixed(1)} s`);
      if (a.picture) pictures.push(a.picture);
    }
    out.push('');
  }
  out.push(...mapped);
  if (r.keys.length) {
    done++;
    out.push(`✗ Something shaped like a model key is in ${r.keys.join(', ')}. Anyone who opens the page can read it. Move it to your server, and make a new key.`, '');
  }
  if (r.answeredBy) out.push(`Answered by: ${r.answeredBy}`);
  out.push(`Other hosts reached during the asks: ${r.hosts.join(', ') || 'none'}`);
  for (const n of r.notes) out.push(`Note: ${n}`);
  if (pictures.length) out.push(`Pictures: ${pictures.map(short).join(', ')}`);
  out.push('', r.ok ? `All ${done} passed. Look at the pictures too: a check cannot tell whether it looks right.` : `${done - good} of ${done} did not pass.`);
  return `${out.join('\n')}\n`;
}

/** Runs the command and returns the exit code, so a test can call it. */
export async function main(argv: string[], io: Partial<CheckIO> = {}): Promise<number> {
  const out = io.out ?? ((s: string) => void process.stdout.write(s));
  const err = io.err ?? ((s: string) => void process.stderr.write(s));
  try {
    const flags = parseArgs(argv);
    if (flags.help) {
      out(HELP);
      return 0;
    }
    const chrome = findChrome(io.env ?? process.env);
    if (!chrome) throw new SetupError('No Chrome, Edge or Chromium was found. Install one, or set CHROME_PATH to where it is.');
    const report = await runCheck({ ...flags, chrome, pictures: flags.out === null ? null : resolve(flags.out), progress: (line) => err(`${line}\n`) });
    out(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
    return report.ok ? 0 : 1;
  } catch (e) {
    err(`${e instanceof SetupError ? '' : 'The check stopped: '}${(e as Error).message}\n`);
    return 2;
  }
}
