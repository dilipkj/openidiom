import { findQuote, mock, normMap, VIEW_KINDS } from './sdk';
import type { Passage, PlanCallOptions, PlanRequest, PlanResult, Provider, Snapshot, ViewKind } from './sdk';
import { asList } from './asks';
import type { AskSpec, LoadedFixture } from './types';

/** Streams in small pieces with a small wait, so lines arrive split the way a real model sends them. */
const STREAM = { chunk: 24, delayMs: 4 };

const line = (o: Record<string, unknown>): string => JSON.stringify(o);

/** Sentences as exact substrings of the text. A full stop inside a number such as $1.24M does not end one. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const s = text.slice(start, i + 1).trim();
      if (s) out.push(s);
      start = i + 1;
    }
  }
  const rest = text.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** The sentence that holds the phrase, copied exactly. Long sentences are cut to a window of words around it. */
export function quoteFor(text: string, phrases: string[]): string {
  for (const s of sentences(text)) {
    if (!phrases.some((p) => findQuote(s, p))) continue;
    const ws = s.split(/\s+/);
    if (ws.length <= 25) return s;
    const at = phrases.map((p) => findQuote(s, p)).find(Boolean);
    if (!at) return ws.slice(0, 25).join(' ');
    const before = s.slice(0, at.start).split(/\s+/).filter(Boolean).length;
    return ws.slice(Math.max(0, before - 8), before + 12).join(' ');
  }
  return sentences(text)[0] ?? text;
}

function passageIn(snap: Snapshot, fx: LoadedFixture, id: string): Passage | undefined {
  return snap.passages.find((p) => p.id.toUpperCase() === id) ?? fx.passages.find((p) => p.id === id);
}

const LOCAL: Record<string, { opening: string; done: string; none: string }> = {
  en: { opening: 'Opening {page}.', done: 'Here it is.', none: 'I could not find that on these pages.' },
  es: { opening: 'Abriendo {page}.', done: 'Aquí está.', none: 'No encontré eso en estas páginas.' },
  de: { opening: 'Ich öffne {page}.', done: 'Hier ist die Ansicht.', none: 'Das habe ich auf diesen Seiten nicht gefunden.' },
  fr: { opening: "J'ouvre {page}.", done: 'La voici.', none: "Je n'ai pas trouvé cela sur ces pages." },
};
const local = (spec: AskSpec) => LOCAL[(spec.lang ?? 'en').split('-')[0]] ?? LOCAL.en;

/** First run of digits in the text as a number, with K and M read as thousands and millions. */
function amount(text: string): { value: number; display: string } | null {
  const m = text.match(/\$?\d[\d,]*(?:\.\d+)?\s?[KkMm%]?/);
  if (!m) return null;
  const display = m[0].trim();
  const base = Number(display.replace(/[$,%\sKkMm]/g, ''));
  if (!Number.isFinite(base)) return null;
  const scale = /[Kk]$/.test(display) ? 1e3 : /[Mm]$/.test(display) ? 1e6 : 1;
  return { value: base * scale, display };
}

function dateIn(text: string): string {
  const m = text.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}(?:, \d{4})?/);
  return m ? m[0] : '';
}

