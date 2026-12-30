import type { Passage, SavedView, Snapshot, ViewKind } from './types';
import { VIEW_KINDS } from './types';
import { asWritten, figuresHold, heldClauses, parseAmount } from './slates';
import { clip, passageKey } from './text';

const MAX_ROWS = 40;
const MAX_COLUMNS = 8;
const MAX_CELL = 200;
const MAX_TITLE = 120;
/** The number a list gives its own steps: "Step 2:", "3." */
const ORDINAL = /^(?:step \d{1,2}\b[.:)]?|\d{1,2}[.)](?!\d))\s*/i;

/** What each kind is called when the model gives no title. */
export const VIEW_NAMES: Record<ViewKind, string> = {
  table: 'Table',
  timeline: 'Timeline',
  steps: 'Steps',
  checklist: 'Checklist',
  numbers: 'Key numbers',
  bars: 'Comparison',
  cards: 'Cards',
};

type Item = Record<string, string | number | undefined>;

function own(obj: unknown, key: string): unknown {
  return typeof obj === 'object' && obj !== null && Object.prototype.hasOwnProperty.call(obj, key)
    ? (obj as Record<string, unknown>)[key]
    : undefined;
}

/** The first of these fields that holds text, as one clipped line. */
function text(obj: unknown, ...keys: string[]): string {
  for (const key of keys) {
    const value = clip(own(obj, key), MAX_CELL);
    if (value) return value;
  }
  return '';
}

