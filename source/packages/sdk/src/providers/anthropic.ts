/**
 * Claude through the official SDK. This is the only file that imports @anthropic-ai/sdk, so a
 * bundle that leaves this file out never carries the SDK.
 */
import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '../types';
import type { PlanCallOptions, PlanRequest, PlanResult, Provider } from '../types';
import { clip, hostOf, scrub } from './sse';

export const CLAUDE_DEFAULT_MODEL = 'claude-haiku-5-5';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MAX_TOKENS = 700;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Models that take the server-side refusal fallback. Haiku has none, and a fallback list is a 400 there. */
const WITH_FALLBACKS = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
]);

export interface AnthropicOptions {
  /** Left out, the SDK resolves credentials from the environment. */
  apiKey?: string;
  model?: string;
  baseURL?: string;
  /** A ready client. When given, apiKey, baseURL and browser are not used. */
  client?: Anthropic;
  /** Only for a page or service worker that holds the person's own key on their own device. */
  browser?: boolean;
}

function makeClient(opts: { apiKey?: string; baseURL?: string; browser?: boolean }): Anthropic {
  return new Anthropic({
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.baseURL ? { baseURL: opts.baseURL } : {}),
    ...(opts.browser ? { dangerouslyAllowBrowser: true } : {}),
  });
}

const START_FAILED =
  'The Claude client could not start here. In a browser or service worker pass browser: true, and only with the person\'s own key.';

interface FinalUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  iterations?: ReadonlyArray<{ type: string; input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }> | null;
}

interface FinalMessage {
  model: string;
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  usage: FinalUsage;
}

/** The part of MessageStream and BetaMessageStream that plan() needs. */
interface TextStream {
  on(event: 'text', listener: (delta: string) => void): unknown;
  abort(): void;
  finalMessage(): Promise<FinalMessage>;
}

/** Every prompt token counts as input, cached or not. With a fallback, every attempt counts. */
function usageOf(usage: FinalUsage): { input: number; output: number } {
  const one = (u: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }) => ({
    input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    output: u.output_tokens ?? 0,
  });
  const attempts = (usage.iterations ?? []).filter((it) => it.type === 'message' || it.type === 'fallback_message');
  if (attempts.length < 2) return one(usage);
  return attempts.map(one).reduce((sum, it) => ({ input: sum.input + it.input, output: sum.output + it.output }));
}

function resultOf(message: FinalMessage, requested: string): PlanResult {
  const reason = message.stop_reason;
  const stop: PlanResult['stop'] =
    reason === 'refusal' ? 'refusal'
    : reason === 'max_tokens' || reason === 'model_context_window_exceeded' ? 'max_tokens'
    : 'end';
  const result: PlanResult = { stop, usage: usageOf(message.usage), model: message.model || requested };
  const fellBack = (message.usage.iterations ?? []).some((it) => it.type === 'fallback_message');
  if (stop === 'refusal' && message.stop_details?.category) result.note = `refusal: ${message.stop_details.category}`;
  else if (fellBack) result.note = `answered by ${result.model} after ${requested} declined`;
  return result;
}

function withCause(error: ProviderError, cause: unknown): ProviderError {
  (error as ProviderError & { cause?: unknown }).cause = cause;
  return error;
}

/** Maps SDK errors by class, never by message text. */
export function toProviderError(err: unknown, secret?: string): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIConnectionError) {
    return withCause(new ProviderError('network', 'Could not reach Claude.'), err);
  }
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    const detail = err.apiMessage ? scrub(err.apiMessage, secret) : '';
    const tail = detail ? `: ${detail}` : '.';
    // An error event inside an open stream has no status, so its type decides.
    const type = err.type;
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError
      || type === 'authentication_error' || type === 'permission_error') {
      return withCause(new ProviderError('auth', 'Claude did not accept the key.', { status }), err);
    }
    if (err instanceof Anthropic.RateLimitError || type === 'rate_limit_error') {
      return withCause(new ProviderError('rate_limit', 'Claude is rate limiting this key. Try again shortly.', { status }), err);
    }
    if (err instanceof Anthropic.BadRequestError || (status === undefined && type === 'invalid_request_error')) {
      return withCause(new ProviderError('bad_request', `Claude rejected the request${tail}`, { status }), err);
    }
    return withCause(new ProviderError('server', `Claude had an error${status ? ` (${status})` : ''}${tail}`, { status }), err);
  }
  if (err instanceof Anthropic.CredentialsError) {
    return withCause(new ProviderError('auth', 'No Claude key was found.'), err);
  }
  if (err instanceof Anthropic.AnthropicError) {
    // The SDK wraps a stream that broke or ended early in its base error.
    return withCause(new ProviderError('network', 'The connection dropped before the answer finished.'), err);
  }
  const message = err instanceof Error ? err.message : String(err);
  return withCause(new ProviderError('server', clip(`The Claude call failed: ${scrub(message, secret)}`, 240)), err);
}

