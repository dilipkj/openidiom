/** Plain words for what the trail and the allowance hold. Shared by the side panel and the options page. */
import type { Allowance, AskResult, TrailEntry } from '../../../../packages/sdk/src/types';
import type { ModelSummary } from './types';

export function meterText(a: Pick<Allowance, 'remaining' | 'limit'> | null | undefined): string | null {
  if (!a || !Number.isFinite(a.remaining) || !Number.isFinite(a.limit) || a.limit <= 0) return null;
  const left = Math.max(0, Math.min(a.remaining, a.limit));
  return `${left} of ${a.limit} free ask${a.limit === 1 ? '' : 's'} left today`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

export function msText(ms: unknown): string {
  const n = typeof ms === 'number' ? ms : Number(ms);
  if (!Number.isFinite(n) || n < 0) return '';
  return n < 10000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`;
}

export function timeText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const str = (v: unknown, max = 200): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '';
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function counts(map: Record<string, unknown>): string {
  return Object.entries(map)
    .filter(([, n]) => num(n) > 0)
    .map(([k, n]) => `${num(n)} ${k}`)
    .join(', ');
}

const PROVIDER_NAMES: Record<string, string> = {
  proxy: 'free allowance',
  anthropic: 'Claude',
  openai: 'OpenAI-compatible',
  gemini: 'Gemini',
  ondevice: "Chrome's built-in model",
  offline: 'word match on this computer',
};

const DECISION_WORDS: Record<string, string> = {
  asked: 'Asked for your say-so',
  approved: 'You approved',
  declined: 'You declined',
  dropped: 'Dropped',
  held: 'Held',
  changed: 'Dropped because the page changed',
};

/** Where page text goes for a model choice, in one sentence. */
export function whereText(m: Pick<ModelSummary, 'kind' | 'host'>): string {
  if (m.kind === 'ondevice') return 'Nothing leaves this computer.';
  if (m.kind === 'none') return 'Answers come from a simple word match, and nothing leaves this computer.';
  return m.host ? `Page text goes to ${m.host}.` : 'Nothing is sent yet.';
}

export interface EntryLine {
  label: string;
  detail: string;
  /** Blocked, refused or failed: drawn in the warning color. */
  warn: boolean;
  time: string;
}

/** One trail entry as a label and a sentence. */
export function describeEntry(e: TrailEntry): EntryLine {
  const d = rec(e.data);
  const time = msText(e.ms);
  switch (e.type) {
    case 'ask': {
      const text = str(d.text, 300);
      const how = str(d.via) === 'voice' ? 'Spoken' : 'Typed';
      return { label: 'Asked', detail: text ? `${how}: ${text}` : `${how}. The words are kept only as a hash.`, warn: false, time };
    }
    case 'read': {
      const pages = Array.isArray(d.pages) ? d.pages.map((p) => str(p, 40)).filter(Boolean) : [];
      const withheld = rec(d.withheld);
      const held = counts({ page: withheld.pages, passage: withheld.passages, control: withheld.controls });
      const masked = counts(rec(d.redacted));
      let detail = `${plural(num(d.passages), 'passage')}, ${plural(num(d.chars), 'character')} from ${pages.length ? pages.join(', ') : 'no page'}.`;
      if (held) detail += ` Withheld: ${held}.`;
      if (masked) detail += ` Masked: ${masked}.`;
      return { label: 'Read', detail, warn: false, time };
    }
    case 'model': {
      const host = str(d.host) || 'an unknown host';
      const provider = PROVIDER_NAMES[str(d.provider)] ?? str(d.provider);
      const model = str(d.model);
      const who = [provider, model && model !== 'server' ? model : ''].filter(Boolean).join(', ');
      return {
        label: 'Sent to model',
        detail: `${plural(num(d.prompt_chars), 'character')} to ${host}${who ? ` (${who})` : ''}${num(d.hop) ? `, hop ${num(d.hop) + 1}` : ''}.`,
        warn: false,
        time,
      };
    }
    case 'action': {
      const verdict = str(d.verdict);
      const target = str(d.target, 80);
      const rule = str(d.rule, 60);
      const reason = str(d.reason, 200);
      const verb = str(d.do) || 'action';
      const what = `${verb.charAt(0).toUpperCase()}${verb.slice(1)}${target ? ` ${target}` : ''}`;
      const word = verdict === 'block' ? 'Blocked' : verdict === 'ask' ? 'Needs your say-so' : 'Allowed';
      const extra = [d.implied ? 'implied' : '', d.words && !/\bwords?\b/.test(reason) ? plural(num(d.words), 'word') : ''].filter(Boolean).join(', ');
      return { label: what, detail: `${word} by ${rule || 'the gate'}${reason ? `: ${reason}` : '.'}${extra ? ` (${extra})` : ''}`, warn: verdict === 'block', time };
    }
    case 'approval': {
      const decision = str(d.decision) || 'asked';
      const word = DECISION_WORDS[decision] ?? decision;
      return { label: 'Say-so', detail: `${word}: ${str(d.kind) || 'an action'} ${str(d.target, 80)}`.trim(), warn: decision === 'declined' || decision === 'dropped' || decision === 'changed', time };
    }
    case 'policy':
      return { label: 'Policy', detail: `${str(d.rule, 60)}${str(d.reason) ? `: ${str(d.reason)}` : ''}`, warn: true, time };
    case 'instant':
      return { label: 'Instant', detail: `${str(d.name, 60)}, no model call.`, warn: false, time };
    case 'ran':
      return { label: 'Ran', detail: str(d.control, 80), warn: false, time };
    case 'reverted': {
      const how = str(d.result);
      const said = how === 'restored' ? 'Put back' : how === 'kept' ? 'Kept your own edit in' : 'Could not put back';
      return { label: 'Reverted', detail: `${said} ${str(d.control, 80)}`.trim(), warn: how === 'failed', time };
    }
    case 'error':
      return { label: 'Error', detail: `${str(d.code, 30)}${str(d.message) ? `: ${str(d.message)}` : ''}`, warn: true, time };
    case 'done': {
      const parts = [`${msText(d.ms) || '0 ms'} in all`];
      if (d.first_highlight_ms !== null && d.first_highlight_ms !== undefined) parts.push(`first highlight at ${msText(d.first_highlight_ms)}`);
      parts.push(`${plural(num(d.verified), 'quote')} verified`);
      if (num(d.blocked)) parts.push(`${num(d.blocked)} blocked`);
      if (num(d.went)) parts.push(`${plural(num(d.went), 'page')} opened`);
      return { label: 'Done', detail: `${parts.join(', ')}. Stopped by ${str(d.stop) || 'end'}.`, warn: false, time };
    }
    default:
      return { label: str(e.type, 30), detail: '', warn: false, time };
  }
}

export interface AskGroup {
  ask: string;
  at: string;
  text: string;
  page: string;
  entries: TrailEntry[];
  blocked: number;
  done: boolean;
}

/** Entries grouped by ask, newest ask first, entries in order inside each. */
export function groupByAsk(entries: TrailEntry[]): AskGroup[] {
  const groups = new Map<string, AskGroup>();
  for (const e of entries) {
    let g = groups.get(e.ask);
    if (!g) {
      g = { ask: e.ask, at: e.ts, text: '', page: '', entries: [], blocked: 0, done: false };
      groups.set(e.ask, g);
    }
    g.entries.push(e);
    const d = rec(e.data);
    if (e.type === 'ask') {
      g.text = str(d.text, 300);
      g.page = str(d.url, 300) || str(d.page, 80);
      g.at = e.ts;
    }
    if ((e.type === 'action' && d.verdict === 'block') || e.type === 'policy') g.blocked++;
    if (e.type === 'done') g.done = true;
  }
  return [...groups.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** A page address shown short: host and path. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return url;
  }
}

/** One status line after an ask, for the open bar. */
export function askSummary(r: AskResult): string {
  if (r.instant) return `Ran "${str(r.instant, 60)}" in ${msText(r.ms)} without calling a model.`;
  const bits: string[] = [];
  if (r.firstHighlightMs != null) bits.push(`First highlight at ${msText(r.firstHighlightMs)}`);
  if (r.verified) bits.push(`${plural(r.verified, 'quote')} verified`);
  if (r.blocked) bits.push(`${r.blocked} blocked`);
  if (r.views) bits.push(`${plural(r.views, 'view')} saved`);
  if (r.asked) bits.push('waiting for your say-so');
  if (r.engine) bits.push(str(r.engine, 60));
  return bits.join(' · ');
}
