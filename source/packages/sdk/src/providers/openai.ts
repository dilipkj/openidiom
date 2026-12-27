/**
 * Any server that speaks the OpenAI chat completions format: OpenAI, OpenRouter, Ollama,
 * LM Studio, LiteLLM, vLLM. Plain fetch, no SDK.
 */
import { ProviderError } from '../types';
import type { PlanCallOptions, PlanRequest, PlanResult, Provider } from '../types';
import { codeForStatus, describe, hostOf, httpError, isRecord, pump, readFailure, scrub, send, sseParser, trimSlash } from './sse';

export interface OpenAICompatibleOptions {
  /** Left out for local servers that take none. */
  apiKey?: string;
  /** Up to and including the version part, for example http://localhost:11434/v1. */
  baseURL: string;
  /** No default. Pick one from listModels('openai', ...). */
  model: string;
  headers?: Record<string, string>;
  /** Extra fields for the request body, such as a reasoning setting. Cannot replace model, messages, stream or the token limit. */
  body?: Record<string, unknown>;
}

const DEFAULT_MAX_TOKENS = 700;

/** What this server turned out to accept. Starts with the current OpenAI names. */
interface Shape {
  tokens: 'max_completion_tokens' | 'max_tokens';
  usage: boolean;
}

/** Changes the shape when a 400 names a field the server does not know. */
function adapt(shape: Shape, errorText: string): Shape | null {
  const next = { ...shape };
  if (shape.tokens === 'max_completion_tokens' && errorText.includes('max_completion_tokens')) next.tokens = 'max_tokens';
  if (shape.usage && errorText.includes('stream_options')) next.usage = false;
  return next.tokens === shape.tokens && next.usage === shape.usage ? null : next;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function openaiCompatible(opts: OpenAICompatibleOptions): Provider {
  const url = `${trimSlash(opts.baseURL)}/chat/completions`;
  const host = hostOf(opts.baseURL);
  const model = opts.model;
  let accepted: Shape = { tokens: 'max_completion_tokens', usage: true };

  const request = (req: PlanRequest, shape: Shape, signal?: AbortSignal) => {
    const headers = new Headers(opts.headers);
    headers.set('content-type', 'application/json');
    if (opts.apiKey) headers.set('authorization', `Bearer ${opts.apiKey}`);
    const body: Record<string, unknown> = {
      ...opts.body,
      model,
      stream: true,
      messages: [
        { role: 'system', content: req.prompt.system },
        { role: 'user', content: req.prompt.user },
      ],
    };
    delete body.max_tokens;
    delete body.max_completion_tokens;
    body[shape.tokens] = req.maxTokens ?? DEFAULT_MAX_TOKENS;
    // Without this OpenAI sends no token counts on a stream.
    if (shape.usage) body.stream_options = { include_usage: true };
    return send(url, { method: 'POST', headers, body: JSON.stringify(body) }, signal);
  };

  return {
    id: 'openai',
    host,
    model,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      let shape = accepted;
      let res: Response | 'aborted';
      for (let retries = 0; ; retries++) {
        res = await request(req, shape, call.signal);
        if (res === 'aborted') return { stop: 'aborted', model };
        if (res.ok) break;
        const failure = await readFailure(res);
        // One retry for each field a server can turn down, and never the same change twice.
        const next = (failure.status === 400 || failure.status === 422) && retries < 2 ? adapt(shape, failure.text) : null;
        if (!next) throw httpError(failure, host, opts.apiKey);
        shape = next;
      }
      accepted = shape;

      let finish = '';
      let usage: PlanResult['usage'];
      let answeredBy = model;
      let done = false;
      const parser = sseParser(({ data }) => {
        if (done) return;
        if (data.trim() === '[DONE]') {
          done = true;
          return;
        }
        let chunk: unknown;
        try {
          chunk = JSON.parse(data);
        } catch {
          return;
        }
        if (!isRecord(chunk)) return;
        if (isRecord(chunk.error)) {
          // Some gateways report a failure inside a stream that already answered 200.
          const status = num(chunk.error.code);
          const code = status ? codeForStatus(status) : 'server';
          const detail = typeof chunk.error.message === 'string' ? scrub(chunk.error.message, opts.apiKey) : '';
          throw new ProviderError(code, describe(code, host, status, detail), { status });
        }
        if (typeof chunk.model === 'string' && chunk.model) answeredBy = chunk.model;
        if (isRecord(chunk.usage)) {
          usage = { input: num(chunk.usage.prompt_tokens), output: num(chunk.usage.completion_tokens) };
        }
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
        if (!isRecord(choice)) return;
        if (typeof choice.finish_reason === 'string') finish = choice.finish_reason;
        const delta = isRecord(choice.delta) ? choice.delta.content : undefined;
        if (typeof delta === 'string' && delta) call.onText(delta);
      });

      const decoder = new TextDecoder();
      const how = await pump(res.body, call.signal, (bytes) => {
        parser.push(decoder.decode(bytes, { stream: true }));
        return done;
      });
      if (how === 'aborted') return { stop: 'aborted', model };
      if (!done) {
        parser.push(decoder.decode());
        parser.end();
      }

      const stop: PlanResult['stop'] = finish === 'length' ? 'max_tokens' : finish === 'content_filter' ? 'refusal' : 'end';
      return { stop, usage, model: answeredBy };
    },
  };
}
