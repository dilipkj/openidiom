/**
 * An Open Idiom server. The page sends the structured ask, never a prompt and never a model key.
 * The wire format is written out in docs/PROVIDERS.md.
 */
import { ProviderError } from '../types';
import type { Allowance, PlanCallOptions, PlanRequest, PlanResult, Provider, ProviderErrorCode } from '../types';
import { clip, codeForStatus, hostOf, isRecord, lineParser, pump, readFailure, send, trimSlash } from './sse';
import type { Failure } from './sse';

export interface ProxyOptions {
  /** Base URL of the server, without /v1/plan. */
  url: string;
  /** Sent as a bearer token when given: the free allowance token, or the team's own. */
  token?: string;
  /**
   * A random id this install made for itself. With it and no `token`, the provider asks the server
   * for a free allowance token before the first ask, and once more if the server stops accepting
   * it. A server that has the allowance switched off is called without a token.
   */
  install?: string;
  headers?: Record<string, string>;
}

const TEXT: Record<ProviderErrorCode, string> = {
  auth: 'The server did not accept this sign-in.',
  rate_limit: 'The server is busy. Try again shortly.',
  allowance: 'The free allowance is used up. Add your own key to keep going.',
  bad_request: 'The server rejected the request.',
  network: 'The connection closed before the answer finished.',
  server: 'The server had an error.',
  unavailable: 'The server is not available.',
  not_configured: 'This server has no model set up yet.',
};

/** Error names a server may send, in an error body or on the end line. */
const NAMED: Record<string, ProviderErrorCode> = {
  unauthorized: 'auth',
  auth: 'auth',
  forbidden: 'auth',
  allowance_exhausted: 'allowance',
  allowance: 'allowance',
  rate_limited: 'rate_limit',
  rate_limit: 'rate_limit',
  bad_request: 'bad_request',
  network: 'network',
  unavailable: 'unavailable',
  not_configured: 'not_configured',
  // The server's own key was refused. Nothing the person asking can fix, so it reads as not set up.
  upstream_auth: 'not_configured',
  server: 'server',
};

function whole(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : undefined;
}

function allowanceFrom(headers: Headers): Allowance | undefined {
  const remaining = whole(headers.get('x-openidiom-allowance-remaining'));
  const limit = whole(headers.get('x-openidiom-allowance-limit'));
  if (remaining === undefined || limit === undefined) return undefined;
  const reset = headers.get('x-openidiom-allowance-reset') ?? undefined;
  return reset ? { remaining, limit, reset } : { remaining, limit };
}

function proxyError(failure: Failure, allowance: Allowance | undefined): ProviderError {
  const body = isRecord(failure.json) ? failure.json : {};
  const named = typeof body.error === 'string' ? body.error : '';
  const code: ProviderErrorCode =
    failure.status === 429 ? (named === 'allowance_exhausted' ? 'allowance' : 'rate_limit') : NAMED[named] === 'not_configured' ? 'not_configured' : codeForStatus(failure.status);
  const message = typeof body.message === 'string' && body.message.trim() ? clip(body.message, 240) : TEXT[code];
  if (code !== 'allowance') {
    const err = new ProviderError(code, message, { status: failure.status, allowance });
    err.fromServer = message !== TEXT[code];
    return err;
  }
  const reset = typeof body.reset === 'string' ? body.reset : allowance?.reset;
  const spent: Allowance = { remaining: 0, limit: allowance?.limit ?? 0 };
  if (reset) spent.reset = reset;
  return new ProviderError('allowance', message, { status: failure.status, allowance: spent });
}

function request(token: string | undefined, extra: Record<string, string> | undefined, body?: unknown): RequestInit {
  const headers = new Headers(extra);
  if (token) headers.set('authorization', `Bearer ${token}`);
  if (body === undefined) return { method: 'GET', headers };
  headers.set('content-type', 'application/json');
  return { method: 'POST', headers, body: JSON.stringify(body) };
}

/** The end line, or null for any other line. */
function endLine(line: string): Record<string, unknown> | null {
  if (!line.includes('"_end"')) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) && parsed.do === '_end' ? parsed : null;
  } catch {
    return null;
  }
}

/** A token for `install`, or null when the server has the allowance switched off or has no register path at all. */
export async function tokenFor(base: string, install: string, signal?: AbortSignal): Promise<string | null | 'aborted'> {
  const res = await send(`${base}/v1/register`, request(undefined, undefined, { install }), signal);
  if (res === 'aborted') return 'aborted';
  if (!res.ok) {
    const failure = await readFailure(res);
    if (isRecord(failure.json) && failure.json.error === 'allowance_off') return null;
    // A server that only answers /v1/plan, such as a team's own handler behind its own sign in.
    if (failure.status === 404 || failure.status === 405) return null;
    throw proxyError(failure, allowanceFrom(res.headers));
  }
  const body: unknown = await res.json().catch(() => null);
  if (!isRecord(body) || typeof body.token !== 'string' || !body.token) {
    throw new ProviderError('server', 'The server sent no token.');
  }
  return body.token;
}

