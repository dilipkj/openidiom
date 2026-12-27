/**
 * Shared stream reading for the fetch-based providers: URL helpers, a server-sent events parser,
 * a plain line parser, a reader loop that honours abort, and HTTP failure mapping.
 */
import { ProviderError } from '../types';
import type { ProviderErrorCode } from '../types';

/** Host of a URL as the policy sees it: lower case, with the port when it is not the default one. */
export function hostOf(url: string): string {
  try {
    const base = (globalThis as { location?: { href?: string } }).location?.href;
    return new URL(url, base).host.toLowerCase();
  } catch {
    return '';
  }
}

export function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export interface SSEEvent {
  /** Empty when the stream names no event type. */
  event: string;
  data: string;
}

export interface TextSink {
  push(text: string): void;
  end(): void;
}

/** Server-sent events: lines end with LF, CRLF or CR, a blank line sends the event. */
export function sseParser(onEvent: (event: SSEEvent) => void): TextSink {
  let buffer = '';
  let started = false;
  let event = '';
  let data: string[] = [];

  const takeLine = (line: string): void => {
    if (line === '') {
      if (data.length) onEvent({ event, data: data.join('\n') });
      event = '';
      data = [];
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
  };

  return {
    push(text) {
      if (!started && text) {
        started = true;
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      }
      // Start at the last held character: a CR kept back may be the first half of a CRLF.
      let i = buffer.length ? buffer.length - 1 : 0;
      buffer += text;
      let start = 0;
      for (; i < buffer.length; i++) {
        const ch = buffer.charCodeAt(i);
        if (ch !== 10 && ch !== 13) continue;
        if (ch === 13 && i + 1 === buffer.length) break;
        takeLine(buffer.slice(start, i));
        if (ch === 13 && buffer.charCodeAt(i + 1) === 10) i++;
        start = i + 1;
      }
      buffer = buffer.slice(start);
    },
    end() {
      const rest = buffer.replace(/\r$/, '');
      buffer = '';
      if (rest) takeLine(rest);
      // Some servers close without the final blank line. Send what was complete.
      takeLine('');
    },
  };
}

/** Plain text, one line at a time. A last line with no newline is sent on end(). */
export function lineParser(onLine: (line: string) => void): TextSink {
  let buffer = '';
  const emit = (line: string): void => onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
  return {
    push(text) {
      buffer += text;
      let start = 0;
      let nl: number;
      while ((nl = buffer.indexOf('\n', start)) !== -1) {
        const line = buffer.slice(start, nl);
        start = nl + 1;
        emit(line);
      }
      buffer = buffer.slice(start);
    },
    end() {
      const rest = buffer;
      buffer = '';
      if (rest) emit(rest);
    },
  };
}

const DROPPED = 'The connection dropped before the answer finished.';

/**
 * Reads a stream chunk by chunk. Returns 'aborted' as soon as the signal fires, 'done' when the
 * stream ends or `onChunk` returns true. A failed read becomes a network ProviderError, while
 * anything `onChunk` throws passes through untouched.
 */
export async function pump<T>(
  body: ReadableStream<T> | null | undefined,
  signal: AbortSignal | undefined,
  onChunk: (chunk: T) => boolean | void,
  onReadError: (err: unknown) => Error = () => new ProviderError('network', DROPPED),
): Promise<'done' | 'aborted'> {
  if (!body) throw onReadError(new Error('no body'));
  const reader = body.getReader();
  const cancel = (): void => {
    reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      if (signal?.aborted) return 'aborted';
      let step: ReadableStreamReadResult<T>;
      try {
        step = await reader.read();
      } catch (err) {
        if (signal?.aborted) return 'aborted';
        throw onReadError(err);
      }
      if (signal?.aborted) return 'aborted';
      if (step.done) return 'done';
      if (onChunk(step.value) === true) return 'done';
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}

/** fetch that reports an abort as a value and a failed connection as a network ProviderError. */
export async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response | 'aborted'> {
  if (signal?.aborted) return 'aborted';
  try {
    return await fetch(url, { ...init, signal });
  } catch {
    if (signal?.aborted) return 'aborted';
    throw new ProviderError('network', `Could not reach ${hostOf(url) || 'the model host'}.`);
  }
}

export interface Failure {
  status: number;
  /** The first part of the response body, for checks that look for a field name. */
  text: string;
  json: unknown;
  /** The vendor's own message, when the body had one. */
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function vendorMessage(json: unknown): string {
  const body = Array.isArray(json) ? json[0] : json;
  if (!isRecord(body)) return '';
  const error = body.error;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  if (typeof body.message === 'string') return body.message;
  if (typeof error === 'string') return error;
  return '';
}

export async function readFailure(res: Response): Promise<Failure> {
  let text = '';
  try {
    text = (await res.text()).slice(0, 4000);
  } catch {
    // An unreadable error body still leaves the status to go on.
  }
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: a gateway page, or nothing.
  }
  return { status: res.status, text, json, message: vendorMessage(json) };
}

export function codeForStatus(status: number): ProviderErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'server';
}

/** Vendor text for a person to read: one line, clipped, with the key taken out if it was echoed. */
export function scrub(text: string, secret?: string): string {
  const safe = secret && secret.length >= 4 ? text.split(secret).join('[key]') : text;
  return clip(safe, 200);
}

/**
 * A short plain sentence for each failure. The vendor's own words are added for bad requests and
 * server errors only: an auth error can echo part of the key.
 */
export function describe(code: ProviderErrorCode, host: string, status?: number, detail?: string): string {
  const who = host || 'The model host';
  const tail = detail ? `: ${detail}` : '.';
  const code3 = status ? ` (${status})` : '';
  switch (code) {
    case 'auth':
      return `${who} did not accept the key.`;
    case 'rate_limit':
      return `${who} is rate limiting this key. Try again shortly.`;
    case 'bad_request':
      return `${who} rejected the request${code3}${tail}`;
    case 'network':
      return `Could not reach ${host || 'the model host'}.`;
    default:
      return `${who} had an error${code3}${tail}`;
  }
}

export function httpError(failure: Failure, host: string, secret?: string): ProviderError {
  const code = codeForStatus(failure.status);
  return new ProviderError(code, describe(code, host, failure.status, scrub(failure.message, secret)), {
    status: failure.status,
  });
}

export { isRecord };
