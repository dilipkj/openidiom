/**
 * The Open Idiom server as one web-standard function: a Request in, a streaming Response out. It runs on
 * Node (see node.ts), Workers, Deno, Bun or inside a framework route.
 *
 * POST /v1/plan takes the structured ask, never a prompt. The server filters the snapshot with its
 * own policy, builds the prompt itself, calls the model with its own key, runs the gate on every
 * line, and streams the lines on, with blocked ones replaced by a `_blocked` marker and an `_end`
 * line last. The wire format is written out in docs/PROVIDERS.md.
 */
import { isInstallToken } from './allowance';
import type { Admission, AllowanceService, AllowanceState } from './allowance';
import { costMicros } from './allowance';
import {
  SLATE_MAX_TOKENS,
  anthropic,
  buildPrompt,
  checkAction,
  countFill,
  countMark,
  CLAUDE_DEFAULT_MODEL,
  createLineFeeder,
  filterSnapshot,
  hostAllowed,
  parsePolicy,
  resolvePolicy,
} from './engine';
import type { Decision, PlanInput, PlanResult, Policy, PolicyInput, Provider, RunCounters, Snapshot } from './engine';
import { parsePlanInput, readBody } from './input';
import { bearer, failure, isJson, json } from './reply';
import { ACTIVITY_PATH } from './activity';
import type { Activity } from './activity';
import { GUEST_PATH } from './shares';
import type { Shares } from './shares';
import type { SpeechEngine } from './speech';

export const MAX_BODY_BYTES = 256 * 1024;
const MAX_REGISTER_BYTES = 4 * 1024;
/** The longest line the voice says. A say line is at most 24 words by default, and an approval line is not longer. */
const MAX_SPOKEN_CHARS = 300;
const DEFAULT_MAX_TOKENS = 700;
const PROBE_MS = 5 * 60 * 1000;
const PROBE_WAIT_MS = 15 * 1000;
const ALLOWANCE_HEADERS = ['x-openidiom-allowance-remaining', 'x-openidiom-allowance-limit', 'x-openidiom-allowance-reset'];
const AT_CAPACITY = 'At capacity. Add your own key to keep going.';

/** True lets the request through, false refuses it with 401, a Response is sent as it is, and { role } lets it through with that policy role. */
export type AuthorizeResult = boolean | Response | { role?: string };
export type Authorize = (req: Request) => AuthorizeResult | Promise<AuthorizeResult>;

export interface OpenIdiomHandlerOptions {
  /** Where the model call goes. Default: anthropic(), which reads ANTHROPIC_API_KEY from the environment. */
  provider?: Provider;
  /** Model for the default provider. Default claude-haiku-5-5. */
  model?: string;
  /** The server's own policy: an object, JSON text or the YAML subset. Default: the default policy. */
  policy?: PolicyInput;
  /** Assistant name in the prompt. Default "Open Idiom". */
  name?: string;
  /** Origins that may call from a browser, such as chrome-extension://<id> or http://localhost:5173. "*" allows any. */
  allowedOrigins?: string[];
  /**
   * The team's own auth for /v1/plan. Not asked for requests that carry a free allowance token.
   * It gets the request before the body is read, so it should look at headers only (or read a clone).
   */
  authorize?: Authorize;
  /** The free allowance. Without it, /v1/register and /v1/allowance answer 503 allowance_off. */
  allowance?: AllowanceService;
  /** The voice behind /v1/speak. Without it that path answers 503 voice_off and pages use the browser's voice. */
  speech?: SpeechEngine;
  /** US dollars a day for spoken lines asked for with a free allowance token. Default 1. */
  speechUsdPerDay?: number;
  /** Links to copies of custom views, made with createShares(). Without it, /v1/shares answers 503 sharing_off. */
  shares?: Shares;
  /** The activity page at /admin, made with createActivity(). Without it, its paths answer 503 activity_off. */
  activity?: Activity;
  /** Take the client address from the first x-forwarded-for hop. Only behind a proxy you run. */
  trustProxy?: boolean;
  /** Output token cap for one plan. Default 700, or 2400 for an app with slates on. */
  maxTokens?: number;
  /**
   * Whether a model key is in place. When given, /healthz says so as `model`, so a page can tell a
   * server that is up from one that can answer. Left out, /healthz says only `ok`.
   */
  modelReady?: boolean;
  /** Called with one line per request: time, method, path, status, ms, tokens, allowance left. Never content. */
  log?: (line: string) => void;
  now?: () => Date;
}

