/**
 * The numbers in a spoken line. A highlight has to quote the page and a custom view has to name its
 * passage, but a spoken line is the model's own words, so each number in it is looked up in what the
 * model was given. Rounding is fine ("about 1.2 million"), and so are small counts, dates and years near
 * today. A number written as a word is not looked up.
 */
import type { Snapshot } from './types';

const SCALES: Record<string, number> = {
  k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, m: 1e6, mn: 1e6, million: 1e6, crore: 1e7, crores: 1e7, b: 1e9, bn: 1e9, billion: 1e9,
};
const FIGURE = /(\d+(?:[.,'\u2019\u00a0\u202f]\d+)*)(?:[ \u00a0]?(thousand|lakhs?|million|crores?|billion|mn|bn|[kmb])(?![\p{L}\p{N}]))?(\s?%)?/giu;
/** A few of something can be counted on the page without the page giving the number. */
const COUNTED = 12;
/** How far a rounded number may be from the real one. */
const ROUNDED = 0.05;

interface Figure {
  words: string;
  /** What it can mean: "1.234" is a thousand and some in one country and a bit over one in another. */
  values: { value: number; step: number }[];
  scaled: boolean;
  percent: boolean;
  plain: boolean;
}

function readings(digits: string): { value: number; step: number }[] {
  const out: { value: number; step: number }[] = [];
  const add = (text: string): void => {
    const value = Number(text);
    if (!Number.isFinite(value)) return;
    const [whole = '', part] = text.split('.');
    const step = part !== undefined ? 10 ** -part.length : 10 ** (/^\d*?(0*)$/.exec(whole)?.[1]!.length ?? 0);
    if (!out.some((r) => r.value === value)) out.push({ value, step });
  };
  if (!/[^\d]/.test(digits)) add(digits);
  else {
    const last = digits.replace(/\d/g, '').slice(-1);
    const cut = digits.lastIndexOf(last);
    const tail = digits.slice(cut + 1);
    const groups = digits.split(/[^\d]/);
    if (groups.slice(1).every((g) => g.length === 3 || g.length === 2) && tail.length === 3) add(groups.join(''));
    if (last === '.' || last === ',') add(`${digits.slice(0, cut).replace(/[^\d]/g, '')}.${tail}`);
    if (!out.length) add(groups.join(''));
  }
  return out;
}

function figures(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(FIGURE)) {
    const scale = m[2] ? SCALES[m[2].toLowerCase()] ?? 1 : 1;
    out.push({
      words: m[0].trim(),
      values: readings(m[1]!).map((r) => ({ value: r.value * scale, step: r.step * scale })),
      scaled: scale > 1,
      percent: !!m[3],
      plain: !m[2] && !m[3] && /^\d+$/.test(m[1]!),
    });
  }
  return out;
}

/** Every text the model could have taken a number from. */
function given(snap: Snapshot, ask: string): string[] {
  const out: unknown[] = [ask, snap.app, snap.title, snap.selection?.text, snap.point?.text];
  for (const p of snap.pages ?? []) out.push(p.id, p.name, p.about);
  for (const p of snap.passages ?? []) out.push(p.heading, p.text);
  for (const c of snap.controls ?? []) out.push(c.label, c.about, c.value, c.notReady, ...(c.options ?? []));
  if (snap.slates) out.push(JSON.stringify(snap.slates));
  return out.filter((t): t is string => typeof t === 'string' && t !== '');
}

const isYear = (f: Figure, value: number): boolean => f.plain && f.words.length === 4 && value >= 1900 && value <= 2100;

/** Today, and a day either side, because the server may be in another time zone than the person. */
function daysNearNow(): number[] {
  return [-1, 0, 1].map((n) => new Date(Date.now() + n * 86_400_000).getDate());
}

/**
 * The numbers in a line that nothing given to the model has, as they were written. `wrote` holds the values
 * it has filled in for this ask: "next Friday" becomes a date there first, and the line may then say it.
 */
export function unbackedNumbers(line: string, snap: Snapshot, ask = '', wrote: string[] = []): string[] {
  const said = figures(line);
  if (!said.length) return [];
  // The model is told today's date.
  const known = new Set<number>(daysNearNow());
  const shortYears = new Set<number>();
  for (const text of [...given(snap, ask), ...wrote]) {
    for (const f of figures(text)) {
      for (const { value } of f.values) {
        known.add(value);
        // 0.25 on the page is 25% out loud.
        if (value > 0 && value < 1) known.add(Number((value * 100).toFixed(6)));
      }
      // "5 m" can be five metres, so the bare number counts as well.
      if (f.scaled) for (const { value } of readings(/^[\d.,'\u2019\u00a0\u202f]*\d/.exec(f.words)?.[0] ?? '')) known.add(value);
    }
    // "1 234 567" is one number, and its parts are read above.
    for (const m of text.matchAll(/(?<![\d.,])\d{1,3}(?: \d{3})+(?![\d.,]?\d)/g)) known.add(Number(m[0].replace(/ /g, '')));
    for (const m of text.matchAll(/\b\d{1,2}([/.-])\d{1,2}\1(\d{2})\b/g)) shortYears.add(2000 + Number(m[2]));
  }
  const thisYear = new Date().getFullYear();
  const all = [...known];
  const backed = (f: Figure): boolean =>
    f.values.some(({ value, step }) => {
      if (known.has(value)) return true;
      if (isYear(f, value)) return Math.abs(value - thisYear) <= 1 || shortYears.has(value);
      if (f.plain && value <= COUNTED) return true;
      return all.some((v) => Math.abs(v - value) <= step / 2 && Math.abs(v - value) <= value * ROUNDED);
    });
  const spaced = new Set([...line.matchAll(/(?<![\d.,])\d{1,3}(?: \d{3})+(?![\d.,]?\d)/g)].filter((m) => known.has(Number(m[0].replace(/ /g, '')))).flatMap((m) => m[0].split(' ')));
  return said.filter((f) => !spaced.has(f.words) && !backed(f)).map((f) => f.words);
}
