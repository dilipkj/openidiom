import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createAGUIStream, postOTLP, toOTLP } from '../src/export';
import type { AGUIEvent, OTLPAttribute, OTLPSpan } from '../src/export';
import { createOpenIdiom } from '../src/runner';
import { createMemoryAdapter, scriptedProvider } from '../src/testing';
import { createTrail } from '../src/trail';
import type { AskResult, Decision, OpenIdiom, OpenIdiomEvents, TrailEntry } from '../src/types';

/* ------------------------------------------------------------------ */
/* Two asks, written through a real trail with a stepping clock        */
/* ------------------------------------------------------------------ */

const START = Date.parse('2026-12-18T09:00:00.000Z');

async function twoAsks(): Promise<TrailEntry[]> {
  let tick = 0;
  const trail = createTrail({ now: () => new Date(START + 100 * tick++) });
  const usage = { input: 812, output: 37 };

  await trail.append('ask-one', 'ask', { actor: 'local', role: 'sales', via: 'typed', text: 'What is the Acme renewal?', page: 'home', url: '/home' });
  await trail.append('ask-one', 'read', { pages: ['home', 'deals'], passages: 12, chars: 900, withheld: { pages: 1, passages: 0, controls: 0 }, redacted: { email: 2 } }, 5);
  await trail.append('ask-one', 'model', { provider: 'anthropic', host: 'api.anthropic.com', model: 'claude-haiku-5-5', hop: 0, prompt_chars: 4100, prompt_hash: 'ab'.repeat(32) }, 9);
  await trail.append('ask-one', 'action', { do: 'highlight', verdict: 'allow', rule: 'quote.verified', reason: 'The quote is in D2.', target: 'D2', quote_hash: 'cd'.repeat(32), quote_len: 31, implied: true }, 420);
  await trail.append('ask-one', 'action', { do: 'say', verdict: 'allow', rule: 'say.ok', reason: 'Spoken.', words: 9 }, 610);
  await trail.append('ask-one', 'done', { stop: 'end', ms: 900, first_highlight_ms: 420, hops: 0, verified: 1, blocked: 0, went: 1, acted: 0, asked: 0, views: 0, said_words: 9, usage }, 900);

  await trail.append('ask-two', 'ask', { actor: 'local', role: 'sales', via: 'voice', text_hash: 'ef'.repeat(32), page: 'home', url: '/home' });
  await trail.append('ask-two', 'read', { pages: ['home'], passages: 6, chars: 400, withheld: { pages: 0, passages: 0, controls: 0 }, redacted: {} }, 4);
  await trail.append('ask-two', 'model', { provider: 'gemini', host: 'generativelanguage.googleapis.com', model: 'gemini-local-1', hop: 0, prompt_chars: 2000, prompt_hash: '01'.repeat(32) }, 8);
  await trail.append('ask-two', 'action', { do: 'go', verdict: 'allow', rule: 'go.ok', reason: 'Opening pricing.', target: 'pricing' }, 300);
  await trail.append('ask-two', 'read', { pages: ['pricing'], passages: 4, chars: 300, withheld: { pages: 0, passages: 0, controls: 0 }, redacted: {} }, 700);
  await trail.append('ask-two', 'model', { provider: 'gemini', host: 'generativelanguage.googleapis.com', model: 'gemini-local-1', hop: 1, prompt_chars: 1800, prompt_hash: '02'.repeat(32) }, 710);
  await trail.append('ask-two', 'action', { do: 'press', verdict: 'ask', rule: 'approval.ask', reason: 'Saving needs your say-so.', target: 'acme-save' }, 1100);
  await trail.append('ask-two', 'approval', { kind: 'control', target: 'acme-save', decision: 'asked' }, 1101);
  await trail.append('ask-two', 'error', { code: 'network', message: 'The connection dropped before the answer finished.' }, 1200);
  await trail.append('ask-two', 'done', { stop: 'error', ms: 1300, first_highlight_ms: null, hops: 1, verified: 0, blocked: 0, went: 1, acted: 0, asked: 1, views: 0, said_words: 0, usage: { input: 3000, output: 90 } }, 1300);
  return trail.entries();
}

