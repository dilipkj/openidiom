/**
 * The browser's built-in model through Chrome's Prompt API, in web pages from Chrome 148 on desktop.
 * Experimental: the model is small, and it is not exposed in Web Workers or on pages served over
 * plain http. Nothing leaves the device.
 */
import { ProviderError } from '../types';
import type { PlanCallOptions, PlanRequest, PlanResult, Provider } from '../types';
import { clip, pump } from './sse';

interface LanguageModelSession {
  promptStreaming(input: string, options?: { signal?: AbortSignal }): ReadableStream<string>;
  destroy(): void;
}

/** The part of the LanguageModel global that Open Idiom uses. */
export interface LanguageModelLike {
  availability(options?: Record<string, unknown>): Promise<string>;
  create(options?: Record<string, unknown>): Promise<LanguageModelSession>;
}

export interface OnDeviceOptions {
  /** Extra options for LanguageModel.create(). The expected languages default to English. */
  create?: Record<string, unknown>;
  /** A stand-in for tests. Defaults to globalThis.LanguageModel. */
  LanguageModel?: LanguageModelLike;
}

export interface PrepareOptions extends OnDeviceOptions {
  /** How far the browser's download is, from 0 to 1. Not called when the model is already there. */
  onProgress?(loaded: number): void;
  signal?: AbortSignal;
}

/** What LanguageModel.availability() says, or "missing" where the browser has no such API. */
export type OnDeviceState = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'missing';

/** The browser wants the languages named, and the same options in availability() and create(). */
const ENGLISH = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

const NOT_READY: Record<string, string> = {
  unavailable: 'This device cannot run the built-in model.',
  downloadable: 'The built-in model is not downloaded yet. The browser gets it after you turn it on.',
  downloading: 'The built-in model is still downloading. Try again in a few minutes.',
};

function failed(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError') {
    return new ProviderError('unavailable', 'The browser wants a click or a key press on this page before it starts the built-in model.');
  }
  if (name === 'QuotaExceededError') {
    return new ProviderError('bad_request', 'This page is too long for the built-in model.');
  }
  const message = err instanceof Error ? err.message : String(err);
  return new ProviderError('unavailable', clip(`The built-in model stopped: ${message}`, 200));
}

/** Runs one browser call and turns what it throws into a ProviderError. */
async function guard<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw failed(err);
  }
}

const modelOf = (opts: OnDeviceOptions): LanguageModelLike | undefined =>
  opts.LanguageModel ?? (globalThis as { LanguageModel?: LanguageModelLike }).LanguageModel;

/** Whether the built-in model can answer on this page. Never throws and never starts a download. */
export async function onDeviceState(opts: OnDeviceOptions = {}): Promise<OnDeviceState> {
  const LanguageModel = modelOf(opts);
  if (!LanguageModel) return 'missing';
  try {
    const state = await LanguageModel.availability({ ...ENGLISH, ...opts.create });
    return state === 'available' || state === 'downloadable' || state === 'downloading' ? state : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Gets the built-in model ready, which downloads it when the browser does not have it yet (several
 * gigabytes). Call it from a click or a key press, or the browser refuses to start the download. A
 * browser may also ask for this once per site when the model is already on the device.
 */
export async function prepareOnDevice(opts: PrepareOptions = {}): Promise<void> {
  const LanguageModel = modelOf(opts);
  if (!LanguageModel) throw new ProviderError('unavailable', 'This browser has no built-in model.');
  const session = await guard(() =>
    LanguageModel.create({
      ...ENGLISH,
      ...opts.create,
      signal: opts.signal,
      monitor(m: EventTarget) {
        m.addEventListener('downloadprogress', (e) => opts.onProgress?.(Number((e as ProgressEvent).loaded) || 0));
      },
    }),
  );
  session.destroy();
}

/**
 * A small model often wraps its lines in a list or spreads one object over several lines. This passes
 * on each finished top-level object as one line of its own, and drops what is around them.
 */
function oneObjectPerLine(emit: (line: string) => void): (chunk: string) => void {
  let held = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  return (chunk) => {
    for (const ch of chunk) {
      if (depth === 0) {
        if (ch !== '{') continue;
        depth = 1;
        held = ch;
        continue;
      }
      // A raw line break is only ever layout here: inside a JSON string it would be escaped.
      held += ch === '\n' || ch === '\r' ? ' ' : ch;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        emit(held + '\n');
        held = '';
      }
    }
  };
}

export function onDevice(opts: OnDeviceOptions = {}): Provider {
  const model = 'built-in';
  return {
    id: 'on-device',
    host: 'on-device',
    model,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      if (call.signal?.aborted) return { stop: 'aborted', model };
      const LanguageModel = modelOf(opts);
      if (!LanguageModel) throw new ProviderError('unavailable', 'This browser has no built-in model.');

      let session: LanguageModelSession | undefined;
      try {
        const state = await guard(() => LanguageModel.availability({ ...ENGLISH, ...opts.create }));
        if (call.signal?.aborted) return { stop: 'aborted', model };
        if (state !== 'available') {
          throw new ProviderError('unavailable', NOT_READY[state] ?? 'The built-in model is not ready.');
        }
        const made = await guard(() =>
          LanguageModel.create({
            ...ENGLISH,
            ...opts.create,
            initialPrompts: [{ role: 'system', content: req.prompt.system }],
            signal: call.signal,
          }),
        );
        session = made;
        if (call.signal?.aborted) return { stop: 'aborted', model };
        const stream = await guard(() => made.promptStreaming(req.prompt.user, { signal: call.signal }));
        const lines = oneObjectPerLine((text) => call.onText(text));
        const how = await pump(
          stream,
          call.signal,
          (chunk) => {
            if (typeof chunk === 'string' && chunk) lines(chunk);
          },
          failed,
        );
        return { stop: how === 'aborted' ? 'aborted' : 'end', model };
      } catch (err) {
        if (call.signal?.aborted) return { stop: 'aborted', model };
        throw err;
      } finally {
        try {
          session?.destroy();
        } catch {
          // A session that is already gone needs no cleanup.
        }
      }
    },
  };
}
