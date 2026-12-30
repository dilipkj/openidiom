/**
 * Slates: pages a person asks for and the app never had. A slate is a few blocks, and a block is rows
 * plus a layout. Data and layout are kept apart, so "make it cards" changes one word and no value.
 *
 * Every row names the passage it came from. A figure or a date the passage does not hold is left out,
 * and a cell copied from its passage remembers the words around it, so opening the slate again reads
 * the value as it is now without asking a model.
 *
 * Pure: no DOM, no storage. The browser part is web/slates.ts.
 */
import type {
  Passage,
  SentNote,
  Slate,
  SlateAction,
  SlateBlock,
  SlateBlockSpec,
  SlateCell,
  SlateChange,
  SlateColumnSpec,
  SlateKind,
  SlateLink,
  SlateNote,
  SlateOutline,
  SlateReply,
  SlateRow,
  SlateRowSpec,
  SlateSource,
  Snapshot,
} from './types';
import { SLATE_KINDS } from './types';
import { cleanSay, clip, idKey, normMap, passageKey } from './text';

export const SLATE_CAPS = { blocks: 6, rows: 40, columns: 8, sources: 4, cell: 160, title: 80, changes: 12, notes: 30, note: 280, send: 12, reply: 220 } as const;

/** A slate is several blocks of rows, and one cut off half way is a line that never arrives. */
export const SLATE_MAX_TOKENS = 2400;

export const SLATE_KIND_NAMES: Record<SlateKind, string> = {
  table: 'Table',
  timeline: 'Timeline',
  cards: 'Cards',
  numbers: 'Figures',
  bars: 'Bars',
  list: 'List',
};

type Raw = Record<string, unknown>;

const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: unknown, k: string): unknown => (isRecord(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const word = (v: unknown, max: number): string => (typeof v === 'string' || typeof v === 'number' ? clip(cleanSay(String(v).slice(0, max * 4)), max) : '');
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/* ------------------------------------------------------------------ */
/* Reading dates and amounts                                           */
/* ------------------------------------------------------------------ */

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const DATE = `(?:${MONTH} \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?(?!\\d)|\\d{1,2} ${MONTH}(?:,? \\d{4})?(?!\\d)|\\d{4}-\\d{2}-\\d{2}(?!\\d))`;
const MONEY = '[$\\u20ac\\u00a3\\u00a5\\u20b9] ?\\d[\\d,]*(?:\\.\\d+)?(?: ?[KMB](?![A-Za-z]))?';
const NUMBER = '\\d[\\d,]*(?:\\.\\d+)?%?';
const SHAPES: Record<SlateLink['shape'], string> = { date: DATE, money: MONEY, number: NUMBER, text: '.{1,80}?' };
const DATE_ONLY = new RegExp(`^${DATE}$`, 'i');
const MONEY_ONLY = new RegExp(`^${MONEY}$`, 'i');
const NUMBER_ONLY = new RegExp(`^${NUMBER}$`);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A day as a sortable number (milliseconds, UTC), or null. A date with no year is not a day anyone can sort. */
export function parseDay(text: string): number | null {
  const s = String(text ?? '').trim();
  let y: number;
  let m: number;
  let d: number;
  let hit = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]) - 1, Number(hit[3])];
  else {
    if (!DATE_ONLY.test(s)) return null;
    hit = /^([A-Za-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s);
    const flip = hit ? null : /^(\d{1,2}) ([A-Za-z]+)\.?,? (\d{4})$/.exec(s);
    const [name, day, year] = hit ? [hit[1], hit[2], hit[3]] : flip ? [flip[2], flip[1], flip[3]] : [];
    if (!name) return null;
    [y, m, d] = [Number(year), MONTHS.indexOf(name.slice(0, 3).toLowerCase()), Number(day)];
  }
  const at = new Date(Date.UTC(y, m, d));
  return at.getUTCMonth() === m && at.getUTCDate() === d ? at.getTime() : null;
}

/** An amount as a number, its sign, and whether it was rounded for show ("$1.24M"). */
export function parseAmount(text: string): { value: number; symbol: string; rounded: boolean } | null {
  const s = String(text ?? '').trim();
  if (!MONEY_ONLY.test(s) && !NUMBER_ONLY.test(s)) return null;
  const scale = /([KMB])$/i.exec(s)?.[1]?.toUpperCase();
  const value = Number(s.replace(/[^\d.]/g, '')) * (scale === 'K' ? 1e3 : scale === 'M' ? 1e6 : scale === 'B' ? 1e9 : 1);
  if (!Number.isFinite(value)) return null;
  return { value, symbol: s.endsWith('%') ? '%' : /^[^\d]/.test(s) ? s[0]! : '', rounded: !!scale };
}

/* ------------------------------------------------------------------ */
/* A cell and its passage                                              */
/* ------------------------------------------------------------------ */

const alnum = (ch: string | undefined): boolean => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** Where the cell stands in the passage as whole words: "5" is not in "15", and "$48" is not in "$48,000". */
function findWhole(text: string, cell: string): { start: number; end: number } | null {
  const q = normMap(cell).norm.trim();
  if (!q) return null;
  const n = normMap(text);
  for (let at = n.norm.indexOf(q); at >= 0; at = n.norm.indexOf(q, at + 1)) {
    const end = at + q.length;
    const after = n.norm.slice(end, end + 2);
    if (alnum(q[0]) && (alnum(n.norm[at - 1]) || /\d[.,]$/.test(n.norm.slice(Math.max(0, at - 2), at)) && /\d/.test(q[0]!))) continue;
    if (alnum(q[q.length - 1]) && (alnum(after[0]) || (/\d$/.test(q) && (/^[.,]\d/.test(after) || after[0] === '%')))) continue;
    return { start: n.map[at]!, end: n.map[end - 1]! + 1 };
  }
  return null;
}

/** The unbroken run of letters and digits around a figure: all of "CHEM201" for its "201". */
function wordAround(cell: string, at: number, length: number): string {
  const before = /[\p{L}\p{N}]*$/u.exec(cell.slice(0, at))![0];
  const after = /^[\p{L}\p{N}]*/u.exec(cell.slice(at + length))![0];
  return before + cell.slice(at, at + length) + after;
}

