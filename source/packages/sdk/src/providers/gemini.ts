/** Gemini through the Generative Language API. Plain fetch, no SDK. */
import { ProviderError } from '../types';
import type { PlanCallOptions, PlanRequest, PlanResult, Provider } from '../types';
import { codeForStatus, describe, hostOf, httpError, isRecord, pump, readFailure, scrub, send, sseParser, trimSlash } from './sse';
import type { Failure } from './sse';

export interface GeminiOptions {
  apiKey: string;
  /** No default. Pick one from listModels('gemini', ...). */
  model: string;
  baseURL?: string;
  /** Extra generationConfig fields, such as a thinking setting. Cannot replace maxOutputTokens. */
  generationConfig?: Record<string, unknown>;
}

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com';
const DEFAULT_MAX_TOKENS = 700;
/** Finish reasons that mean the vendor held the answer back. */
const HELD_BACK = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION']);

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Google answers a bad key with 400 and a structured reason, not with 401. */
function keyRejected(json: unknown): boolean {
  const body = Array.isArray(json) ? json[0] : json;
  const error = isRecord(body) ? body.error : undefined;
  const details = isRecord(error) && Array.isArray(error.details) ? error.details : [];
  return details.some((d) => isRecord(d) && d.reason === 'API_KEY_INVALID');
}

export function geminiError(failure: Failure, host: string, secret?: string): ProviderError {
  if (keyRejected(failure.json)) return new ProviderError('auth', describe('auth', host), { status: failure.status });
  return httpError(failure, host, secret);
}

export function gemini(opts: GeminiOptions): Provider {
  const base = trimSlash(opts.baseURL ?? GEMINI_BASE_URL);
  const host = hostOf(base);
  const model = opts.model.replace(/^models\//, '');
  // The key travels in a header. It is never part of the URL, where logs and referrers would keep it.
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

  return {
    id: 'gemini',
    host,
    model,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      const body = {
        systemInstruction: { parts: [{ text: req.prompt.system }] },
        contents: [{ role: 'user', parts: [{ text: req.prompt.user }] }],
        generationConfig: { ...opts.generationConfig, maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS },
      };
      const res = await send(
        url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
          body: JSON.stringify(body),
        },
        call.signal,
      );
      if (res === 'aborted') return { stop: 'aborted', model };
      if (!res.ok) throw geminiError(await readFailure(res), host, opts.apiKey);

      let finish = '';
      let blocked = false;
      let usage: PlanResult['usage'];
      let answeredBy = model;
      const parser = sseParser(({ data }) => {
        let chunk: unknown;
        try {
          chunk = JSON.parse(data);
        } catch {
          return;
        }
        if (!isRecord(chunk)) return;
        if (isRecord(chunk.error)) {
          const status = num(chunk.error.code);
          const code = status ? codeForStatus(status) : 'server';
          const detail = typeof chunk.error.message === 'string' ? scrub(chunk.error.message, opts.apiKey) : '';
          throw new ProviderError(code, describe(code, host, status, detail), { status });
        }
        if (typeof chunk.modelVersion === 'string' && chunk.modelVersion) answeredBy = chunk.modelVersion;
        // A prompt that was blocked outright comes back with no candidates at all.
        if (isRecord(chunk.promptFeedback) && typeof chunk.promptFeedback.blockReason === 'string') blocked = true;
        if (isRecord(chunk.usageMetadata)) {
          const meta = chunk.usageMetadata;
          const written = num(meta.candidatesTokenCount);
          const thought = num(meta.thoughtsTokenCount);
          usage = {
            input: num(meta.promptTokenCount),
            // Thinking tokens are billed as output, so they are counted as output.
            output: written === undefined && thought === undefined ? undefined : (written ?? 0) + (thought ?? 0),
          };
        }
        const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined;
        if (!isRecord(candidate)) return;
        if (typeof candidate.finishReason === 'string') finish = candidate.finishReason;
        const parts = isRecord(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
        for (const part of parts) {
          if (isRecord(part) && typeof part.text === 'string' && part.text && part.thought !== true) call.onText(part.text);
        }
      });

      const decoder = new TextDecoder();
      const how = await pump(res.body, call.signal, (bytes) => parser.push(decoder.decode(bytes, { stream: true })));
      if (how === 'aborted') return { stop: 'aborted', model };
      parser.push(decoder.decode());
      parser.end();

      const stop: PlanResult['stop'] = blocked || HELD_BACK.has(finish) ? 'refusal' : finish === 'MAX_TOKENS' ? 'max_tokens' : 'end';
      return { stop, usage, model: answeredBy };
    },
  };
}
