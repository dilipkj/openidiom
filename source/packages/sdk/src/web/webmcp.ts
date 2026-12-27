/**
 * WebMCP: the app's pages and controls as tools that an agent in the browser can call.
 * Every call goes through openidiom.ask or openidiom.perform, so an outside agent meets the same gate, the same
 * approval card and the same trail as the model. There is no tool that approves: only the person can.
 */
import type { Action, AskResult, ControlInfo, Decision, OpenIdiom, Snapshot } from '../types';
import { controlVerdict, filterSnapshot } from '../policy';
import { matchInstant } from '../instant';
import { clip } from '../text';

export interface WebMCPAnnotations {
  title?: string;
  /** The tool does not change the app's data. */
  readOnlyHint?: boolean;
  /** The tool can lead to something that is hard to undo. Here that always means an approval card. */
  consequentialHint?: boolean;
  /** What the tool returns holds text from the page or the model. */
  untrustedContentHint?: boolean;
}

export interface WebMCPResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface WebMCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute(input: Record<string, unknown>, ctx?: { signal?: AbortSignal }): Promise<WebMCPResult>;
  annotations: WebMCPAnnotations;
}

/** The part of document.modelContext that Open Idiom uses. */
export interface ModelContextLike {
  registerTool(tool: WebMCPTool, opts?: { signal?: AbortSignal }): unknown;
  unregisterTool?(name: string): unknown;
}

export interface WebMCPOptions {
  /** A stand-in for tests. Default: document.modelContext, then navigator.modelContext. */
  modelContext?: ModelContextLike;
  /** Where pages and controls come from. Default: the handle's adapter. */
  snapshot?: () => Promise<Snapshot>;
  /** Called with each tool once it is registered, or with the error when registration failed. */
  onRegistered?(name: string, error?: unknown): void;
}

type Host = OpenIdiom & { adapter?: { snapshot(): Promise<Snapshot> } };

function findModelContext(): ModelContextLike | null {
  const g = globalThis as { document?: { modelContext?: ModelContextLike }; navigator?: { modelContext?: ModelContextLike } };
  const mc = g.document?.modelContext ?? g.navigator?.modelContext ?? null;
  return mc && typeof mc.registerTool === 'function' ? mc : null;
}

const text = (s: string, extra?: Record<string, unknown>, isError = false): WebMCPResult => {
  const out: WebMCPResult = { content: [{ type: 'text', text: s }] };
  if (extra) out.structuredContent = extra;
  if (isError) out.isError = true;
  return out;
};

function decisionResult(d: Decision): WebMCPResult {
  const facts = { verdict: d.verdict, rule: d.rule, reason: d.reason };
  if (d.verdict === 'block') return text(`Blocked (${d.rule}). ${d.reason}`, facts, true);
  if (d.verdict === 'ask') {
    return text(`Nothing has run. An approval card is waiting for the person's say-so (${d.rule}). Only the person can approve it.`, facts);
  }
  return text(`Done (${d.rule}). ${d.reason}`, facts);
}

function askResult(r: AskResult): WebMCPResult {
  const said = r.said.join(' ');
  const parts = [said || 'Open Idiom had nothing to say.'];
  if (r.pointed.length) parts.push(`Highlighted: ${r.pointed.join(', ')}.`);
  if (r.asked) parts.push('An approval card is waiting for the person. Nothing has run.');
  if (r.blocked) parts.push(`${r.blocked} action${r.blocked === 1 ? ' was' : 's were'} blocked by the gate.`);
  return text(parts.join(' '), { said: r.said, pointed: r.pointed, pages: r.pages, stop: r.stop, asked: r.asked, blocked: r.blocked });
}

function slug(id: string): string {
  return id.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'control';
}