async function drain(stream: TextStream, call: PlanCallOptions, requested: string, secret?: string): Promise<PlanResult> {
  // Held in an object because the listener below is what sets it.
  const handler: { failed: boolean; error?: unknown } = { failed: false };
  stream.on('text', (delta) => {
    if (handler.failed || call.signal?.aborted || !delta) return;
    try {
      call.onText(delta);
    } catch (error) {
      // A fault in the caller's own handler is not a provider failure: stop, then hand it back as it is.
      handler.failed = true;
      handler.error = error;
      stream.abort();
    }
  });
  try {
    const message = await stream.finalMessage();
    if (handler.failed) throw handler.error;
    return resultOf(message, requested);
  } catch (err) {
    if (handler.failed) throw handler.error;
    if (call.signal?.aborted || err instanceof Anthropic.APIUserAbortError) return { stop: 'aborted', model: requested };
    throw toProviderError(err, secret);
  }
}

export function anthropic(opts: AnthropicOptions = {}): Provider {
  // Current model ids carry no date. A dated id is cut back to its base id before it is sent.
  const model = (opts.model ?? CLAUDE_DEFAULT_MODEL).trim().replace(/-\d{8}$/, '');
  let client: Anthropic | null = null;
  try {
    client = opts.client ?? makeClient(opts);
  } catch {
    // The SDK refuses to start in a browser without the explicit flag. plan() reports it.
  }

  return {
    id: 'anthropic',
    // Read from the client each time: the SDK can take its base URL from the environment or a profile.
    get host() {
      return hostOf(client?.baseURL ?? opts.baseURL ?? DEFAULT_BASE_URL);
    },
    model,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      if (!client) throw new ProviderError('unavailable', START_FAILED);
      if (call.signal?.aborted) return { stop: 'aborted', model };

      const max_tokens = req.maxTokens ?? DEFAULT_MAX_TOKENS;
      // The system half is byte-stable, so it is the cached prefix. Everything that changes is in the user turn.
      const system = [{ type: 'text' as const, text: req.prompt.system, cache_control: { type: 'ephemeral' as const } }];
      const messages = [{ role: 'user' as const, content: req.prompt.user }];
      const output_config = { effort: 'low' as const };
      const options = { signal: call.signal };

      // The params are written out as typed literals so the SDK's types check every field name.
      let stream: TextStream;
      try {
        if (WITH_FALLBACKS.has(model)) {
          const params: Anthropic.Beta.MessageCreateParamsNonStreaming = {
            model, max_tokens, system, messages, output_config, betas: [FALLBACK_BETA], fallbacks: 'default',
          };
          stream = client.beta.messages.stream(params, options);
        } else {
          // Haiku: a thinking pause before the first line would delay the highlight. Other models reject
          // or ignore 'disabled', so thinking is left out for them and effort alone keeps it short.
          const params: Anthropic.MessageStreamParams = model === 'claude-haiku-5-5'
            ? { model, max_tokens, system, messages, output_config, thinking: { type: 'disabled' } }
            : { model, max_tokens, system, messages, output_config };
          stream = client.messages.stream(params, options);
        }
      } catch (err) {
        throw toProviderError(err, opts.apiKey);
      }
      return drain(stream, call, model, opts.apiKey);
    },
  };
}

/** Claude's own model list, through the SDK. */
export async function listAnthropicModels(
  opts: { apiKey?: string; baseURL?: string; client?: unknown; browser?: boolean } = {},
): Promise<{ id: string; name?: string }[]> {
  let client: Anthropic;
  try {
    client = (opts.client as Anthropic | undefined) ?? makeClient(opts);
  } catch {
    throw new ProviderError('unavailable', START_FAILED);
  }
  try {
    const models: { id: string; name?: string }[] = [];
    for await (const info of client.models.list()) {
      models.push(info.display_name ? { id: info.id, name: info.display_name } : { id: info.id });
    }
    return models;
  } catch (err) {
    throw toProviderError(err, opts.apiKey);
  }
}
