/*
 * One trail entry as a short row a person can read. Pure: the build uses it to write the static page and
 * the demo uses it to add rows as they are written, so both always read the same.
 */

export interface Entry {
  v: 1;
  seq: number;
  ts: string;
  ask: string;
  type: string;
  ms: number;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}

export type Tone = 'allow' | 'ask' | 'block' | 'info';

export interface Row {
  seq: string;
  label: string;
  detail: string;
  rule: string;
  tone: Tone;
  hash: string;
  prev: string;
}

export interface TrailData {
  approve: Entry[];
  declineFrom: number;
  decline: Entry[];
}

const str = (v: unknown): string => (v == null ? '' : String(v));
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const short = (h: string): string => `${h.slice(0, 4)}…${h.slice(-4)}`;

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function doneText(d: Record<string, unknown>): string {
  const parts = [
    num(d.went) && plural(num(d.went), 'page move'),
    num(d.verified) && plural(num(d.verified), 'quote verified', 'quotes verified'),
    num(d.acted) && plural(num(d.acted), 'field filled', 'fields filled'),
    num(d.asked) && plural(num(d.asked), 'card opened', 'cards opened'),
    num(d.blocked) && plural(num(d.blocked), 'step blocked', 'steps blocked'),
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Nothing shown';
}

const fmt = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function row(e: Entry): Row {
  const d = e.data ?? {};
  let label = e.type;
  let detail = '';
  let rule = '';
  let tone: Tone = 'info';
  switch (e.type) {
    case 'ask':
      detail = `“${str(d.text)}” by ${str(d.via)}`;
      break;
    case 'read': {
      const pages = Array.isArray(d.pages) ? d.pages.length : 0;
      const masked = num((d.redacted as Record<string, unknown> | undefined)?.email);
      const w = (d.withheld as Record<string, unknown> | undefined) ?? {};
      const held = [num(w.pages) && plural(num(w.pages), 'page'), num(w.controls) && plural(num(w.controls), 'control')].filter(Boolean);
      detail = `${num(d.passages)} passages on ${plural(pages, 'page')}` + (masked ? `, ${plural(masked, 'email')} masked` : '') + (held.length ? `, ${held.join(' and ')} withheld` : '');
      break;
    }
    case 'model':
      detail = `${str(d.provider)} at ${str(d.host)}, ${fmt(num(d.prompt_chars))}-character prompt, hashed`;
      break;
    case 'action':
      label = str(d.do);
      rule = str(d.rule);
      tone = d.verdict === 'block' ? 'block' : d.verdict === 'ask' ? 'ask' : 'allow';
      if (d.do === 'highlight') detail = `${str(d.target)}, ${num(d.quote_len)} characters, quote hashed`;
      else if (d.do === 'say') detail = `${plural(num(d.words), 'word')}`;
      else detail = str(d.target);
      break;
    case 'approval':
      detail = `${str(d.decision)}${d.how ? ` by ${str(d.how)}` : ''}, ${str(d.target)}`;
      tone = d.decision === 'asked' ? 'ask' : d.decision === 'approved' ? 'allow' : 'info';
      break;
    case 'reverted':
      detail = `${str(d.control)}, ${str(d.result)}`;
      break;
    case 'ran':
      detail = str(d.control);
      break;
    case 'done':
      detail = doneText(d);
      break;
    default:
      detail = '';
  }
  return { seq: String(e.seq), label, detail, rule, tone, hash: short(e.hash), prev: short(e.prev) };
}

/** Both runs as full lists. The decline run is stored as the part where it differs. */
export function runs(t: TrailData): { approve: Entry[]; decline: Entry[] } {
  return { approve: t.approve, decline: [...t.approve.slice(0, t.declineFrom), ...t.decline] };
}
