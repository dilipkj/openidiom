/**
 * Trail exports. `toOTLP` and `postOTLP` turn trail entries into OTLP/HTTP JSON traces for any
 * OpenTelemetry collector. `createAGUIStream` turns live runner events into AG-UI events for agent UIs.
 * Pure: no DOM, no Node. Ids are hashed with globalThis.crypto.subtle so an export is repeatable.
 */
import { VERSION } from './types';
import type { AskResult, Decision, OpenIdiom, OpenIdiomEvents, TrailEntry } from './types';

/* ------------------------------------------------------------------ */
/* OTLP/HTTP JSON                                                      */
/* ------------------------------------------------------------------ */

export type OTLPValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
export interface OTLPAttribute { key: string; value: OTLPValue }
export interface OTLPEvent { timeUnixNano: string; name: string; attributes: OTLPAttribute[] }
export interface OTLPSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** 1 internal (the ask), 3 client (a model call). */
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OTLPAttribute[];
  events: OTLPEvent[];
  /** 1 ok, 2 error. */
  status: { code: number; message?: string };
}
export interface OTLPTraces {
  resourceSpans: {
    resource: { attributes: OTLPAttribute[] };
    scopeSpans: { scope: { name: string; version: string }; spans: OTLPSpan[] }[];
  }[];
}
export interface OTLPOptions {
  /** service.name on the resource. Default "openidiom". */
  serviceName?: string;
  /** More resource attributes, such as deployment.environment. */
  resource?: Record<string, string>;
}
export interface PostOTLPOptions extends OTLPOptions {
  /** Collector auth and the like. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

const SPAN_INTERNAL = 1;
const SPAN_CLIENT = 3;
const STATUS_OK = 1;
const STATUS_ERROR = 2;
/** Entry types that become span events. ask, model and done shape the spans themselves. */
const EVENT_TYPES = new Set(['action', 'approval', 'read', 'policy', 'instant', 'ran', 'reverted', 'error']);
/** gen_ai.provider.name where the semantic conventions use another name than the provider id. */
const GENAI_PROVIDER: Record<string, string> = { gemini: 'gcp.gemini' };

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const traceIdOf = async (ask: string) => (await sha256(ask)).slice(0, 32);
/** Trail seqs start at 1, so seq 0 names the root span without clashing with any entry. */
const spanIdOf = async (ask: string, seq: number) => (await sha256(`${ask}:${seq}`)).slice(0, 16);

/** Milliseconds since the epoch, as an OTLP nanosecond string. Built as text: no BigInt needed. */
function nanos(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  return whole === 0 ? '0' : `${whole}000000`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valueOf(value: unknown): OTLPValue | null {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
  }
  return null;
}

/** Nested objects become dotted keys; lists of plain values are joined with commas. */
function flatten(prefix: string, data: unknown, out: OTLPAttribute[] = [], depth = 0): OTLPAttribute[] {
  if (!isRecord(data) || depth > 4) return out;
  for (const [key, raw] of Object.entries(data)) {
    const name = `${prefix}.${key}`;
    if (raw === null || raw === undefined) continue;
    if (Array.isArray(raw)) {
      const plain = raw.every((item) => ['string', 'number', 'boolean'].includes(typeof item));
      out.push({ key: name, value: { stringValue: plain ? raw.join(',') : JSON.stringify(raw) } });
    } else if (isRecord(raw)) {
      flatten(name, raw, out, depth + 1);
    } else {
      const value = valueOf(raw);
      if (value) out.push({ key: name, value });
    }
  }
  return out;
}

function attr(key: string, raw: unknown): OTLPAttribute[] {
  const value = valueOf(raw);
  return value ? [{ key, value }] : [];
}

function count(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : undefined;
}

function timeOf(entry: TrailEntry, base: number | null): number {
  const t = Date.parse(entry.ts);
  if (Number.isFinite(t)) return t;
  return base === null ? 0 : base + (Number(entry.ms) || 0);
}

function isEntry(value: unknown): value is TrailEntry {
  return isRecord(value) && typeof value.ask === 'string' && typeof value.type === 'string' && typeof value.seq === 'number';
}

function errorText(entry: TrailEntry | undefined): string | undefined {
  const message = entry && isRecord(entry.data) ? entry.data.message : undefined;
  return typeof message === 'string' && message ? message.slice(0, 240) : undefined;
}

async function askSpans(ask: string, list: TrailEntry[]): Promise<OTLPSpan[]> {
  const traceId = await traceIdOf(ask);
  const rootId = await spanIdOf(ask, 0);
  const first = list.find((e) => e.type === 'ask') ?? list[0];
  const base = Number.isFinite(Date.parse(first.ts)) ? Date.parse(first.ts) : null;
  const at = (e: TrailEntry) => timeOf(e, base);
  const doneIndex = list.findIndex((e) => e.type === 'done');
  const done = doneIndex >= 0 ? list[doneIndex] : undefined;
  const errors = list.filter((e) => e.type === 'error');
  const failed = errors.length > 0 || (done !== undefined && done.data?.stop === 'error');

  const times = list.map(at);
  const root: OTLPSpan = {
    traceId,
    spanId: rootId,
    name: 'openidiom.ask',
    kind: SPAN_INTERNAL,
    startTimeUnixNano: nanos(Math.min(...times)),
    endTimeUnixNano: nanos(Math.max(...times)),
    attributes: [
      { key: 'openidiom.ask.id', value: { stringValue: ask } },
      ...(first.type === 'ask' ? flatten('openidiom.ask', first.data) : []),
      ...(done ? flatten('openidiom', done.data) : []),
    ],
    events: list
      .filter((e) => EVENT_TYPES.has(e.type))
      .map((e) => ({
        timeUnixNano: nanos(at(e)),
        name: `openidiom.${e.type}`,
        attributes: [...attr('openidiom.seq', e.seq), ...flatten('openidiom', e.data), ...attr('openidiom.hash', e.hash)],
      })),
    status: failed ? { code: STATUS_ERROR, ...(errorText(errors[errors.length - 1]) ? { message: errorText(errors[errors.length - 1]) } : {}) } : { code: STATUS_OK },
  };

  const models = list.map((e, i) => ({ e, i })).filter(({ e }) => e.type === 'model');
  const spans: OTLPSpan[] = [root];
  for (let m = 0; m < models.length; m++) {
    const { e: entry, i } = models[m];
    // A model call runs until the next one starts or the ask is done. Approvals decided later are not part of it.
    const stopAt = Math.min(m + 1 < models.length ? models[m + 1].i : list.length, doneIndex > i ? doneIndex + 1 : list.length);
    const segment = list.slice(i, stopAt);
    const failure = segment.find((s) => s.type === 'error');
    const data = isRecord(entry.data) ? entry.data : {};
    const model = typeof data.model === 'string' ? data.model : '';
    const provider = typeof data.provider === 'string' ? data.provider : '';
    // The trail keeps usage for the whole ask. It belongs to a model span only when there was one call.
    const usage = isRecord(data.usage) ? data.usage : models.length === 1 && done && isRecord(done.data?.usage) ? done.data.usage : null;
    const failureCode = failure && isRecord(failure.data) && typeof failure.data.code === 'string' ? failure.data.code : 'error';
    spans.push({
      traceId,
      spanId: await spanIdOf(ask, entry.seq),
      parentSpanId: rootId,
      name: model ? `chat ${model}` : 'chat',
      kind: SPAN_CLIENT,
      startTimeUnixNano: nanos(at(entry)),
      endTimeUnixNano: nanos(Math.max(...segment.map(at))),
      attributes: [
        { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
        ...attr('gen_ai.provider.name', provider ? GENAI_PROVIDER[provider] ?? provider : undefined),
        ...attr('gen_ai.request.model', model || undefined),
        ...attr('gen_ai.usage.input_tokens', usage ? count(usage.input) : undefined),
        ...attr('gen_ai.usage.output_tokens', usage ? count(usage.output) : undefined),
        ...attr('server.address', data.host),
        ...attr('openidiom.provider', provider || undefined),
        ...attr('openidiom.hop', data.hop),
        ...attr('openidiom.prompt_chars', data.prompt_chars),
        ...attr('openidiom.prompt_hash', data.prompt_hash),
        ...(failure ? attr('error.type', failureCode) : []),
      ],
      events: [],
      status: failure ? { code: STATUS_ERROR, ...(errorText(failure) ? { message: errorText(failure) } : {}) } : { code: STATUS_OK },
    });
  }
  return spans;
}

/**
 * One trace per ask: an `openidiom.ask` root span, a client span per model call with GenAI attributes,
 * and every action, approval, read, policy, instant, ran and error entry as an event on the root.
 * The same entries always give the same payload.
 */
export async function toOTLP(entries: TrailEntry[], opts: OTLPOptions = {}): Promise<OTLPTraces> {
  const sorted = (Array.isArray(entries) ? entries : []).filter(isEntry).sort((a, b) => a.seq - b.seq);
  const asks = new Map<string, TrailEntry[]>();
  for (const entry of sorted) {
    const list = asks.get(entry.ask);
    if (list) list.push(entry);
    else asks.set(entry.ask, [entry]);
  }
  const spans: OTLPSpan[] = [];
  for (const [ask, list] of asks) spans.push(...(await askSpans(ask, list)));

  const resource: OTLPAttribute[] = [{ key: 'service.name', value: { stringValue: opts.serviceName || 'openidiom' } }];
  for (const [key, value] of Object.entries(opts.resource ?? {})) {
    if (key !== 'service.name' && typeof value === 'string') resource.push({ key, value: { stringValue: value } });
  }
  return {
    resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ scope: { name: 'openidiom', version: VERSION }, spans }] }],
  };
}