function controlTool(openidiom: Host, c: ControlInfo, verdict: 'allow' | 'ask', clickOnly: boolean, name: string): WebMCPTool {
  const about = clip(c.about, 200);
  let description = `${clip(c.label, 120)}.${about ? ` ${about}` : ''}`;
  let inputSchema: Record<string, unknown> = { type: 'object', properties: {}, additionalProperties: false };
  let action: (input: Record<string, unknown>) => Action | string;

  if (c.kind === 'field' || c.kind === 'choice') {
    const value: Record<string, unknown> = { type: 'string', description: 'The value to put in, in the person\'s own words.', maxLength: 200 };
    if (c.kind === 'choice' && c.options?.length) value.enum = c.options;
    inputSchema = { type: 'object', properties: { value }, required: ['value'], additionalProperties: false };
    description += ' Fills it in plain view. Nothing is saved until a save is approved.';
    action = (input) => (typeof input.value === 'string' ? { do: 'fill', control: c.id, value: input.value } : 'Give a value as text.');
  } else if (c.kind === 'toggle') {
    inputSchema = {
      type: 'object',
      properties: { on: { type: 'boolean', description: 'True turns it on, false turns it off.' } },
      required: ['on'],
      additionalProperties: false,
    };
    description += ' Sets the switch.';
    action = (input) => (typeof input.on === 'boolean' ? { do: 'press', control: c.id, to: input.on ? 'on' : 'off' } : 'Say on: true or on: false.');
  } else {
    if (verdict === 'ask') {
      description += ' Opens an approval card. The person must approve it on the card; you cannot.';
      if (clickOnly) description += ' It takes the person\'s own click.';
    }
    action = () => ({ do: 'press', control: c.id });
  }

  return {
    name,
    description,
    inputSchema,
    annotations: {
      title: clip(c.label, 80),
      readOnlyHint: false,
      consequentialHint: verdict === 'ask',
      untrustedContentHint: false,
    },
    async execute(input) {
      const made = action(input && typeof input === 'object' ? input : {});
      if (typeof made === 'string') return text(made, undefined, true);
      return decisionResult(await openidiom.perform(made, { via: 'webmcp' }));
    },
  };
}

