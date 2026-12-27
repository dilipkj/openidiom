/** A scripted provider for tests, evals and demos. No model, no network. */
import type { PlanCallOptions, PlanRequest, PlanResult, Provider } from '../types';

export interface MockOptions {
  /** Characters per piece. Default 24, small enough that lines arrive split. */
  chunk?: number;
  /** Wait before each piece, in milliseconds. Default 5. Zero streams without timers. */
  delayMs?: number;
  host?: string;
  model?: string;
  /** How the plan ends when it is not aborted. Default 'end'. */
  stop?: Exclude<PlanResult['stop'], 'aborted'>;
  usage?: PlanResult['usage'];
}

export type MockScript = string[] | ((req: PlanRequest) => string[] | Promise<string[]>);

export type MockProvider = Provider & {
  /** Every request this provider was given, oldest first. */
  requests: PlanRequest[];
};

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export function mock(script: MockScript, opts: MockOptions = {}): MockProvider {
  const size = Math.max(1, Math.floor(opts.chunk ?? 24));
  const delay = opts.delayMs ?? 5;
  const model = opts.model ?? 'mock';
  const requests: PlanRequest[] = [];

  return {
    id: 'mock',
    host: opts.host ?? 'mock',
    model,
    requests,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      requests.push(req);
      const aborted: PlanResult = { stop: 'aborted', model };
      if (call.signal?.aborted) return aborted;
      const lines = typeof script === 'function' ? await script(req) : script;
      const text = lines.join('\n');
      for (let at = 0; at < text.length; at += size) {
        await pause(delay, call.signal);
        if (call.signal?.aborted) return aborted;
        call.onText(text.slice(at, at + size));
      }
      if (call.signal?.aborted) return aborted;
      return { stop: opts.stop ?? 'end', usage: opts.usage ?? { input: 0, output: 0 }, model };
    },
  };
}