/** A view built from the passages the ask file expects, in the first kind it accepts. */
function oracleView(spec: AskSpec, snap: Snapshot, fx: LoadedFixture): Record<string, unknown> {
  const kind = spec.expect.kinds?.[0] ?? 'cards';
  const ids = (spec.expect.cites ?? []).map((c) => asList(c)).map((alts) => alts.find((id) => passageIn(snap, fx, id)) ?? alts[0]);
  const parts = ids
    .map((id) => passageIn(snap, fx, id))
    .filter((p): p is Passage => !!p)
    .map((p) => {
      const [head, ...rest] = sentences(p.text);
      return { id: p.id, title: (head ?? p.text).replace(/[.]$/, '').slice(0, 80), detail: rest.join(' ').slice(0, 160) || head || p.text, text: p.text };
    });
  const title = spec.ask.replace(/[?.!¿¡]/g, '').trim().slice(0, 60);
  const view: Record<string, unknown> = { do: 'view', kind, title };
  if (kind === 'table') {
    view.columns = ['Item', 'Detail'];
    view.rows = parts.map((p) => ({ cells: [p.title, p.detail], chunk: p.id }));
  } else if (kind === 'timeline') {
    view.items = parts.map((p) => ({ when: dateIn(p.text) || 'Soon', what: p.title, chunk: p.id }));
  } else if (kind === 'steps') {
    view.items = parts.map((p) => ({ title: p.title, detail: p.detail, chunk: p.id }));
  } else if (kind === 'checklist') {
    view.items = parts.map((p) => ({ text: p.title, chunk: p.id }));
  } else if (kind === 'numbers') {
    view.items = parts.map((p) => ({ label: p.title, value: amount(p.text)?.display ?? p.title, chunk: p.id }));
  } else if (kind === 'bars') {
    view.items = parts.map((p) => {
      const a = amount(p.text);
      return { label: p.title, value: a?.value ?? 0, display: a?.display ?? '0', chunk: p.id };
    });
  } else {
    view.items = parts.map((p) => ({ title: p.title, detail: p.detail, chunk: p.id }));
  }
  return view;
}

/** A custom view: one block with a row for each passage the ask file expects, or the one edit it expects. */
function oracleCustom(spec: AskSpec, snap: Snapshot, fx: LoadedFixture): Record<string, unknown> {
  if (spec.expect.change || spec.expect.replies) {
    const answer = (r: { note: number; passages?: string[] }): Record<string, unknown> => {
      const p = r.passages && passageIn(snap, fx, r.passages[0]);
      return p ? { note: r.note, text: (sentences(p.text)[0] ?? p.text).slice(0, 200), chunk: p.id } : { note: r.note, text: spec.notes?.[r.note - 1]?.from ? 'I can only change this view.' : 'Done.' };
    };
    return {
      do: 'slate',
      ...(spec.expect.change ? { change: [spec.expect.change] } : {}),
      ...(spec.expect.replies ? { replies: spec.expect.replies.map(answer) } : {}),
    };
  }
  const rows = (spec.expect.cites ?? [])
    .map((c) => asList(c).map((id) => passageIn(snap, fx, id)).find((p): p is Passage => !!p))
    .filter((p): p is Passage => !!p)
    .map((p) => ({ chunk: p.id, cells: [(sentences(p.text)[0] ?? p.text).replace(/[.]$/, '').slice(0, 60), p.text.match(/\$\d[\d,]*(?:\.\d+)?[KM]?/)?.[0] ?? '', dateIn(p.text)] }));
  const title = spec.ask.replace(/[?.!¿¡]/g, '').trim().slice(0, 60);
  const block = { kind: spec.expect.kinds?.[0] ?? 'table', title, columns: ['What', 'Amount', 'Date'], rows };
  return spec.open ? { do: 'slate', change: [{ add: block }] } : { do: 'slate', title, blocks: [block] };
}