export function proxy(opts: ProxyOptions): Provider {
  const base = trimSlash(opts.url);
  const install = opts.token ? '' : (opts.install ?? '').trim();
  let token = opts.token;
  // True once the server has answered a register call, with a token or with "allowance off".
  let asked = false;
  return {
    id: 'proxy',
    host: hostOf(opts.url),
    // The server picks the model. Its name comes back on the end line, in PlanResult.model.
    model: 'server',
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      const register = async (): Promise<boolean> => {
        const got = await tokenFor(base, install, call.signal);
        if (got === 'aborted') return false;
        token = got ?? undefined;
        asked = true;
        return true;
      };
      if (install && !asked && !(await register())) return { stop: 'aborted' };
      let res = await send(`${base}/v1/plan`, request(token, opts.headers, req.input), call.signal);
      if (res === 'aborted') return { stop: 'aborted' };
      if (res.status === 401 && install) {
        // The server no longer knows this token, for example after it was redeployed. Get a new one, once.
        await res.body?.cancel().catch(() => undefined);
        if (!(await register())) return { stop: 'aborted' };
        res = await send(`${base}/v1/plan`, request(token, opts.headers, req.input), call.signal);
        if (res === 'aborted') return { stop: 'aborted' };
      }
      const allowance = allowanceFrom(res.headers);
      if (!res.ok) throw proxyError(await readFailure(res), allowance);

      // Held in an object because the line handler below is what sets it.
      const seen: { end: Record<string, unknown> | null } = { end: null };
      const lines = lineParser((line) => {
        if (seen.end) return;
        const marker = endLine(line);
        if (marker) seen.end = marker;
        else call.onText(`${line}\n`);
      });
      const decoder = new TextDecoder();
      const how = await pump(res.body, call.signal, (bytes) => {
        lines.push(decoder.decode(bytes, { stream: true }));
        return seen.end !== null;
      });
      if (how === 'aborted') return allowance ? { stop: 'aborted', allowance } : { stop: 'aborted' };
      if (!seen.end) {
        lines.push(decoder.decode());
        lines.end();
      }
      // No end line means the stream was cut: the answer may be missing its last lines.
      const last = seen.end;
      if (!last) throw new ProviderError('network', TEXT.network, { allowance });

      if (typeof last.error === 'string') {
        // The model call failed after the stream had started, so the status was already 200.
        const code = NAMED[last.error] ?? 'server';
        const message = typeof last.message === 'string' && last.message.trim() ? clip(last.message, 240) : TEXT[code];
        // The headers went out before the call failed. An ask that failed is given back, and the end line says so.
        const left = isRecord(last.allowance) ? whole(last.allowance.remaining) : undefined;
        throw new ProviderError(code, message, { allowance: allowance && left !== undefined ? { ...allowance, remaining: left } : allowance });
      }

      const stop: PlanResult['stop'] = last.stop === 'max_tokens' || last.stop === 'refusal' ? last.stop : 'end';
      const result: PlanResult = { stop };
      if (isRecord(last.usage)) result.usage = { input: whole(last.usage.input), output: whole(last.usage.output) };
      if (typeof last.model === 'string' && last.model) result.model = last.model;
      if (typeof last.note === 'string' && last.note) result.note = clip(last.note, 120);
      if (allowance) result.allowance = allowance;
      return result;
    },
  };
}

async function call(url: string, init: RequestInit): Promise<Response> {
  const res = await send(url, init);
  // Without a signal there is nothing that can abort it.
  if (res === 'aborted') throw new ProviderError('network', TEXT.network);
  return res;
}

/** Gets an anonymous token for the free allowance. `installId` is a random id the install made for itself. */
export async function registerInstall(url: string, installId: string): Promise<{ token: string }> {
  const res = await call(`${trimSlash(url)}/v1/register`, request(undefined, undefined, { install: installId }));
  if (!res.ok) throw proxyError(await readFailure(res), allowanceFrom(res.headers));
  const body: unknown = await res.json().catch(() => null);
  if (!isRecord(body) || typeof body.token !== 'string' || !body.token) {
    throw new ProviderError('server', 'The server sent no token.');
  }
  return { token: body.token };
}

/** How many free asks are left today. Does not use one up. */
export async function getAllowance(url: string, token: string): Promise<Allowance> {
  const res = await call(`${trimSlash(url)}/v1/allowance`, request(token, undefined));
  const fromHeaders = allowanceFrom(res.headers);
  if (!res.ok) throw proxyError(await readFailure(res), fromHeaders);
  const body: unknown = await res.json().catch(() => null);
  const remaining = isRecord(body) ? whole(body.remaining) : undefined;
  const limit = isRecord(body) ? whole(body.limit) : undefined;
  if (isRecord(body) && remaining !== undefined && limit !== undefined) {
    return typeof body.reset === 'string' && body.reset ? { remaining, limit, reset: body.reset } : { remaining, limit };
  }
  if (fromHeaders) return fromHeaders;
  throw new ProviderError('server', 'The server sent no allowance.');
}