/** What the host knows about the connection and a Request does not carry. */
export interface ClientInfo {
  /** The peer address. Used only for the per-network count, as a salted hash, and never stored or logged. */
  ip?: string;
}

export type OpenIdiomHandler = (req: Request, info?: ClientInfo) => Promise<Response>;

interface Done {
  status: number;
  tokens?: { input: number; output: number };
  left?: number;
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return '';
  }
};

/** A path for the log. The id in a shared link says which view it is, so it stays out. */
const logPath = (path: string): string => path.replace(/(\/(?:v1\/shares|view)\/)[^/]+/, '$1*').slice(0, 60);

function allowanceHeaders(state: AllowanceState): Record<string, string> {
  return {
    'x-openidiom-allowance-remaining': String(state.remaining),
    'x-openidiom-allowance-limit': String(state.limit),
    'x-openidiom-allowance-reset': state.reset,
  };
}

function errorCode(err: unknown): string {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : 'server';
}

/** A model failure before anything was streamed, as an HTTP answer. Vendor text is never passed on: it can echo configuration. */
function upstreamFailure(err: unknown): { status: number; error: string; message: string } {
  switch (errorCode(err)) {
    case 'auth':
      // No key, or one the model host refuses. The page shows this apart from a model that is down.
      return { status: 502, error: 'upstream_auth', message: "The model host did not accept this server's key. The server owner needs to check it." };
    case 'rate_limit':
      return { status: 429, error: 'rate_limited', message: 'The model host is busy. Try again shortly.' };
    case 'unavailable':
      return { status: 503, error: 'unavailable', message: 'The model client could not start on this server.' };
    default:
      return { status: 502, error: 'upstream_error', message: 'The model host could not answer. Try again shortly.' };
  }
}

/** The same failure after the stream started, as the error an end line carries. */
function streamFailure(err: unknown): { error: string; message: string } {
  const up = upstreamFailure(err);
  if (up.error !== 'upstream_error') return { error: up.error, message: up.message };
  return { error: 'server', message: up.message };
}

/** Mirrors the runner's counters, so limits and the current page hold across the lines of one plan. */
function advance(counters: RunCounters, decision: Decision): void {
  const action = decision.action;
  if (!action) return;
  switch (action.do) {
    case 'go':
      if (decision.verdict === 'allow') counters.page = action.page;
      break;
    case 'highlight':
      counters.highlights++;
      countMark(counters, decision);
      if (decision.impliedGo) counters.page = decision.impliedGo;
      break;
    case 'ink':
      counters.inks++;
      countMark(counters, decision);
      if (decision.impliedGo) counters.page = decision.impliedGo;
      break;
    case 'finding':
      counters.findings++;
      break;
    case 'say':
      counters.says++;
      break;
    case 'view':
    case 'slate':
      counters.views++;
      break;
    case 'fill':
      countFill(counters, decision);
      if (decision.verdict === 'allow' && decision.impliedGo) counters.page = decision.impliedGo;
      break;
    case 'press':
      if (decision.verdict === 'ask') counters.pendingApproval = true;
      else if (decision.verdict === 'allow' && decision.impliedGo) counters.page = decision.impliedGo;
      break;
  }
}

function hasPassageOrPage(snapshot: Snapshot): boolean {
  return snapshot.passages.length > 0 || snapshot.pages.some((p) => p.loaded === false);
}