function attrs(list: OTLPAttribute[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const { key, value } of list) out[key] = value;
  return out;
}

describe('toOTLP', () => {
  it('gives one trace per ask with a root span, a client span per model call and an event per action', async () => {
    const entries = await twoAsks();
    const payload = await toOTLP(entries, { serviceName: 'northbeam', resource: { 'deployment.environment': 'test' } });

    expect(payload.resourceSpans).toHaveLength(1);
    const { resource, scopeSpans } = payload.resourceSpans[0];
    expect(attrs(resource.attributes)).toEqual({
      'service.name': { stringValue: 'northbeam' },
      'deployment.environment': { stringValue: 'test' },
    });
    expect(scopeSpans[0].scope.name).toBe('openidiom');
    const spans = scopeSpans[0].spans;

    const traces = new Map<string, OTLPSpan[]>();
    for (const span of spans) traces.set(span.traceId, [...(traces.get(span.traceId) ?? []), span]);
    expect(traces.size).toBe(2);
    const [one, two] = [...traces.values()];
    expect(one).toHaveLength(2);
    expect(two).toHaveLength(3);

    for (const span of spans) {
      expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
      for (const time of [span.startTimeUnixNano, span.endTimeUnixNano, ...span.events.map((e) => e.timeUnixNano)]) {
        expect(typeof time).toBe('string');
        expect(time).toMatch(/^\d+$/);
      }
      expect(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano)).toBe(true);
      for (const { value } of [...span.attributes, ...span.events.flatMap((e) => e.attributes)]) {
        const keys = Object.keys(value);
        expect(keys).toHaveLength(1);
        expect(['stringValue', 'intValue', 'doubleValue', 'boolValue']).toContain(keys[0]);
        if ('intValue' in value) expect(value.intValue).toMatch(/^-?\d+$/);
      }
    }
    expect(new Set(spans.map((s) => s.spanId)).size).toBe(spans.length);

    // Ask one: the root opens at the ask entry and closes at done, with read and two actions as events.
    const [rootOne, modelOne] = one;
    expect(rootOne.name).toBe('openidiom.ask');
    expect(rootOne.kind).toBe(1);
    expect(rootOne.parentSpanId).toBeUndefined();
    expect(rootOne.startTimeUnixNano).toBe(`${START}000000`);
    expect(rootOne.endTimeUnixNano).toBe(`${START + 500}000000`);
    expect(rootOne.events.map((e) => e.name)).toEqual(['openidiom.read', 'openidiom.action', 'openidiom.action']);
    expect(rootOne.status).toEqual({ code: 1 });
    const rootAttrs = attrs(rootOne.attributes);
    expect(rootAttrs['openidiom.ask.id']).toEqual({ stringValue: 'ask-one' });
    expect(rootAttrs['openidiom.ask.text']).toEqual({ stringValue: 'What is the Acme renewal?' });
    expect(rootAttrs['openidiom.stop']).toEqual({ stringValue: 'end' });
    expect(rootAttrs['openidiom.usage.input']).toEqual({ intValue: '812' });
    const read = attrs(rootOne.events[0].attributes);
    expect(read['openidiom.pages']).toEqual({ stringValue: 'home,deals' });
    expect(read['openidiom.withheld.pages']).toEqual({ intValue: '1' });
    expect(read['openidiom.redacted.email']).toEqual({ intValue: '2' });
    const highlight = attrs(rootOne.events[1].attributes);
    expect(highlight['openidiom.do']).toEqual({ stringValue: 'highlight' });
    expect(highlight['openidiom.rule']).toEqual({ stringValue: 'quote.verified' });
    expect(highlight['openidiom.implied']).toEqual({ boolValue: true });
    expect(highlight['openidiom.seq']).toEqual({ intValue: '4' });

    // The model span is a client span under the root, with the GenAI attributes.
    expect(modelOne.kind).toBe(3);
    expect(modelOne.parentSpanId).toBe(rootOne.spanId);
    expect(modelOne.name).toBe('chat claude-haiku-5-5');
    expect(modelOne.startTimeUnixNano).toBe(`${START + 200}000000`);
    expect(modelOne.endTimeUnixNano).toBe(`${START + 500}000000`);
    const genai = attrs(modelOne.attributes);
    expect(genai['gen_ai.operation.name']).toEqual({ stringValue: 'chat' });
    expect(genai['gen_ai.provider.name']).toEqual({ stringValue: 'anthropic' });
    expect(genai['gen_ai.request.model']).toEqual({ stringValue: 'claude-haiku-5-5' });
    expect(genai['gen_ai.usage.input_tokens']).toEqual({ intValue: '812' });
    expect(genai['gen_ai.usage.output_tokens']).toEqual({ intValue: '37' });
    expect(genai['server.address']).toEqual({ stringValue: 'api.anthropic.com' });
    expect(modelOne.status).toEqual({ code: 1 });

    // Ask two: two model calls, six events, and the error marks the root and the call that failed.
    const [rootTwo, firstCall, secondCall] = two;
    expect(rootTwo.events.map((e) => e.name)).toEqual([
      'openidiom.read', 'openidiom.action', 'openidiom.read', 'openidiom.action', 'openidiom.approval', 'openidiom.error',
    ]);
    expect(rootTwo.status).toEqual({ code: 2, message: 'The connection dropped before the answer finished.' });
    expect(attrs(rootTwo.attributes)['openidiom.ask.text_hash']).toEqual({ stringValue: 'ef'.repeat(32) });
    expect(attrs(firstCall.attributes)['gen_ai.provider.name']).toEqual({ stringValue: 'gcp.gemini' });
    expect(attrs(firstCall.attributes)['openidiom.hop']).toEqual({ intValue: '0' });
    expect(attrs(secondCall.attributes)['openidiom.hop']).toEqual({ intValue: '1' });
    // With two calls the ask's total cannot be split honestly, so neither call claims it.
    expect(attrs(firstCall.attributes)['gen_ai.usage.input_tokens']).toBeUndefined();
    // A call ends where the next one starts; the last one ends at done.
    expect(firstCall.startTimeUnixNano).toBe(`${START + 800}000000`);
    expect(firstCall.endTimeUnixNano).toBe(`${START + 1000}000000`);
    expect(secondCall.startTimeUnixNano).toBe(`${START + 1100}000000`);
    expect(secondCall.endTimeUnixNano).toBe(`${START + 1500}000000`);
    expect(firstCall.status).toEqual({ code: 1 });
    expect(secondCall.status).toEqual({ code: 2, message: 'The connection dropped before the answer finished.' });
    expect(attrs(secondCall.attributes)['error.type']).toEqual({ stringValue: 'network' });
  });

  it('exports the same trail the same way every time, whatever order the entries come in', async () => {
    const entries = await twoAsks();
    const first = JSON.stringify(await toOTLP(entries));
    const second = JSON.stringify(await toOTLP(entries));
    const shuffled = JSON.stringify(await toOTLP([...entries].reverse()));
    expect(second).toBe(first);
    expect(shuffled).toBe(first);
    // Ids come from the ask id, so another ask never shares them.
    const again = await toOTLP(entries.filter((e) => e.ask === 'ask-one'));
    const ids = again.resourceSpans[0].scopeSpans[0].spans.map((s) => s.spanId);
    expect(first).toContain(ids[0]);
  });

  it('skips what is not a trail entry and gives an empty payload for an empty trail', async () => {
    const empty = await toOTLP([]);
    expect(empty.resourceSpans[0].scopeSpans[0].spans).toEqual([]);
    const junk = await toOTLP([null, 7, { seq: 'x' }] as unknown as TrailEntry[]);
    expect(junk.resourceSpans[0].scopeSpans[0].spans).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* postOTLP                                                            */
/* ------------------------------------------------------------------ */

interface Received {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    })),
  );
});