/**
 * Every number and month in the cell is in the passage. Words around them may be the model's own. A
 * number inside a code ("CHEM201") holds when the passage has the same code.
 */
export function figuresHold(text: string, cell: string): boolean {
  for (const m of cell.matchAll(new RegExp(`${MONEY}|${NUMBER}`, 'gi'))) {
    const figure = m[0].trim();
    if (findWhole(text, figure)) continue;
    const word = wordAround(cell, m.index, figure.length);
    if (word === figure || !findWhole(text, word)) return false;
  }
  const months = new RegExp(`\\b(${MONTH})(?= \\d)|(?<=\\d )(${MONTH})\\b`, 'gi');
  for (const m of cell.matchAll(months)) if (!new RegExp(`\\b${m[0].slice(0, 3)}`, 'i').test(text)) return false;
  return true;
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function shapeOf(value: string): SlateLink['shape'] {
  return DATE_ONLY.test(value) ? 'date' : MONEY_ONLY.test(value) ? 'money' : NUMBER_ONLY.test(value) ? 'number' : 'text';
}

/** The one value that now stands where the cell was copied from, or null when that is not certain. */
export function readLink(text: string, link: SlateLink): string | null {
  const before = link.before ? escape(link.before) : '^';
  const after = link.after ? escape(link.after) : '$';
  const typed = link.shape !== 'text';
  const tries = [`${before}(${SHAPES[link.shape]})${after}`];
  // The words on one side may be a value that changed as well. A date is still known by its shape.
  if (typed && link.before) tries.push(`${before}(${SHAPES[link.shape]})(?![\\d,]*\\d)`);
  if (typed && link.after) tries.push(`(?<![\\d.,])(${SHAPES[link.shape]})${after}`);
  for (const source of tries) {
    const found = [...text.matchAll(new RegExp(source, 'gi'))];
    if (found.length > 1) return null;
    const value = found[0]?.[1]?.trim();
    // A longer stretch than one value would swallow the sentence that follows.
    if (value) return link.shape === 'text' && /[.!?] /.test(value) ? null : value;
  }
  return null;
}

/** Remembers the fewest words on each side that lead back to this one value. */
function linkTo(text: string, at: { start: number; end: number }): SlateLink | null {
  const value = text.slice(at.start, at.end);
  const left = text.slice(0, at.start);
  const right = text.slice(at.end);
  for (let n = 1; n <= 3; n++) {
    const before = new RegExp(`(?:\\S+\\s+){0,${n - 1}}\\S+\\s*$`).exec(left)?.[0] ?? '';
    const after = new RegExp(`^\\s*(?:[^\\s\\p{L}]*\\s*)(?:\\S+\\s+){0,${n - 1}}\\S*`, 'u').exec(right)?.[0] ?? '';
    const link: SlateLink = { before, after, shape: shapeOf(value) };
    if (readLink(text, link) === value) return link;
  }
  return null;
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const FIGURES = new RegExp(`${DATE}|${MONEY}|${NUMBER}`, 'gi');

/** Two short fingerprints of a passage: all of it, and its words with every date and figure taken out. */
function print(text: string): string {
  return `${hash(text)}.${hash(text.replace(FIGURES, '#'))}`;
}

/**
 * The words a passage starts with, as many as tell it from its neighbours. Ids can be reading order, so a
 * row deleted above would otherwise move every id by one and put another customer's figures in this row.
 */
function leadOf(p: Passage, all: Passage[]): string {
  const others = all.filter((o) => o !== p && idKey(o.page) === idKey(p.page));
  const words = p.text.split(/(?<=\s)/);
  let lead = '';
  for (let i = 0; i < words.length; i++) {
    lead += words[i];
    if (i >= 2 || i === words.length - 1) if (!others.some((o) => o.text.startsWith(lead.trimEnd()))) break;
  }
  return lead.trimEnd();
}

/* ------------------------------------------------------------------ */
/* Checking what the model wrote                                       */
/* ------------------------------------------------------------------ */

interface Loss { rows: number; figures: number }

function passagesOf(snapshot: Snapshot): Map<string, Passage> {
  const out = new Map<string, Passage>();
  for (const p of list(own(snapshot, 'passages')) as Passage[]) {
    if (!isRecord(p) || typeof p.id !== 'string' || typeof p.text !== 'string') continue;
    const key = passageKey(p.id);
    if (key && !out.has(key)) out.set(key, p);
  }
  return out;
}

/** The passages a row names: its own first, then the others. Models write one id, a list, or ids with commas. */
function sourcesOf(raw: unknown, passages: Map<string, Passage>): Passage[] {
  const out: Passage[] = [];
  const given = [own(raw, 'chunk'), own(raw, 'chunks'), own(raw, 'more')].flatMap((v) => (typeof v === 'string' ? v.split(/[,;\s]+/) : list(v)));
  for (const id of given) {
    const p = passages.get(passageKey(id));
    if (p && !out.includes(p) && out.length < SLATE_CAPS.sources) out.push(p);
  }
  return out;
}

/** "January 20, 2027" when the passage only says "January 20": the day holds and the year was filled in, so the passage's own words are kept. */
function dayAsWritten(text: string, cell: string): string | null {
  const day = DATE_ONLY.test(cell) ? /^(.*[A-Za-z]\.? \d{1,2}|\d{1,2} [A-Za-z]+)\D+\d{4}$/.exec(cell)?.[1] : undefined;
  const at = day ? findWhole(text, day) : null;
  // The passage may give this day in another year, and that one is not the same day.
  return at && !/^,? \d{4}(?!\d)/.test(text.slice(at.end)) ? text.slice(at.start, at.end) : null;
}

type Holds = (text: string, value: string) => boolean;
const YEAR = '\\b(?:19|20)\\d{2}\\b';

/** The clauses of a cell, with what stood between them: "Closes January 15; 5% off before" is two. */
const clauses = (cell: string): string[] => cell.split(/([;.]\s+|\s+(?=\()|\s+[-\u2013\u2014]\s+)/);

/**
 * What a cell may say, given the text it comes from, or null when a figure in it is not there. Two things are put right
 * rather than thrown away: a year that was filled in goes ("Dec 16, 2026" where the page only says "December 16"), and
 * clauses may each come from a different one of the texts.
 */
export function asWritten(cell: string, texts: string[], holds: Holds = figuresHold): string | null {
  if (!cell || texts.some((t) => holds(t, cell))) return cell;
  const one = (part: string): string | null => {
    if (texts.some((t) => holds(t, part))) return part;
    for (const t of texts) {
      const day = dayAsWritten(t, part);
      if (day) return day;
      // A text with a year of its own may mean another one, and that is not for us to settle.
      if (new RegExp(YEAR).test(t)) continue;
      const bare = part.replace(new RegExp(`\\b(${MONTH}(?: \\d{1,2}(?:st|nd|rd|th)?)?),? ${YEAR}`, 'gi'), '$1');
      if (bare !== part && holds(t, bare)) return bare;
    }
    return null;
  };
  const kept = clauses(cell).map((part, i) => (i % 2 ? part : one(part)));
  return kept.includes(null) ? null : kept.join('');
}

/** The start of a cell that did not hold: its first clause, and each one after it that the texts do have. Null when the first is not there. */
export function heldClauses(cell: string, texts: string[], holds: Holds = figuresHold): string | null {
  const parts = clauses(cell);
  let out: string | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const part = parts[i] ? asWritten(parts[i]!, texts, holds) : null;
    if (part !== null) out = out === null ? part : out + parts[i - 1] + part;
    else if (out === null) return null;
  }
  return out;
}

/** The cell as it may be shown, empty when none of the passages has its figures. What had to go is counted. */
function checkCell(cell: string, sources: Passage[], loss: Loss): string {
  const texts = sources.map((p) => p.text);
  const kept = asWritten(cell, texts);
  if (kept !== null) return kept;
  loss.figures++;
  return heldClauses(cell, texts) ?? '';
}

/**
 * What a name-and-detail row says when the model's own detail was taken out: the start of the passage it
 * names. A card with only a heading tells a person nothing, and these are the app's own words.
 */
function detailFrom(source: Passage, name: string): string {
  const text = cleanSay(source.text);
  const rest = text.toLowerCase().startsWith(name.toLowerCase()) ? text.slice(name.length).replace(/^[\s.,:;-]+/, '') : text;
  if (rest.length <= DETAIL) return rest;
  const head = rest.slice(0, DETAIL);
  const end = head.search(/[.!?](?=\s[^.!?]*$)/);
  return end > 0 ? head.slice(0, end + 1) : `${head.slice(0, head.lastIndexOf(' ')).replace(/[\s,;:]+$/, '')}…`;
}
const DETAIL = 110;

function checkRows(rawRows: unknown, columns: string[], passages: Map<string, Passage>, loss: Loss): SlateRowSpec[] {
  const rows: SlateRowSpec[] = [];
  for (const raw of list(rawRows).slice(0, SLATE_CAPS.rows)) {
    const sources = sourcesOf(raw, passages);
    if (!sources.length) {
      loss.rows++;
      continue;
    }
    const given = list(own(raw, 'cells'));
    const cells = columns.map((name, i) => checkCell(word(given.length ? given[i] : own(raw, name), SLATE_CAPS.cell), sources, loss));
    if (columns.length === 2 && cells[0] && !cells[1]) cells[1] = detailFrom(sources[0]!, cells[0]);
    if (cells.some(Boolean)) rows.push({ chunk: sources[0]!.id, cells, ...(sources.length > 1 ? { more: sources.slice(1).map((p) => p.id) } : {}) });
    else loss.rows++;
  }
  return rows;
}

/** A heading is the model's own words, so it may not carry an amount nobody checked. */
function heading(value: unknown, fallback: string): string {
  const s = word(value, SLATE_CAPS.title);
  return s && !new RegExp(`${MONEY}|\\d%`).test(s) ? s : fallback;
}

function checkBlock(raw: unknown, passages: Map<string, Passage>, loss: Loss): SlateBlockSpec | null {
  if (!isRecord(raw)) return null;
  const kindIn = word(own(raw, 'kind'), 20).toLowerCase() as SlateKind;
  const kind = SLATE_KINDS.includes(kindIn) ? kindIn : 'table';
  const columns: string[] = [];
  for (const c of list(own(raw, 'columns')).slice(0, SLATE_CAPS.columns)) {
    const name = word(c, 40) || `Column ${columns.length + 1}`;
    columns.push(columns.some((x) => x.toLowerCase() === name.toLowerCase()) ? `${name} ${columns.length + 1}` : name);
  }
  if (!columns.length) return null;
  const rows = checkRows(own(raw, 'rows'), columns, passages, loss);
  if (!rows.length) return null;
  return { kind, title: heading(own(raw, 'title'), SLATE_KIND_NAMES[kind]), columns, rows, ...layoutOf(raw, columns) };
}

type Layout = Pick<SlateBlockSpec, 'sort' | 'desc' | 'group' | 'total' | 'across' | 'half'>;

/** The parts of a block that only say how it is drawn. A column that is not there is dropped. */
function layoutOf(raw: Raw, columns: string[]): Layout {
  const column = (value: unknown): string | undefined => {
    const want = word(value, 40).toLowerCase();
    return want ? columns.find((c) => c.toLowerCase() === want) : undefined;
  };
  const out: Layout = {};
  for (const key of ['sort', 'group', 'total'] as const) {
    const value = own(raw, key);
    const name = column(value);
    if (name) out[key] = name;
    else if (value === false || value === null || value === '') out[key] = '';
  }
  for (const key of ['desc', 'across', 'half'] as const) if (typeof own(raw, key) === 'boolean') out[key] = own(raw, key) as boolean;
  return out;
}

/** A new column: each cell finds its row by the row's passage, and holds against the passage it names, or the row's own. */
function checkColumn(raw: unknown, block: SlateOutline['blocks'][number], passages: Map<string, Passage>, loss: Loss): SlateColumnSpec | null {
  const wanted = word(own(raw, 'name'), 40);
  if (!wanted) return null;
  const name = block.columns.find((c) => c.toLowerCase() === wanted.toLowerCase()) ?? wanted;
  if (!block.columns.includes(name) && block.columns.length >= SLATE_CAPS.columns) return null;
  const rows = new Set(block.chunks.map(passageKey));
  const cells: SlateColumnSpec['cells'] = [];
  for (const c of list(own(raw, 'cells')).slice(0, SLATE_CAPS.rows)) {
    const row = passages.get(passageKey(own(c, 'row')));
    if (!row || !rows.has(passageKey(row.id))) {
      loss.rows++;
      continue;
    }
    const named = sourcesOf(c, passages);
    const text = checkCell(word(own(c, 'text'), SLATE_CAPS.cell), [...named, row], loss);
    if (!text) continue;
    const from = named.find((p) => figuresHold(p.text, text)) ?? row;
    cells.push({ row: row.id, chunk: from.id, text });
  }
  return cells.length ? { name, cells } : null;
}

function checkChange(raw: unknown, open: SlateOutline, passages: Map<string, Passage>, loss: Loss): SlateChange | null {
  if (!isRecord(raw)) return null;
  if (own(raw, 'add') !== undefined) {
    const add = checkBlock(own(raw, 'add'), passages, loss);
    return add ? { add } : null;
  }
  const block = open.blocks.find((b) => idKey(b.id) === idKey(own(raw, 'block')));
  if (!block) return null;
  const out: SlateChange = { block: block.id };
  if (own(raw, 'remove') === true) return { ...out, remove: true };
  const kind = word(own(raw, 'kind'), 20).toLowerCase() as SlateKind;
  if (SLATE_KINDS.includes(kind)) out.kind = kind;
  const title = heading(own(raw, 'title'), '');
  if (title) out.title = title;
  let columns = block.columns;
  if (Array.isArray(own(raw, 'rows'))) {
    const data = checkBlock({ ...raw, columns: Array.isArray(own(raw, 'columns')) ? own(raw, 'columns') : columns }, passages, loss);
    if (data) {
      out.columns = data.columns;
      out.rows = data.rows;
      columns = data.columns;
    }
  }
  const column = checkColumn(own(raw, 'column'), { ...block, columns }, passages, loss);
  if (column) {
    out.column = column;
    if (!columns.includes(column.name)) columns = [...columns, column.name];
  }
  const append = checkRows(own(raw, 'append'), block.columns, passages, loss);
  if (append.length) out.append = append;
  Object.assign(out, layoutOf(raw, columns));
  for (const key of ['hide', 'show'] as const) {
    const names = list(own(raw, key))
      .map((c) => columns.find((x) => x.toLowerCase() === word(c, 40).toLowerCase()))
      .filter((c): c is string => !!c);
    if (names.length) out[key] = names;
  }
  if (Array.isArray(own(raw, 'only'))) {
    const only = list(own(raw, 'only')).map((c) => passages.get(passageKey(c))?.id).filter((c): c is string => !!c);
    if (only.length) out.only = only;
  } else if (own(raw, 'only') === 'all') out.only = 'all';
  const move = own(raw, 'move');
  if (move === 'first' || move === 'last' || move === 'up' || move === 'down') out.move = move;
  return Object.keys(out).length > 1 ? out : null;
}

/** An answer to a note keeps to the same rule as a row: a figure or a date in it is in the passage it names. */
function checkReply(raw: unknown, notes: SentNote[], passages: Map<string, Passage>, loss: Loss): SlateReply | null {
  const note = notes.find((x) => x.n === Number(own(raw, 'note')));
  const text = word(own(raw, 'text'), SLATE_CAPS.reply);
  if (!note || !text) return null;
  const named = passages.get(passageKey(own(raw, 'chunk')));
  const beside = note.passage ? passages.get(passageKey(note.passage)) : undefined;
  const from = [named, beside].find((p) => p && figuresHold(p.text, text));
  if (!from && !figuresHold('', text)) {
    loss.figures++;
    return null;
  }
  return { note: note.n, text, ...(from && (from === named || /\d/.test(text)) ? { chunk: from.id } : {}) };
}

export interface SlateCheck {
  action: SlateAction;
  /** Rows left out because they named no passage the model was shown, or had nothing left. */
  rows: number;
  /** Cells emptied and answers left out because a figure or date in them is not in their passage. */
  figures: number;
}

/**
 * Turns a slate line into one the app can keep. `blocks` makes a new slate; `change` edits the one that is
 * open. Checking the result again gives the same result, because the server and the page both do it.
 */
export function checkSlate(raw: unknown, snapshot: Snapshot): SlateCheck | null {
  if (!isRecord(raw)) return null;
  const passages = passagesOf(snapshot);
  const loss: Loss = { rows: 0, figures: 0 };
  const blocks = list(own(raw, 'blocks'))
    .slice(0, SLATE_CAPS.blocks)
    .map((b) => checkBlock(b, passages, loss))
    .filter((b): b is SlateBlockSpec => !!b);
  if (blocks.length) return { action: { do: 'slate', title: heading(own(raw, 'title'), 'New slate'), blocks }, ...loss };

  const open = snapshot.slates?.open;
  if (!open) return null;
  const change = list(own(raw, 'change'))
    .slice(0, SLATE_CAPS.changes)
    .map((c) => checkChange(c, open, passages, loss))
    .filter((c): c is SlateChange => !!c);
  const title = heading(own(raw, 'title'), '');
  const replies: SlateReply[] = [];
  for (const r of list(own(raw, 'replies')).slice(0, SLATE_CAPS.send)) {
    const reply = checkReply(r, snapshot.slates?.notes ?? [], passages, loss);
    if (reply && !replies.some((x) => x.note === reply.note)) replies.push(reply);
  }
  if (!change.length && !title && !replies.length) return null;
  const action: SlateAction = { do: 'slate' };
  if (title) action.title = title;
  if (change.length) action.change = change;
  if (replies.length) action.replies = replies;
  return { action, ...loss };
}

/* ------------------------------------------------------------------ */
/* Making, changing and refreshing a slate                             */
/* ------------------------------------------------------------------ */

function tieRows(rows: SlateRowSpec[], snapshot: Snapshot): SlateRow[] {
  const passages = passagesOf(snapshot);
  const all = [...passages.values()];
  const out: SlateRow[] = [];
  for (const row of rows) {
    const sources = sourcesOf(row, passages);
    if (!sources.length || passageKey(sources[0]!.id) !== passageKey(row.chunk)) continue;
    const cells = row.cells.map((text) => tieCell(text, sources));
    const more = sources.slice(1).map((p) => sourceOf(p, all));
    out.push({ ...sourceOf(sources[0]!, all), cells, ...(more.length ? { more } : {}) });
  }
  return out;
}

const sourceOf = (p: Passage, all: Passage[]): SlateSource => ({ chunk: p.id, page: idKey(p.page), lead: leadOf(p, all), print: print(p.text) });

/** Ties a cell to the first of the row's passages that has its words, or at least its figures. */
function tieCell(text: string, sources: Passage[]): SlateCell {
  if (!text) return { text };
  let i = sources.findIndex((p) => findWhole(p.text, text));
  if (i < 0) i = /\d/.test(text) ? Math.max(0, sources.findIndex((p) => figuresHold(p.text, text))) : 0;
  const p = sources[i]!;
  const at = findWhole(p.text, text);
  const link = at ? linkTo(p.text, at) : null;
  return { text: link && at ? p.text.slice(at.start, at.end) : text, ...(link ? { link } : {}), ...(i ? { from: i } : {}) };
}

/** Adds a column to rows that are there already. Their other cells keep the links they have. */
function addColumn(b: SlateBlock, column: SlateColumnSpec, snapshot: Snapshot): void {
  const passages = passagesOf(snapshot);
  const all = [...passages.values()];
  let i = b.columns.indexOf(column.name);
  if (i < 0) {
    if (b.columns.length >= SLATE_CAPS.columns) return;
    i = b.columns.push(column.name) - 1;
    for (const row of b.rows) row.cells.push({ text: '' });
  }
  for (const c of column.cells) {
    const p = passages.get(passageKey(c.chunk));
    if (!p) continue;
    for (const row of b.rows.filter((r) => passageKey(r.chunk) === passageKey(c.row))) {
      const cell = tieCell(c.text, [p]);
      if (passageKey(p.id) !== passageKey(row.chunk)) {
        const more = (row.more ??= []);
        let at = more.findIndex((m) => passageKey(m.chunk) === passageKey(p.id));
        if (at < 0) {
          // No place for one more passage, so the value could not be read again later.
          if (more.length >= SLATE_CAPS.sources - 1) continue;
          at = more.push(sourceOf(p, all)) - 1;
        }
        cell.from = at + 1;
      }
      row.cells[i] = cell;
    }
  }
}

function nextId(blocks: { id: string }[]): string {
  let n = 1;
  while (blocks.some((b) => b.id === `b${n}`)) n++;
  return `b${n}`;
}

function makeBlock(spec: SlateBlockSpec, id: string, snapshot: Snapshot): SlateBlock {
  const { rows, ...rest } = spec;
  return { ...copy(rest), id, rows: tieRows(rows, snapshot) };
}

/** What stood beside the rows a slate uses, so a new neighbour can be pointed out later. */
function neighbours(blocks: SlateBlock[], snapshot: Snapshot): Slate['seen'] {
  const passages = passagesOf(snapshot);
  const all = [...passages.values()];
  const counts = new Map<string, { page: string; heading: string; n: number }>();
  for (const id of new Set(blocks.flatMap((b) => b.rows.map((r) => passageKey(r.chunk))))) {
    const p = passages.get(id);
    if (!p?.heading) continue;
    const key = `${idKey(p.page)}\n${p.heading}`;
    const at = counts.get(key) ?? { page: idKey(p.page), heading: p.heading, n: 0 };
    at.n++;
    counts.set(key, at);
  }
  // One row from a section says nothing about the rest of it. Two or more read like a list.
  return [...counts.values()]
    .filter((c) => c.n > 1)
    .map(({ page, heading: h }) => ({ page, heading: h, leads: all.filter((p) => idKey(p.page) === page && p.heading === h).map((p) => leadOf(p, all)) }));
}

export function makeSlate(action: SlateAction, snapshot: Snapshot, meta: { id: string; ask: string; at: string }): Slate {
  const blocks: SlateBlock[] = [];
  for (const spec of action.blocks ?? []) blocks.push(makeBlock(spec, nextId(blocks), snapshot));
  return { ...meta, title: action.title || 'New slate', checked: meta.at, blocks, seen: neighbours(blocks, snapshot) };
}

/** A new slate with the change made. The one passed in is left alone, so it can be kept for undo. */
export function changeSlate(slate: Slate, action: SlateAction, snapshot: Snapshot, at = slate.checked): Slate {
  const next = copy(slate);
  if (action.title) next.title = action.title;
  let data = false;
  for (const c of action.change ?? []) {
    if ('add' in c && c.add) {
      if (next.blocks.length < SLATE_CAPS.blocks) next.blocks.push(makeBlock(c.add, nextId(next.blocks), snapshot));
      data = true;
      continue;
    }
    const i = next.blocks.findIndex((b) => b.id === c.block);
    const b = next.blocks[i];
    if (!b) continue;
    if (c.remove) {
      next.blocks.splice(i, 1);
      continue;
    }
    if (c.kind) b.kind = c.kind;
    if (c.title) b.title = c.title;
    if (c.rows && c.columns) {
      b.columns = c.columns;
      b.rows = tieRows(c.rows, snapshot);
      b.hidden = (b.hidden ?? []).filter((h) => c.columns!.includes(h));
      for (const key of ['sort', 'group', 'total'] as const) if (b[key] && !c.columns.includes(b[key]!)) delete b[key];
      data = true;
    }
    if (c.append?.length) {
      const has = new Set(b.rows.map((r) => passageKey(r.chunk)));
      const rows = tieRows(c.append.filter((r) => !has.has(passageKey(r.chunk))), snapshot).slice(0, SLATE_CAPS.rows - b.rows.length);
      for (const r of rows) while (r.cells.length < b.columns.length) r.cells.push({ text: '' });
      b.rows.push(...rows);
      // Rows someone asked for are not left out by what they asked for before.
      if (b.only) b.only = [...b.only, ...rows.map((r) => r.lead)];
      data = true;
    }
    if (c.column) {
      addColumn(b, c.column, snapshot);
      if (b.hidden) b.hidden = b.hidden.filter((h) => h !== c.column!.name);
      data = true;
    }
    for (const key of ['sort', 'group', 'total'] as const) {
      if (c[key] === '') delete b[key];
      else if (c[key]) b[key] = c[key];
    }
    if (c.sort !== undefined && c.desc === undefined) delete b.desc;
    for (const key of ['desc', 'across', 'half'] as const) if (c[key] !== undefined) b[key] = c[key];
    if (c.hide || c.show) {
      const hidden = new Set([...(b.hidden ?? []), ...(c.hide ?? [])]);
      for (const name of c.show ?? []) hidden.delete(name);
      // At least one column stays, or there is nothing to look at.
      if (b.columns.some((name) => !hidden.has(name))) b.hidden = [...hidden];
    }
    if (c.only === 'all') delete b.only;
    else if (c.only && b.rows.some((r) => (c.only as string[]).includes(r.chunk))) b.only = b.rows.filter((r) => (c.only as string[]).includes(r.chunk)).map((r) => r.lead);
    if (c.move) {
      next.blocks.splice(i, 1);
      const to = c.move === 'first' ? 0 : c.move === 'last' ? next.blocks.length : c.move === 'up' ? Math.max(0, i - 1) : Math.min(next.blocks.length, i + 1);
      next.blocks.splice(to, 0, b);
    }
  }
  if (data) {
    next.seen = neighbours(next.blocks, snapshot);
    next.checked = at;
  }
  return next;
}

export interface SlateRefresh {
  slate: Slate;
  /** Cells whose value is not what it was. */
  changed: number;
  /** Rows whose passage is not there any more. */
  gone: number;
  /** Passages that joined a section the slate draws on. */
  fresh: { page: string; heading: string; count: number }[];
}

/**
 * Reads every row's passage again. `snapshot` must be the filtered one: a row from a page this person may
 * not read comes back hidden, whatever the slate remembers. Nothing here calls a model.
 */
export function refreshSlate(slate: Slate, snapshot: Snapshot, at: string): SlateRefresh {
  const next = copy(slate);
  const passages = [...passagesOf(snapshot).values()];
  const pages = new Map((snapshot.pages ?? []).map((p) => [idKey(p.id), p]));
  let changed = 0;
  let gone = 0;
  /** Reads one of a row's passages again. `cells` are the ones that came from it. */
  const reread = (source: SlateSource, cells: SlateCell[]): SlateRow['state'] => {
    const page = pages.get(source.page);
    const here = passages.filter((p) => idKey(p.page) === source.page);
    // Kept out by the policy, or a page this app cannot read while the person is elsewhere.
    if (!here.length) return !page ? 'hidden' : page.loaded === false ? 'old' : 'gone';
    const matches = here.filter((p) => p.text.startsWith(source.lead));
    const p = matches.find((x) => passageKey(x.id) === passageKey(source.chunk)) ?? (matches.length === 1 ? matches[0] : undefined);
    if (!p) return 'gone';
    source.chunk = p.id;
    const fresh = print(p.text);
    if (fresh === source.print) return undefined;
    // The model's own words still hold when only a date or a figure beside them moved.
    const sameWords = fresh.split('.')[1] === source.print.split('.')[1];
    let unsure = false;
    for (const c of cells) {
      if (!c.text) continue;
      let now = c.link ? readLink(p.text, c.link) : null;
      // Words stay as they are when only figures moved, and a name the passage opens with is what the row was found by.
      if (now === null && !/\d/.test(c.text) && (sameWords || (c.link && !c.link.before && source.lead.startsWith(c.text)))) now = c.text;
      if (now === null) unsure = true;
      else if (now !== c.text) {
        c.was = c.text;
        c.text = now;
        changed++;
      }
    }
    // Keep the old print while a cell is in doubt, so the mark stays until someone rebuilds the row.
    if (unsure) return 'check';
    source.print = fresh;
    return undefined;
  };
  for (const row of next.blocks.flatMap((b) => b.rows)) {
    delete row.state;
    for (const c of row.cells) {
      delete c.was;
      delete c.hidden;
    }
    const state = reread(row, row.cells.filter((c) => !c.from));
    if (state) row.state = state;
    if (state === 'gone') gone++;
    (row.more ?? []).forEach((source, i) => {
      const cells = row.cells.filter((c) => c.from === i + 1);
      const other = cells.length ? reread(source, cells) : undefined;
      if (other === 'hidden') for (const c of cells) c.hidden = true;
      // The row itself is still there. What it took from the other page is what cannot be vouched for.
      else if (other && !row.state) row.state = other === 'gone' ? 'check' : other;
    });
  }
  const fresh: SlateRefresh['fresh'] = [];
  for (const s of next.seen) {
    const count = passages.filter((p) => idKey(p.page) === s.page && p.heading === s.heading && !s.leads.some((l) => p.text.startsWith(l))).length;
    if (count) fresh.push({ page: s.page, heading: s.heading, count });
  }
  next.checked = at;
  return { slate: next, changed, gone, fresh };
}

/* ------------------------------------------------------------------ */
/* What gets drawn                                                     */
/* ------------------------------------------------------------------ */

export type ColumnType = 'date' | 'amount' | 'text';

export interface SlateViewRow {
  /** Tells the row from the others in its block, and stays the same when its values change. */
  key: string;
  chunk: string;
  page: string;
  /** The other pages its values come from. */
  also?: string[];
  state?: SlateRow['state'];
  cells: { text: string; was?: string }[];
}

/** Every page a row draws on, its own first. */
export const pagesOf = (row: SlateViewRow): string[] => [row.page, ...(row.also ?? [])];

/** One block, ready to draw: columns left out, rows filtered, sorted and totalled. This is what an app's own component gets. */
export interface SlateBlockView {
  id: string;
  kind: SlateKind;
  title: string;
  columns: { name: string; type: ColumnType }[];
  rows: SlateViewRow[];
  /** Rows under the values of the grouping column, in the order they first appear. One group with no name otherwise. */
  groups: { name: string; rows: SlateViewRow[] }[];
  total?: { column: string; text: string };
  across: boolean;
  half: boolean;
  /** Which visible column plays which part. -1 when none does. */
  roles: { when: number; title: number; value: number };
}

/** A column that names things with numbers: a paper number is not an amount, though it looks like one. */
const ID_NAME = /(?:^|[^a-z])(?:id|ids|no|nr|num|number|ref|reference|code|sku|isbn|pin|zip|postcode|phone|year|#)(?![a-z])(?!\s+of\b)|#$/i;

function typeOf(texts: string[], name = ''): ColumnType {
  const some = texts.filter(Boolean);
  if (!some.length) return 'text';
  const share = (test: (s: string) => boolean): number => some.filter(test).length / some.length;
  if (share((s) => DATE_ONLY.test(s)) > 0.5) return 'date';
  if (share((s) => /^#?\d+$/.test(s)) > 0.5 && (ID_NAME.test(name) || some.some((s) => /^0\d/.test(s)))) return 'text';
  return share((s) => parseAmount(s) !== null) > 0.5 ? 'amount' : 'text';
}

function totalOf(texts: string[]): string | null {
  const parts = texts.filter(Boolean).map(parseAmount);
  if (parts.length < 2 || parts.length !== texts.length || parts.some((p) => !p || p.rounded || p.symbol === '%' || p.symbol !== parts[0]!.symbol)) return null;
  const cents = parts.reduce((sum, p) => sum + Math.round(p!.value * 100), 0);
  return parts[0]!.symbol + (cents / 100).toLocaleString('en-US', cents % 100 ? { minimumFractionDigits: 2 } : { maximumFractionDigits: 0 });
}

/** A row is known by the words it was found by, never by the words themselves, which this person may not be allowed to see any more. */
export function rowKeys(block: SlateBlock): Map<SlateRow, string> {
  const seen = new Map<string, number>();
  return new Map(
    block.rows.map((r) => {
      const print = hash(`${r.page}\n${r.lead}`);
      const n = (seen.get(print) ?? 0) + 1;
      seen.set(print, n);
      return [r, n > 1 ? `${print}.${n}` : print];
    }),
  );
}

/** What a cell says to this person: nothing, when the policy keeps its passage from them. */
const shownText = (r: SlateRow, i: number): string => (r.state === 'hidden' || r.cells[i]?.hidden ? '' : r.cells[i]?.text ?? '');

export function viewBlock(block: SlateBlock): SlateBlockView {
  const allTypes = block.columns.map((name, i) => typeOf(block.rows.map((r) => shownText(r, i)), name));
  const index = (name: string | undefined): number => (name ? block.columns.indexOf(name) : -1);
  let rows = block.only ? block.rows.filter((r) => block.only!.includes(r.lead)) : [...block.rows];
  const by = block.sort ? index(block.sort) : block.kind === 'timeline' ? allTypes.indexOf('date') : -1;
  if (by >= 0) {
    const key = (r: SlateRow): number | string | null => {
      const text = shownText(r, by);
      if (allTypes[by] === 'date') return parseDay(text);
      if (allTypes[by] === 'amount') return parseAmount(text)?.value ?? null;
      return text.toLowerCase() || null;
    };
    const dir = block.desc ? -1 : 1;
    rows = rows
      .map((r) => ({ r, k: key(r) }))
      // Rows with nothing to sort by stay at the end either way.
      .sort((a, b) => (a.k === null || b.k === null ? Number(a.k === null) - Number(b.k === null) : (a.k < b.k ? -1 : a.k > b.k ? 1 : 0) * dir))
      .map((x) => x.r);
  }
  const grouped = index(block.group);
  const shown = block.columns.map((_, i) => i).filter((i) => !block.hidden?.includes(block.columns[i]!) && !(i === grouped && block.columns.length > 1));
  const keys = rowKeys(block);
  const alsoFrom = (r: SlateRow): string[] => [...new Set(shown.flatMap((i) => {
    const c = r.cells[i];
    const page = c?.from && c.text && !c.hidden && r.state !== 'hidden' ? r.more?.[c.from - 1]?.page : undefined;
    return page && page !== r.page ? [page] : [];
  }))];
  const viewRow = (r: SlateRow): SlateViewRow => ({
    key: keys.get(r)!,
    chunk: r.chunk,
    page: r.page,
    ...(alsoFrom(r).length ? { also: alsoFrom(r) } : {}),
    ...(r.state ? { state: r.state } : {}),
    cells: shown.map((i) => (r.state === 'hidden' || r.cells[i]?.hidden ? { text: '' } : { text: r.cells[i]?.text ?? '', ...(r.cells[i]?.was ? { was: r.cells[i]!.was } : {}) })),
  });
  const groups: SlateBlockView['groups'] = [];
  for (const r of rows) {
    const name = grouped >= 0 && r.state !== 'hidden' ? shownText(r, grouped) || 'Other' : '';
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push((g = { name, rows: [] }));
    g.rows.push(viewRow(r));
  }
  const types = shown.map((i) => allTypes[i]!);
  const view: SlateBlockView = {
    id: block.id,
    kind: block.kind,
    title: block.title,
    columns: shown.map((i, n) => ({ name: block.columns[i]!, type: types[n]! })),
    rows: groups.flatMap((g) => g.rows),
    groups,
    across: block.across === true,
    half: block.half === true,
    roles: { when: types.indexOf('date'), title: types.indexOf('text'), value: types.indexOf('amount') },
  };
  const at = index(block.total);
  if (at >= 0 && shown.includes(at)) {
    // A total over rows this person cannot see, or that are gone, would be a wrong number said with confidence.
    const text = rows.some((r) => r.state) ? null : totalOf(rows.map((r) => shownText(r, at)));
    if (text) view.total = { column: block.columns[at]!, text };
  }
  return view;
}

/* ------------------------------------------------------------------ */
/* Notes                                                               */
/* ------------------------------------------------------------------ */

/** The notes that go to the model together, numbered in the order they stand on the slate. */
export function notesToSend(slate: Slate): { ids: string[]; notes: SentNote[] } {
  const place = (x: SlateNote): number => {
    const b = slate.blocks.findIndex((o) => o.id === x.block);
    return b < 0 ? -1 : b * 1000 + (x.row ? viewBlock(slate.blocks[b]!).rows.findIndex((r) => r.key === x.row) + 1 : 0);
  };
  const drafts = (slate.notes ?? []).filter((x) => x.state === 'draft').sort((a, b) => place(a) - place(b)).slice(0, SLATE_CAPS.send);
  const notes = drafts.map((x, i): SentNote => {
    const block = slate.blocks.find((b) => b.id === x.block);
    const row = block && x.row ? [...rowKeys(block)].find(([, key]) => key === x.row)?.[0] : undefined;
    return {
      n: i + 1,
      ...(block ? { block: block.id } : {}),
      ...(row ? { passage: row.chunk } : {}),
      about: row?.state === 'hidden' ? '' : x.about,
      text: x.text,
      ...(x.by ? { from: x.by } : {}),
    };
  });
  return { ids: drafts.map((x) => x.id), notes };
}

/** Puts each answer beside its note. `ids` are the notes in the order they were numbered. */
export function answerNotes(slate: Slate, replies: SlateReply[], ids: string[], snapshot: Snapshot): Slate {
  const passages = passagesOf(snapshot);
  return {
    ...slate,
    notes: (slate.notes ?? []).map((x) => {
      const r = replies.find((y) => ids[y.note - 1] === x.id);
      if (!r) return x;
      const p = r.chunk ? passages.get(passageKey(r.chunk)) : undefined;
      return { ...x, state: 'answered' as const, reply: { text: r.text, ...(p ? { chunk: p.id, page: idKey(p.page) } : {}) } };
    }),
  };
}

/** A note from storage or from a shared link, or null when it is not one. */
export function reviveNote(value: unknown): SlateNote | null {
  const text = clip(own(value, 'text'), SLATE_CAPS.note);
  const id = clip(own(value, 'id'), 60);
  if (!isRecord(value) || !text || !id) return null;
  const reply = own(value, 'reply');
  const said = word(own(reply, 'text'), SLATE_CAPS.reply);
  const state = own(value, 'state');
  const some = (key: string, from: unknown = value, max = 60): Record<string, string> => {
    const s = clip(own(from, key), max);
    return s ? { [key]: s } : {};
  };
  return {
    id,
    block: clip(own(value, 'block'), 20),
    ...some('row'),
    about: clip(own(value, 'about'), 200),
    text,
    at: clip(own(value, 'at'), 40),
    ...some('by', value, 40),
    ...some('from'),
    // One that was on its way when the page closed was never answered.
    state: said && state === 'answered' ? 'answered' : 'draft',
    ...(said ? { reply: { text: said, ...some('chunk', reply), ...some('page', reply, 80) } } : {}),
  };
}

/** What the model is told about the open slate: its shape, never its values. */
export function outlineSlate(slate: Slate, closed = false): SlateOutline {
  return {
    id: slate.id,
    title: slate.title,
    ...(slate.ask ? { ask: clip(slate.ask, 200) } : {}),
    ...(closed ? { closed } : {}),
    blocks: slate.blocks.map((b) => ({
      id: b.id,
      kind: b.kind,
      title: b.title,
      columns: [...b.columns],
      ...(b.hidden?.length ? { hidden: [...b.hidden] } : {}),
      ...(b.sort ? { sort: b.sort } : {}),
      ...(b.group ? { group: b.group } : {}),
      chunks: b.rows.map((r) => r.chunk),
      ...(b.only ? { only: b.rows.filter((r) => b.only!.includes(r.lead)).map((r) => r.chunk) } : {}),
    })),
  };
}

/** A slate from storage, or null when it is not one. Anything may have written to that storage. */
export function reviveSlate(value: unknown): Slate | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.title !== 'string') return null;
  const blocks: SlateBlock[] = [];
  for (const raw of list(value.blocks).slice(0, SLATE_CAPS.blocks)) {
    if (!isRecord(raw) || !SLATE_KINDS.includes(raw.kind as SlateKind)) continue;
    const columns = list(raw.columns).slice(0, SLATE_CAPS.columns).map((c) => word(c, 40));
    const rows: SlateRow[] = [];
    for (const r of list(raw.rows).slice(0, SLATE_CAPS.rows)) {
      const lead = own(r, 'lead');
      const chunk = own(r, 'chunk');
      if (typeof lead !== 'string' || !lead || typeof chunk !== 'string') continue;
      const more = list(own(r, 'more')).slice(0, SLATE_CAPS.sources - 1).map((m): SlateSource => ({ chunk: clip(own(m, 'chunk'), 40), page: idKey(own(m, 'page')), lead: clip(own(m, 'lead'), 2000), print: clip(own(m, 'print'), 40) }));
      const cells = columns.map((_, i): SlateCell => {
        const c = list(own(r, 'cells'))[i];
        const link = own(c, 'link');
        const shape = own(link, 'shape');
        const text = clip(own(c, 'text'), SLATE_CAPS.cell);
        const from = Number(own(c, 'from'));
        const place = Number.isInteger(from) && from > 0 && from <= more.length ? { from } : {};
        if (!isRecord(link) || typeof link.before !== 'string' || typeof link.after !== 'string' || !(typeof shape === 'string' && Object.hasOwn(SHAPES, shape))) return { text, ...place };
        return { text, ...place, link: { before: link.before.slice(0, 300), after: link.after.slice(0, 300), shape: shape as SlateLink['shape'] } };
      });
      rows.push({ chunk, page: idKey(own(r, 'page')), lead, print: String(own(r, 'print') ?? ''), cells, ...(more.length ? { more } : {}) });
    }
    if (!columns.length || !rows.length) continue;
    const names = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === 'string');
    // Its own id, because notes are kept by it.
    const id = typeof raw.id === 'string' && /^b\d{1,3}$/.test(raw.id) && !blocks.some((b) => b.id === raw.id) ? raw.id : nextId(blocks);
    const block: SlateBlock = { id, kind: raw.kind as SlateKind, title: word(raw.title, SLATE_CAPS.title), columns, rows, ...layoutOf(raw, columns) };
    if (names(raw.hidden).length) block.hidden = names(raw.hidden);
    if (names(raw.only).length) block.only = names(raw.only);
    blocks.push(block);
  }
  if (!blocks.length) return null;
  const seen = list(value.seen).flatMap((s) =>
    isRecord(s) && typeof s.page === 'string' && typeof s.heading === 'string' ? [{ page: s.page, heading: s.heading, leads: list(s.leads).filter((l): l is string => typeof l === 'string' && !!l) }] : [],
  );
  const notes = list(value.notes).slice(0, SLATE_CAPS.notes).map(reviveNote).filter((x): x is SlateNote => !!x);
  return { id: value.id, title: word(value.title, SLATE_CAPS.title), ask: clip(value.ask, 200), at: clip(value.at, 40), checked: clip(value.checked, 40), blocks, seen, ...(notes.length ? { notes } : {}) };
}
