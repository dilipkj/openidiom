import type { Passage, TextRange } from './types';

/* ------------------------------------------------------------------ */
/* Quote matching                                                      */
/* ------------------------------------------------------------------ */

function isSpace(code: number): boolean {
  return (
    (code >= 9 && code <= 13) || code === 32 || code === 0xa0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 ||
    code === 0x202f || code === 0x205f || code === 0x3000
  );
}

/** Soft hyphen, zero-width spaces and joiners, word joiner, byte order mark. Invisible, so a copied quote often lacks them. */
function isZeroWidth(code: number): boolean {
  return code === 0xad || (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff;
}

function straighten(code: number): string | null {
  switch (code) {
    case 0x2018: case 0x2019: case 0x201a: case 0x201b: case 0x2032:
      return "'";
    case 0x201c: case 0x201d: case 0x201e: case 0x201f: case 0x2033:
      return '"';
    case 0x2010: case 0x2011: case 0x2012: case 0x2013: case 0x2014: case 0x2015: case 0x2212:
      return '-';
    default:
      return null;
  }
}

/** Characters that are one shape for several letters, or a wide twin of a plain one. A model writes the plain ones. */
const LIGATURES: Record<number, string> = {
  0x2026: '...', 0xfb00: 'ff', 0xfb01: 'fi', 0xfb02: 'fl', 0xfb03: 'ffi', 0xfb04: 'ffl', 0xfb05: 'st', 0xfb06: 'st',
};
const unfold = (code: number): string | null =>
  LIGATURES[code] ?? (code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : null);

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Collapses whitespace, straightens curly quotes and dashes, writes out ligatures, the one-character
 * ellipsis and full-width forms, lower-cases.
 * map[i] is the raw offset of the character that produced norm[i].
 */
export function normMap(s: string): { norm: string; map: number[] } {
  const src = typeof s === 'string' ? s : '';
  const map: number[] = [];
  let norm = '';
  let afterSpace = true;
  for (let i = 0; i < src.length; i++) {
    const code = src.charCodeAt(i);
    if (isZeroWidth(code)) continue;
    if (isSpace(code)) {
      if (!afterSpace) { norm += ' '; map.push(i); afterSpace = true; }
      continue;
    }
    afterSpace = false;
    if (isHigh(code) && i + 1 < src.length && isLow(src.charCodeAt(i + 1))) {
      const pair = src.slice(i, i + 2).toLowerCase();
      norm += pair;
      if (pair.length === 2) map.push(i, i + 1);
      else for (let k = 0; k < pair.length; k++) map.push(i);
      i++;
      continue;
    }
    // Lower-casing one character can give two (a dotted capital I), so every output unit maps back to i.
    const low = (straighten(code) ?? unfold(code) ?? src[i]).toLowerCase();
    norm += low;
    for (let k = 0; k < low.length; k++) map.push(i);
  }
  return { norm, map };
}

const QUOTE_LEAD = /^["'`\u00ab\u00bb\u2039\u203a.\u2026,;:!?\u00a1\u00bf()[\]{}\s]+/;
const QUOTE_TRAIL = /["'`\u00ab\u00bb\u2039\u203a.\u2026,;:!?()[\]{}\s-]+$/;

/** Characters, not UTF-16 units: an emoji is one character. Stops counting at 2. */
function atLeastTwo(s: string): boolean {
  let count = 0;
  for (const _ of s) if (++count >= 2) return true;
  return false;
}

/* Scripts written without spaces between words have no word edges to respect. */
const RUN_ON = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER = /[\p{L}\p{M}]/u;
const DIGIT = /\p{N}/u;

/** The whole character that ends at i, or that starts there. */
function charBefore(s: string, i: number): string {
  while (i > 0 && isZeroWidth(s.charCodeAt(i - 1))) i--;
  return i > 1 && isLow(s.charCodeAt(i - 1)) && isHigh(s.charCodeAt(i - 2)) ? s.slice(i - 2, i) : s.slice(Math.max(0, i - 1), i);
}
function charAt(s: string, i: number): string {
  while (i < s.length && isZeroWidth(s.charCodeAt(i))) i++;
  return isHigh(s.charCodeAt(i)) ? s.slice(i, i + 2) : s.slice(i, i + 1);
}

/** What the cut at i goes through: the middle of a word, the middle of a figure such as 48,000, or nothing. */
function cutsAt(s: string, i: number): 'word' | 'figure' | null {
  const a = charBefore(s, i);
  const b = charAt(s, i);
  if (!a || !b) return null;
  if (DIGIT.test(a) && DIGIT.test(b)) return 'figure';
  if (/[.,]/.test(a) && DIGIT.test(b) && DIGIT.test(charBefore(s, i - 1))) return 'figure';
  if (/[.,]/.test(b) && DIGIT.test(a) && DIGIT.test(charAt(s, i + 1))) return 'figure';
  return LETTER.test(a) && LETTER.test(b) && !RUN_ON.test(a) && !RUN_ON.test(b) ? 'word' : null;
}

/** Every place t sits in norm, as raw ranges. Capped, so a one-word quote in a huge passage stays cheap. */
function places(text: string, norm: string, map: number[], t: string): TextRange[] {
  const out: TextRange[] = [];
  for (let at = norm.indexOf(t); at >= 0 && out.length < 200; at = norm.indexOf(t, at + 1)) {
    let start = map[at];
    let end = map[at + t.length - 1] + 1;
    if (start > 0 && isLow(text.charCodeAt(start)) && isHigh(text.charCodeAt(start - 1))) start--;
    if (end < text.length && isLow(text.charCodeAt(end)) && isHigh(text.charCodeAt(end - 1))) end++;
    out.push({ start, end });
  }
  return out;
}

/** Letters, digits, currency and percent signs, and the marks inside a figure that change what it says. */
function looseMap(s: string): { norm: string; map: number[] } {
  const n = normMap(s);
  let norm = '';
  const map: number[] = [];
  for (let i = 0; i < n.norm.length; ) {
    const ch = isHigh(n.norm.charCodeAt(i)) ? n.norm.slice(i, i + 2) : n.norm[i];
    const next = n.norm[i + ch.length] ?? '';
    const digits = DIGIT.test(norm.slice(-1)) && i > 0 && DIGIT.test(n.norm[i - 1]) && DIGIT.test(next);
    const keep =
      /[\p{L}\p{N}\p{M}\p{Sc}%]/u.test(ch) ||
      (ch === '.' && digits) ||
      // 48,000 and 48000 are one figure. 1,5 and 15 are not.
      (ch === ',' && digits && !/^\d{3}(?!\d)/.test(n.norm.slice(i + 1))) ||
      (ch === '-' && /[\d\p{Sc}]/u.test(next) && !/[\p{L}\p{N}]/u.test(n.norm[i - 1] ?? ''));
    if (keep) {
      norm += ch;
      for (let k = 0; k < ch.length; k++) map.push(n.map[i + k]);
    }
    i += ch.length;
  }
  return { norm, map };
}

/** Where a quote sits in a passage. loose: only the letters and figures match, not the punctuation. */
export interface QuotePlaces { ranges: TextRange[]; loose: boolean }

/**
 * Every place the quote sits in the text, in order. The first pass compares the words as written after
 * normMap, then again without quote marks and punctuation at the ends. Only when that finds nothing, the
 * second pass compares letters and figures alone, so a missing comma or hyphen does not lose the place.
 * A match never cuts a figure (48 is not in 48,000) and never starts inside a word (art is not in started).
 * One that ends inside a word counts only when no whole one is there. A single character matches only when
 * it is the whole text. A quote that is not there gives no ranges, never the whole passage.
 */
export function findQuotes(text: string, quote: string): QuotePlaces {
  const none: QuotePlaces = { ranges: [], loose: false };
  if (typeof text !== 'string' || typeof quote !== 'string' || !text || !quote) return none;
  const q = normMap(quote).norm.trim();
  const n = normMap(text);
  if (!atLeastTwo(q)) {
    if (!/^[\p{L}\p{N}]$/u.test(q) || n.norm.trim() !== q) return none;
    return { ranges: [{ start: text.length - text.trimStart().length, end: text.trimEnd().length }], loose: false };
  }
  for (const t of [q, q.replace(QUOTE_LEAD, '').replace(QUOTE_TRAIL, '')]) {
    if (!atLeastTwo(t)) continue;
    const sound = places(text, n.norm, n.map, t).filter((r) => !cutsAt(text, r.start) && cutsAt(text, r.end) !== 'figure');
    const whole = sound.filter((r) => !cutsAt(text, r.end));
    if (sound.length) return { ranges: whole.length ? whole : sound, loose: false };
  }
  const lq = looseMap(quote).norm;
  if ([...lq].length < 4) return none;
  const lt = looseMap(text);
  return { ranges: places(text, lt.norm, lt.map, lq).filter((r) => !cutsAt(text, r.start) && !cutsAt(text, r.end)), loose: true };
}

/** The first place the quote sits in the text, or null. See findQuotes. */
export function findQuote(text: string, quote: string): TextRange | null {
  return findQuotes(text, quote).ranges[0] ?? null;
}

/** What tells two places with the same words apart: words said to sit beside the right one, and places already marked. */
export interface QuoteHints { near?: (string | undefined)[]; marked?: TextRange[] }

export type QuoteFound = { range: TextRange; loose: boolean } | { range: null; miss: 'not_found' | 'ambiguous'; count: number };

const gap = (a: TextRange, b: TextRange): number => Math.max(0, a.start - b.end, b.start - a.end);

/**
 * The one place the quote means. When the words are there more than once, the hints decide, first hint
 * first: a place inside the hint, else the one place closest to it. With no hint that settles it the
 * answer is "ambiguous", because marking the wrong one of two equal figures is worse than marking none.
 */
export function locateQuote(text: string, quote: string, hints: QuoteHints = {}): QuoteFound {
  const { ranges, loose } = findQuotes(text, quote);
  if (!ranges.length) return { range: null, miss: 'not_found', count: 0 };
  if (ranges.length === 1) return { range: ranges[0], loose };
  const hinted: TextRange[][] = [
    ...(hints.near ?? []).map((words) => (words ? findQuotes(text, words).ranges : [])),
    hints.marked ?? [],
  ];
  for (const at of hinted) {
    if (!at.length) continue;
    const far = ranges.map((r) => Math.min(...at.map((h) => gap(r, h))));
    const least = Math.min(...far);
    const closest = ranges.filter((_, i) => far[i] === least);
    if (closest.length === 1) return { range: closest[0], loose };
  }
  return { range: null, miss: 'ambiguous', count: ranges.length };
}

/** The run of words in the text that shares the most with the quote, for telling a model what is really there. */
export function closestText(text: string, quote: string): string | null {
  const words = [...(typeof text === 'string' ? text : '').matchAll(/\S+/g)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, key: looseMap(m[0]).norm }));
  const want = splitWords(quote).slice(0, 40).map((w) => looseMap(w).norm).filter(Boolean);
  if (!words.length || !want.length) return null;
  const size = Math.min(words.length, Math.max(3, want.length));
  let best = 0;
  let from = 0;
  for (let i = 0; i + size <= words.length; i++) {
    const left = [...want];
    let score = 0;
    for (let k = i; k < i + size; k++) {
      const hit = left.indexOf(words[k].key);
      if (hit < 0) continue;
      left.splice(hit, 1);
      // A short common word says little about the place.
      score += words[k].key.length > 3 || DIGIT.test(words[k].key) ? 1 : 0.4;
    }
    if (score > best) { best = score; from = i; }
  }
  if (best < want.length / 3) return null;
  const a = words[Math.max(0, from - 2)].at;
  const b = words[Math.min(words.length - 1, from + size + 1)].end;
  return clip(text.slice(a, b), 300);
}

/** Passage ids are compared without brackets or spaces, in upper case: "[p2]" and " p2 " both mean P2. */
export function passageKey(id: unknown): string {
  if (typeof id !== 'string' && typeof id !== 'number') return '';
  return String(id).slice(0, 200).replace(/[[\]\s]/g, '').toUpperCase();
}

/** Page and control ids are compared trimmed, in lower case. */
export function idKey(id: unknown): string {
  if (typeof id !== 'string' && typeof id !== 'number') return '';
  return String(id).slice(0, 200).trim().toLowerCase();
}

/* ------------------------------------------------------------------ */
/* Ranking                                                             */
/* ------------------------------------------------------------------ */

const STOP = new Set(
  ('the a an and or of to in is it for on my i me can do does what when how if be are was this that ' +
    'with at by from as have has will about get there any where').split(' '),
);

export function keywords(q: string): string[] {
  const text = typeof q === 'string' ? q.slice(0, 4000) : '';
  const out: string[] = [];
  const seen = new Set<string>();
  for (const word of text.toLowerCase().replace(/[^\p{L}\p{N}\p{Sc} ]/gu, ' ').split(/\s+/)) {
    if (word.length <= 2 || STOP.has(word)) continue;
    const stem = word.replace(/(ing|ed|ly|es|s)$/, '');
    // A stem under three letters ("red" would become "r") matches almost any passage, so the word stays whole.
    const key = stem.length >= 3 ? stem : word;
    if (!seen.has(key)) { seen.add(key); out.push(key); }
  }
  return out;
}

/**
 * Whether word starts a word somewhere in haystack, so "win" finds "wins" and "winning" but not
 * "Northwind". Keywords are stems, so matching the start of a word is what keeps plurals and tenses.
 */
export function startsWord(haystack: string, word: string): boolean {
  if (!word) return false;
  for (let from = 0; ; ) {
    const i = haystack.indexOf(word, from);
    if (i < 0) return false;
    if (i === 0 || !/[\p{L}\p{N}]$/u.test(haystack.slice(Math.max(0, i - 2), i))) return true;
    from = i + 1;
  }
}

function scorePassage(passage: Passage, words: string[], currentPage?: string): number {
  const heading = typeof passage.heading === 'string' ? passage.heading.toLowerCase() : '';
  const text = typeof passage.text === 'string' ? passage.text.toLowerCase() : '';
  let score = 0;
  for (const word of words) {
    if (startsWord(heading, word)) score += 3;
    else if (startsWord(text, word)) score += 1;
  }
  if (currentPage !== undefined && passage.page === currentPage) score += 0.5;
  if (typeof passage.bias === 'number' && Number.isFinite(passage.bias)) score += passage.bias;
  return score;
}

/** Best first. Ties keep document order. */
export function rankPassages(
  passages: Passage[],
  ask: string,
  currentPage?: string,
): { passage: Passage; score: number }[] {
  const words = keywords(ask);
  return (Array.isArray(passages) ? passages : [])
    .filter((passage) => typeof passage === 'object' && passage !== null)
    .map((passage) => ({ passage, score: scorePassage(passage, words, currentPage) }))
    .sort((a, b) => b.score - a.score);
}

/* ------------------------------------------------------------------ */
/* Spoken lines                                                        */
/* ------------------------------------------------------------------ */

function splitWords(s: string): string[] {
  return (typeof s === 'string' ? s : '').split(/\s+/).filter(Boolean);
}

export function countWords(s: string): number {
  return splitWords(s).length;
}

const ABBREVIATIONS = new Set([
  'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'st.', 'vs.', 'e.g.', 'i.e.', 'no.', 'inc.', 'ltd.', 'co.', 'approx.', 'jr.', 'sr.',
]);

function endsSentence(word: string): boolean {
  if (!/[.!?]["')\]]*$/.test(word)) return false;
  const bare = word.toLowerCase().replace(/["')\]]+$/, '');
  if (ABBREVIATIONS.has(bare)) return false;
  return !/^\p{L}\.$/u.test(bare);
}

/** Words that start a phrase a line can do without. */
const JOINS = new Set(['on', 'in', 'at', 'for', 'with', 'from', 'by', 'to', 'through', 'during', 'and', 'as', 'over', 'under', 'per', 'via', 'which', 'who', 'where']);
/** Dropping the words after one of these would change what the line says. */
const TURNS = new Set(['if', 'unless', 'until', 'when', 'before', 'after', 'without', 'except', 'only', 'but', 'not', 'no', 'never', 'or', 'than', 'between']);

/** Where the phrase that the limit would cut through starts, or 0 when there is no safe place in the second half of the line. */
function phraseStart(words: string[], limit: number): number {
  const bare = (w: string): string => w.toLowerCase().replace(/[^\p{L}]+/gu, '');
  if (JOINS.has(bare(words[limit]!)) || /[,;:]$/.test(words[limit - 1]!)) return 0;
  for (let i = limit - 1; i > limit / 2; i--) {
    if (TURNS.has(bare(words[i]!))) return 0;
    if (JOINS.has(bare(words[i]!))) return JOINS.has(bare(words[i - 1]!)) ? i - 1 : i;
    if (/[,;:]$/.test(words[i - 1]!)) return i;
  }
  return 0;
}

/**
 * Cuts to at most max words. The cut lands on the last sentence end inside the limit when there is one.
 * Otherwise it goes back to where a phrase starts, so "120 seats on a one year term" ends at "120 seats"
 * and not at "on a one year". A condition is never cut in half that way. The result ends with a full stop.
 */
export function clampWords(s: string, max: number): { text: string; trimmed: boolean } {
  const words = splitWords(s);
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  if (words.length <= limit) return { text: words.join(' '), trimmed: false };
  const head = words.slice(0, limit);
  for (let i = head.length - 1; i >= 0; i--) {
    if (endsSentence(head[i])) return { text: head.slice(0, i + 1).join(' '), trimmed: true };
  }
  const from = phraseStart(words, limit);
  const cut = (from ? words.slice(0, from) : head).join(' ').replace(/[\s,;:\u2026([{'"-]+$/, '');
  if (!cut) return { text: '', trimmed: true };
  return { text: /[.!?]$/.test(cut) ? cut : `${cut}.`, trimmed: true };
}

/** Strips markdown marks, code fences and newlines from a line that will be spoken. */
export function cleanSay(s: string): string {
  let t = typeof s === 'string' ? s : typeof s === 'number' ? String(s) : '';
  if (!t) return '';
  t = t
    .replace(/```[\w-]*[ \t]*\r?\n/g, ' ')
    .replace(/```/g, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}|>+)[ \t]*/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|[\s(])[*_](?=\S)/g, '$1')
    .replace(/(\S)[*_](?=$|[\s).,;:!?])/g, '$1')
    .replace(/\s+/g, ' ');
  return t.trim();
}

/**
 * Collapses whitespace, trims and cuts to max characters. Anything that is not text, a number
 * or a boolean gives "". Stops reading once it has enough, so a huge input costs nothing.
 */
export function clip(s: unknown, max: number): string {
  const src =
    typeof s === 'string' ? s
    : (typeof s === 'number' && Number.isFinite(s)) || typeof s === 'boolean' || typeof s === 'bigint' ? String(s)
    : '';
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  if (!src || !limit) return '';
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < src.length && out.length < limit; i++) {
    const code = src.charCodeAt(i);
    if (isSpace(code) || code === 0xfeff) { pendingSpace = out.length > 0; continue; }
    if (pendingSpace) {
      pendingSpace = false;
      if (out.length + 1 >= limit) break;
      out += ' ';
    }
    if (isHigh(code) && i + 1 < src.length && isLow(src.charCodeAt(i + 1))) {
      if (out.length + 2 > limit) break;
      out += src[i] + src[i + 1];
      i++;
      continue;
    }
    out += src[i];
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Hashing                                                             */
/* ------------------------------------------------------------------ */

const MAX_DEPTH = 200;

function stable(value: unknown, depth: number, seen: Set<object>): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': return JSON.stringify(value);
    case 'number': return Number.isFinite(value) ? JSON.stringify(value) : 'null';
    case 'boolean': return value ? 'true' : 'false';
    case 'bigint': return JSON.stringify(value.toString());
    case 'object': break;
    default: return undefined;
  }
  const obj = value as Record<string, unknown>;
  if (depth >= MAX_DEPTH) return '"[Deep]"';
  if (seen.has(obj)) return '"[Circular]"';
  seen.add(obj);
  let out: string;
  try {
    if (typeof obj.toJSON === 'function') {
      out = stable((obj.toJSON as () => unknown)(), depth + 1, seen) ?? 'null';
    } else if (Array.isArray(obj)) {
      out = `[${obj.map((item) => stable(item, depth + 1, seen) ?? 'null').join(',')}]`;
    } else {
      const parts: string[] = [];
      for (const key of Object.keys(obj).sort()) {
        const item = stable(obj[key], depth + 1, seen);
        if (item !== undefined) parts.push(`${JSON.stringify(key)}:${item}`);
      }
      out = `{${parts.join(',')}}`;
    }
  } catch {
    // A getter or toJSON that throws. The value is written as a marker rather than taking the caller down.
    out = '"[Unreadable]"';
  }
  seen.delete(obj);
  return out;
}

/**
 * JSON with keys sorted by code unit at every level, so equal data always gives equal text.
 * Like JSON.stringify it drops undefined and functions in objects and writes them as null in
 * arrays. Unlike it, it never throws: a cycle is written as "[Circular]" and a value that cannot
 * be read as "[Unreadable]".
 */
export function stableStringify(value: unknown): string {
  return stable(value, 0, new Set()) ?? 'null';
}

export async function sha256Hex(s: string): Promise<string> {
  const bytes = new TextEncoder().encode(typeof s === 'string' ? s : String(s));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/* ------------------------------------------------------------------ */
/* Globs                                                               */
/* ------------------------------------------------------------------ */

/** Case-insensitive. "*" matches any run of characters, including none. The whole value must match. */
export function globMatch(pattern: string, value: string): boolean {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  const p = pattern.trim().toLowerCase();
  const v = value.toLowerCase();
  if (!p.includes('*')) return p === v;
  const parts = p.split('*');
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!v.startsWith(first)) return false;
  let pos = first.length;
  const tail = v.length - last.length;
  if (tail < pos) return false;
  for (let i = 1; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!part) continue;
    const at = v.indexOf(part, pos);
    if (at < 0 || at + part.length > tail) return false;
    pos = at + part.length;
  }
  return v.endsWith(last);
}

/** True when any pattern matches any candidate. Empty and missing candidates are skipped. */
export function matchAny(patterns: string[], candidates: (string | undefined | null)[]): boolean {
  if (!Array.isArray(patterns) || !Array.isArray(candidates)) return false;
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate) continue;
    for (const pattern of patterns) {
      if (globMatch(pattern, candidate)) return true;
    }
  }
  return false;
}