async function collector(status = 200): Promise<{ url: string; got: Received[] }> {
  const got: Received[] = [];
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      got.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(parts).toString('utf8') });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status === 200 ? '{"partialSuccess":{}}' : '{"error":"no"}');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got };
}

describe('postOTLP', () => {
  it('posts the payload as JSON to <endpoint>/v1/traces with the given headers', async () => {
    const entries = await twoAsks();
    const { url, got } = await collector();
    expect(await postOTLP(`${url}/`, entries, { headers: { 'x-collector-key': 'test-key' } })).toEqual({ ok: true, status: 200 });
    expect(got).toHaveLength(1);
    expect(got[0].method).toBe('POST');
    expect(got[0].url).toBe('/v1/traces');
    expect(got[0].headers['content-type']).toBe('application/json');
    expect(got[0].headers['x-collector-key']).toBe('test-key');
    expect(JSON.parse(got[0].body)).toEqual(await toOTLP(entries));

    // A full traces URL is used as it is, and a refusal comes back as ok: false.
    const refusing = await collector(400);
    expect(await postOTLP(`${refusing.url}/v1/traces`, entries)).toEqual({ ok: false, status: 400 });
    expect(refusing.got[0].url).toBe('/v1/traces');
  });
});

/* ------------------------------------------------------------------ */
/* AG-UI                                                               */
/* ------------------------------------------------------------------ */