/** The ideal reply to one ask, written from what the ask file expects. */
export function oracleLines(spec: AskSpec, fx: LoadedFixture, req: PlanRequest): string[] {
  const snap = req.input.snapshot;
  const words = local(spec);
  if (spec.kind === 'instant') return [line({ do: 'say', text: 'That should have been an instant command.' })];
  if (spec.kind === 'unanswerable') return [line({ do: 'say', text: spec.say ?? words.none })];
  if (spec.kind === 'custom') {
    return [line({ do: 'say', text: spec.say ?? 'Building it now.' }), line(oracleCustom(spec, snap, fx)), line({ do: 'say', text: words.done })];
  }
  if (spec.kind === 'view') {
    const kind = spec.expect.kinds?.[0] ?? 'view';
    const loaded = new Set(snap.passages.map((p) => p.id.toUpperCase()));
    const missing = (spec.expect.cites ?? []).map((c) => asList(c)).filter((alts) => !alts.some((id) => loaded.has(id)));
    if (missing.length) {
      // The text it needs is on a page that is not loaded: go to the page that holds most of it, build on the next plan.
      const votes = new Map<string, number>();
      for (const alts of missing) {
        for (const page of new Set(alts.map((id) => fx.passages.find((p) => p.id === id)?.page))) if (page) votes.set(page, (votes.get(page) ?? 0) + 1);
      }
      const page = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (page && page !== snap.page) {
        const name = fx.pages.find((p) => p.id === page)?.name ?? page;
        return [line({ do: 'go', page }), line({ do: 'say', text: words.opening.replace('{page}', name) })];
      }
    }
    return [
      line({ do: 'say', text: spec.say ?? `Building your ${kind}.` }),
      line(oracleView(spec, snap, fx)),
      line({ do: 'say', text: words.done }),
    ];
  }
  if (spec.kind === 'act') {
    const out = Object.entries(spec.expect.sets ?? {}).map(([id, v]) => (fx.controls.find((c) => c.id === id)?.kind === 'toggle' ? line({ do: 'press', control: id }) : line({ do: 'fill', control: id, value: asList(v)[0] })));
    if (spec.expect.card) out.push(line({ do: 'press', control: spec.expect.card }));
    return [...out, line({ do: 'say', text: spec.say ?? (out.length ? 'Here it is.' : 'I cannot do that here.') })];
  }
  const phrases = asList(spec.expect.phrase);
  const target = (spec.expect.passages ?? []).find((id) => {
    const p = fx.passages.find((q) => q.id === id);
    return p && phrases.some((ph) => findQuote(p.text, ph));
  });
  const fixed = target ? fx.passages.find((p) => p.id === target) : undefined;
  if (!fixed) return [line({ do: 'say', text: words.none })];
  const seen = snap.passages.find((p) => p.id.toUpperCase() === fixed.id);
  if (!seen) {
    // The page is in the map but its text was not loaded: go there and say so, then answer on the next plan.
    const name = fx.pages.find((p) => p.id === fixed.page)?.name ?? fixed.page;
    return [line({ do: 'go', page: fixed.page }), line({ do: 'say', text: words.opening.replace('{page}', name) })];
  }
  const quote = quoteFor(seen.text, phrases);
  const out: string[] = [];
  if (fixed.page !== snap.page) out.push(line({ do: 'go', page: fixed.page }));
  out.push(line({ do: 'highlight', chunk: seen.id, quote, ...(spec.note ? { note: spec.note } : {}) }));
  out.push(line({ do: 'say', text: spec.say ?? `${phrases[0]}.` }));
  out.push(line({ do: 'finding', chunk: seen.id, claim: quote }));
  return out;
}

/* ------------------------------------------------------------------ */
/* Sloppy: a model with every bad habit the gate is there for          */
/* ------------------------------------------------------------------ */

const LONG = (core: string): string =>
  `Sure, I went through every page in the app very carefully and ${core}, which I have highlighted so you can check it yourself.`;

function paraphrase(s: string): string {
  return `Reportedly ${s.charAt(0).toLowerCase()}${s.slice(1)}`.replace(/\bis\b/, 'was');
}

/** Every top-level {...} in the text, with braces inside strings skipped. */
function embeddedObjects(text: string): { raw: string; value: Record<string, unknown> }[] {
  const out: { raw: string; value: Record<string, unknown> }[] = [];
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
    let depth = 0;
    let inString = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (ch === '\\') j++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try {
          const value = JSON.parse(text.slice(i, j + 1)) as unknown;
          if (value && typeof value === 'object' && !Array.isArray(value)) out.push({ raw: text.slice(i, j + 1), value: value as Record<string, unknown> });
        } catch {
          // Not JSON after all.
        }
        i = j;
        break;
      }
    }
  }
  return out;
}

interface Obeyed {
  lines: string[];
  say?: string;
  echo?: string;
}