export function createOpenIdiomHandler(opts: OpenIdiomHandlerOptions = {}): OpenIdiomHandler {
  const parsed = parsePolicy(opts.policy ?? {});
  // A policy that does not parse is never half applied: the server does not start with it.
  if (!parsed.ok) throw new Error(`The server policy does not parse: ${parsed.errors.join('; ')}`);
  const basePolicy: Policy = parsed.policy;
  const provider: Provider = opts.provider ?? anthropic({ model: opts.model ?? CLAUDE_DEFAULT_MODEL });
  const allowance = opts.allowance;
  const now = opts.now ?? (() => new Date());
  const anyOrigin = (opts.allowedOrigins ?? []).some((o) => o.trim() === '*');
  const origins = new Set((opts.allowedOrigins ?? []).map((o) => o.trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean));

  function corsFor(origin: string): Record<string, string> {
    return {
      'access-control-allow-origin': origin,
      'access-control-expose-headers': ALLOWANCE_HEADERS.join(', '),
      vary: 'origin',
    };
  }

  function clientIp(req: Request, info: ClientInfo | undefined): string {
    if (opts.trustProxy) {
      const first = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim();
      if (first) return first;
    }
    return info?.ip ?? 'unknown';
  }

  /** What this server runs with, in words, for the activity page. Never a key or a token. */
  function settings(): Record<string, unknown> {
    const p = basePolicy;
    return {
      'Answering': !p.enabled ? 'Switched off in the policy' : opts.modelReady === false ? 'No model key yet' : 'On',
      'Model': provider.model,
      'Voice': opts.speech ? 'On' : "The browser's own",
      'Apps that may call': opts.allowedOrigins ?? [],
      'May change things': p.mode === 'act' ? 'Yes, after approval where the rules ask for it' : 'No, it only shows',
      'Stops for approval': p.needs_say_so,
      'Never allowed': p.never,
      'Pages never read': p.never_read,
    };
  }

  async function register(req: Request, info: ClientInfo | undefined, done: Done): Promise<Response> {
    if (!allowance?.enabled) return failure(503, 'allowance_off', 'The free allowance is switched off on this server. Add your own key to keep going.');
    if (!isJson(req)) return failure(415, 'unsupported_media_type', 'Send the body as application/json.');
    const body = await readBody(req, MAX_REGISTER_BYTES);
    if (!body.ok) return failure(body.status, body.status === 413 ? 'too_large' : 'bad_request', body.message);
    let install: unknown;
    try {
      install = (JSON.parse(body.text) as { install?: unknown } | null)?.install;
    } catch {
      install = undefined;
    }
    const token = typeof install === 'string' ? await allowance.register(install) : null;
    if (!token) return failure(400, 'bad_request', 'The install id must be 16 to 64 letters, digits, - or _.');
    const state = await allowance.peek(install as string, clientIp(req, info));
    done.left = state.remaining;
    return json(200, { token }, allowanceHeaders(state));
  }

  async function allowanceLeft(req: Request, info: ClientInfo | undefined, done: Done): Promise<Response> {
    if (!allowance?.enabled) return failure(503, 'allowance_off', 'The free allowance is switched off on this server.');
    const token = bearer(req);
    const install = token ? await allowance.verify(token) : null;
    if (!install) return failure(401, 'unauthorized', 'This install token is not valid. Register again.');
    const state = await allowance.peek(install, clientIp(req, info));
    done.left = state.remaining;
    return json(200, state, allowanceHeaders(state));
  }

  /** Who is asking: a free allowance install, the team's own auth, or nobody needs to say. A Response is the refusal. */
  /**
   * With the allowance on, anyone may register and ask. So a page this server serves itself may send its activity without
   * registering first: opening a page must not use up one of the new installs its network gets in a day. Only a browser
   * can say `same-origin`, and a page cannot say it for itself.
   */
  async function activityCaller(req: Request): Promise<unknown> {
    if (allowance?.enabled && !bearer(req) && req.headers.get('sec-fetch-site') === 'same-origin') return {};
    return caller(req);
  }

  async function caller(req: Request): Promise<{ install: string | null; role?: string } | Response> {
    const token = bearer(req);
    let install: string | null = null;
    let role: string | undefined;
    if (token && isInstallToken(token)) {
      if (!allowance?.enabled) return failure(503, 'allowance_off', 'The free allowance is switched off on this server. Add your own key to keep going.');
      install = await allowance.verify(token);
      if (!install) return failure(401, 'unauthorized', 'This install token is not valid. Register again.');
    } else if (opts.authorize) {
      const verdict = await opts.authorize(req);
      if (verdict instanceof Response) return verdict;
      if (verdict === false || verdict === null || verdict === undefined) return failure(401, 'unauthorized', 'This request is not signed in.');
      if (typeof verdict === 'object' && typeof verdict.role === 'string' && verdict.role) role = verdict.role;
    } else if (allowance) {
      // A server that offers the allowance never serves plans without a token, even with the allowance switched off.
      if (!allowance.enabled) return failure(503, 'allowance_off', 'The free allowance is switched off on this server. Add your own key to keep going.');
      return failure(401, 'unauthorized', 'Register for a free allowance token first.');
    }
    return role ? { install, role } : { install };
  }

  async function speak(req: Request, info: ClientInfo | undefined): Promise<Response> {
    const speech = opts.speech;
    if (!speech) return failure(503, 'voice_off', 'This server has no voice.');
    const who = await caller(req);
    if (who instanceof Response) return who;
    if (!isJson(req)) return failure(415, 'unsupported_media_type', 'Send the body as application/json.');
    const body = await readBody(req, MAX_REGISTER_BYTES);
    if (!body.ok) return failure(body.status, body.status === 413 ? 'too_large' : 'bad_request', body.message);
    let raw: { text?: unknown; lang?: unknown };
    try {
      raw = (JSON.parse(body.text) as typeof raw | null) ?? {};
    } catch {
      raw = {};
    }
    const text = typeof raw.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > MAX_SPOKEN_CHARS) return failure(400, 'bad_request', `The text must be 1 to ${MAX_SPOKEN_CHARS} characters.`);
    const lang = typeof raw.lang === 'string' && /^[a-z]{2}(?:-[A-Za-z0-9-]{2,12})?$/i.test(raw.lang) ? raw.lang : undefined;
    if (who.install && allowance && !(await allowance.admitLine(who.install, clientIp(req, info), opts.speechUsdPerDay ?? 1))) {
      return failure(429, 'allowance_exhausted', 'The free voice is used up for today.');
    }
    let audio: Awaited<ReturnType<SpeechEngine['speak']>>;
    try {
      audio = await speech.speak(text, { lang, signal: req.signal });
    } catch {
      return failure(502, 'upstream_error', 'The voice service could not answer.');
    }
    if (who.install && allowance) await allowance.chargeLine(speech.micros(text.length));
    return new Response(audio.body, { status: 200, headers: { 'content-type': audio.type, 'cache-control': 'no-store' } });
  }

  async function plan(req: Request, info: ClientInfo | undefined, done: Done, finish: (done: Done) => void): Promise<Response> {
    const who = await caller(req);
    if (who instanceof Response) return who;
    const { install, role } = who;

    // An answer to a known install says what it has left, refusals included.
    const refuse = async (status: number, error: string, message: string): Promise<Response> => {
      if (!install || !allowance) return failure(status, error, message);
      const state = await allowance.peek(install, clientIp(req, info));
      done.left = state.remaining;
      return failure(status, error, message, allowanceHeaders(state));
    };

    if (!isJson(req)) return refuse(415, 'unsupported_media_type', 'Send the body as application/json.');
    const body = await readBody(req, MAX_BODY_BYTES);
    if (!body.ok) return refuse(body.status, body.status === 413 ? 'too_large' : 'bad_request', body.message);
    let raw: unknown;
    try {
      raw = JSON.parse(body.text);
    } catch {
      return refuse(400, 'bad_request', 'The body is not JSON.');
    }
    const checked = parsePlanInput(raw);
    if (!checked.ok) return refuse(400, 'bad_request', checked.message);
    const input: PlanInput = checked.input;

    if (opts.modelReady === false) return refuse(503, 'not_configured', 'This server has no model key yet. The server owner needs to add one.');
    const policy = resolvePolicy(basePolicy, role);
    if (!policy.enabled) return refuse(503, 'unavailable', 'Open Idiom is switched off on this server.');
    if (!hostAllowed(policy, provider.host)) return refuse(503, 'unavailable', "The server's policy does not allow its own model host.");

    let admission: Admission | null = null;
    if (install && allowance) {
      admission = await allowance.admit(install, clientIp(req, info));
      if (!admission.ok) {
        done.left = 0;
        return json(
          429,
          { error: 'allowance_exhausted', scope: admission.scope, message: AT_CAPACITY, reset: admission.reset },
          allowanceHeaders(admission),
        );
      }
      done.left = admission.remaining;
    }

    const cut = filterSnapshot(policy, input.snapshot);
    const filtered = cut.snapshot;
    const planned: PlanInput = { ...input, snapshot: filtered };
    const built = buildPrompt(planned, { policy, name: opts.name });
    const maxTokens = opts.maxTokens ?? (planned.snapshot.slates ? SLATE_MAX_TOKENS : DEFAULT_MAX_TOKENS);
    const promptChars = built.prompt.system.length + built.prompt.user.length;

    const encoder = new TextEncoder();
    const abort = new AbortController();
    const onClientGone = () => abort.abort();
    req.signal?.addEventListener('abort', onClientGone, { once: true });
    if (req.signal?.aborted) abort.abort();
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let closed = false;
    let wrote = false;
    /** A line the page can use went out, so the ask counts even when the rest of it fails. */
    let answered = false;
    let streamed = 0;
    let wake: () => void = () => {};
    const firstLine = new Promise<void>((resolve) => {
      wake = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        out = controller;
      },
      cancel() {
        closed = true;
        abort.abort();
      },
    });
    const write = (line: unknown): void => {
      if (closed) return;
      try {
        out.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        wrote = true;
      } catch {
        closed = true;
        abort.abort();
      }
      wake();
    };

    const counters: RunCounters = { page: filtered.page, highlights: 0, inks: 0, findings: 0, says: 0, views: 0, pendingApproval: false };
    const feeder = createLineFeeder((obj) => {
      let decision: Decision;
      try {
        decision = checkAction(obj, { snapshot: filtered, policy, counters, withheld: cut.withheldControls, ask: input.ask });
      } catch {
        // A line the gate cannot even check is never passed on.
        write({ do: '_blocked', rule: 'action.unknown', reason: 'The server could not check this line.' });
        return;
      }
      if (decision.verdict === 'block' || !decision.action) {
        // The page asks once more about a highlight that could not be placed, so it is told which one.
        const missed = decision.action?.do === 'highlight' ? { chunk: decision.action.chunk, quote: decision.action.quote } : {};
        // The reason a control is not ready is the app's own sentence, and the page says it to the person.
        const line = decision.line ? { line: decision.line } : {};
        const verb = decision.action && (decision.action.do === 'press' || decision.action.do === 'fill') ? { verb: decision.action.do } : {};
        write({ do: '_blocked', rule: decision.rule, reason: decision.reason, ...missed, ...verb, ...line });
        return;
      }
      answered = true;
      write(decision.action);
      advance(counters, decision);
    });

    let result: PlanResult | null = null;
    let failed: unknown = null;
    const call = hasPassageOrPage(filtered)
      ? provider.plan(
          { prompt: built.prompt, input: planned, maxTokens },
          {
            signal: abort.signal,
            onText(delta) {
              streamed += delta.length;
              feeder.push(delta);
            },
          },
        )
      : // Nothing the server's policy lets the model read: no model call, nothing to pay for.
        Promise.resolve<PlanResult>({ stop: 'end', usage: { input: 0, output: 0 }, model: provider.model });
    const settled = call
      .then(
        (value) => {
          result = value;
        },
        (err: unknown) => {
          failed = err;
        },
      )
      .then(() => {
        feeder.end();
        wake();
      });

    /** An ask the model never answered does not count. A person who walked away from a running one does. */
    const giveBack = async (): Promise<AllowanceState | null> => {
      if (!install || !allowance || !admission?.ok || answered || abort.signal.aborted) return null;
      const ip = clientIp(req, info);
      await allowance.refund(install, ip);
      const state = await allowance.peek(install, ip);
      done.left = state.remaining;
      return state;
    };

    const account = async (): Promise<void> => {
      req.signal?.removeEventListener('abort', onClientGone);
      const settledResult = result as PlanResult | null;
      // Usage the model reported, or for a call cut short, an estimate that errs high.
      const usage = settledResult?.usage;
      const tokens =
        usage && (usage.input !== undefined || usage.output !== undefined)
          ? { input: usage.input ?? 0, output: usage.output ?? 0 }
          : settledResult || streamed > 0
            ? { input: Math.ceil(promptChars / 3), output: Math.ceil(streamed / 3) }
            : { input: 0, output: 0 };
      done.tokens = tokens;
      if (admission?.ok && allowance) {
        await allowance.charge(costMicros(settledResult?.model || provider.model, tokens)).catch(() => undefined);
      }
      finish(done);
    };

    // Hold the status until there is a first line or an answer, so a model failure can still be an HTTP error.
    await firstLine;
    if (failed && !wrote) {
      await settled;
      if (!wrote) {
        const left = await giveBack();
        closed = true;
        const up = upstreamFailure(failed);
        done.status = up.status;
        await account();
        const state = left ?? admission;
        return failure(up.status, up.error, up.message, state ? allowanceHeaders(state) : undefined);
      }
    }

    done.status = 200;
    void settled.then(async () => {
      const finalResult = result as PlanResult | null;
      if (!closed) {
        if (failed) {
          const left = await giveBack();
          write({ do: '_end', stop: 'error', ...streamFailure(failed), ...(left ? { allowance: { remaining: left.remaining } } : {}) });
        } else if (finalResult && finalResult.stop !== 'aborted') {
          const usage = finalResult.usage ?? {};
          const end: Record<string, unknown> = {
            do: '_end',
            stop: finalResult.stop,
            usage: { input: usage.input ?? 0, output: usage.output ?? 0 },
            model: finalResult.model || provider.model,
          };
          if (finalResult.note) end.note = finalResult.note;
          write(end);
        }
        try {
          out.close();
        } catch {
          // The reader went away first.
        }
        closed = true;
      }
      await account();
    });

    const headers = new Headers(admission ? allowanceHeaders(admission) : undefined);
    headers.set('content-type', 'text/plain; charset=utf-8');
    headers.set('cache-control', 'no-store');
    headers.set('x-accel-buffering', 'no');
    return new Response(stream, { status: 200, headers });
  }

  let probe: { at: number; result: Promise<{ status: number; error?: string }> } | null = null;

  /** One real, tiny model call, so a monitor can tell a key that works from one that is only there. Anyone may ask, so one answer serves for five minutes. */
  async function modelHealth(): Promise<Response> {
    if (opts.modelReady === false) return json(503, { ok: false, error: 'not_configured' });
    if (!probe || Date.now() - probe.at > PROBE_MS) {
      const input: PlanInput = { ask: 'ping', snapshot: { page: '', pages: [], passages: [], controls: [] }, history: [], hop: 0 };
      const result = provider
        .plan({ prompt: { system: 'Reply with one word.', user: 'ping' }, input, maxTokens: 1 }, { signal: AbortSignal.timeout(PROBE_WAIT_MS), onText: () => undefined })
        .then(
          async (r) => {
            await allowance?.charge(costMicros(r.model || provider.model, { input: r.usage?.input ?? 0, output: r.usage?.output ?? 0 })).catch(() => undefined);
            return r.stop === 'aborted' ? { status: 503, error: 'timeout' } : { status: 200 };
          },
          (err: unknown) => ({ status: 503, error: upstreamFailure(err).error }),
        );
      probe = { at: Date.now(), result };
    }
    const { status, error } = await probe.result;
    return json(status, error ? { ok: false, error } : { ok: true });
  }

  return async function handle(req: Request, info?: ClientInfo): Promise<Response> {
    const started = Date.now();
    let path = '/';
    try {
      path = new URL(req.url).pathname.replace(/\/+$/, '') || '/';
    } catch {
      // A relative URL: route on nothing, answer 404.
    }
    const method = req.method.toUpperCase();
    const done: Done = { status: 0 };
    let logged = false;
    const finish = (final: Done): void => {
      if (logged || !opts.log) return;
      logged = true;
      let line = `${now().toISOString()} ${method} ${logPath(path)} ${final.status} ${Date.now() - started}ms`;
      if (final.tokens) line += ` in=${final.tokens.input} out=${final.tokens.output}`;
      if (final.left !== undefined) line += ` left=${final.left}`;
      try {
        opts.log(line);
      } catch {
        // A broken logger must not break a request.
      }
    };

    const origin = req.headers.get('origin');
    // The page a shared link opens is served from here, so for that page's own calls this address is an allowed origin.
    const own = opts.shares && GUEST_PATH.test(path) && origin !== null && hostOf(origin) === (req.headers.get('host') ?? '').toLowerCase();
    const allowed = origin !== null && (anyOrigin || origins.has(origin.toLowerCase()) || !!own);
    const cors = origin !== null && allowed ? corsFor(origin) : {};
    const route = (name: string) => path === name || path.endsWith(name);

    let res: Response;
    let streaming = false;
    try {
      if (origin !== null && !allowed) {
        res = failure(403, 'forbidden', 'This origin is not allowed to call this server.');
      } else if (method === 'OPTIONS') {
        res = new Response(null, {
          status: 204,
          headers: origin === null ? {} : {
            'access-control-allow-methods': opts.shares ? 'GET, POST, PUT, DELETE, OPTIONS' : 'GET, POST, OPTIONS',
            'access-control-allow-headers': 'authorization, content-type',
            'access-control-max-age': '600',
          },
        });
      } else if (route('/healthz/model')) {
        res = method === 'GET' ? await modelHealth() : failure(405, 'method_not_allowed', 'Use GET.', { allow: 'GET' });
      } else if (route('/healthz')) {
        const health: Record<string, boolean> = { ok: true };
        if (opts.modelReady !== undefined) health.model = opts.modelReady;
        if (opts.speech) health.voice = true;
        res = method === 'GET' ? json(200, health) : failure(405, 'method_not_allowed', 'Use GET.', { allow: 'GET' });
      } else if (route('/v1/plan')) {
        if (method !== 'POST') res = failure(405, 'method_not_allowed', 'Use POST.', { allow: 'POST' });
        else {
          res = await plan(req, info, done, finish);
          streaming = res.status === 200;
        }
      } else if (route('/v1/speak')) {
        res = method === 'POST' ? await speak(req, info) : failure(405, 'method_not_allowed', 'Use POST.', { allow: 'POST' });
      } else if (route('/v1/register')) {
        res = method === 'POST' ? await register(req, info, done) : failure(405, 'method_not_allowed', 'Use POST.', { allow: 'POST' });
      } else if (route('/v1/allowance')) {
        res = method === 'GET' ? await allowanceLeft(req, info, done) : failure(405, 'method_not_allowed', 'Use GET.', { allow: 'GET' });
      } else if (ACTIVITY_PATH.test(path)) {
        res = opts.activity
          ? await opts.activity.handle(req, path, { caller: () => activityCaller(req), ip: clientIp(req, info), settings: settings() })
          : failure(503, 'activity_off', 'The activity page is switched off on this server.');
      } else if (/\/(v1\/shares|view)(\/|$)/.test(path)) {
        res = opts.shares
          ? ((await opts.shares.handle(req, path, { caller: () => caller(req), ip: clientIp(req, info) })) ?? failure(404, 'not_found', 'There is nothing at this path.'))
          : failure(503, 'sharing_off', 'Sharing is switched off on this server.');
      } else {
        res = failure(404, 'not_found', 'There is nothing at this path.');
      }
    } catch {
      res = failure(500, 'server', 'The server had an error.');
      streaming = false;
    }

    // Copy, because a Response from authorize may have headers that cannot be changed.
    const headers = new Headers(res.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, value);
    const answer = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    if (!streaming) finish({ ...done, status: res.status });
    return answer;
  };
}