/** Posts the traces to `<endpoint>/v1/traces`. An endpoint that already ends in /v1/traces is used as it is. */
export async function postOTLP(
  endpoint: string,
  entries: TrailEntry[],
  opts: PostOTLPOptions = {},
): Promise<{ ok: boolean; status: number }> {
  const body = JSON.stringify(await toOTLP(entries, opts));
  const base = String(endpoint).replace(/\/+$/, '');
  const url = /\/v1\/traces$/.test(base) ? base : `${base}/v1/traces`;
  const headers = new Headers(opts.headers);
  headers.set('content-type', 'application/json');
  const init: RequestInit = { method: 'POST', headers, body, signal: opts.signal };
  const res = opts.fetch ? await opts.fetch(url, init) : await fetch(url, init);
  // Read the reply so the connection can be reused.
  await res.text().catch(() => '');
  return { ok: res.ok, status: res.status };
}

/* ------------------------------------------------------------------ */
/* AG-UI                                                               */
/* ------------------------------------------------------------------ */

interface Stamp { timestamp: number }
export type AGUIEvent =
  | (Stamp & { type: 'RUN_STARTED'; threadId: string; runId: string })
  | (Stamp & { type: 'RUN_FINISHED'; threadId: string; runId: string; result?: { askId?: string; stop: string } })
  | (Stamp & { type: 'RUN_ERROR'; message: string; code?: string })
  | (Stamp & { type: 'STEP_STARTED'; stepName: string })
  | (Stamp & { type: 'STEP_FINISHED'; stepName: string })
  | (Stamp & { type: 'TEXT_MESSAGE_START'; messageId: string; role: 'assistant' })
  | (Stamp & { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string })
  | (Stamp & { type: 'TEXT_MESSAGE_END'; messageId: string })
  | (Stamp & { type: 'TOOL_CALL_START'; toolCallId: string; toolCallName: string })
  | (Stamp & { type: 'TOOL_CALL_ARGS'; toolCallId: string; delta: string })
  | (Stamp & { type: 'TOOL_CALL_END'; toolCallId: string })
  | (Stamp & { type: 'CUSTOM'; name: string; value: unknown });