function barValue(value: unknown): number | null {
  // "+ 0" turns -0 into 0, so a saved view reads back the same after JSON.
  if (typeof value === 'number') return Number.isFinite(value) ? value + 0 : null;
  const s = clip(value, 60).replace(/[^0-9.-]/g, '');
  if (!/\d/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n + 0 : null;
}

/** The figures in the value are in the passage, as written or as the same amount: 48000 for $48,000. */
function holds(passage: string, value: string): boolean {
  if (figuresHold(passage, value)) return true;
  const amount = parseAmount(value)?.value;
  return amount !== undefined && (passage.match(/[$\u20ac\u00a3\u00a5\u20b9]? ?\d[\d,]*(?:\.\d+)?(?: ?[KMB](?![A-Za-z]))?/g) ?? []).some((m) => parseAmount(m.trim())?.value === amount);
}

/**
 * Turns a view line into a view the app can keep: seven kinds, text only. It keeps to the rule of custom views:
 * a row or item that names no passage the snapshot holds is left out, and so is a figure that is not in its passage,
 * with the clause it stands in. A year that was only filled in goes, and the day stays.
 * `dropped` counts both, and `leftOut` on the view counts the rows and items.
 * Caps: 40 rows or items, 8 columns, 200 characters a cell. Null when nothing is left to show.
 */
export function normalizeView(action: unknown, snapshot: Snapshot): { view: Omit<SavedView, 'id' | 'ask' | 'at'>; dropped: number } | null {
  if (typeof action !== 'object' || action === null || Array.isArray(action)) return null;
  const known = new Map<string, Passage>();
  const passages = typeof snapshot === 'object' && snapshot !== null && Array.isArray(snapshot.passages) ? snapshot.passages : [];
  for (const p of passages) {
    if (typeof p === 'object' && p !== null && typeof p.id === 'string') {
      const key = passageKey(p.id);
      if (key && !known.has(key)) known.set(key, p);
    }
  }
  let dropped = 0;
  let leftOut = 0;
  /** What the passage lets a value say, and whether part of it had to go. */
  const keep = (source: Passage, value: string): [string, boolean] => {
    const passage = String(source.text ?? '');
    const kept = asWritten(value, [passage], holds);
    return kept !== null ? [kept, false] : [heldClauses(value, [passage], holds) ?? '', true];
  };
  const lose = (): void => {
    dropped++;
    leftOut++;
  };
  const out = (view: Omit<SavedView, 'id' | 'ask' | 'at'>) => ({ view: leftOut ? { ...view, leftOut } : view, dropped });

  const rawKind = own(action, 'kind');
  let kind = (typeof rawKind === 'string' ? rawKind.trim().toLowerCase() : '') as ViewKind;
  if (!VIEW_KINDS.includes(kind)) kind = Array.isArray(own(action, 'rows')) ? 'table' : 'cards';
  const title = clip(own(action, 'title'), MAX_TITLE) || VIEW_NAMES[kind];

  if (kind === 'table') {
    const columnsIn = own(action, 'columns');
    const columns = (Array.isArray(columnsIn) ? columnsIn : []).slice(0, MAX_COLUMNS).map((c) => clip(c, MAX_CELL));
    const rowsIn = own(action, 'rows');
    const rows: { cells: string[]; chunk?: string }[] = [];
    for (const row of (Array.isArray(rowsIn) ? rowsIn : []).slice(0, MAX_ROWS)) {
      let cellsIn: unknown[] = [];
      if (Array.isArray(row)) cellsIn = row;
      else if (Array.isArray(own(row, 'cells'))) cellsIn = own(row, 'cells') as unknown[];
      // Rows written as { "Deal": "Acme", "Amount": "$48,000" } are read by column name.
      else if (columns.length && typeof row === 'object' && row !== null) cellsIn = columns.map((c) => own(row, c));
      const cells = cellsIn.slice(0, MAX_COLUMNS).map((c) => clip(c, MAX_CELL));
      if (!cells.some(Boolean)) continue;
      const source = Array.isArray(row) ? undefined : known.get(passageKey(own(row, 'chunk')));
      if (!source) {
        lose();
        continue;
      }
      const checked = cells.map((c) => keep(source, c));
      const held = checked.map(([c]) => c);
      dropped += checked.filter(([, cut]) => cut).length;
      if (held.some(Boolean)) rows.push({ cells: held, chunk: source.id });
      else leftOut++;
    }
    if (!rows.length) return null;
    const view: Omit<SavedView, 'id' | 'ask' | 'at'> = { kind, title };
    if (columns.some(Boolean)) view.columns = columns;
    view.rows = rows;
    return out(view);
  }

  const itemsIn = own(action, 'items');
  const items: Item[] = [];
  for (const raw of (Array.isArray(itemsIn) ? itemsIn : []).slice(0, MAX_ROWS)) {
    const it: unknown = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : { text: raw };
    const source = known.get(passageKey(own(it, 'chunk')));
    const item: Item = {};
    let lost = 0;
    /** The text of a field, less what has a figure that the passage does not. */
    const fit = (...keys: string[]): string => {
      const value = text(it, ...keys);
      if (!source) return value;
      const step = ORDINAL.exec(value)?.[0] ?? '';
      const [kept, cut] = keep(source, value.slice(step.length));
      if (cut) lost++;
      return kept && step + kept;
    };
    const put = (key: string, value: string) => {
      if (value !== '') item[key] = value;
    };
    let empty: boolean;
    if (kind === 'timeline') {
      put('when', fit('when', 'date'));
      put('what', fit('what', 'text', 'title', 'detail'));
      empty = !item.what;
    } else if (kind === 'steps' || kind === 'cards') {
      put('title', fit('title', 'label', 'text'));
      put('detail', fit('detail', 'note', 'what', 'description'));
      empty = !item.title && !item.detail;
    } else if (kind === 'checklist') {
      put('text', fit('text', 'title', 'what', 'label'));
      empty = !item.text;
    } else if (kind === 'numbers') {
      put('label', fit('label', 'title'));
      put('value', fit('value'));
      put('note', fit('note', 'detail'));
      empty = !item.value;
    } else {
      let value = barValue(own(it, 'value'));
      const display = fit('display') || (value === null ? '' : fit('value') || clip(own(it, 'value'), MAX_CELL) || String(value));
      put('label', fit('label', 'title'));
      // A length the passage does not give comes from the figure beside it, which it does.
      const passage = String(source?.text ?? '');
      if (value !== null && source && !holds(passage, String(value))) value = holds(passage, display) ? parseAmount(display)?.value ?? null : null;
      if (value === null && barValue(own(it, 'value')) !== null) lost++;
      if (value !== null) {
        item.value = value;
        put('display', display);
      }
      empty = value === null;
    }
    // Nothing in it to begin with is not a loss.
    if (empty && !lost) continue;
    if (!source || empty) {
      lose();
      continue;
    }
    dropped += lost;
    item.chunk = source.id;
    items.push(item);
  }
  if (!items.length) return null;
  return out({ kind, title, items });
}