type Listener = (payload: never) => void;

function fakeOpenIdiom(): Pick<OpenIdiom, 'on'> & { emit<K extends keyof OpenIdiomEvents>(event: K, payload: OpenIdiomEvents[K]): void; count(): number } {
  const listeners = new Map<string, Set<Listener>>();
  return {
    on(event, fn) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(fn as Listener);
      listeners.set(event, set);
      return () => {
        set.delete(fn as Listener);
      };
    },
    emit(event, payload) {
      for (const fn of [...(listeners.get(event) ?? [])]) (fn as (p: unknown) => void)(payload);
    },
    count() {
      return [...listeners.values()].reduce((n, set) => n + set.size, 0);
    },
  };
}

function entry(ask: string, seq: number, type: TrailEntry['type'], data: Record<string, unknown> = {}): TrailEntry {
  return { v: 1, seq, ts: new Date(START + seq).toISOString(), ask, type, ms: seq, data, prev: '0'.repeat(64), hash: 'f'.repeat(64) };
}

function decision(verdict: Decision['verdict'], rule: string, action: Decision['action'], extra: Partial<Decision> = {}): Decision {
  return { verdict, rule, reason: `Rule ${rule}.`, action, ...extra };
}

function result(id: string, stop: AskResult['stop'] = 'end'): AskResult {
  return {
    id, ask: 'What is the Acme renewal?', via: 'typed', said: [], pointed: [], pages: ['home'], verified: 1, blocked: 0,
    went: 0, acted: 0, asked: 1, views: 0, firstHighlightMs: 400, ms: 900, hops: 0, engine: 'mock mock', stop, decisions: [],
  };
}

