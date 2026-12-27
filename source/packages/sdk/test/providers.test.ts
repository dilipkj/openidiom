import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '../src/types';
import type { PlanInput, PlanRequest, PlanResult, Provider } from '../src/types';
import {
  anthropic,
  gemini,
  getAllowance,
  hostOf,
  listModels,
  mock,
  onDevice,
  onDeviceState,
  prepareOnDevice,
  openaiCompatible,
  proxy,
  registerInstall,
} from '../src/providers';
import { lineParser, sseParser } from '../src/providers/sse';
import type { SSEEvent } from '../src/providers/sse';

/* ------------------------------------------------------------------ */
/* A local server that remembers what it was sent                      */
/* ------------------------------------------------------------------ */

const KEY = 'test-key';

interface Seen {
  method: string;
  /** Path and query exactly as sent. */
  url: string;
  path: string;
  query: URLSearchParams;
  headers: http.IncomingHttpHeaders;
  /** The parsed JSON body, or null. */
  body: any;
  raw: string;
}

type Handler = (seen: Seen, res: http.ServerResponse, count: number) => void | Promise<void>;

interface Local {
  url: string;
  host: string;
  seen: Seen[];
}

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function serve(handler: Handler): Promise<Local> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8');
      const parsed = new URL(req.url ?? '/', 'http://local.test');
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      const entry: Seen = {
        method: req.method ?? '',
        url: req.url ?? '',
        path: parsed.pathname,
        query: parsed.searchParams,
        headers: req.headers,
        body,
        raw,
      };
      seen.push(entry);
      Promise.resolve(handler(entry, res, seen.length)).catch(() => res.destroy());
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, seen };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function openStream(res: http.ServerResponse, headers: Record<string, string> = {}): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...headers });
}

/** Writes text in small pieces so that events and lines arrive split across reads. */
async function dribble(res: http.ServerResponse, text: string, size = 17): Promise<void> {
  for (let at = 0; at < text.length; at += size) {
    res.write(text.slice(at, at + size));
    await wait(1);
  }
}

/* ------------------------------------------------------------------ */
/* Requests and collectors                                             */
/* ------------------------------------------------------------------ */

const INPUT: PlanInput = {
  ask: 'When does the Harbor deal close?',
  snapshot: {
    page: 'deals',
    pages: [{ id: 'deals', name: 'Deals', loaded: true }],
    passages: [{ id: 'D1', page: 'deals', text: 'Harbor Freight renewal closes on March 3.' }],
    controls: [],
  },
  history: [],
  hop: 0,
  today: 'December 18, 2026',
};

const REQUEST: PlanRequest = {
  prompt: {
    system: 'You are Open Idiom. Reply with one JSON object per line.',
    user: '<page_data page="deals">[D1] Harbor Freight renewal closes on March 3.</page_data>\nThe person asks: When does the Harbor deal close?',
  },
  input: INPUT,
};

const LINES = [
  '{"do":"highlight","chunk":"D1","quote":"closes on March 3"}',
  '{"do":"say","text":"It closes on March 3."}',
];

interface Run {
  deltas: string[];
  text: string;
  result: PlanResult;
}

async function run(provider: Provider, req: PlanRequest = REQUEST, signal?: AbortSignal): Promise<Run> {
  const deltas: string[] = [];
  const result = await provider.plan(req, { signal, onText: (delta) => deltas.push(delta) });
  return { deltas, text: deltas.join(''), result };
}

async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ProviderError);
    return err as ProviderError;
  }
  throw new Error('expected the call to throw');
}

/* ------------------------------------------------------------------ */
/* Claude                                                              */
/* ------------------------------------------------------------------ */

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

interface ClaudeReply {
  model?: string;
  deltas: string[];
  stop?: string;
  stopDetails?: unknown;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  iterations?: unknown;
}

function claudeHead(reply: ClaudeReply): string {
  return (
    sse('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_local_1',
        type: 'message',
        role: 'assistant',
        model: reply.model ?? 'claude-haiku-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: reply.input ?? 40,
          output_tokens: 1,
          cache_creation_input_tokens: reply.cacheWrite ?? 0,
          cache_read_input_tokens: reply.cacheRead ?? 0,
        },
      },
    }) + sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  );
}

const claudeDelta = (text: string): string =>
  sse('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });

function claudeTail(reply: ClaudeReply): string {
  return (
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: reply.stop ?? 'end_turn', stop_sequence: null, ...(reply.stopDetails ? { stop_details: reply.stopDetails } : {}) },
      usage: { output_tokens: reply.output ?? 21, ...(reply.iterations ? { iterations: reply.iterations } : {}) },
    }) +
    sse('message_stop', { type: 'message_stop' })
  );
}

function claudeServer(reply: ClaudeReply): Promise<Local> {
  return serve(async (_seen, res) => {
    openStream(res);
    await dribble(res, claudeHead(reply) + reply.deltas.map(claudeDelta).join('') + claudeTail(reply), 61);
    res.end();
  });
}

const claudeError = (type: string, message: string) => ({ type: 'error', error: { type, message } });

/** Retries are off so that a failure is reported at once. */
const claudeClient = (baseURL: string): Anthropic => new Anthropic({ apiKey: KEY, baseURL, maxRetries: 0 });

const CLAUDE_DELTAS = ['{"do":"highlight","chunk":"D1",', '"quote":"closes on March 3"}\n{"do":"say",', '"text":"It closes on March 3."}'];

