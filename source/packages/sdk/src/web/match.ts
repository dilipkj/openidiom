/**
 * Finds the rows a tool brought back in the text of the app's own page. Careful on purpose: a row that could be two
 * lines of the page is not marked at all, because a mark on the wrong line is worse than none. Pure: no DOM.
 */
import type { Passage, TextRange } from '../types';

export interface RowMatch {
  passage: string;
  /** The row's name, in the passage. */
  range: TextRange;
  /** Columns whose value the passage does not say. */
  missing: number[];
}

/** Columns many rows share a value of. Finding "Won" on a line says nothing about which row it is. */
const SHARED = /^(?:.* )?(?:status|stage|state|type|kind|category|priority|owner|lead|rep|assignee|assigned to|by|method|currency|country|region|plan|tier|role|source|tags?|labels?|segment|industry|team|channel|date|amount|value|price|total|paid|due|created|updated)$/i;
const NUMBERED = /\b(?:id|no|number|order|ticket|invoice|case|sku|code|ref|reference)\b|#/i;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2}[/.]\d{2,4}|(?:\d{1,2}\.? )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,? \d{1,4}(?:,? \d{4})?)/i;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/** Whole words only: "Company 9" is not in "Company 95", and 4,000 is not in 14,000. */
const whole = (inner: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}]|\\p{N}[.,])(?:${inner})(?![\\p{L}\\p{N}]|[.,]\\p{N})`, 'iu');

/** A value the ways a page may write it: 4000 as $4,000, and 2026-12-04 as December 4, 2026. */
export function wordsOf(value: string): RegExp | null {
  const v = value.trim();
  if (!v) return null;
  const forms = [escape(v)];
  const money = /^[^\p{L}\p{N}-]{0,3}(\d[\d,]*)(?:\.(\d+))?$/u.exec(v);
  if (money) {
    const digits = money[1]!.replace(/,/g, '');
    const grouped = digits.replace(/\B(?=(\d{3})+$)/g, ',?');
    const cents = (money[2] ?? '').replace(/0+$/, '');
    forms.push(`${grouped}${cents ? `\\.${cents}0*` : '(?:\\.0+)?'}`);
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(v);
  if (day && MONTHS[Number(day[2]) - 1]) {
    const [m, d] = [Number(day[2]), Number(day[3])];
    const name = MONTHS[m - 1]!;
    forms.push(escape(`${day[1]}-${day[2]}-${day[3]}`), `(?:${name}|${name.slice(0, 3)}\\.?)\\s+${d},?\\s+${day[1]}`, `0?${m}/0?${d}/(?:${day[1]}|${day[1]!.slice(2)})`);
  }
  return whole(forms.join('|'));
}

const isName = (heading: string, value: string): boolean =>
  (/\p{L}{2}/u.test(value) && !DATE.test(value) && !/^(?:yes|no|true|false|n\/a|none)$/i.test(value)) || (/^#?\d{3,}$/.test(value) && NUMBERED.test(heading));

/** Columns that can name a row, the first ones first. */
function naming(columns: string[], rows: string[][]): number[] {
  return columns.map((_, c) => c).filter((c) => {
    if (SHARED.test(columns[c]!)) return false;
    const values = rows.map((r) => r[c]!).filter(Boolean);
    return values.length > 0 && values.filter((v) => isName(columns[c]!, v)).length * 2 > values.length;
  });
}

export function matchRows(columns: string[], rows: string[][], passages: Passage[]): Map<number, RowMatch> {
  const out = new Map<number, RowMatch>();
  const cols = naming(columns, rows);
  if (!cols.length || !passages.length) return out;
  rows.forEach((row, i) => {
    for (const c of cols) {
      const name = row[c]!;
      if (!name || !isName(columns[c]!, name)) continue;
      const re = wordsOf(name)!;
      let hits = passages.map((p) => ({ p, m: re.exec(p.text) })).filter((h): h is { p: Passage; m: RegExpExecArray } => !!h.m);
      if (!hits.length) continue;
      const others = row.map((v, n) => ({ n, re: n === c ? null : wordsOf(v) })).filter((o): o is { n: number; re: RegExp } => !!o.re);
      const agree = (p: Passage): number => others.filter((o) => o.re.test(p.text)).length;
      if (hits.length > 1) {
        // The same name on two lines: the line that also says more of the row's other values.
        const scored = hits.map((h) => ({ h, n: agree(h.p) })).sort((a, b) => b.n - a.n);
        if (!scored[0]!.n || scored[0]!.n === scored[1]!.n) return;
        hits = [scored[0]!.h];
      }
      const { p, m } = hits[0]!;
      out.set(i, { passage: p.id, range: { start: m.index, end: m.index + m[0].length }, missing: others.filter((o) => !o.re.test(p.text)).map((o) => o.n) });
      return;
    }
  });
  return out;
}

/** What to look for in a long list to bring this row in. */
matchRows.key = (columns: string[], rows: string[][], i: number): string | null => {
  const c = naming(columns, rows).find((n) => rows[i]![n] && isName(columns[n]!, rows[i]![n]!));
  return c === undefined ? null : rows[i]![c]!;
};

/** A date as a note writes it: Dec 4, 2026. Anything else stays as it is. */
export function shortDate(value: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(value);
  const month = iso ? MONTHS[Number(iso[2]) - 1] : undefined;
  if (iso && month) return `${month.slice(0, 3)} ${Number(iso[3])}, ${iso[1]}`;
  return value.replace(new RegExp(`^(${MONTHS.map((m) => m.slice(0, 3)).join('|')})[a-z]+(?= \\d{1,2}, \\d{4}$)`), '$1');
}