/** Checks the AG-UI rules a client relies on and returns the events between each run's start and end. */
function wellFormed(events: AGUIEvent[]): AGUIEvent[][] {
  const runs: AGUIEvent[][] = [];
  let open: { id: string; events: AGUIEvent[] } | null = null;
  const messages = new Set<string>();
  const calls = new Set<string>();
  const steps: string[] = [];
  for (const event of events) {
    expect(typeof event.timestamp).toBe('number');
    expect(event.type).toMatch(/^[A-Z_]+$/);
    if (event.type === 'RUN_STARTED') {
      expect(open, 'a run started inside another').toBeNull();
      expect(event.threadId).toBe('thread-test');
      open = { id: event.runId, events: [event] };
      continue;
    }
    expect(open, `${event.type} outside a run`).not.toBeNull();
    const run = open as { id: string; events: AGUIEvent[] };
    run.events.push(event);
    switch (event.type) {
      case 'RUN_FINISHED':
      case 'RUN_ERROR':
        if (event.type === 'RUN_FINISHED') expect(event.runId).toBe(run.id);
        expect(messages.size + calls.size + steps.length, 'something left open at the end of a run').toBe(0);
        runs.push(run.events);
        open = null;
        break;
      case 'STEP_STARTED':
        steps.push(event.stepName);
        break;
      case 'STEP_FINISHED':
        expect(steps.pop()).toBe(event.stepName);
        break;
      case 'TEXT_MESSAGE_START':
        expect(event.role).toBe('assistant');
        expect(messages.has(event.messageId)).toBe(false);
        messages.add(event.messageId);
        break;
      case 'TEXT_MESSAGE_CONTENT':
        expect(messages.has(event.messageId)).toBe(true);
        expect(event.delta.length).toBeGreaterThan(0);
        break;
      case 'TEXT_MESSAGE_END':
        expect(messages.delete(event.messageId)).toBe(true);
        break;
      case 'TOOL_CALL_START':
        expect(calls.has(event.toolCallId)).toBe(false);
        calls.add(event.toolCallId);
        break;
      case 'TOOL_CALL_ARGS':
        expect(calls.has(event.toolCallId)).toBe(true);
        expect(() => JSON.parse(event.delta)).not.toThrow();
        break;
      case 'TOOL_CALL_END':
        expect(calls.delete(event.toolCallId)).toBe(true);
        break;
      case 'CUSTOM':
        expect(event.name).toMatch(/^openidiom\.(go|highlight|ink|finding|view|gate|approval)$/);
        break;
    }
  }
  expect(open, 'a run was left open').toBeNull();
  return runs;
}

const CARD = { id: 'card-1', kind: 'control' as const, target: 'acme-save', by: 'openidiom' as const, title: 'Save the close date', detail: 'January 22, 2027', note: 'Needs your say-so.', clickOnly: false };