/** An AGUIEvent before it is stamped. */
type Unstamped = AGUIEvent extends infer E ? (E extends unknown ? Omit<E, 'timestamp'> : never) : never;

export interface AGUIStream {
  subscribe(fn: (event: AGUIEvent) => void): () => void;
}

interface Run {
  id: string;
  /** Ask id, once a trail entry or the result names it. */
  ask?: string;
  /** Started by the thinking state or a model call, so only `done` ends it. */
  forAsk: boolean;
  step: string | null;
  error?: { message: string; code?: string };
}

const RESTING = new Set(['idle', 'done', 'cant']);
const FINISHED_KEPT = 64;

function targetOf(decision: Decision): string | undefined {
  const action = decision.action as Record<string, unknown> | null;
  if (!action) return undefined;
  const target = action.page ?? action.control ?? action.chunk ?? action.kind;
  return typeof target === 'string' ? target : undefined;
}

/**
 * Live runner events as AG-UI events. A run starts when an ask starts thinking and ends at `done`
 * (RUN_ERROR when the ask stopped on an error). Each model call is a step, each spoken line a text
 * message, each fill or press a tool call, and the rest CUSTOM events named openidiom.*. Events that come
 * after an ask is done, such as a decision on an approval card, get a short run of their own.
 * The stream stays well formed whatever order the trail and the live events arrive in.
 */