describe('anthropic', () => {
  it('sends the Haiku request the architecture describes and streams the text in order', async () => {
    const server = await claudeServer({ deltas: CLAUDE_DELTAS, input: 40, cacheRead: 900, cacheWrite: 0, output: 21 });
    const provider = anthropic({ client: claudeClient(server.url) });
    expect(provider.id).toBe('anthropic');
    expect(provider.model).toBe('claude-haiku-5-5');
    expect(provider.host).toBe(server.host);

    const { deltas, text, result } = await run(provider);

    expect(server.seen).toHaveLength(1);
    const sent = server.seen[0];
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/messages');
    expect(sent.query.get('beta')).toBeNull();
    expect(sent.body.model).toBe('claude-haiku-5-5');
    expect(sent.body.max_tokens).toBe(700);
    expect(sent.body.stream).toBe(true);
    expect(sent.body.system).toEqual([
      { type: 'text', text: REQUEST.prompt.system, cache_control: { type: 'ephemeral' } },
    ]);
    // One user turn, and it is last: no assistant prefill.
    expect(sent.body.messages).toEqual([{ role: 'user', content: REQUEST.prompt.user }]);
    expect(sent.body.messages.at(-1).role).toBe('user');
    expect(sent.body.thinking).toEqual({ type: 'disabled' });
    expect(sent.body.output_config).toEqual({ effort: 'low' });
    for (const banned of ['temperature', 'top_p', 'top_k', 'fallbacks', 'betas']) {
      expect(sent.body).not.toHaveProperty(banned);
    }
    expect(String(sent.headers['anthropic-beta'] ?? '')).not.toContain('server-side-fallback');
    // The key travels in a header, never in the URL or the body.
    expect([sent.headers.authorization, sent.headers['x-api-key']].join(' ')).toContain(KEY);
    expect(sent.url).not.toContain(KEY);
    expect(sent.raw).not.toContain(KEY);

    expect(deltas).toEqual(CLAUDE_DELTAS);
    expect(text).toBe(CLAUDE_DELTAS.join(''));
    // Cached prompt tokens count as input.
    expect(result).toEqual({ stop: 'end', usage: { input: 940, output: 21 }, model: 'claude-haiku-5-5' });
  });

  it('builds its own client from apiKey and baseURL, and takes max_tokens from the request', async () => {
    const server = await claudeServer({ deltas: ['{"do":"say","text":"Hello."}'] });
    const provider = anthropic({ apiKey: KEY, baseURL: server.url, browser: true });
    expect(provider.host).toBe(server.host);
    const { text, result } = await run(provider, { ...REQUEST, maxTokens: 300 });
    expect(text).toBe('{"do":"say","text":"Hello."}');
    expect(result.stop).toBe('end');
    expect(server.seen[0].body.max_tokens).toBe(300);
    expect([server.seen[0].headers.authorization, server.seen[0].headers['x-api-key']].join(' ')).toContain(KEY);
  });

  it('leaves thinking out and asks for the fallback on claude-opus-5-5', async () => {
    const server = await claudeServer({ model: 'claude-opus-5-5', deltas: ['{"do":"say","text":"Hi."}'] });
    const provider = anthropic({ client: claudeClient(server.url), model: 'claude-opus-5-5' });
    const { result } = await run(provider);

    const sent = server.seen[0];
    expect(sent.path).toBe('/v1/messages');
    expect(sent.body.model).toBe('claude-opus-5-5');
    expect(sent.body).not.toHaveProperty('thinking');
    expect(sent.body.output_config).toEqual({ effort: 'low' });
    expect(sent.body.fallbacks).toBe('default');
    expect(String(sent.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    // The beta list is a header, not a body field.
    expect(sent.body).not.toHaveProperty('betas');
    expect(sent.body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(sent.body.messages.at(-1)).toEqual({ role: 'user', content: REQUEST.prompt.user });
    for (const banned of ['temperature', 'top_p', 'top_k']) expect(sent.body).not.toHaveProperty(banned);
    expect(result.stop).toBe('end');
    expect(result.model).toBe('claude-opus-5-5');
  });

  it('asks for the fallback on each model that has one, and on no other', async () => {
    const withFallback = ['claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'];
    const without = ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-4-8'];
    for (const model of [...withFallback, ...without]) {
      const server = await claudeServer({ model, deltas: ['{"do":"say","text":"Hi."}'] });
      await run(anthropic({ client: claudeClient(server.url), model }));
      const sent = server.seen[0];
      const beta = String(sent.headers['anthropic-beta'] ?? '');
      if (withFallback.includes(model)) {
        expect(sent.body.fallbacks, model).toBe('default');
        expect(beta, model).toContain('server-side-fallback-2026-07-01');
      } else {
        expect(sent.body, model).not.toHaveProperty('fallbacks');
        expect(beta, model).not.toContain('server-side-fallback');
      }
      // Only Haiku 5.5 is told to skip thinking. Every other model gets no thinking field at all.
      if (model === 'claude-haiku-5-5') expect(sent.body.thinking, model).toEqual({ type: 'disabled' });
      else expect(sent.body, model).not.toHaveProperty('thinking');
      expect(sent.body.output_config, model).toEqual({ effort: 'low' });
    }
  });

  it('never sends a dated model id', async () => {
    const server = await claudeServer({ model: 'claude-haiku-4-5', deltas: ['{"do":"say","text":"Hi."}'] });
    const provider = anthropic({ client: claudeClient(server.url), model: 'claude-haiku-4-5-20251001' });
    expect(provider.model).toBe('claude-haiku-4-5');
    await run(provider);
    expect(server.seen[0].body.model).toBe('claude-haiku-4-5');
  });

  it('counts every attempt when a fallback model answered', async () => {
    const iterations = [
      { type: 'message', model: 'claude-opus-5-5', input_tokens: 100, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 20, output_tokens: 30, cache_creation_input_tokens: 90, cache_read_input_tokens: 0 },
    ];
    const server = await claudeServer({ model: 'claude-opus-4-8', deltas: ['{"do":"say","text":"Hi."}'], input: 20, cacheWrite: 90, output: 30, iterations });
    const { result } = await run(anthropic({ client: claudeClient(server.url), model: 'claude-opus-5-5' }));
    expect(result.stop).toBe('end');
    expect(result.usage).toEqual({ input: 210, output: 35 });
    expect(result.model).toBe('claude-opus-4-8');
    expect(result.note).toBe('answered by claude-opus-4-8 after claude-opus-5-5 declined');
  });

  it('maps stop_reason refusal to stop "refusal" and max_tokens to "max_tokens"', async () => {
    const refused = await claudeServer({
      deltas: ['{"do":"say",'],
      stop: 'refusal',
      stopDetails: { type: 'refusal', category: 'cyber', explanation: null },
    });
    const first = await run(anthropic({ client: claudeClient(refused.url) }));
    expect(first.result.stop).toBe('refusal');
    expect(first.result.note).toBe('refusal: cyber');
    expect(first.result.usage).toEqual({ input: 40, output: 21 });

    const cut = await claudeServer({ deltas: ['{"do":"say","text":"It clo'], stop: 'max_tokens' });
    const second = await run(anthropic({ client: claudeClient(cut.url) }));
    expect(second.result.stop).toBe('max_tokens');
    expect(second.text).toBe('{"do":"say","text":"It clo');
  });

  it('maps 401 to auth, 429 to rate_limit, 400 to bad_request and 500 to server', async () => {
    const cases: [number, string, string][] = [
      [401, 'authentication_error', 'auth'],
      [403, 'permission_error', 'auth'],
      [429, 'rate_limit_error', 'rate_limit'],
      [400, 'invalid_request_error', 'bad_request'],
      [500, 'api_error', 'server'],
      [529, 'overloaded_error', 'server'],
    ];
    for (const [status, type, code] of cases) {
      const server = await serve((_seen, res) => json(res, status, claudeError(type, `nope ${KEY}`)));
      const err = await failure(run(anthropic({ client: claudeClient(server.url) })));
      expect(err.code, String(status)).toBe(code);
      expect(err.status, String(status)).toBe(status);
      expect(err.message, String(status)).not.toContain('—');
      expect(server.seen, String(status)).toHaveLength(1);
    }
  });

  it('keeps the key out of error messages', async () => {
    const server = await serve((_seen, res) => json(res, 400, claudeError('invalid_request_error', `bad field near ${KEY}`)));
    const err = await failure(run(anthropic({ apiKey: KEY, baseURL: server.url })));
    expect(err.code).toBe('bad_request');
    expect(err.message).toContain('bad field near');
    expect(err.message).not.toContain(KEY);
  });

  it('maps a dropped connection to network, before and during the stream', async () => {
    const dead = await serve((_seen, res) => {
      res.destroy();
    });
    const before = await failure(run(anthropic({ client: claudeClient(dead.url) })));
    expect(before.code).toBe('network');

    const cut = await serve(async (_seen, res) => {
      openStream(res);
      res.write(claudeHead({ deltas: [] }) + claudeDelta('{"do":"say",'));
      await wait(30);
      res.destroy();
    });
    const got: string[] = [];
    const during = await failure(
      anthropic({ client: claudeClient(cut.url) }).plan(REQUEST, { onText: (delta) => got.push(delta) }),
    );
    expect(during.code).toBe('network');
    expect(got).toEqual(['{"do":"say",']);
  });

  it('maps an error event inside the stream by its type', async () => {
    const server = await serve((_seen, res) => {
      openStream(res);
      res.write(claudeHead({ deltas: [] }) + claudeDelta('{"do":') + sse('error', claudeError('overloaded_error', 'Overloaded')));
      res.end();
    });
    const err = await failure(run(anthropic({ client: claudeClient(server.url) })));
    expect(err.code).toBe('server');
  });

  it('resolves "aborted" quickly when the signal fires mid-stream, and sends no text after it', async () => {
    const server = await serve(async (_seen, res) => {
      openStream(res);
      res.write(claudeHead({ deltas: [] }) + claudeDelta('{"do":"highlight",'));
      // Holds the stream open far longer than the test allows.
      await wait(8000);
      res.end(claudeDelta('late') + claudeTail({ deltas: [] }));
    });
    const controller = new AbortController();
    const deltas: string[] = [];
    let abortedAt = 0;
    const result = await anthropic({ client: claudeClient(server.url) }).plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        abortedAt = Date.now();
        controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(Date.now() - abortedAt).toBeLessThan(1000);
    expect(deltas).toEqual(['{"do":"highlight",']);
  });

  it('makes no call at all when the signal is already aborted', async () => {
    const server = await claudeServer({ deltas: ['x'] });
    const controller = new AbortController();
    controller.abort();
    const { result, deltas } = await run(anthropic({ client: claudeClient(server.url) }), REQUEST, controller.signal);
    expect(result.stop).toBe('aborted');
    expect(deltas).toEqual([]);
    expect(server.seen).toHaveLength(0);
  });

  it('hands back an error thrown by the text handler as it is', async () => {
    const server = await claudeServer({ deltas: CLAUDE_DELTAS });
    const boom = new Error('handler fault');
    await expect(
      anthropic({ client: claudeClient(server.url) }).plan(REQUEST, {
        onText: () => {
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
  });
});

/* ------------------------------------------------------------------ */
/* OpenAI-compatible                                                   */
/* ------------------------------------------------------------------ */

const chat = (delta: Record<string, unknown>, finish: string | null = null): string =>
  `data: ${JSON.stringify({ id: 'chatcmpl-local', object: 'chat.completion.chunk', model: 'local-model-1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

function chatBody(pieces: string[], finish = 'stop', usage: unknown = { prompt_tokens: 812, completion_tokens: 37, total_tokens: 849 }): string {
  return (
    chat({ role: 'assistant', content: '' }) +
    pieces.map((piece) => chat({ content: piece })).join('') +
    chat({}, finish) +
    (usage ? `data: ${JSON.stringify({ id: 'chatcmpl-local', model: 'local-model-1', choices: [], usage })}\n\n` : '') +
    'data: [DONE]\n\n'
  );
}

function chatServer(pieces: string[], finish = 'stop', usage?: unknown): Promise<Local> {
  return serve(async (_seen, res) => {
    openStream(res);
    await dribble(res, chatBody(pieces, finish, usage));
    res.end();
  });
}

describe('openaiCompatible', () => {
  it('posts the chat completions request and streams the text in order', async () => {
    const server = await chatServer(CLAUDE_DELTAS);
    const provider = openaiCompatible({ apiKey: KEY, baseURL: `${server.url}/v1/`, model: 'local-model-1' });
    expect(provider.id).toBe('openai');
    expect(provider.host).toBe(server.host);
    expect(provider.model).toBe('local-model-1');

    const { deltas, result } = await run(provider);

    expect(server.seen).toHaveLength(1);
    const sent = server.seen[0];
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/chat/completions');
    expect(sent.body).toEqual({
      model: 'local-model-1',
      stream: true,
      messages: [
        { role: 'system', content: REQUEST.prompt.system },
        { role: 'user', content: REQUEST.prompt.user },
      ],
      max_completion_tokens: 700,
      stream_options: { include_usage: true },
    });
    expect(sent.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent.url).not.toContain(KEY);
    expect(sent.raw).not.toContain(KEY);

    expect(deltas).toEqual(CLAUDE_DELTAS);
    expect(result).toEqual({ stop: 'end', usage: { input: 812, output: 37 }, model: 'local-model-1' });
  });

  it('sends no authorization header without a key, and passes extra headers and body fields', async () => {
    const server = await chatServer(['{"do":"say","text":"Hi."}'], 'stop', null);
    const provider = openaiCompatible({
      baseURL: `${server.url}/v1`,
      model: 'local-model-1',
      headers: { 'x-team': 'northbeam' },
      body: { reasoning_effort: 'low', model: 'not-this-one', stream: false, max_tokens: 9999 },
    });
    const { text, result } = await run(provider, { ...REQUEST, maxTokens: 256 });
    const sent = server.seen[0];
    expect(sent.headers).not.toHaveProperty('authorization');
    expect(sent.headers['x-team']).toBe('northbeam');
    expect(sent.body.reasoning_effort).toBe('low');
    expect(sent.body.model).toBe('local-model-1');
    expect(sent.body.stream).toBe(true);
    expect(sent.body.max_completion_tokens).toBe(256);
    expect(sent.body).not.toHaveProperty('max_tokens');
    expect(text).toBe('{"do":"say","text":"Hi."}');
    // No usage chunk was sent, so none is made up.
    expect(result).toEqual({ stop: 'end', usage: undefined, model: 'local-model-1' });
  });

  it('maps finish_reason length to max_tokens and content_filter to refusal', async () => {
    const long = await chatServer(['{"do":"say","text":"It clo'], 'length');
    expect((await run(openaiCompatible({ baseURL: `${long.url}/v1`, model: 'm' }))).result.stop).toBe('max_tokens');
    const filtered = await chatServer([], 'content_filter');
    expect((await run(openaiCompatible({ baseURL: `${filtered.url}/v1`, model: 'm' }))).result.stop).toBe('refusal');
  });

  it('maps 401 to auth without repeating what the server said about the key', async () => {
    const server = await serve((_seen, res) =>
      json(res, 401, { error: { message: `Incorrect API key provided: ${KEY}`, type: 'invalid_request_error', code: 'invalid_api_key' } }),
    );
    const err = await failure(run(openaiCompatible({ apiKey: KEY, baseURL: `${server.url}/v1`, model: 'm' })));
    expect(err.code).toBe('auth');
    expect(err.status).toBe(401);
    expect(err.message).not.toContain(KEY);
    expect(server.seen).toHaveLength(1);
  });

  it('maps 429, 404, 500 and a dead host', async () => {
    const cases: [number, string][] = [
      [429, 'rate_limit'],
      [404, 'bad_request'],
      [500, 'server'],
    ];
    for (const [status, code] of cases) {
      const server = await serve((_seen, res) => json(res, status, { error: { message: 'no' } }));
      const err = await failure(run(openaiCompatible({ apiKey: KEY, baseURL: `${server.url}/v1`, model: 'm' })));
      expect(err.code, String(status)).toBe(code);
      expect(err.status, String(status)).toBe(status);
    }
    const dead = await serve((_seen, res) => {
      res.destroy();
    });
    expect((await failure(run(openaiCompatible({ baseURL: `${dead.url}/v1`, model: 'm' })))).code).toBe('network');

    const cut = await serve(async (_seen, res) => {
      openStream(res);
      res.write(chat({ content: '{"do":' }));
      await wait(30);
      res.destroy();
    });
    expect((await failure(run(openaiCompatible({ baseURL: `${cut.url}/v1`, model: 'm' })))).code).toBe('network');
  });

  it('retries once with max_tokens when the server turns max_completion_tokens down, and remembers it', async () => {
    const server = await serve(async (seen, res) => {
      if ('max_completion_tokens' in seen.body) {
        json(res, 400, { error: { message: 'Unrecognized request argument supplied: max_completion_tokens', type: 'invalid_request_error' } });
        return;
      }
      openStream(res);
      await dribble(res, chatBody(['{"do":"say","text":"Hi."}']));
      res.end();
    });
    const provider = openaiCompatible({ apiKey: KEY, baseURL: `${server.url}/v1`, model: 'older-server' });

    const first = await run(provider);
    expect(first.text).toBe('{"do":"say","text":"Hi."}');
    expect(server.seen).toHaveLength(2);
    expect(server.seen[0].body.max_completion_tokens).toBe(700);
    expect(server.seen[1].body.max_tokens).toBe(700);
    expect(server.seen[1].body).not.toHaveProperty('max_completion_tokens');

    // The next ask goes straight to the name that worked.
    await run(provider);
    expect(server.seen).toHaveLength(3);
    expect(server.seen[2].body.max_tokens).toBe(700);
    expect(server.seen[2].body).not.toHaveProperty('max_completion_tokens');
  });

  it('drops stream_options for a server that rejects it', async () => {
    const server = await serve(async (seen, res) => {
      if ('stream_options' in seen.body) {
        json(res, 422, { detail: [{ type: 'extra_forbidden', loc: ['body', 'stream_options'], msg: 'Extra inputs are not permitted' }] });
        return;
      }
      openStream(res);
      await dribble(res, chatBody(['{"do":"say","text":"Hi."}'], 'stop', null));
      res.end();
    });
    const { text } = await run(openaiCompatible({ baseURL: `${server.url}/v1`, model: 'strict-server' }));
    expect(text).toBe('{"do":"say","text":"Hi."}');
    expect(server.seen).toHaveLength(2);
    expect(server.seen[1].body).not.toHaveProperty('stream_options');
    expect(server.seen[1].body.max_completion_tokens).toBe(700);
  });

  it('does not retry a 400 that names neither field', async () => {
    const server = await serve((_seen, res) => json(res, 400, { error: { message: 'The model `m` does not exist' } }));
    const err = await failure(run(openaiCompatible({ baseURL: `${server.url}/v1`, model: 'm' })));
    expect(err.code).toBe('bad_request');
    expect(err.message).toContain('does not exist');
    expect(server.seen).toHaveLength(1);
  });

  it('resolves "aborted" quickly when the signal fires mid-stream', async () => {
    const server = await serve(async (_seen, res) => {
      openStream(res);
      res.write(chat({ content: '{"do":"highlight",' }));
      await wait(8000);
      res.end('data: [DONE]\n\n');
    });
    const controller = new AbortController();
    const deltas: string[] = [];
    let abortedAt = 0;
    const result = await openaiCompatible({ baseURL: `${server.url}/v1`, model: 'm' }).plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        abortedAt = Date.now();
        controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(Date.now() - abortedAt).toBeLessThan(1000);
    expect(deltas).toEqual(['{"do":"highlight",']);
  });
});

/* ------------------------------------------------------------------ */
/* Gemini                                                              */
/* ------------------------------------------------------------------ */

interface GeminiPiece {
  parts?: Record<string, unknown>[];
  finishReason?: string;
  usageMetadata?: Record<string, number>;
  promptFeedback?: Record<string, unknown>;
}

/** Gemini ends its events with CRLF, which the parser must take in its stride. */
const geminiBody = (pieces: GeminiPiece[]): string =>
  pieces
    .map((piece) => {
      const chunk: Record<string, unknown> = { modelVersion: 'gemini-local-1' };
      if (piece.parts || piece.finishReason) {
        chunk.candidates = [{ content: { role: 'model', parts: piece.parts ?? [] }, finishReason: piece.finishReason, index: 0 }];
      }
      if (piece.usageMetadata) chunk.usageMetadata = piece.usageMetadata;
      if (piece.promptFeedback) chunk.promptFeedback = piece.promptFeedback;
      return `data: ${JSON.stringify(chunk)}\r\n\r\n`;
    })
    .join('');

function geminiServer(pieces: GeminiPiece[]): Promise<Local> {
  return serve(async (_seen, res) => {
    openStream(res);
    await dribble(res, geminiBody(pieces));
    res.end();
  });
}

describe('gemini', () => {
  it('posts streamGenerateContent with the key in a header and streams the text in order', async () => {
    const server = await geminiServer([
      { parts: [{ text: CLAUDE_DELTAS[0] }] },
      { parts: [{ text: 'weighing it up', thought: true }, { text: CLAUDE_DELTAS[1] }, { text: CLAUDE_DELTAS[2] }] },
      { finishReason: 'STOP', usageMetadata: { promptTokenCount: 640, candidatesTokenCount: 29, thoughtsTokenCount: 11, totalTokenCount: 680 } },
    ]);
    const provider = gemini({ apiKey: KEY, model: 'models/gemini-local-1', baseURL: server.url });
    expect(provider.id).toBe('gemini');
    expect(provider.host).toBe(server.host);
    expect(provider.model).toBe('gemini-local-1');

    const { deltas, result } = await run(provider);

    expect(server.seen).toHaveLength(1);
    const sent = server.seen[0];
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1beta/models/gemini-local-1:streamGenerateContent');
    expect([...sent.query.keys()]).toEqual(['alt']);
    expect(sent.query.get('alt')).toBe('sse');
    expect(sent.headers['x-goog-api-key']).toBe(KEY);
    expect(sent.url).not.toContain(KEY);
    expect(sent.raw).not.toContain(KEY);
    expect(sent.body).toEqual({
      systemInstruction: { parts: [{ text: REQUEST.prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: REQUEST.prompt.user }] }],
      generationConfig: { maxOutputTokens: 700 },
    });

    expect(deltas).toEqual(CLAUDE_DELTAS);
    expect(result).toEqual({ stop: 'end', usage: { input: 640, output: 40 }, model: 'gemini-local-1' });
  });

  it('maps finish reasons and a blocked prompt', async () => {
    const cases: [GeminiPiece[], PlanResult['stop']][] = [
      [[{ parts: [{ text: 'x' }], finishReason: 'MAX_TOKENS' }], 'max_tokens'],
      [[{ parts: [{ text: 'x' }], finishReason: 'SAFETY' }], 'refusal'],
      [[{ finishReason: 'PROHIBITED_CONTENT' }], 'refusal'],
      [[{ promptFeedback: { blockReason: 'SAFETY' } }], 'refusal'],
      [[{ parts: [{ text: 'x' }], finishReason: 'STOP' }], 'end'],
    ];
    for (const [pieces, stop] of cases) {
      const server = await geminiServer(pieces);
      const { result } = await run(gemini({ apiKey: KEY, model: 'gemini-local-1', baseURL: server.url, generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }));
      expect(result.stop, JSON.stringify(pieces)).toBe(stop);
      expect(server.seen[0].body.generationConfig).toEqual({ thinkingConfig: { thinkingBudget: 0 }, maxOutputTokens: 700 });
    }
  });

  it('maps 401 and a rejected key to auth, 429 to rate_limit, 503 to server', async () => {
    const invalidKey = {
      error: {
        code: 400,
        message: 'API key not valid. Please pass a valid API key.',
        status: 'INVALID_ARGUMENT',
        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
      },
    };
    const cases: [number, unknown, string][] = [
      [401, { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } }, 'auth'],
      [400, invalidKey, 'auth'],
      [400, { error: { code: 400, message: 'Invalid JSON payload received.', status: 'INVALID_ARGUMENT' } }, 'bad_request'],
      [429, { error: { code: 429, message: 'Resource has been exhausted.', status: 'RESOURCE_EXHAUSTED' } }, 'rate_limit'],
      [503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } }, 'server'],
    ];
    for (const [status, body, code] of cases) {
      const server = await serve((_seen, res) => json(res, status, body));
      const err = await failure(run(gemini({ apiKey: KEY, model: 'gemini-local-1', baseURL: server.url })));
      expect(err.code, `${status} ${code}`).toBe(code);
      expect(err.status, `${status} ${code}`).toBe(status);
      expect(err.message).not.toContain(KEY);
    }
  });

  it('resolves "aborted" quickly when the signal fires mid-stream', async () => {
    const server = await serve(async (_seen, res) => {
      openStream(res);
      res.write(geminiBody([{ parts: [{ text: '{"do":"highlight",' }] }]));
      await wait(8000);
      res.end();
    });
    const controller = new AbortController();
    const deltas: string[] = [];
    let abortedAt = 0;
    const result = await gemini({ apiKey: KEY, model: 'gemini-local-1', baseURL: server.url }).plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        abortedAt = Date.now();
        controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(Date.now() - abortedAt).toBeLessThan(1000);
    expect(deltas).toEqual(['{"do":"highlight",']);
  });
});

/* ------------------------------------------------------------------ */
/* Proxy                                                               */
/* ------------------------------------------------------------------ */

const ALLOWANCE = {
  'x-openidiom-allowance-remaining': '12',
  'x-openidiom-allowance-limit': '20',
  'x-openidiom-allowance-reset': '2026-12-19T00:00:00.000Z',
};
const BLOCKED = '{"do":"_blocked","rule":"quote.not_found","reason":"The quote is not in that passage."}';
const END = '{"do":"_end","stop":"end","usage":{"input":812,"output":37},"model":"claude-haiku-5-5"}';

function plainStream(res: http.ServerResponse, headers: Record<string, string> = {}): void {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...headers });
}

describe('proxy', () => {
  it('sends the PlanInput, streams the lines through, and turns the end line into the result', async () => {
    const server = await serve(async (_seen, res) => {
      plainStream(res, ALLOWANCE);
      await dribble(res, `${LINES[0]}\n${BLOCKED}\n${LINES[1]}\n${END}\n`, 23);
      res.end();
    });
    const provider = proxy({ url: `${server.url}/`, token: 'test-token' });
    expect(provider.id).toBe('proxy');
    expect(provider.host).toBe(server.host);

    const { deltas, text, result } = await run(provider);

    expect(server.seen).toHaveLength(1);
    const sent = server.seen[0];
    expect(sent.method).toBe('POST');
    expect(sent.path).toBe('/v1/plan');
    expect(sent.headers.authorization).toBe('Bearer test-token');
    expect(sent.headers['content-type']).toContain('application/json');
    // The structured ask goes out exactly as given. The prompt text stays behind.
    expect(sent.body).toEqual(INPUT);
    expect(sent.raw).not.toContain('You are Open Idiom');

    // Whole lines, in order, the blocked marker included. The end line is not passed on.
    expect(deltas).toEqual([`${LINES[0]}\n`, `${BLOCKED}\n`, `${LINES[1]}\n`]);
    expect(text).not.toContain('_end');
    expect(result).toEqual({
      stop: 'end',
      usage: { input: 812, output: 37 },
      model: 'claude-haiku-5-5',
      allowance: { remaining: 12, limit: 20, reset: '2026-12-19T00:00:00.000Z' },
    });
  });

  it('sends no authorization header without a token, and carries extra headers', async () => {
    const server = await serve((_seen, res) => {
      plainStream(res);
      res.end(`${LINES[1]}\n{"do":"_end","stop":"max_tokens","usage":{"input":5,"output":700},"model":"m"}`);
    });
    const { result, text } = await run(proxy({ url: server.url, headers: { 'x-session': 'abc' } }));
    expect(server.seen[0].headers).not.toHaveProperty('authorization');
    expect(server.seen[0].headers['x-session']).toBe('abc');
    expect(text).toBe(`${LINES[1]}\n`);
    // No allowance headers means no allowance in the result.
    expect(result).toEqual({ stop: 'max_tokens', usage: { input: 5, output: 700 }, model: 'm' });
  });

  it('turns 429 allowance_exhausted into ProviderError("allowance") that carries the allowance', async () => {
    const server = await serve((_seen, res) =>
      json(
        res,
        429,
        { error: 'allowance_exhausted', scope: 'install', message: 'At capacity. Add your own key to keep going.', reset: '2026-12-19T00:00:00.000Z' },
        { ...ALLOWANCE, 'x-openidiom-allowance-remaining': '0' },
      ),
    );
    const err = await failure(run(proxy({ url: server.url, token: 'test-token' })));
    expect(err.code).toBe('allowance');
    expect(err.status).toBe(429);
    expect(err.message).toBe('At capacity. Add your own key to keep going.');
    expect(err.allowance).toEqual({ remaining: 0, limit: 20, reset: '2026-12-19T00:00:00.000Z' });
  });

  it('still reports the reset time when the allowance headers are missing', async () => {
    const server = await serve((_seen, res) =>
      json(res, 429, { error: 'allowance_exhausted', scope: 'service', message: 'At capacity. Add your own key to keep going.', reset: '2026-12-19T00:00:00.000Z' }),
    );
    const err = await failure(run(proxy({ url: server.url })));
    expect(err.code).toBe('allowance');
    expect(err.allowance).toEqual({ remaining: 0, limit: 0, reset: '2026-12-19T00:00:00.000Z' });
  });

  it('maps the other error bodies', async () => {
    const cases: [number, unknown, string][] = [
      [429, { error: 'rate_limited', message: 'Slow down.' }, 'rate_limit'],
      [401, { error: 'unauthorized', message: 'Sign in again.' }, 'auth'],
      [400, { error: 'bad_request', message: 'The ask is too long.' }, 'bad_request'],
      [500, { error: 'server', message: 'The model call failed.' }, 'server'],
      [503, 'not json at all', 'server'],
    ];
    for (const [status, body, code] of cases) {
      const server = await serve((_seen, res) => json(res, status, body, ALLOWANCE));
      const err = await failure(run(proxy({ url: server.url, token: 'test-token' })));
      expect(err.code, String(status)).toBe(code);
      expect(err.status, String(status)).toBe(status);
      expect(err.message.length, String(status)).toBeGreaterThan(0);
    }
  });

  it('reports a stream that closes with no end line as a network failure', async () => {
    const server = await serve((_seen, res) => {
      plainStream(res, ALLOWANCE);
      res.end(`${LINES[0]}\n`);
    });
    const got: string[] = [];
    const err = await failure(proxy({ url: server.url }).plan(REQUEST, { onText: (delta) => got.push(delta) }));
    expect(err.code).toBe('network');
    expect(got).toEqual([`${LINES[0]}\n`]);
  });

  it('throws the error an end line carries when the model call failed mid-stream', async () => {
    const server = await serve((_seen, res) => {
      plainStream(res);
      res.end(`${LINES[0]}\n{"do":"_end","error":"rate_limited","message":"The model is busy."}\n`);
    });
    const err = await failure(run(proxy({ url: server.url })));
    expect(err.code).toBe('rate_limit');
    expect(err.message).toBe('The model is busy.');
  });

  it('resolves "aborted" quickly when the signal fires mid-stream', async () => {
    const server = await serve(async (_seen, res) => {
      plainStream(res, ALLOWANCE);
      res.write(`${LINES[0]}\n`);
      await wait(8000);
      res.end(`${END}\n`);
    });
    const controller = new AbortController();
    let abortedAt = 0;
    const deltas: string[] = [];
    const result = await proxy({ url: server.url }).plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        abortedAt = Date.now();
        controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(Date.now() - abortedAt).toBeLessThan(1000);
    expect(deltas).toEqual([`${LINES[0]}\n`]);
  });

  it('registers an install and reads the allowance', async () => {
    const server = await serve((seen, res) => {
      if (seen.path === '/v1/register') json(res, 200, { token: 'test-token-from-server' }, ALLOWANCE);
      else if (seen.path === '/v1/allowance') json(res, 200, { remaining: 12, limit: 20, reset: '2026-12-19T00:00:00.000Z' }, ALLOWANCE);
      else json(res, 404, { error: 'not_found', message: 'No such path.' });
    });

    expect(await registerInstall(server.url, 'install-0001')).toEqual({ token: 'test-token-from-server' });
    expect(server.seen[0].method).toBe('POST');
    expect(server.seen[0].path).toBe('/v1/register');
    expect(server.seen[0].body).toEqual({ install: 'install-0001' });
    expect(server.seen[0].headers).not.toHaveProperty('authorization');

    expect(await getAllowance(`${server.url}/`, 'test-token-from-server')).toEqual({
      remaining: 12,
      limit: 20,
      reset: '2026-12-19T00:00:00.000Z',
    });
    expect(server.seen[1].method).toBe('GET');
    expect(server.seen[1].path).toBe('/v1/allowance');
    expect(server.seen[1].headers.authorization).toBe('Bearer test-token-from-server');
  });

  it('reads the allowance from the headers when the body has none, and maps a refused token', async () => {
    const headersOnly = await serve((_seen, res) => json(res, 200, {}, ALLOWANCE));
    expect(await getAllowance(headersOnly.url, 'test-token')).toEqual({ remaining: 12, limit: 20, reset: '2026-12-19T00:00:00.000Z' });

    const refused = await serve((_seen, res) => json(res, 401, { error: 'unauthorized', message: 'That token is not valid.' }));
    expect((await failure(getAllowance(refused.url, 'test-token'))).code).toBe('auth');
    expect((await failure(registerInstall(refused.url, 'install-0001'))).code).toBe('auth');
  });

  it('with an install id, registers once before the first ask and sends the token it got', async () => {
    const server = await serve((seen, res) => {
      if (seen.path === '/v1/register') json(res, 200, { token: 'test-token-from-server' }, ALLOWANCE);
      else {
        plainStream(res, ALLOWANCE);
        res.end(`${LINES[0]}\n${END}\n`);
      }
    });
    const provider = proxy({ url: server.url, install: 'install-0001' });
    await run(provider);
    await run(provider);
    expect(server.seen.map((s) => s.path)).toEqual(['/v1/register', '/v1/plan', '/v1/plan']);
    expect(server.seen[0].body).toEqual({ install: 'install-0001' });
    expect(server.seen[1].headers.authorization).toBe('Bearer test-token-from-server');
    expect(server.seen[2].headers.authorization).toBe('Bearer test-token-from-server');
  });

  it('with an install id, gets a new token once when the server stops accepting the old one', async () => {
    let issued = 0;
    const server = await serve((seen, res) => {
      if (seen.path === '/v1/register') {
        issued += 1;
        json(res, 200, { token: `test-token-${issued}` });
      } else if (seen.headers.authorization === 'Bearer test-token-1') {
        json(res, 401, { error: 'unauthorized', message: 'That token is not valid.' });
      } else {
        plainStream(res);
        res.end(`${LINES[0]}\n${END}\n`);
      }
    });
    const { result } = await run(proxy({ url: server.url, install: 'install-0001' }));
    expect(result.stop).toBe('end');
    expect(server.seen.map((s) => s.path)).toEqual(['/v1/register', '/v1/plan', '/v1/register', '/v1/plan']);
    expect(server.seen[3].headers.authorization).toBe('Bearer test-token-2');

    const stuck = await serve((seen, res) => {
      if (seen.path === '/v1/register') json(res, 200, { token: 'test-token-1' });
      else json(res, 401, { error: 'unauthorized', message: 'That token is not valid.' });
    });
    expect((await failure(run(proxy({ url: stuck.url, install: 'install-0001' })))).code).toBe('auth');
    expect(stuck.seen.length).toBe(4);
  });

  it('with an install id, asks without a token when the server has the allowance switched off', async () => {
    const server = await serve((seen, res) => {
      if (seen.path === '/v1/register') json(res, 503, { error: 'allowance_off', message: 'The free allowance is switched off on this server.' });
      else {
        plainStream(res);
        res.end(`${LINES[0]}\n${END}\n`);
      }
    });
    const provider = proxy({ url: server.url, install: 'install-0001' });
    await run(provider);
    await run(provider);
    expect(server.seen.map((s) => s.path)).toEqual(['/v1/register', '/v1/plan', '/v1/plan']);
    expect(server.seen[1].headers).not.toHaveProperty('authorization');

    const planOnly = await serve((seen, res) => {
      if (seen.path === '/v1/register') json(res, 404, { error: 'not_found', message: 'There is nothing at this path.' });
      else {
        plainStream(res);
        res.end(`${LINES[0]}\n${END}\n`);
      }
    });
    expect((await run(proxy({ url: planOnly.url, install: 'install-0001' }))).result.stop).toBe('end');
    expect(planOnly.seen[1].headers).not.toHaveProperty('authorization');
  });
});

/* ------------------------------------------------------------------ */
/* On-device                                                           */
/* ------------------------------------------------------------------ */

interface StandIn {
  model: {
    availability(options?: Record<string, unknown>): Promise<string>;
    create(options?: Record<string, unknown>): Promise<{ promptStreaming(input: string, options?: { signal?: AbortSignal }): ReadableStream<string>; destroy(): void }>;
  };
  created: Record<string, unknown>[];
  prompts: string[];
  destroyed: number;
}

function standIn(state: string, chunks: string[], opts: { hold?: boolean; failAfter?: number } = {}): StandIn {
  const out: StandIn = {
    created: [],
    prompts: [],
    destroyed: 0,
    model: {
      availability: async () => state,
      create: async (options) => {
        out.created.push(options ?? {});
        return {
          promptStreaming(input, streamOptions) {
            out.prompts.push(input);
            let at = 0;
            return new ReadableStream<string>({
              start(controller) {
                streamOptions?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
              },
              async pull(controller) {
                await wait(2);
                if (opts.failAfter !== undefined && at >= opts.failAfter) {
                  controller.error(new Error('the model crashed'));
                  return;
                }
                if (at < chunks.length) controller.enqueue(chunks[at++]);
                else if (!opts.hold) controller.close();
                else await wait(8000);
              },
            });
          },
          destroy() {
            out.destroyed++;
          },
        };
      },
    },
  };
  return out;
}

describe('onDevice', () => {
  it('streams from an available model and destroys the session', async () => {
    const fake = standIn('available', CLAUDE_DELTAS);
    const provider = onDevice({ LanguageModel: fake.model, create: { expectedOutputs: [{ type: 'text', languages: ['en'] }] } });
    expect(provider.id).toBe('on-device');
    expect(provider.host).toBe('on-device');

    const { deltas, result } = await run(provider);

    // Whole objects, one per line, whatever pieces the model streamed them in.
    expect(deltas.join('')).toBe(CLAUDE_DELTAS.join('').trimEnd() + '\n');
    expect(deltas.every((d) => d.endsWith('}\n'))).toBe(true);
    expect(result).toEqual({ stop: 'end', model: provider.model });
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0].initialPrompts).toEqual([{ role: 'system', content: REQUEST.prompt.system }]);
    expect(fake.created[0].expectedOutputs).toEqual([{ type: 'text', languages: ['en'] }]);
    expect(fake.prompts).toEqual([REQUEST.prompt.user]);
    expect(fake.destroyed).toBe(1);
  });

  it('throws "unavailable" with a plain message for every state but available', async () => {
    for (const state of ['unavailable', 'downloadable', 'downloading', 'something-new']) {
      const fake = standIn(state, CLAUDE_DELTAS);
      const err = await failure(run(onDevice({ LanguageModel: fake.model })));
      expect(err.code, state).toBe('unavailable');
      expect(err.message.length, state).toBeGreaterThan(10);
      expect(fake.created, state).toHaveLength(0);
    }
  });

  it('passes on one whole object per line, however the model lays them out', async () => {
    const fenced = ['```json\n[\n  {\n    "do": "highlight", "chunk": "D1",\n    "quote": "a } and \\"{\\" inside"', '\n  },\n  {"do":"say",', '"text":"Here."}\n]\n```'];
    const { deltas } = await run(onDevice({ LanguageModel: standIn('available', fenced).model }));
    expect(deltas.every((d) => d.endsWith('\n') && d.indexOf('\n') === d.length - 1)).toBe(true);
    expect(deltas.map((d) => JSON.parse(d))).toEqual([
      { do: 'highlight', chunk: 'D1', quote: 'a } and "{" inside' },
      { do: 'say', text: 'Here.' },
    ]);
  });

  it('reports the state without throwing or starting anything', async () => {
    for (const state of ['available', 'downloadable', 'downloading', 'unavailable'] as const) {
      const fake = standIn(state, []);
      expect(await onDeviceState({ LanguageModel: fake.model })).toBe(state);
      expect(fake.created).toHaveLength(0);
    }
    expect(await onDeviceState()).toBe('missing');
    const broken = { ...standIn('available', []).model, availability: async () => Promise.reject(new Error('no')) };
    expect(await onDeviceState({ LanguageModel: broken })).toBe('unavailable');
  });

  it('gets the model ready, reports the download, and explains a refusal', async () => {
    const seen: number[] = [];
    const fake = standIn('downloadable', []);
    const create = fake.model.create;
    fake.model.create = async (options) => {
      const m = new EventTarget();
      (options?.monitor as (m: EventTarget) => void)(m);
      for (const loaded of [0, 0.5, 1]) m.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
      return create(options);
    };
    await prepareOnDevice({ LanguageModel: fake.model, onProgress: (n) => seen.push(n) });
    expect(seen).toEqual([0, 0.5, 1]);
    expect(fake.destroyed).toBe(1);

    fake.model.create = async () => Promise.reject(new DOMException('Requires a user gesture', 'NotAllowedError'));
    const err = await failure(prepareOnDevice({ LanguageModel: fake.model }));
    expect(err.code).toBe('unavailable');
    expect(err.message).toMatch(/click or a key press/);
  });

  it('throws "unavailable" where the browser has no LanguageModel', async () => {
    expect('LanguageModel' in globalThis).toBe(false);
    const err = await failure(run(onDevice()));
    expect(err.code).toBe('unavailable');
  });

  it('stops on abort and still destroys the session', async () => {
    const fake = standIn('available', ['{"do":"go","page":"deals"}\n'], { hold: true });
    const controller = new AbortController();
    const deltas: string[] = [];
    let abortedAt = 0;
    const result = await onDevice({ LanguageModel: fake.model }).plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        abortedAt = Date.now();
        controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(Date.now() - abortedAt).toBeLessThan(1000);
    expect(deltas).toEqual(['{"do":"go","page":"deals"}\n']);
    expect(fake.destroyed).toBe(1);
  });

  it('reports a model that fails mid-answer and destroys the session', async () => {
    const fake = standIn('available', ['{"do":"go","page":"deals"}\n{"do":"say",', '"text":"Here."}'], { failAfter: 1 });
    const got: string[] = [];
    const err = await failure(onDevice({ LanguageModel: fake.model }).plan(REQUEST, { onText: (delta) => got.push(delta) }));
    expect(err.code).toBe('unavailable');
    expect(got).toEqual(['{"do":"go","page":"deals"}\n']);
    expect(fake.destroyed).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* Mock                                                                */
/* ------------------------------------------------------------------ */

describe('mock', () => {
  it('streams the lines in small pieces that cut across line ends', async () => {
    const provider = mock(LINES, { chunk: 7, delayMs: 0 });
    const { deltas, text, result } = await run(provider);
    const whole = LINES.join('\n');
    expect(text).toBe(whole);
    expect(deltas).toHaveLength(Math.ceil(whole.length / 7));
    expect(deltas.every((delta) => delta.length <= 7)).toBe(true);
    // The newline falls inside a piece, not at the edge of one, so a reader has to hold a partial line.
    const withNewline = deltas.find((delta) => delta.includes('\n'));
    expect(withNewline).toBeDefined();
    expect(withNewline!.startsWith('\n') || withNewline!.endsWith('\n')).toBe(false);
    expect(result).toEqual({ stop: 'end', usage: { input: 0, output: 0 }, model: 'mock' });
    expect(provider.id).toBe('mock');
  });

  it('uses 24 characters a piece by default and records every request', async () => {
    const provider = mock(LINES, { delayMs: 1 });
    const first = await run(provider);
    const other = { ...REQUEST, input: { ...INPUT, ask: 'And who owns it?' } };
    await run(provider, other);
    expect(first.deltas[0]).toHaveLength(24);
    expect(provider.requests).toEqual([REQUEST, other]);
    expect(provider.requests[1]).toBe(other);
  });

  it('takes a function script, which may be async and sees the request', async () => {
    const provider = mock(async (req) => [`{"do":"say","text":"You asked: ${req.input.ask}"}`], { delayMs: 0 });
    const { text } = await run(provider);
    expect(text).toBe('{"do":"say","text":"You asked: When does the Harbor deal close?"}');
  });

  it('lets a script fail the plan and lets options set the ending', async () => {
    const failing = mock(() => {
      throw new ProviderError('auth', 'The key was not accepted.');
    });
    expect((await failure(run(failing))).code).toBe('auth');

    const cut = mock(LINES, { delayMs: 0, stop: 'max_tokens', usage: { input: 10, output: 700 }, host: 'models.example', model: 'scripted' });
    expect(cut.host).toBe('models.example');
    expect((await run(cut)).result).toEqual({ stop: 'max_tokens', usage: { input: 10, output: 700 }, model: 'scripted' });
  });

  it('honours abort mid-stream', async () => {
    const provider = mock(LINES, { chunk: 5, delayMs: 20 });
    const controller = new AbortController();
    const deltas: string[] = [];
    const started = Date.now();
    const result = await provider.plan(REQUEST, {
      signal: controller.signal,
      onText: (delta) => {
        deltas.push(delta);
        if (deltas.length === 2) controller.abort();
      },
    });
    expect(result.stop).toBe('aborted');
    expect(deltas).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(1000);

    const before = new AbortController();
    before.abort();
    expect((await run(provider, REQUEST, before.signal)).result.stop).toBe('aborted');
  });
});

/* ------------------------------------------------------------------ */
/* listModels                                                          */
/* ------------------------------------------------------------------ */

describe('listModels', () => {
  it('lists Claude models through the SDK', async () => {
    const server = await serve((_seen, res) =>
      json(res, 200, {
        data: [
          { type: 'model', id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', created_at: '2026-10-01T00:00:00Z' },
          { type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-01T00:00:00Z' },
        ],
        has_more: false,
        first_id: 'claude-haiku-5-5',
        last_id: 'claude-opus-5-5',
      }),
    );
    const models = await listModels('anthropic', { client: claudeClient(server.url) });
    expect(models).toEqual([
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    ]);
    expect(server.seen[0].method).toBe('GET');
    expect(server.seen[0].path).toBe('/v1/models');
    expect(server.seen[0].url).not.toContain(KEY);

    const viaKey = await listModels('anthropic', { apiKey: KEY, baseURL: server.url });
    expect(viaKey.map((m) => m.id)).toEqual(['claude-haiku-5-5', 'claude-opus-5-5']);

    const refused = await serve((_seen, res) => json(res, 401, claudeError('authentication_error', 'invalid x-api-key')));
    expect((await failure(listModels('anthropic', { client: claudeClient(refused.url) }))).code).toBe('auth');
  });

  it('lists OpenAI-compatible models from GET {baseURL}/models', async () => {
    const server = await serve((_seen, res) =>
      json(res, 200, { object: 'list', data: [{ id: 'local-model-1', object: 'model' }, { id: 'local-model-2', name: 'Local Two' }, { nope: true }] }),
    );
    const models = await listModels('openai', { apiKey: KEY, baseURL: `${server.url}/v1` });
    expect(models).toEqual([{ id: 'local-model-1' }, { id: 'local-model-2', name: 'Local Two' }]);
    expect(server.seen[0].method).toBe('GET');
    expect(server.seen[0].path).toBe('/v1/models');
    expect(server.seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
    expect(server.seen[0].url).not.toContain(KEY);

    await listModels('openai', { baseURL: `${server.url}/v1` });
    expect(server.seen[1].headers).not.toHaveProperty('authorization');
    expect((await failure(listModels('openai', {}))).code).toBe('bad_request');
  });

  it('lists Gemini models that can generate content, without the "models/" prefix', async () => {
    const server = await serve((seen, res) => {
      if (!seen.query.get('pageToken')) {
        json(res, 200, {
          models: [
            { name: 'models/gemini-local-1', displayName: 'Gemini Local 1', supportedGenerationMethods: ['generateContent', 'countTokens'] },
            { name: 'models/embedding-local', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
          ],
          nextPageToken: 'page-2',
        });
      } else {
        json(res, 200, { models: [{ name: 'models/gemini-local-2', supportedGenerationMethods: ['generateContent'] }] });
      }
    });
    const models = await listModels('gemini', { apiKey: KEY, baseURL: server.url });
    expect(models).toEqual([{ id: 'gemini-local-1', name: 'Gemini Local 1' }, { id: 'gemini-local-2' }]);
    expect(server.seen).toHaveLength(2);
    for (const sent of server.seen) {
      expect(sent.method).toBe('GET');
      expect(sent.path).toBe('/v1beta/models');
      expect(sent.headers['x-goog-api-key']).toBe(KEY);
      expect(sent.url).not.toContain(KEY);
    }
    expect(server.seen[1].query.get('pageToken')).toBe('page-2');
  });
});

/* ------------------------------------------------------------------ */
/* The shared stream reader                                            */
/* ------------------------------------------------------------------ */

function parseSSE(pieces: string[]): SSEEvent[] {
  const events: SSEEvent[] = [];
  const parser = sseParser((event) => events.push(event));
  for (const piece of pieces) parser.push(piece);
  parser.end();
  return events;
}

describe('sse reader', () => {
  const stream = ': keep-alive\n\nevent: first\ndata: {"a":1}\n\ndata: line one\ndata: line two\n\nid: 7\nretry: 100\ndata:tight\n\n';

  it('reads events whatever the line ending and wherever the pieces are cut', () => {
    const expected: SSEEvent[] = [
      { event: 'first', data: '{"a":1}' },
      { event: '', data: 'line one\nline two' },
      { event: '', data: 'tight' },
    ];
    for (const ending of ['\n', '\r\n', '\r']) {
      const text = stream.replaceAll('\n', ending);
      expect(parseSSE([text]), JSON.stringify(ending)).toEqual(expected);
      for (const size of [1, 2, 3, 5, 11]) {
        const pieces: string[] = [];
        for (let at = 0; at < text.length; at += size) pieces.push(text.slice(at, at + size));
        expect(parseSSE(pieces), `${JSON.stringify(ending)} by ${size}`).toEqual(expected);
      }
    }
  });

  it('sends a last event that was not followed by a blank line, and skips a byte order mark', () => {
    expect(parseSSE(['\uFEFFdata: one\n\ndata: [DONE]'])).toEqual([
      { event: '', data: 'one' },
      { event: '', data: '[DONE]' },
    ]);
  });

  it('splits plain lines and flushes the last one', () => {
    const lines: string[] = [];
    const parser = lineParser((line) => lines.push(line));
    for (const piece of ['{"do":"sa', 'y"}\r\n', '\n{"do":', '"_end"}']) parser.push(piece);
    expect(lines).toEqual(['{"do":"say"}', '']);
    parser.end();
    expect(lines).toEqual(['{"do":"say"}', '', '{"do":"_end"}']);
  });
});

describe('hostOf', () => {
  it('gives the host in lower case, with the port only when it is not the default', () => {
    expect(hostOf('https://API.Anthropic.com/v1/messages')).toBe('api.anthropic.com');
    expect(hostOf('https://api.openai.com:443/v1')).toBe('api.openai.com');
    expect(hostOf('http://localhost:11434/v1')).toBe('localhost:11434');
    expect(hostOf('not a url')).toBe('');
  });
});
