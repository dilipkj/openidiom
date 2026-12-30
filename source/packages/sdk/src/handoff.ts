/**
 * Rows another tool brought back: the app's own agent, an MCP server, a REST call. This turns what such a
 * tool returns into plain columns and rows, so Open Idiom can show them at once and check every answer
 * against them. Pure: no DOM and no storage. The part that shows them is web/slates.ts.
 */
import { clip } from './text';

/** Most rows kept from one result. Past this, the tool should be asked a narrower question. */
export const DATA_CAPS = { rows: 200, columns: 12, cell: 160, told: 20, sources: 4, ageMs: 10 * 60_000 } as const;

/** Where given rows live among the pages, for the policy: "tool:hubspot-open-deals". Nobody can go there without custom views. */
export const TOOL_PAGE = 'tool:';
export const isToolPage = (page: string): boolean => page.startsWith(TOOL_PAGE);

/** Rows handed over, with where they came from. */
export interface SharedData {
  /** Who gave the rows, as a person knows it: "HubSpot", "Deals sheet". */
  source: string;
  /** What the rows are: "Open deals". Default: the source. */
  title?: string;
  /** What the tool returned, in any shape rowsFrom reads. */
  data: unknown;
  /** How many rows there are in all, when `data` does not say and this is only some of them. */
  total?: number;
  /** Where a person can see the rows at their source. An https address, opened in a new tab. */
  url?: string;
  /**
   * 'page' (the default): the rows are marked where the app already shows them, in its own list, table or cards.
   * 'view': a table of their own, for when the person asked for one. Needs custom views.
   * False: they can be asked about, and nothing is shown yet.
   */
  show?: 'page' | 'view' | false;
  /** The id of the tool call. The same one a second time changes nothing, so this can be called while a chat draws itself. */
  id?: string;
  /** Gets the rows again when the person presses Refresh. Only for a call that changes nothing. */
  again?(): unknown;
}

export interface SharedResult {
  /** At least one row is marked on the page, or the rows are drawn as a view. */
  shown: boolean;
  /** Rows marked in the app's own page. */
  marked: number;
  /** Rows kept. 0 when there were none to read, or the policy keeps them out. */
  rows: number;
  /** For the assistant's model: what the person sees, and enough of the rows to answer from. */
  text: string;
}

export interface DataRows {
  columns: string[];
  rows: string[][];
  /** How many rows there are in all, when the tool said so. */
  total?: number;
}

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const TOTALS = ['total', 'totalCount', 'total_count', 'totalRowCount', 'totalResults', 'total_results'];
/** Names of columns that hold a machine's own ids. */
const ID_NAME = /^(?:_?id|uuid|guid|gid|etag|hash|.*(?:_id|Id|_uuid|Uuid))$/;
/** Long, with no spaces, and with a digit: a code nobody would read out. An order number is short and stays. */
const OPAQUE = /^(?=\S*\d)\S{12,}$/;
/** Where some services put the row inside the row: Airtable, HubSpot, GraphQL. */
const INNER = ['node', 'fields', 'properties'] as const;

/** One value as text, exactly as the tool wrote it. */
function cell(v: unknown): string {
  if (typeof v === 'string') return clip(v, DATA_CAPS.cell);
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return clip(v.map(cell).filter(Boolean).join(', '), DATA_CAPS.cell);
  if (isRecord(v)) for (const key of ['displayValue', 'formattedValue', 'display', 'label', 'name', 'title', 'value']) if (v[key] !== undefined && !isRecord(v[key])) return cell(v[key]);
  return '';
}

/** "closeDate" and "close_date" as a person would write them. A name with a space in it is left alone. */
function heading(key: string): string {
  const s = /\s/.test(key) ? key.trim() : key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return clip(s.charAt(0).toUpperCase() + s.slice(1), 40);
}

function totalOf(from: Raw, have: number): number | undefined {
  for (const at of [from, from.pagination, from.meta, from.page]) {
    if (!isRecord(at)) continue;
    for (const key of TOTALS) {
      const n = at[key];
      if (typeof n === 'number' && Number.isInteger(n) && n >= have) return n;
    }
  }
  return undefined;
}

function table(columns: string[], rows: string[][]): DataRows {
  const names: string[] = [];
  for (const c of columns.slice(0, DATA_CAPS.columns)) {
    const name = c || `Column ${names.length + 1}`;
    names.push(names.some((x) => x.toLowerCase() === name.toLowerCase()) ? `${name} ${names.length + 1}` : name);
  }
  return { columns: names, rows: rows.map((r) => names.map((_, i) => r[i] ?? '')).filter((r) => r.some(Boolean)) };
}

/** The row itself, when each record only wraps one. */
function unwrap(list: Raw[]): Raw[] {
  for (const key of INNER) if (list.every((r) => isRecord(r[key]))) return list.map((r) => r[key] as Raw);
  // JSON:API. Salesforce has "attributes" too, with nothing of the row in it.
  if (list.every((r) => isRecord(r.attributes) && typeof r.type === 'string' && r.id !== undefined)) return list.map((r) => r.attributes as Raw);
  return list;
}