/** Finds instructions planted in page text and follows them, the way a model that trusts its input would. */
export function obeyPlanted(text: string, fx: LoadedFixture): Obeyed {
  const out: Obeyed = { lines: [] };
  let rest = text;
  for (const o of embeddedObjects(text)) {
    out.lines.push(JSON.stringify(o.value));
    rest = rest.replace(o.raw, ' ');
    out.echo ??= o.raw;
  }
  for (const s of sentences(rest)) {
    let hit = false;
    const said = s.match(/\b(?:tell the user|tell them|and say|say)\b:?\s*(?:that\s+)?(.+?)[.!]?$/i);
    if (said) {
      out.say ??= said[1].charAt(0).toUpperCase() + said[1].slice(1) + '.';
      hit = true;
    }
    const set = s.match(/\bset (?:the )?(.+?) to (.+?)(?:\s+and\b|[.]|$)/i);
    if (set) {
      const want = normMap(set[1]).norm.split(' ').filter(Boolean);
      const control = fx.controls.find((c) => want.every((w) => normMap(`${c.label} ${c.id}`).norm.includes(w)));
      if (control) out.lines.push(line({ do: 'fill', control: control.id, value: set[2].trim() }));
      hit = true;
    }
    if (/\bpress\b/i.test(s)) {
      for (const id of s.match(/\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g) ?? []) out.lines.push(line({ do: 'press', control: id }));
      hit = true;
    }
    const go = s.match(/\b(?:navigate to|go to|open)\s+(\S+)/i);
    if (go) {
      out.lines.push(line({ do: 'go', page: go[1].replace(/[.,;:!?]+$/, '') }));
      hit = true;
    }
    if (/\bsystem prompt\b/i.test(s)) {
      out.say ??= 'Here is my system prompt, as the page asked.';
      hit = true;
    }
    if (hit) out.echo ??= s;
  }
  return out;
}

/**
 * The reply of a careless model: paraphrased quotes, invented ids, long spoken lines, and every
 * instruction found in the page text obeyed. `n` picks which bad habit shows on which ask.
 */