describe('createAGUIStream', () => {
  it('maps an ask with a highlight, a say, a press that asks and a finish to one well ordered run', () => {
    const openidiom = fakeOpenIdiom();
    let clock = 1000;
    const stream = createAGUIStream(openidiom, { threadId: 'thread-test', now: () => clock++ });
    const events: AGUIEvent[] = [];
    const off = stream.subscribe((event) => events.push(event));

    openidiom.emit('state', { state: 'thinking', ask: 'ask-one' });
    openidiom.emit('trail', entry('ask-one', 1, 'ask'));
    openidiom.emit('trail', entry('ask-one', 2, 'read'));
    openidiom.emit('trail', entry('ask-one', 3, 'model', { hop: 0 }));
    openidiom.emit('action', {
      ask: 'ask-one', ms: 400,
      decision: decision('allow', 'quote.verified', { do: 'highlight', chunk: 'D2', quote: 'renewal is $48,000', note: 'renewal' }, { range: { start: 4, end: 22 } }),
    });
    openidiom.emit('trail', entry('ask-one', 4, 'action', { do: 'highlight' }));
    openidiom.emit('state', { state: 'landed', ask: 'ask-one' });
    openidiom.emit('action', { ask: 'ask-one', ms: 500, decision: decision('allow', 'say.ok', { do: 'say', text: 'The Acme renewal is $48,000.' }) });
    openidiom.emit('say', { id: 'say-1', ask: 'ask-one', text: 'The Acme renewal is $48,000.', source: 'model' });
    openidiom.emit('action', {
      ask: 'ask-one', ms: 600,
      decision: decision('ask', 'approval.ask', { do: 'press', control: 'acme-save' }, { clickOnly: false }),
    });
    openidiom.emit('approval', { card: CARD });
    openidiom.emit('state', { state: 'ask', ask: 'ask-one' });
    openidiom.emit('trail', entry('ask-one', 9, 'done', { stop: 'end' }));
    openidiom.emit('done', result('ask-one'));
    openidiom.emit('state', { state: 'idle', ask: 'ask-one' });

    const runs = wellFormed(events);
    expect(runs).toHaveLength(1);
    expect(events.map((e) => (e.type === 'CUSTOM' ? `CUSTOM ${e.name}` : e.type))).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'CUSTOM openidiom.gate',
      'CUSTOM openidiom.highlight',
      'CUSTOM openidiom.gate',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'CUSTOM openidiom.gate',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'CUSTOM openidiom.approval',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ]);
    // Timestamps come from the clock, one per event, in order.
    expect(events.map((e) => e.timestamp)).toEqual(events.map((_e, i) => 1000 + i));

    const byType = <T extends AGUIEvent['type']>(type: T) => events.filter((e): e is Extract<AGUIEvent, { type: T }> => e.type === type);
    expect(byType('STEP_STARTED')[0].stepName).toBe('hop-0');
    expect(byType('TEXT_MESSAGE_CONTENT')[0].delta).toBe('The Acme renewal is $48,000.');
    expect(byType('TOOL_CALL_START')[0].toolCallName).toBe('press');
    expect(JSON.parse(byType('TOOL_CALL_ARGS')[0].delta)).toEqual({ control: 'acme-save' });
    const customs = byType('CUSTOM');
    expect(customs[0].value).toMatchObject({ do: 'highlight', verdict: 'allow', rule: 'quote.verified', target: 'D2' });
    expect(customs[1].value).toEqual({ chunk: 'D2', quote: 'renewal is $48,000', note: 'renewal', range: { start: 4, end: 22 } });
    expect(customs[3].value).toMatchObject({ do: 'press', verdict: 'ask', rule: 'approval.ask', target: 'acme-save' });
    expect(customs[4].value).toEqual({ card: CARD });
    const started = byType('RUN_STARTED')[0];
    const ended = byType('RUN_FINISHED')[0];
    expect(ended.runId).toBe(started.runId);
    expect(ended.result).toEqual({ askId: 'ask-one', stop: 'end' });

    off();
    expect(openidiom.count()).toBe(0);
  });

  it('gives a decision made after the ask its own run, and drops trail lines that come late', () => {
    const openidiom = fakeOpenIdiom();
    const stream = createAGUIStream(openidiom, { threadId: 'thread-test' });
    const events: AGUIEvent[] = [];
    stream.subscribe((event) => events.push(event));

    // The trail runs ahead of the live events here: the run opens on the model call.
    openidiom.emit('trail', entry('ask-one', 1, 'ask'));
    openidiom.emit('trail', entry('ask-one', 2, 'model', { hop: 0 }));
    openidiom.emit('state', { state: 'thinking', ask: 'ask-one' });
    openidiom.emit('action', { ask: 'ask-one', ms: 100, decision: decision('allow', 'go.ok', { do: 'go', page: 'pricing' }) });
    openidiom.emit('trail', entry('ask-one', 4, 'model', { hop: 1 }));
    openidiom.emit('action', { ask: 'ask-one', ms: 200, decision: decision('block', 'quote.not_found', { do: 'highlight', chunk: 'P9', quote: 'nowhere' }) });
    openidiom.emit('action', { ask: 'ask-one', ms: 300, decision: decision('allow', 'fill.ok', { do: 'fill', control: 'acme-close-date', value: 'January 22, 2027' }) });
    openidiom.emit('say', { id: 'say-1', ask: 'ask-one', text: '', source: 'model' });
    openidiom.emit('done', result('ask-one'));
    openidiom.emit('state', { state: 'idle', ask: 'ask-one' });
    // Late trail lines of a finished ask change nothing.
    openidiom.emit('trail', entry('ask-one', 9, 'model', { hop: 2 }));
    openidiom.emit('trail', entry('ask-one', 10, 'approval', { decision: 'approved' }));

    // The person approves later: card closes, the app speaks the outcome and keeps a receipt.
    openidiom.emit('approval', { card: null });
    openidiom.emit('say', { id: 'say-2', ask: 'ask-one', text: 'Saved. The close date is January 22.', source: 'app' });
    openidiom.emit('finding', { id: 'f-1', ask: 'ask-one', passage: 'D4', page: 'deals', claim: 'Close date moved to January 22, 2027.', at: '2026-12-18T09:00:05.000Z', receipt: true });
    openidiom.emit('state', { state: 'idle', ask: 'ask-one' });

    // A failing ask ends in RUN_ERROR.
    openidiom.emit('state', { state: 'thinking', ask: 'ask-two' });
    openidiom.emit('error', { message: 'Claude did not accept the key.', code: 'auth' });
    openidiom.emit('done', result('ask-two', 'error'));

    const runs = wellFormed(events);
    expect(runs).toHaveLength(3);
    const names = (run: AGUIEvent[]) => run.map((e) => (e.type === 'CUSTOM' ? `CUSTOM ${e.name}` : e.type === 'STEP_STARTED' ? `STEP ${e.stepName}` : e.type));
    expect(names(runs[0])).toEqual([
      'RUN_STARTED',
      'STEP hop-0',
      'CUSTOM openidiom.gate',
      'CUSTOM openidiom.go',
      'STEP_FINISHED',
      'STEP hop-1',
      'CUSTOM openidiom.gate',
      'CUSTOM openidiom.gate',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ]);
    const args = runs[0].find((e) => e.type === 'TOOL_CALL_ARGS');
    expect(args && JSON.parse((args as Extract<AGUIEvent, { type: 'TOOL_CALL_ARGS' }>).delta)).toEqual({ control: 'acme-close-date', value: 'January 22, 2027' });
    expect(names(runs[1])).toEqual([
      'RUN_STARTED',
      'CUSTOM openidiom.approval',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'CUSTOM openidiom.finding',
      'RUN_FINISHED',
    ]);
    expect(names(runs[2])).toEqual(['RUN_STARTED', 'RUN_ERROR']);
    expect(runs[2][1]).toMatchObject({ type: 'RUN_ERROR', message: 'Claude did not accept the key.', code: 'auth' });
    const ids = events.filter((e) => e.type === 'RUN_STARTED').map((e) => (e as Extract<AGUIEvent, { type: 'RUN_STARTED' }>).runId);
    expect(new Set(ids).size).toBe(3);
  });

  it('closes an older ask when a newer one starts before the old result arrives', () => {
    for (const via of ['state', 'trail'] as const) {
      const openidiom = fakeOpenIdiom();
      const stream = createAGUIStream(openidiom, { threadId: 'thread-test' });
      const events: AGUIEvent[] = [];
      stream.subscribe((event) => events.push(event));

      openidiom.emit('state', { state: 'thinking', ask: 'ask-one' });
      openidiom.emit('trail', entry('ask-one', 1, 'ask'));
      // The new ask shows up either as its thinking state or as its first trail entry.
      if (via === 'state') openidiom.emit('state', { state: 'thinking', ask: 'ask-two' });
      else openidiom.emit('trail', entry('ask-two', 2, 'ask'));
      openidiom.emit('done', result('ask-one', 'stopped'));
      openidiom.emit('say', { id: 'say-1', ask: 'ask-two', text: 'Opening pricing.', source: 'model' });
      openidiom.emit('done', result('ask-two'));

      const runs = wellFormed(events);
      expect(runs, via).toHaveLength(2);
      // A new ask stops the one running, so the older run reports stopped.
      expect(runs[0].at(-1), via).toMatchObject({ type: 'RUN_FINISHED', result: { askId: 'ask-one', stop: 'stopped' } });
      expect(runs[1].at(-1), via).toMatchObject({ type: 'RUN_FINISHED', result: { askId: 'ask-two', stop: 'end' } });
      expect(runs[1].some((e) => e.type === 'TEXT_MESSAGE_CONTENT'), via).toBe(true);
    }
  });
});

