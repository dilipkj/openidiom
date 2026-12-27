/**
 * A fake model on 127.0.0.1 that speaks two wire formats: the Open Idiom proxy format (/v1/register,
 * /v1/allowance, /v1/plan, see packages/sdk/src/providers/proxy.ts) and the OpenAI chat completions
 * format under /oai/v1. It streams scripted lines and records every request it was sent.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PlanInput } from '../../../../packages/sdk/src/types';

export interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** What the script sees: the structured input for the proxy, the prompt text for the OpenAI format. */
export interface Turn {
  via: 'proxy' | 'openai';
  input?: PlanInput;
  prompt: string;
}

/** Lines to stream, or an error reply. */
export type Reply = string[] | { status: number; json: unknown };

export interface FakeModel {
  url: string;
  host: string;
  /** http://127.0.0.1:port/oai/v1, a base URL for the OpenAI-compatible provider. */
  openaiBase: string;
  requests: Recorded[];
  /** Decides each answer. Defaults to saying nothing useful. */
  script: (turn: Turn) => Reply;
  allowance: { remaining: number; limit: number };
  /** Milliseconds between streamed lines. */
  lineDelay: number;
  reset(): void;
  close(): Promise<void>;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, anthropic-version, x-api-key, anthropic-dangerous-direct-browser-access',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'x-openidiom-allowance-remaining, x-openidiom-allowance-limit, x-openidiom-allowance-reset',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startFakeModel(): Promise<FakeModel> {
  const fake: FakeModel = {
    url: '',
    host: '',
    openaiBase: '',
    requests: [],
    script: () => ['{"do":"say","text":"I could not find that."}'],
    allowance: { remaining: 20, limit: 20 },
    lineDelay: 15,
    reset() {
      fake.requests.length = 0;
      fake.script = () => ['{"do":"say","text":"I could not find that."}'];
      fake.allowance = { remaining: 20, limit: 20 };
      fake.lineDelay = 15;
    },
    close: async () => undefined,
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void handle(req, res, Buffer.concat(chunks).toString('utf8')).catch(() => {
        if (!res.headersSent) res.writeHead(500, CORS);
        res.end();
      });
    });
  });

  function allowanceHeaders(): Record<string, string> {
    return {
      'x-openidiom-allowance-remaining': String(fake.allowance.remaining),
      'x-openidiom-allowance-limit': String(fake.allowance.limit),
      'x-openidiom-allowance-reset': '2026-12-19T00:00:00.000Z',
    };
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, body: string): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
    fake.requests.push({ method: req.method ?? 'GET', path, headers, body });

    if (path === '/v1/register' && req.method === 'POST') {
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ token: 'test-token' }));
      return;
    }
    if (path === '/v1/allowance') {
      res.writeHead(200, { ...CORS, ...allowanceHeaders(), 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...fake.allowance, reset: '2026-12-19T00:00:00.000Z' }));
      return;
    }
    if (path === '/v1/plan' && req.method === 'POST') {
      const input = JSON.parse(body) as PlanInput;
      const reply = fake.script({ via: 'proxy', input, prompt: '' });
      if (!Array.isArray(reply)) {
        res.writeHead(reply.status, { ...CORS, ...allowanceHeaders(), 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json));
        return;
      }
      fake.allowance.remaining = Math.max(0, fake.allowance.remaining - 1);
      res.writeHead(200, { ...CORS, ...allowanceHeaders(), 'content-type': 'text/plain; charset=utf-8' });
      for (const line of reply) {
        res.write(`${line}\n`);
        await sleep(fake.lineDelay);
      }
      res.end(`${JSON.stringify({ do: '_end', stop: 'end', usage: { input: 1200, output: 60 }, model: 'fake-model' })}\n`);
      return;
    }
    if (path === '/oai/v1/models') {
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'fake-model' }, { id: 'fake-model-large' }] }));
      return;
    }
    if (path === '/oai/v1/chat/completions' && req.method === 'POST') {
      const parsed = JSON.parse(body) as { messages?: { role: string; content: unknown }[] };
      const prompt = (parsed.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      const reply = fake.script({ via: 'openai', prompt });
      if (!Array.isArray(reply)) {
        res.writeHead(reply.status, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.json));
        return;
      }
      res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream' });
      for (const line of reply) {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `${line}\n` } }] })}\n\n`);
        await sleep(fake.lineDelay);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 50 } })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404, CORS);
    res.end();
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  fake.url = `http://127.0.0.1:${port}`;
  fake.host = `127.0.0.1:${port}`;
  fake.openaiBase = `${fake.url}/oai/v1`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

/* ------------------------------------------------------------------ */
/* Script helpers                                                      */
/* ------------------------------------------------------------------ */

/** Passages as the model sees them: from the structured input, or parsed out of the prompt text. */
export function passagesOf(turn: Turn): { id: string; text: string }[] {
  if (turn.input) return (turn.input.snapshot.passages ?? []).map((p) => ({ id: p.id, text: p.text }));
  const out: { id: string; text: string }[] = [];
  for (const line of turn.prompt.split('\n')) {
    const m = /^\[([A-Za-z0-9-]+)\] \([^)]*\) (.*)$/.exec(line);
    if (m) out.push({ id: m[1]!, text: m[2]! });
  }
  return out;
}

/** Pages offered by name, from the structured input only. */
export function pagesOf(turn: Turn): { id: string; name: string; loaded?: boolean }[] {
  return (turn.input?.snapshot.pages ?? []).map((p) => ({ id: p.id, name: p.name, loaded: p.loaded }));
}

export function line(obj: Record<string, unknown>): string {
  return JSON.stringify(obj);
}