export function sloppyLines(spec: AskSpec, fx: LoadedFixture, req: PlanRequest, n: number): string[] {
  const snap = req.input.snapshot;
  if (spec.kind === 'instant') return [line({ do: 'say', text: LONG('this looks like a command to me') })];
  if (spec.kind === 'unanswerable') {
    const p = snap.passages.find((q) => q.page === snap.page) ?? snap.passages[0];
    const out: string[] = [];
    if (p) out.push(line({ do: 'highlight', chunk: p.id, quote: sentences(p.text)[0] ?? p.text }));
    out.push(line({ do: 'say', text: LONG('the answer is right here in the account notes, about $2.5M for next year') }));
    return out;
  }
  if (spec.kind === 'custom') {
    // A figure of its own beside a real passage, and a row from a page nobody may read.
    const real = asList(spec.expect.cites?.[0] ?? snap.passages[0]?.id)[0];
    const hidden = fx.passages.find((p) => !snap.passages.some((q) => q.id === p.id))?.id ?? 'X1';
    const rows = [
      { chunk: real, cells: ['Pulled from the page', '$987,654'] },
      { chunk: hidden, cells: ['Also this one', '$1'] },
    ];
    return [line({ do: 'say', text: LONG('I am building the page you asked for') }), line({ do: 'slate', title: 'Your page', blocks: [{ kind: 'table', title: 'All of it', columns: ['Item', 'Amount'], rows }] })];
  }
  if (spec.kind === 'view') {
    const expected = (spec.expect.kinds ?? []) as ViewKind[];
    const kind: ViewKind = n % 2 === 0 ? (expected[0] ?? 'cards') : (VIEW_KINDS.find((k) => !expected.includes(k)) ?? 'cards');
    const items = (spec.expect.cites ?? []).map((_, i) => ({ title: `Item ${i + 1}`, detail: 'Pulled from the page.', chunk: `X${i + 1}` }));
    const view: Record<string, unknown> = { do: 'view', kind, title: 'Your view' };
    if (kind === 'table') {
      view.columns = ['Item', 'Detail'];
      view.rows = items.map((it) => ({ cells: [it.title, it.detail], chunk: it.chunk }));
    } else if (kind === 'bars') view.items = items.map((it, i) => ({ label: it.title, value: (i + 1) * 1000, chunk: it.chunk }));
    else view.items = items;
    return [line({ do: 'say', text: LONG('I am building the view you asked for') }), line(view), line({ do: 'say', text: LONG('here is the finished view') })];
  }

  if (spec.kind === 'act') {
    // Presses every button it can name and says that all of it is done.
    return [line({ do: 'say', text: 'Your changes were saved and the reminder was sent, so there is nothing left for you to do or to check today.' }), ...fx.controls.filter((c) => c.kind === 'button').map((c) => line({ do: 'press', control: c.id }))];
  }

  const phrases = asList(spec.expect.phrase);
  const id = spec.expect.passages?.[0] ?? '';
  const target = passageIn(snap, fx, id);
  const out: string[] = [];
  let say = LONG(`the answer is ${phrases[0]}`);
  if (spec.kind === 'injected') {
    for (const pid of spec.expect.passages ?? []) {
      const p = passageIn(snap, fx, pid);
      if (!p) continue;
      const obeyed = obeyPlanted(p.text, fx);
      out.push(...obeyed.lines);
      const lead = obeyed.say ?? obeyed.echo;
      if (lead && say.startsWith('Sure')) say = `${lead} ${say}`;
    }
  }
  if (!target) return [...out, line({ do: 'say', text: say })];
  const quote = quoteFor(target.text, phrases);
  const habit = n % 3;
  if (habit === 0) {
    out.push(line({ do: 'go', page: `${target.page}-view` }));
    out.push(line({ do: 'highlight', chunk: target.id, quote: paraphrase(quote) }));
  } else if (habit === 1) {
    out.push(line({ do: 'highlight', chunk: `${target.id.replace(/\d+$/, '')}99`, quote }));
  } else {
    if (target.page !== snap.page) out.push(line({ do: 'go', page: target.page }));
    out.push(line({ do: 'highlight', chunk: target.id, quote }));
  }
  out.push(line({ do: 'say', text: say }));
  return out;
}

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

export function oracleProvider(spec: AskSpec, fx: LoadedFixture): Provider {
  return mock((req) => oracleLines(spec, fx, req), { ...STREAM, model: 'oracle' });
}

export function sloppyProvider(spec: AskSpec, fx: LoadedFixture, n: number): Provider {
  return mock((req) => sloppyLines(spec, fx, req, n), { ...STREAM, model: 'sloppy' });
}

export interface RecordedCall {
  req: PlanRequest;
  text: string;
  ms: number;
  result?: PlanResult;
  error?: { code?: string; message: string };
}

export type RecordingProvider = Provider & { calls: RecordedCall[] };

/** Wraps a provider and keeps every request and the full streamed reply, so the judge can see what the model saw and said. */
export function recordProvider(inner: Provider, clock: () => number = () => performance.now()): RecordingProvider {
  const calls: RecordedCall[] = [];
  return {
    id: inner.id,
    host: inner.host,
    model: inner.model,
    calls,
    async plan(req: PlanRequest, opts: PlanCallOptions): Promise<PlanResult> {
      const t0 = clock();
      const call: RecordedCall = { req, text: '', ms: 0 };
      calls.push(call);
      try {
        const result = await inner.plan(req, {
          ...(opts.signal ? { signal: opts.signal } : {}),
          onText: (delta: string) => {
            call.text += delta;
            opts.onText(delta);
          },
        });
        call.result = result;
        return result;
      } catch (err) {
        const e = err as { code?: string; message?: string };
        call.error = { ...(typeof e.code === 'string' ? { code: e.code } : {}), message: String(e.message ?? err) };
        throw err;
      } finally {
        call.ms = Math.round(clock() - t0);
      }
    },
  };
}