function buildTools(openidiom: Host, snap: Snapshot | null): WebMCPTool[] {
  const pages = snap?.pages ?? [];
  const app = clip(snap?.app, 120);
  const tools: WebMCPTool[] = [];

  tools.push({
    name: 'openidiom_ask',
    description:
      `Ask ${app ? `this app (${app})` : 'this app'} in plain words. Open Idiom goes to the right page, highlights the exact words that answer, ` +
      'and says one short line. It may fill fields. Anything that sends, changes or deletes stops at an approval card that only the person can approve.',
    inputSchema: {
      type: 'object',
      properties: { question: { type: 'string', description: 'What the person wants to know or do.', maxLength: 400 } },
      required: ['question'],
      additionalProperties: false,
    },
    annotations: { title: 'Ask Open Idiom', readOnlyHint: false, consequentialHint: false, untrustedContentHint: true },
    async execute(input) {
      const question = clip(input?.question, 400);
      if (!question) return text('Give a question.', undefined, true);
      if (openidiom.pending) {
        // A yes typed by an agent is not the person's say-so, and a new ask would drop the person's card.
        const decide = matchInstant(question, { pages, pending: true })?.kind === 'decide';
        return text(
          decide
            ? 'Only the person can approve or decline, on the card or in their own words.'
            : 'An approval card is waiting for the person. Ask again once they have decided.',
          undefined,
          true,
        );
      }
      return askResult(await openidiom.ask(question, { via: 'webmcp' as 'typed' }));
    },
  });

  const pageIds = pages.map((p) => p.id);
  tools.push({
    name: 'openidiom_go',
    description:
      'Open a page of the app. Navigation is free because it can be undone.' +
      (pages.length ? ` Pages: ${pages.map((p) => `${p.id} (${clip(p.name, 40)})`).join(', ')}.` : ''),
    inputSchema: {
      type: 'object',
      properties: { page: pageIds.length ? { type: 'string', enum: pageIds } : { type: 'string', maxLength: 60 } },
      required: ['page'],
      additionalProperties: false,
    },
    annotations: { title: 'Open a page', readOnlyHint: true, consequentialHint: false, untrustedContentHint: false },
    async execute(input) {
      if (typeof input?.page !== 'string') return text('Name a page.', undefined, true);
      return decisionResult(await openidiom.perform({ do: 'go', page: input.page }, { via: 'webmcp' }));
    },
  });

  tools.push({
    name: 'openidiom_highlight',
    description:
      'Highlight a quote in a passage so the person sees it. The quote must be copied exactly from that passage, or the gate refuses it. ' +
      'Passage ids look like D2 or C1; openidiom_ask returns the ones it pointed at.',
    inputSchema: {
      type: 'object',
      properties: {
        passage: { type: 'string', description: 'Passage id, such as D2.', maxLength: 24 },
        quote: { type: 'string', description: 'Words copied exactly from the passage.', maxLength: 400 },
        note: { type: 'string', description: 'A margin note of at most five words.', maxLength: 60 },
      },
      required: ['passage', 'quote'],
      additionalProperties: false,
    },
    annotations: { title: 'Highlight a quote', readOnlyHint: true, consequentialHint: false, untrustedContentHint: false },
    async execute(input) {
      if (typeof input?.passage !== 'string' || typeof input?.quote !== 'string') return text('Give a passage id and a quote.', undefined, true);
      const action: Action = { do: 'highlight', chunk: input.passage, quote: input.quote };
      if (typeof input.note === 'string' && input.note.trim()) action.note = input.note;
      return decisionResult(await openidiom.perform(action, { via: 'webmcp' }));
    },
  });

  if (snap) {
    const policy = openidiom.policy;
    const used = new Set(tools.map((t) => t.name));
    for (const c of snap.controls ?? []) {
      const v = controlVerdict(policy, c);
      if (v.verdict === 'block') continue;
      const verb = c.kind === 'button' ? 'press' : c.kind === 'toggle' ? 'set' : 'fill';
      let name = `openidiom_${verb}_${slug(c.id)}`;
      for (let n = 2; used.has(name); n++) name = `openidiom_${verb}_${slug(c.id)}_${n}`;
      used.add(name);
      tools.push(controlTool(openidiom, c, v.verdict, v.clickOnly, name));
    }
  }
  return tools;
}

/**
 * Registers Open Idiom's tools with WebMCP when the browser offers it, and does nothing otherwise.
 * Returns a function that takes them all away again. Controls the policy blocks get no tool at all.
 */
export function registerWebMCP(openidiom: Host, opts: WebMCPOptions = {}): () => void {
  const mc = opts.modelContext ?? findModelContext();
  if (!mc || typeof mc.registerTool !== 'function') return () => undefined;
  const controller = new AbortController();
  const signal = controller.signal;
  const registered: string[] = [];

  void (async () => {
    let snap: Snapshot | null = null;
    try {
      const read = opts.snapshot ?? (openidiom.adapter ? () => openidiom.adapter!.snapshot() : null);
      // Only what the policy lets a model see becomes a tool.
      if (read) snap = filterSnapshot(openidiom.policy, await read()).snapshot;
    } catch {
      snap = null;
    }
    for (const tool of buildTools(openidiom, snap)) {
      if (signal.aborted) return;
      try {
        await mc.registerTool(tool, { signal });
        registered.push(tool.name);
        opts.onRegistered?.(tool.name);
      } catch (err) {
        opts.onRegistered?.(tool.name, err);
      }
    }
  })();

  return () => {
    if (signal.aborted) return;
    controller.abort();
    if (typeof mc.unregisterTool !== 'function') return;
    for (const name of registered) {
      try {
        void Promise.resolve(mc.unregisterTool(name)).catch(() => undefined);
      } catch {
        // Already gone with the signal.
      }
    }
  };
}