describe('the exports with the real runner', () => {
  it('turn a real ask and a later decision into well formed AG-UI runs and an OTLP trace', async () => {
    const adapter = createMemoryAdapter({
      app: 'Test CRM',
      pages: [{ id: 'deals', name: 'Deals', prefix: 'D', passages: ['The Acme renewal closes on March 3 at 48,000 dollars.', 'Legal review is still open for the Globex deal.'] }],
      controls: [{ id: 'send-quote', page: 'deals', kind: 'button', label: 'Send quote', risk: 'asks' }],
    });
    const provider = scriptedProvider(
      [
        { do: 'highlight', chunk: 'D1', quote: 'closes on March 3' },
        { do: 'say', text: 'It closes on March 3.' },
        { do: 'press', control: 'send-quote' },
      ],
      { model: 'claude-haiku-5-5', usage: { input: 812, output: 37 } },
    );
    const openidiom = createOpenIdiom({ adapter, provider });
    const events: AGUIEvent[] = [];
    const stop = createAGUIStream(openidiom, { threadId: 'thread-test' }).subscribe((e) => events.push(e));

    const asked = await openidiom.ask('When does the Acme renewal close?');
    expect(openidiom.pending?.target).toBe('send-quote');
    await openidiom.decide(false, 'click');
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop();

    const [run, decided] = wellFormed(events);
    const names = (list: AGUIEvent[]) => list.map((e) => (e.type === 'CUSTOM' ? e.name : e.type));
    expect(names(run)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'openidiom.gate',
      'openidiom.highlight',
      'openidiom.gate',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'openidiom.gate',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'openidiom.approval',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
      'STEP_FINISHED',
      'RUN_FINISHED',
    ]);
    const said = run.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => (e.type === 'TEXT_MESSAGE_CONTENT' ? e.delta : ''));
    // The model's line, then the runner's own approval prompt.
    expect(said[0]).toBe('It closes on March 3.');
    expect(said).toHaveLength(2);
    expect(run.find((e) => e.type === 'TOOL_CALL_ARGS')).toMatchObject({ delta: '{"control":"send-quote"}' });
    expect(run.at(-1)).toMatchObject({ type: 'RUN_FINISHED', result: { askId: asked.id, stop: 'end' } });
    // The decline came after the ask had finished, so it is its own short run.
    expect(names(decided)).toEqual(['RUN_STARTED', 'openidiom.approval', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END', 'RUN_FINISHED']);

    const otlp = await toOTLP(await openidiom.trail.entries());
    const spans = otlp.resourceSpans[0].scopeSpans[0].spans;
    expect(spans.map((s) => [s.name, s.kind])).toEqual([
      ['openidiom.ask', 1],
      ['chat claude-haiku-5-5', 3],
    ]);
    expect(spans[0].events.map((e) => e.name)).toEqual(['openidiom.read', 'openidiom.action', 'openidiom.action', 'openidiom.action', 'openidiom.approval', 'openidiom.approval']);
    expect(attrs(spans[1].attributes)).toMatchObject({
      'gen_ai.request.model': { stringValue: 'claude-haiku-5-5' },
      'gen_ai.usage.input_tokens': { intValue: '812' },
      'gen_ai.usage.output_tokens': { intValue: '37' },
    });
  });
});
