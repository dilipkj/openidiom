import type { SavedView, Snapshot, ViewKind } from './types';
import { VIEW_KINDS } from './types';
import { clip, passageKey } from './text';

const MAX_ROWS = 40;
const MAX_COLUMNS = 8;
const MAX_CELL = 200;
const MAX_TITLE = 120;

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

/**
 * Turns a view line into a view the app can keep: seven kinds, text only. A row or item that cites a
 * passage the snapshot does not hold keeps its text and loses the citation, and `dropped` counts it.
 * Caps: 40 rows or items, 8 columns, 200 characters a cell. Null when nothing is left to show.
 */
export function normalizeView(action: unknown, snapshot: Snapshot): { view: Omit<SavedView, 'id' | 'ask' | 'at'>; dropped: number } | null {
  if (typeof action !== 'object' || action === null || Array.isArray(action)) return null;
  const ids = new Map<string, string>();
  const passages = typeof snapshot === 'object' && snapshot !== null && Array.isArray(snapshot.passages) ? snapshot.passages : [];
  for (const p of passages) {
    if (typeof p === 'object' && p !== null && typeof p.id === 'string') {
      const key = passageKey(p.id);
      if (key && !ids.has(key)) ids.set(key, p.id);
    }
  }
  let dropped = 0;
  const cite = (value: unknown): string | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const id = ids.get(passageKey(value));
    if (!id) dropped++;
    return id;
  };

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
      const chunk = Array.isArray(row) ? undefined : cite(own(row, 'chunk'));
      rows.push(chunk ? { cells, chunk } : { cells });
    }
    if (!rows.length) return null;
    const view: Omit<SavedView, 'id' | 'ask' | 'at'> = { kind, title };
    if (columns.some(Boolean)) view.columns = columns;
    view.rows = rows;
    return { view, dropped };
  }

  const itemsIn = own(action, 'items');
  const items: Item[] = [];
  for (const raw of (Array.isArray(itemsIn) ? itemsIn : []).slice(0, MAX_ROWS)) {
    const it: unknown = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : { text: raw };
    const item: Item = {};
    const put = (key: string, value: string | number) => {
      if (value !== '') item[key] = value;
    };
    if (kind === 'timeline') {
      const what = text(it, 'what', 'text', 'title', 'detail');
      if (!what) continue;
      put('when', text(it, 'when', 'date'));
      put('what', what);
    } else if (kind === 'steps' || kind === 'cards') {
      const head = text(it, 'title', 'label', 'text');
      const detail = text(it, 'detail', 'note', 'what', 'description');
      if (!head && !detail) continue;
      put('title', head);
      put('detail', detail);
    } else if (kind === 'checklist') {
      const line = text(it, 'text', 'title', 'what', 'label');
      if (!line) continue;
      put('text', line);
    } else if (kind === 'numbers') {
      const value = text(it, 'value');
      if (!value) continue;
      put('label', text(it, 'label', 'title'));
      put('value', value);
      put('note', text(it, 'note', 'detail'));
    } else {
      const value = barValue(own(it, 'value'));
      if (value === null) continue;
      put('label', text(it, 'label', 'title'));
      item.value = value;
      put('display', text(it, 'display') || clip(own(it, 'value'), MAX_CELL) || String(value));
    }
    const chunk = cite(own(it, 'chunk'));
    if (chunk) item.chunk = chunk;
    items.push(item);
  }
  if (!items.length) return null;
  return { view: { kind, title, items }, dropped };
}
