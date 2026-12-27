/** Shared fixtures for the server tests. Every value here is made up. */
import type { PlanCallOptions, PlanInput, PlanRequest, PlanResult, Provider } from 'openidiom';

export const SECRET = 'test-secret-not-real-0123456789abcdef';
export const INSTALL = 'install-test-0001-abcd';
export const OTHER_INSTALL = 'install-test-0002-abcd';
export const IP = '203.0.113.7';
export const OTHER_IP = '198.51.100.4';
export const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
export const DEV_PAGE = 'http://localhost:5173';
export const START = new Date('2026-12-18T09:00:00.000Z');
export const NEXT_MIDNIGHT = '2026-12-19T00:00:00.000Z';
export const ASK = 'When does the Acme renewal close?';

export const SNAPSHOT = {
  app: 'Test CRM',
  page: 'deals',
  title: 'Deals',
  url: 'https://crm.example.test/deals',
  pages: [
    { id: 'deals', name: 'Deals', about: 'Open deals and renewals' },
    { id: 'reports', name: 'Reports', loaded: false },
  ],
  passages: [
    { id: 'p1', page: 'deals', heading: 'Pipeline', text: 'The Acme renewal closes on March 3 at 48,000 dollars.' },
    { id: 'p2', page: 'deals', heading: 'Risks', text: 'Legal review is still open for the Globex deal.' },
  ],
  controls: [{ id: 'send-quote', page: 'deals', kind: 'button', label: 'Send quote', risk: 'asks' }],
};

export function planInput(extra: Record<string, unknown> = {}): PlanInput & Record<string, unknown> {
  return { ask: ASK, snapshot: structuredClone(SNAPSHOT) as PlanInput['snapshot'], history: [], hop: 0, ...extra };
}

/** Lines a model might write. */
export const LINE = {
  highlight: { do: 'highlight', chunk: 'p1', quote: 'closes on March 3' },
  say: { do: 'say', text: 'The Acme renewal closes on March 3.' },
  press: { do: 'press', control: 'send-quote' },
  invented: { do: 'highlight', chunk: 'p2', quote: 'Globex signed yesterday' },
};

export interface Sent {
  token?: string;
  origin?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  method?: string;
}

export function request(path: string, body?: unknown, sent: Sent = {}): Request {
  const headers = new Headers(sent.headers);
  if (body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (sent.token) headers.set('authorization', `Bearer ${sent.token}`);
  if (sent.origin) headers.set('origin', sent.origin);
  return new Request(`http://openidiom.test${path}`, {
    method: sent.method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: sent.signal,
  });
}

export const planRequest = (body: unknown = planInput(), sent: Sent = {}): Request => request('/v1/plan', body, sent);

/** Every line of a streamed answer, parsed. */
export async function lines(res: Response): Promise<Record<string, unknown>[]> {
  const text = await res.text();
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

export async function waitFor(check: () => boolean | Promise<boolean>, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('Timed out waiting.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A provider the test steps by hand: it writes each line only when `next()` is called, and records
 * whether its abort signal fired.
 */
export function steppedProvider(script: unknown[], result: PlanResult = { stop: 'end', usage: { input: 100, output: 20 }, model: 'claude-haiku-5-5' }) {
  const waiting: (() => void)[] = [];
  const state = { calls: 0, aborted: false, wrote: 0 };
  const provider: Provider = {
    id: 'stepped',
    host: 'stepped.test',
    model: 'claude-haiku-5-5',
    async plan(_req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      state.calls++;
      call.signal?.addEventListener('abort', () => {
        state.aborted = true;
        for (const wake of waiting.splice(0)) wake();
      });
      for (const line of script) {
        await new Promise<void>((resolve) => waiting.push(resolve));
        if (call.signal?.aborted) return { stop: 'aborted', model: 'claude-haiku-5-5' };
        call.onText(`${JSON.stringify(line)}\n`);
        state.wrote++;
      }
      return result;
    },
  };
  return {
    provider,
    state,
    /** Lets the next line through, once the provider is waiting for it. */
    async next(): Promise<void> {
      await waitFor(() => waiting.length > 0);
      waiting.shift()?.();
    },
  };
}