export function createAGUIStream(
  openidiom: Pick<OpenIdiom, 'on'>,
  opts: { threadId?: string; now?: () => number } = {},
): AGUIStream {
  const threadId = opts.threadId || 'openidiom';
  const now = opts.now ?? (() => Date.now());
  const subscribers = new Set<(event: AGUIEvent) => void>();
  let detach: (() => void)[] = [];
  let run: Run | null = null;
  let runs = 0;
  let parts = 0;
  let finished: string[] = [];

  const send = (event: Unstamped): void => {
    const stamped = { ...event, timestamp: now() } as AGUIEvent;
    for (const fn of [...subscribers]) {
      try {
        fn(stamped);
      } catch {
        // One subscriber's fault must not stop the others.
      }
    }
  };
  const nextId = (kind: string): string => `${run ? run.id : threadId}-${kind}-${++parts}`;
  const isFinished = (ask: string | undefined): boolean => ask !== undefined && finished.includes(ask);
  const markFinished = (ask: string | undefined): void => {
    if (ask === undefined || finished.includes(ask)) return;
    finished = [...finished, ask].slice(-FINISHED_KEPT);
  };

  function open(forAsk: boolean, ask?: string): Run {
    if (run) close();
    run = { id: `${threadId}-run-${++runs}`, ask, forAsk, step: null };
    send({ type: 'RUN_STARTED', threadId, runId: run.id });
    return run;
  }

  function close(result?: AskResult, stop: string = result?.stop ?? 'end'): void {
    const current = run;
    if (!current) return;
    if (current.step) send({ type: 'STEP_FINISHED', stepName: current.step });
    run = null;
    const ask = result?.id ?? current.ask;
    markFinished(ask);
    const failed = result ? result.stop === 'error' : current.error !== undefined;
    if (failed) {
      const message = current.error?.message || 'The ask stopped on an error.';
      send(current.error?.code ? { type: 'RUN_ERROR', message, code: current.error.code } : { type: 'RUN_ERROR', message });
      return;
    }
    send({ type: 'RUN_FINISHED', threadId, runId: current.id, result: ask ? { askId: ask, stop } : { stop } });
  }

  const ensure = (): Run => run ?? open(false);

  function onTrail(entry: TrailEntry): void {
    // Only the start of an ask and its model calls shape runs. Other entries add nothing the live events lack.
    if (!entry || typeof entry.ask !== 'string' || isFinished(entry.ask)) return;
    if (entry.type !== 'ask' && entry.type !== 'model') return;
    // A run that is not this ask's ends here: a follow-up run, or an older ask that has not reported done.
    if (run && !run.forAsk) close();
    else if (run && run.ask !== undefined && run.ask !== entry.ask) close(undefined, 'stopped');
    const current = run ?? open(true, entry.ask);
    current.ask ??= entry.ask;
    if (entry.type !== 'model') return;
    if (current.step) send({ type: 'STEP_FINISHED', stepName: current.step });
    const hop = typeof entry.data?.hop === 'number' ? entry.data.hop : 0;
    current.step = `hop-${hop}`;
    send({ type: 'STEP_STARTED', stepName: current.step });
  }

  function onAction({ ms, decision }: OpenIdiomEvents['action']): void {
    ensure();
    const action = decision.action as Record<string, unknown> | null;
    const verb = action && typeof action.do === 'string' ? action.do : null;
    const gate: Record<string, unknown> = { do: verb, verdict: decision.verdict, rule: decision.rule, reason: decision.reason, ms };
    const target = targetOf(decision);
    if (target !== undefined) gate.target = target;
    if (decision.impliedGo) gate.impliedGo = decision.impliedGo;
    if (decision.clickOnly) gate.clickOnly = true;
    send({ type: 'CUSTOM', name: 'openidiom.gate', value: gate });
    if (!action || decision.verdict === 'block') return;

    if (verb === 'go') {
      send({ type: 'CUSTOM', name: 'openidiom.go', value: { page: action.page, verdict: decision.verdict } });
    } else if (verb === 'highlight' || verb === 'ink') {
      const value: Record<string, unknown> = { chunk: action.chunk, quote: action.quote };
      if (verb === 'highlight' && action.note) value.note = action.note;
      if (verb === 'ink') value.shape = action.shape;
      if (decision.range) value.range = decision.range;
      if (decision.impliedGo) value.impliedGo = decision.impliedGo;
      send({ type: 'CUSTOM', name: `openidiom.${verb}`, value });
    } else if (verb === 'fill' || verb === 'press') {
      const toolCallId = nextId('call');
      const { do: _verb, ...args } = action;
      send({ type: 'TOOL_CALL_START', toolCallId, toolCallName: verb });
      send({ type: 'TOOL_CALL_ARGS', toolCallId, delta: JSON.stringify(args) });
      send({ type: 'TOOL_CALL_END', toolCallId });
    }
    // say, finding and view arrive as their own events, with what was actually spoken or kept.
  }

  function onSay({ text }: OpenIdiomEvents['say']): void {
    if (typeof text !== 'string' || !text) return;
    ensure();
    const messageId = nextId('msg');
    send({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' });
    send({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text });
    send({ type: 'TEXT_MESSAGE_END', messageId });
  }

  function onState({ state, ask }: OpenIdiomEvents['state']): void {
    if (state === 'thinking') {
      const id = typeof ask === 'string' && ask ? ask : undefined;
      if (isFinished(id)) return;
      if (run && !run.forAsk) close();
      // The runner names the ask by its id here, so a newer ask that stops a running one opens its own run.
      else if (run && id !== undefined && run.ask !== undefined && run.ask !== id) close(undefined, 'stopped');
      const current = run ?? open(true, id);
      current.ask ??= id;
    } else if (RESTING.has(state) && run && !run.forAsk) {
      close();
    }
  }

  function onDone(result: AskResult): void {
    const id = typeof result?.id === 'string' ? result.id : undefined;
    if (isFinished(id)) return;
    if (run && run.ask !== undefined && id !== undefined && run.ask !== id) {
      // The result of an older ask, while a newer one is running. Its run already ended.
      markFinished(id);
      return;
    }
    if (!run) open(false, id);
    close(result);
  }

  function onError({ message, code }: OpenIdiomEvents['error']): void {
    const current = ensure();
    current.error = code ? { message: String(message ?? ''), code } : { message: String(message ?? '') };
  }

  function attach(): void {
    detach = [
      openidiom.on('state', onState),
      openidiom.on('trail', onTrail),
      openidiom.on('action', onAction),
      openidiom.on('say', onSay),
      openidiom.on('approval', ({ card }) => {
        ensure();
        send({ type: 'CUSTOM', name: 'openidiom.approval', value: { card } });
      }),
      openidiom.on('finding', (finding) => {
        ensure();
        send({ type: 'CUSTOM', name: 'openidiom.finding', value: finding });
      }),
      openidiom.on('view', (view) => {
        ensure();
        send({ type: 'CUSTOM', name: 'openidiom.view', value: view });
      }),
      openidiom.on('error', onError),
      openidiom.on('done', onDone),
    ];
  }

  return {
    subscribe(fn) {
      if (!subscribers.size) attach();
      subscribers.add(fn);
      return () => {
        if (!subscribers.delete(fn) || subscribers.size) return;
        for (const off of detach) off();
        detach = [];
        run = null;
      };
    },
  };
}