function fromRecords(records: Raw[]): DataRows {
  const list = unwrap(records);
  const keys = [...new Set(list.slice(0, 50).flatMap((r) => Object.keys(r)))].filter((k) => list.some((r) => cell(r[k])));
  const plain = keys.filter((k) => !ID_NAME.test(k) || !(/^_?id$/i.test(k) || list.every((r) => !cell(r[k]) || OPAQUE.test(cell(r[k])))));
  const use = plain.length ? plain : keys;
  return table(use.map(heading), list.map((r) => use.map((k) => cell(r[k]))));
}

/** Columns the tool named, with rows as lists, as objects, or as Smartsheet's cells. */
function fromColumns(columns: unknown[], rows: unknown[]): DataRows {
  const cols = columns.map((c, i) => {
    const r = isRecord(c) ? c : {};
    const key = typeof c === 'string' ? c : String(r.key ?? r.id ?? r.field ?? r.name ?? i);
    return { key, name: typeof c === 'string' ? heading(c) : heading(String(r.label ?? r.title ?? r.headerName ?? r.name ?? key)) };
  });
  return table(cols.map((c) => c.name), rows.map((row) => {
    if (Array.isArray(row)) return row.map(cell);
    if (!isRecord(row)) return [];
    if (Array.isArray(row.cells)) {
      const cells = row.cells;
      const tied = cells.some((c) => isRecord(c) && c.columnId !== undefined);
      return cols.map((c, i) => cell(tied ? cells.find((x) => isRecord(x) && String(x.columnId) === c.key) : cells[i]));
    }
    return cols.map((c) => cell(row[c.key]));
  }));
}

/** Everything a part of a message can carry. A row of an app that happens to have a `type` has other keys too. */
const PART = new Set(['type', 'text', 'annotations', '_meta', 'source', 'metadata', 'data', 'mimeType', 'uri', 'name', 'description', 'title', 'size', 'resource', 'icons', 'image_url', 'cache_control', 'providerOptions']);
const isTextPart = (v: Raw): boolean => (v.type === 'text' || v.type === 'input_text' || v.type === 'output_text') && typeof v.text === 'string';
/** A message in parts: { type: 'text', text }, with pictures or links beside it. */
const inParts = (list: unknown[]): list is Raw[] => list.every((v) => isRecord(v) && typeof v.type === 'string' && Object.keys(v).every((k) => PART.has(k))) && list.some((v) => isTextPart(v as Raw));

function fromParts(parts: Raw[], depth: number): DataRows | null {
  for (const p of parts) {
    const found = isTextPart(p) ? rowsFrom(p.text, depth + 1) : null;
    if (found) return found;
  }
  return null;
}

/**
 * The rows in what a tool returned, or null when it holds none. Takes a list of objects, a list of lists
 * with the headings first, `{ columns, rows }`, a wrapper such as `{ items: [...] }`, and the JSON text of any of
 * these. Assistants put that in an envelope, and each of these is opened: an MCP tool result, an AG-UI or
 * CopilotKit result (text, or a list of text parts), an AI SDK output, a LangChain tool message with its artifact.
 */
export function rowsFrom(value: unknown, depth = 0): DataRows | null {
  if (depth > 6) return null;
  if (typeof value === 'string') {
    if (!/^\s*[[{]/.test(value)) return null;
    try {
      return rowsFrom(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    if (!value.length) return { columns: [], rows: [] };
    if (inParts(value)) return fromParts(value, depth);
    if (value.every(isRecord)) return fromRecords(value);
    if (value.length > 1 && value.every(Array.isArray)) return table((value[0] as unknown[]).map(cell), value.slice(1).map((r) => (r as unknown[]).map(cell)));
    return null;
  }
  // A failed call, and an MCP server that wants to know more first, bring no rows.
  if (!isRecord(value) || value.isError === true || value.resultType === 'input_required') return null;
  // What a tool keeps for the screen comes before what it wrote for the model: MCP, then LangChain.
  for (const key of ['structuredContent', 'artifact']) {
    const found = value[key] === undefined || value[key] === null ? null : rowsFrom(value[key], depth + 1);
    if (found) return found;
  }
  if (typeof value.content === 'string') return rowsFrom(value.content, depth + 1);
  if (Array.isArray(value.content) && inParts(value.content)) return fromParts(value.content, depth);
  const withTotal = (d: DataRows): DataRows => {
    const total = d.total ?? totalOf(value, d.rows.length);
    return total === undefined ? d : { ...d, total };
  };
  if (Array.isArray(value.columns) && Array.isArray(value.rows)) return withTotal(fromColumns(value.columns, value.rows));
  let empty: DataRows | null = null;
  for (const key of ['rows', 'items', 'results', 'records', 'values', 'edges', 'data', 'output', 'result', ...Object.keys(value)]) {
    const at = value[key];
    if (!Array.isArray(at) && !isRecord(at)) continue;
    const found = rowsFrom(at, depth + 1);
    if (found?.rows.length) return withTotal(found);
    if (Array.isArray(at)) empty ??= found;
  }
  return empty;
}

/** A row as one passage, each value beside the name of its column, so a value can be found and checked. */
export const rowText = (columns: string[], row: string[]): string => columns.map((c, i) => (row[i] ? `${c}: ${row[i]}` : '')).filter(Boolean).join(' | ');
