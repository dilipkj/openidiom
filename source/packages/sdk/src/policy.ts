import { plainPath, readAddress } from './host';
import type { Address } from './host';
import type { ControlInfo, PageInfo, Passage, PointedAt, Policy, PolicyInput, Snapshot, Verdict } from './types';
import { MAX_POINTS, VERBS } from './types';
import { matchInstant } from './instant';
import { globMatch, idKey } from './text';

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** Frozen, so one caller cannot change the defaults for everyone else in the process. Spread or clone it to change it. */
export const DEFAULT_POLICY: Policy = deepFreeze<Policy>({
  version: 1,
  enabled: true,
  mode: 'act',
  verbs: [...VERBS],
  may_read: ['*'],
  never_read: [],
  off_limits: ['input[type=password]', '[autocomplete^="cc-"]', '[data-openidiom="off"]', '[data-private]'],
  redact: ['card', 'ssn', 'secret'],
  needs_say_so: ['send', 'delete', 'pay', 'submit', 'share', 'change', 'export'],
  click_only: ['pay', 'delete', 'send', 'share'],
  spoken_approval: 'push_to_talk',
  never: [],
  navigation: {
    same_origin: true,
    needs_say_so: ['log out', 'logout', 'sign out', 'delete', 'remove', 'unsubscribe', 'checkout', 'buy', 'pay', 'cancel'],
    never: ['javascript:*', 'data:*', 'blob:*', 'file:*'],
  },
  model_hosts: ['*'],
  sites: { allow: [], block: [] },
  say_max_words: 24,
  limits: { highlights: 3, findings: 3, inks: 2, hops: 2, prompt_chars: 24000 },
  trail: { keep_days: 30, ask_text: true, quote_text: false },
  roles: {},
});

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A plain object from any realm, or one made with Object.create(null). Class instances, arrays and YAML scalars are not maps. */
function isMap(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || value instanceof Scalar) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** A list setting of a policy that may have been built by hand: only the strings in it, never undefined. */
function strings(policy: unknown, key: string, sub?: string): string[] {
  if (!isRecord(policy)) return [];
  let value: unknown = policy[key];
  if (sub !== undefined) value = isRecord(value) ? value[sub] : undefined;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function anyGlob(patterns: string[], candidates: string[]): string | null {
  for (const pattern of patterns) {
    for (const candidate of candidates) if (candidate && globMatch(pattern, candidate)) return pattern;
  }
  return null;
}

/** Ids, quotes and other model or page text put into a reason: one short line with no quote marks. */
function short(value: unknown, max = 40): string {
  const s = String(value ?? '').replace(/\s+/g, ' ').replace(/["\u201c\u201d]/g, "'").trim();
  return s.length > max ? s.slice(0, max - 1) + '\u2026' : s;
}

/* ------------------------------------------------------------------ */
/* The YAML subset                                                     */
/* ------------------------------------------------------------------ */

/** A YAML scalar before it meets the schema: `14` is a number for say_max_words and text in a list of page ids. */
class Scalar {
  constructor(readonly text: string, readonly quoted: boolean) {}
}

type YNode = Scalar | YNode[] | { [key: string]: YNode | null };

class YamlError extends Error {}

const EMPTY = Symbol('empty');
const fail = (n: number, message: string): never => {
  throw new YamlError(`line ${n}: ${message}`);
};

interface YLine {
  n: number;
  indent: number;
  dash: boolean;
  key: string;
  value: YNode | typeof EMPTY;
}

const DOUBLE_ESCAPES: Record<string, string> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b',
  ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029',
};

/** Reads a quoted scalar that starts at s[at]. Returns its text and the index just past the closing quote. */
function readQuoted(s: string, at: number, n: number): { text: string; end: number } {
  const q = s[at];
  let out = '';
  for (let i = at + 1; i < s.length; i++) {
    const ch = s[i];
    if (q === "'") {
      if (ch !== "'") { out += ch; continue; }
      if (s[i + 1] === "'") { out += "'"; i++; continue; }
      return { text: out, end: i + 1 };
    }
    if (ch === '"') return { text: out, end: i + 1 };
    if (ch !== '\\') { out += ch; continue; }
    const e = s[++i];
    if (e === undefined) break;
    const width = e === 'x' ? 2 : e === 'u' ? 4 : e === 'U' ? 8 : 0;
    if (width) {
      const hex = s.slice(i + 1, i + 1 + width);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== width) fail(n, `"\\${e}" needs ${width} hex digits`);
      const code = parseInt(hex, 16);
      if (code > 0x10ffff) fail(n, `"\\${e}${hex}" is not a character`);
      out += String.fromCodePoint(code);
      i += width;
      continue;
    }
    if (!hasOwn(DOUBLE_ESCAPES, e)) fail(n, `"\\${e}" is not an escape this file format knows`);
    out += DOUBLE_ESCAPES[e];
  }
  return fail(n, `the ${q === '"' ? 'double' : 'single'} quote is never closed`);
}

/** After a closing quote or bracket only a comment may follow. */
function onlyComment(rest: string, n: number): void {
  const t = rest.trim();
  if (t && !t.startsWith('#')) fail(n, `unexpected text "${short(t, 20)}" after the value`);
  if (t && !/^\s/.test(rest)) fail(n, 'put a space before the # of a comment');
}

const PLAIN_START_ERRORS: Record<string, string> = {
  '*': "quote values that start with *, for example '*' or '*.example.com'",
  '&': 'quote values that start with &',
  '!': 'quote values that start with !',
  '%': 'quote values that start with %',
  '@': 'quote values that start with @',
  '`': 'quote values that start with a backtick',
  '|': 'multi-line text (| and >) is not supported',
  '>': 'multi-line text (| and >) is not supported',
  ']': 'there is a ] with no [ before it',
  '}': 'there is a } with no { before it',
  ',': 'a value cannot start with a comma',
};

function plainScalar(text: string, n: number, inList: boolean): Scalar {
  const first = text[0];
  if (hasOwn(PLAIN_START_ERRORS, first)) fail(n, PLAIN_START_ERRORS[first]);
  if (/^-(\s|$)/.test(text)) fail(n, 'a list needs one - item per line, under its key');
  if (/:(\s|$)/.test(text)) {
    fail(n, inList ? 'a list item cannot be a key: value pair (quote it if it is text)' : 'quote values that hold ": "');
  }
  if (inList && /[[\]{}]/.test(text)) fail(n, 'quote list items that hold [ ] { or }');
  return new Scalar(text, false);
}

function flowList(s: string, n: number): { items: Scalar[]; end: number } {
  const items: Scalar[] = [];
  let i = 1;
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) fail(n, 'the [ list must close with ] on the same line');
    // Only "[]" reaches this: after an item the ] is read below.
    if (s[i] === ']') return { items, end: i + 1 };
    if (s[i] === ',') fail(n, 'the list has an empty item');
    if (s[i] === '[') fail(n, 'lists inside lists are not supported');
    if (s[i] === '{') fail(n, 'maps inside lists are not supported');
    let item: Scalar;
    if (s[i] === '"' || s[i] === "'") {
      const q = readQuoted(s, i, n);
      item = new Scalar(q.text, true);
      i = q.end;
    } else {
      let j = i;
      while (j < s.length && s[j] !== ',' && s[j] !== ']') {
        if (s[j] === '[' || s[j] === '{' || s[j] === '}') fail(n, 'quote list items that hold [ ] { or }');
        if (s[j] === '#' && /\s/.test(s[j - 1])) fail(n, 'comments inside [ ] are not supported');
        j++;
      }
      item = plainScalar(s.slice(i, j).trim(), n, true);
      i = j;
    }
    items.push(item);
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === ',') {
      i++;
      while (i < s.length && /\s/.test(s[i])) i++;
      if (s[i] === ']') return { items, end: i + 1 };
      continue;
    }
    if (s[i] === ']') return { items, end: i + 1 };
    if (i >= s.length) fail(n, 'the [ list must close with ] on the same line');
    fail(n, `expected , or ] in the list, found "${s[i]}"`);
  }
}

/** The value after "key:" or "- ". */
function scanValue(rest: string, n: number, inList: boolean): YNode | typeof EMPTY {
  const s = rest.replace(/^\s+/, '');
  if (!s || s.startsWith('#')) {
    if (s && rest === s) fail(n, 'put a space before the # of a comment');
    return EMPTY;
  }
  const c = s[0];
  if (c === '"' || c === "'") {
    const q = readQuoted(s, 0, n);
    onlyComment(s.slice(q.end), n);
    return new Scalar(q.text, true);
  }
  if (c === '[') {
    const list = flowList(s, n);
    onlyComment(s.slice(list.end), n);
    return list.items;
  }
  if (c === '{') {
    const m = /^\{\s*\}/.exec(s);
    if (!m) fail(n, 'maps written inside { } are not supported; put one key: value per line');
    onlyComment(s.slice(m![0].length), n);
    return Object.create(null) as { [key: string]: YNode | null };
  }
  const hash = s.search(/\s#/);
  return plainScalar((hash >= 0 ? s.slice(0, hash) : s).trimEnd(), n, inList);
}

function tokenize(text: string): YLine[] {
  const out: YLine[] = [];
  const rows = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < rows.length; i++) {
    const n = i + 1;
    const row = rows[i];
    let indent = 0;
    while (indent < row.length && row[indent] === ' ') indent++;
    const body = row.slice(indent);
    if (!body.trim() || body.startsWith('#')) continue;
    if (body[0] === '\t') fail(n, 'indent with spaces, not tabs');
    const bare = body.trimEnd();
    if (bare === '---' && indent === 0 && out.length === 0) continue;
    if (bare === '---' || bare === '...') fail(n, 'a policy file holds one document only');
    if (body[0] === '-' && (body.length === 1 || /\s/.test(body[1]))) {
      if (body[1] === '\t') fail(n, 'use a space, not a tab, after -');
      out.push({ n, indent, dash: true, key: '', value: scanValue(body.slice(1), n, true) });
      continue;
    }
    let key: string;
    let after: string;
    if (body[0] === '"' || body[0] === "'") {
      const q = readQuoted(body, 0, n);
      const m = /^\s*:(?=\s|$)/.exec(body.slice(q.end));
      if (!m) fail(n, 'expected a colon after the quoted key');
      key = q.text;
      after = body.slice(q.end + m![0].length);
    } else {
      const m = /:(?=\s|$)/.exec(body);
      const hash = body.search(/\s#/);
      if (!m || (hash >= 0 && hash < m.index)) {
        fail(n, /:\S/.test(body) ? 'put a space after the colon, as in mode: act' : 'expected key: value or - item');
      }
      key = body.slice(0, m!.index).trimEnd();
      after = body.slice(m!.index + 1);
      if (!key) fail(n, 'the key before the colon is missing');
      if (/^[[{"'&*!|>%@`,-]/.test(key)) fail(n, `"${short(key, 20)}" is not a key this file format reads`);
    }
    out.push({ n, indent, dash: false, key, value: scanValue(after, n, false) });
  }
  return out;
}

function buildTree(lines: YLine[]): YNode {
  let pos = 0;

  const list = (indent: number): YNode[] => {
    const out: YNode[] = [];
    while (pos < lines.length && lines[pos].indent === indent && lines[pos].dash) {
      const line = lines[pos++];
      if (line.value === EMPTY) fail(line.n, 'a list item needs a value on the same line');
      out.push(line.value as YNode);
      if (pos < lines.length && lines[pos].indent > indent) fail(lines[pos].n, 'this line is indented more than the list item above it');
    }
    return out;
  };

  const map = (indent: number): { [key: string]: YNode | null } => {
    const out = Object.create(null) as { [key: string]: YNode | null };
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].dash) {
      const line = lines[pos++];
      if (hasOwn(out, line.key)) fail(line.n, `"${short(line.key, 30)}" appears twice`);
      let value: YNode | null;
      if (line.value === EMPTY) {
        const next = lines[pos];
        if (next && next.indent > indent) value = block(next.indent);
        else if (next && next.indent === indent && next.dash) value = list(indent);
        else value = null;
      } else {
        value = line.value;
        if (pos < lines.length && lines[pos].indent > indent) fail(lines[pos].n, 'this line is indented, but the key above it already has a value');
      }
      out[line.key] = value;
      if (pos < lines.length && lines[pos].indent > indent) fail(lines[pos].n, 'the indentation does not line up with the lines above');
    }
    if (pos < lines.length && lines[pos].indent === indent && lines[pos].dash) fail(lines[pos].n, 'a - item here needs a key above it, such as verbs:');
    return out;
  };

  const block = (indent: number): YNode => {
    const value = lines[pos].dash ? list(indent) : map(indent);
    if (pos < lines.length && lines[pos].indent === indent && !lines[pos].dash && Array.isArray(value)) {
      fail(lines[pos].n, 'a key: value line cannot follow - items at the same indentation');
    }
    return value;
  };

  const root = block(lines[0].indent);
  if (pos < lines.length) fail(lines[pos].n, 'the indentation does not line up with the lines above');
  return root;
}

function parseYaml(text: string): { ok: true; value: YNode } | { ok: false; errors: string[] } {
  try {
    const lines = tokenize(text);
    if (!lines.length) return { ok: false, errors: ['The policy is empty.'] };
    return { ok: true, value: buildTree(lines) };
  } catch (err) {
    if (err instanceof YamlError) return { ok: false, errors: [err.message] };
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

type Patch = Partial<Record<keyof Policy, unknown>>;

const BUILT_IN_REDACTIONS = ['email', 'phone', 'card', 'ssn', 'secret'];
const TOP_KEYS = [
  'version', 'enabled', 'mode', 'verbs', 'may_read', 'never_read', 'off_limits', 'redact', 'needs_say_so', 'click_only',
  'spoken_approval', 'never', 'navigation', 'model_hosts', 'sites', 'say_max_words', 'limits', 'trail', 'roles',
] as const;
const SUB_KEYS: Record<string, readonly string[]> = {
  navigation: ['same_origin', 'needs_say_so', 'never'],
  sites: ['allow', 'block'],
  limits: ['highlights', 'findings', 'inks', 'hops', 'prompt_chars'],
  trail: ['keep_days', 'ask_text', 'quote_text'],
};

function describe(value: unknown): string {
  if (value === null || value === undefined) return 'nothing';
  if (value instanceof Scalar) return value.quoted ? `"${short(value.text, 30)}"` : short(value.text, 30) || 'nothing';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object') return 'a map';
  if (typeof value === 'string') return `"${short(value, 30)}"`;
  return short(value, 30);
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length];
}

function unknownKey(path: string, key: string, known: readonly string[]): string {
  const k = key.toLowerCase().slice(0, 40);
  let best = '';
  let bestScore = 3;
  for (const option of known) {
    const d = distance(k, option);
    if (d < bestScore) { best = option; bestScore = d; }
  }
  return `${path}: unknown key${best ? ` (did you mean ${best}?)` : ''}`;
}

function readBool(value: unknown, path: string, errors: string[]): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value instanceof Scalar && !value.quoted && /^(true|false)$/i.test(value.text)) return value.text.toLowerCase() === 'true';
  errors.push(`${path}: expected true or false, found ${describe(value)}`);
  return undefined;
}

function readInt(value: unknown, path: string, errors: string[], min: number): number | undefined {
  let n: number | undefined;
  if (typeof value === 'number') n = value;
  else if (value instanceof Scalar && !value.quoted && /^\+?\d{1,15}$/.test(value.text)) n = Number(value.text);
  if (n !== undefined && Number.isSafeInteger(n) && n >= min) return n;
  errors.push(`${path}: expected a whole number of ${min} or more, found ${describe(value)}`);
  return undefined;
}

function readText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value instanceof Scalar) return value.text;
  return undefined;
}

function checkRegex(entry: string): string | null {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(entry);
  if (!m) return null;
  try {
    new RegExp(m[1], m[2].replace('g', ''));
    return '';
  } catch (err) {
    return err instanceof Error ? err.message : 'not a valid regular expression';
  }
}

function readList(value: unknown, path: string, errors: string[], key: string): string[] | undefined {
  if (!Array.isArray(value)) {
    errors.push(`${path}: expected a list, found ${describe(value)}`);
    return undefined;
  }
  const out: string[] = [];
  let bad = false;
  for (const item of value) {
    const text = readText(item);
    if (text === undefined) {
      errors.push(`${path}: expected a list of text, found ${describe(item)} in it`);
      bad = true;
      continue;
    }
    let entry = text.trim();
    if (!entry) {
      errors.push(`${path}: has an empty entry`);
      bad = true;
      continue;
    }
    if (key === 'verbs') {
      if (!(VERBS as string[]).includes(entry)) {
        errors.push(`${path}: "${short(entry, 30)}" is not a verb (use ${VERBS.join(', ')})`);
        bad = true;
        continue;
      }
    } else if (key === 'redact') {
      const builtIn = entry.toLowerCase();
      if (BUILT_IN_REDACTIONS.includes(builtIn)) entry = builtIn;
      else {
        const problem = checkRegex(entry);
        if (problem === null) {
          errors.push(`${path}: "${short(entry, 30)}" is not ${BUILT_IN_REDACTIONS.join(', ')} or a /regex/flags`);
          bad = true;
          continue;
        }
        if (problem) {
          errors.push(`${path}: ${short(entry, 30)} is not a valid regular expression (${problem})`);
          bad = true;
          continue;
        }
      }
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return bad ? undefined : out;
}

/** Role names come from the app. Anything that could reach Object.prototype is refused. */
function roleNameProblem(name: string): string | null {
  if (!name.trim() || name !== name.trim()) return 'a role name cannot be empty or start or end with a space';
  if (name.length > 64) return 'a role name is at most 64 characters';
  if (name in Object.prototype) return 'not allowed as a role name';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'a role name cannot hold control characters';
  return null;
}

function readSettings(src: Record<string, unknown>, path: string, errors: string[], inRole: boolean): Patch {
  const patch: Patch = {};
  const at = (key: string) => (path ? `${path}.${key}` : key);
  for (const key of Object.keys(src)) {
    const value = src[key];
    if (value === undefined) continue;
    const p = at(key);
    switch (key) {
      case 'version': {
        if (inRole) { errors.push(`${p}: a role cannot set the version`); break; }
        const ok = value === 1 || (value instanceof Scalar && !value.quoted && value.text === '1');
        if (ok) patch.version = 1;
        else errors.push(`${p}: expected 1, found ${describe(value)}`);
        break;
      }
      case 'enabled': {
        const v = readBool(value, p, errors);
        if (v !== undefined) patch.enabled = v;
        break;
      }
      case 'mode': {
        const v = readText(value)?.trim();
        if (v === 'show' || v === 'act') patch.mode = v;
        else errors.push(`${p}: expected show or act, found ${describe(value)}`);
        break;
      }
      case 'spoken_approval': {
        const v = readText(value)?.trim();
        // YAML reads a bare off as a word, and JSON or a parser may hand over false for it.
        if (v === 'off' || v === 'push_to_talk' || v === 'any') patch.spoken_approval = v;
        else if (value === false) patch.spoken_approval = 'off';
        else errors.push(`${p}: expected off, push_to_talk or any, found ${describe(value)}`);
        break;
      }
      case 'verbs':
      case 'redact':
      case 'may_read':
      case 'never_read':
      case 'off_limits':
      case 'needs_say_so':
      case 'click_only':
      case 'never':
      case 'model_hosts': {
        const v = readList(value, p, errors, key);
        if (v) patch[key] = v;
        break;
      }
      case 'say_max_words': {
        const v = readInt(value, p, errors, 1);
        if (v !== undefined) patch.say_max_words = v;
        break;
      }
      case 'navigation':
      case 'sites':
      case 'limits':
      case 'trail': {
        if (!isMap(value)) { errors.push(`${p}: expected a map, found ${describe(value)}`); break; }
        const sub: Record<string, unknown> = {};
        for (const k of Object.keys(value)) {
          const v = value[k];
          if (v === undefined) continue;
          const sp = `${p}.${k}`;
          if (!SUB_KEYS[key].includes(k)) { errors.push(unknownKey(sp, k, SUB_KEYS[key])); continue; }
          let got: unknown;
          if (k === 'same_origin' || k === 'ask_text' || k === 'quote_text') got = readBool(v, sp, errors);
          else if (key === 'limits' || k === 'keep_days') got = readInt(v, sp, errors, 0);
          else got = readList(v, sp, errors, k);
          if (got !== undefined) sub[k] = got;
        }
        patch[key] = sub;
        break;
      }
      case 'roles': {
        if (inRole) { errors.push(`${p}: roles cannot be nested inside a role`); break; }
        if (!isMap(value)) { errors.push(`${p}: expected a map of role names, found ${describe(value)}`); break; }
        const roles: Record<string, Patch> = {};
        for (const name of Object.keys(value)) {
          const rv = value[name];
          if (rv === undefined) continue;
          const rp = `${p}.${name}`;
          const problem = roleNameProblem(name);
          if (problem) { errors.push(`${rp}: ${problem}`); continue; }
          if (!isMap(rv)) { errors.push(`${rp}: expected a map of settings, such as {} for none, found ${describe(rv)}`); continue; }
          roles[name] = readSettings(rv, rp, errors, true);
        }
        patch.roles = roles;
        break;
      }
      default:
        errors.push(unknownKey(p, key, inRole ? TOP_KEYS.filter((k) => k !== 'version' && k !== 'roles') : TOP_KEYS));
    }
  }
  return patch;
}

/** Plain data copy. Keys that could reach a prototype are never copied. */
function cloneData<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => cloneData(v)) as T;
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = cloneData(value[key]);
    }
    return out as T;
  }
  return value;
}

/** Lists replace, maps merge one level, scalars replace. */
function applyPatch(base: Policy, patch: Patch): Policy {
  const out = cloneData(base) as Policy & Record<string, unknown>;
  for (const key of Object.keys(patch) as (keyof Policy)[]) {
    const value = patch[key];
    if (value === undefined) continue;
    if (key === 'navigation' || key === 'sites' || key === 'limits' || key === 'trail') {
      out[key] = { ...(out[key] as object), ...cloneData(value as object) } as never;
    } else {
      out[key] = cloneData(value) as never;
    }
  }
  return out;
}

const MAX_POLICY_CHARS = 1_000_000;

/**
 * Reads a policy from an object, JSON text or the YAML subset, checks every key and merges it over the
 * defaults. Unknown keys and wrong types are errors, and a policy with any error is returned as errors
 * only, so it can never be half applied.
 */
export function parsePolicy(input: PolicyInput): { ok: true; policy: Policy } | { ok: false; errors: string[] } {
  try {
    let src: unknown = input;
    if (typeof input === 'string') {
      const text = input.replace(/^\uFEFF/, '');
      if (text.length > MAX_POLICY_CHARS) return { ok: false, errors: ['The policy is too long (over a million characters).'] };
      if (!text.trim()) return { ok: false, errors: ['The policy is empty.'] };
      if (text.trimStart().startsWith('{')) {
        try {
          src = JSON.parse(text);
        } catch (err) {
          return { ok: false, errors: [`The policy is not valid JSON: ${err instanceof Error ? err.message : 'it could not be read'}.`] };
        }
      } else if (text.trimStart().startsWith('[')) {
        return { ok: false, errors: ['The policy must be a map of settings, such as mode: act, not a list.'] };
      } else {
        const yaml = parseYaml(text);
        if (!yaml.ok) return yaml;
        src = yaml.value;
      }
    }
    if (!isMap(src)) {
      return { ok: false, errors: [`The policy must be a map of settings, such as mode: act. Found ${describe(src)}.`] };
    }
    const errors: string[] = [];
    const patch = readSettings(src, '', errors, false);
    if (errors.length) return { ok: false, errors };
    return { ok: true, policy: applyPatch(DEFAULT_POLICY, patch) };
  } catch {
    return { ok: false, errors: ['The policy could not be read.'] };
  }
}

/* ------------------------------------------------------------------ */
/* Writing the YAML subset                                             */
/* ------------------------------------------------------------------ */

const RESERVED = new Set(['true', 'false', 'yes', 'no', 'on', 'off', 'y', 'n', 'null', '~']);

function doubleQuoted(s: string): string {
  let out = '"';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (ch === '"' || ch === '\\') out += '\\' + ch;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      out += '\\u' + code.toString(16).padStart(4, '0');
    } else out += ch;
  }
  return out + '"';
}

function yamlText(s: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_ ./@-]*$/.test(s) && !/\s$/.test(s) && !/\s\s/.test(s) && !RESERVED.has(s.toLowerCase())) return s;
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029\ufeff]/.test(s)) return doubleQuoted(s);
  return `'${s.replace(/'/g, "''")}'`;
}

function yamlKey(s: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(s) && !RESERVED.has(s.toLowerCase()) ? s : yamlText(s).startsWith('"') ? yamlText(s) : `'${s.replace(/'/g, "''")}'`;
}

function yamlScalar(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  return yamlText(String(value ?? ''));
}

function writeEntry(out: string[], pad: string, key: string, value: unknown): void {
  if (Array.isArray(value)) {
    if (!value.length) { out.push(`${pad}${key}: []`); return; }
    const inline = `${pad}${key}: [${value.map(yamlScalar).join(', ')}]`;
    if (inline.length <= 80) { out.push(inline); return; }
    out.push(`${pad}${key}:`);
    for (const item of value) out.push(`${pad}  - ${yamlScalar(item)}`);
    return;
  }
  out.push(`${pad}${key}: ${yamlScalar(value)}`);
}

function writeSettings(out: string[], src: Record<string, unknown>, pad: string, complete: boolean): void {
  for (const key of TOP_KEYS) {
    if (complete && key === 'version') { out.push(`${pad}version: 1`); continue; }
    let value = hasOwn(src, key) ? src[key] : undefined;
    if (value === undefined) {
      if (!complete) continue;
      value = (DEFAULT_POLICY as unknown as Record<string, unknown>)[key];
    }
    if (key === 'roles') {
      if (!complete) continue;
      const roles = isRecord(value) ? value : {};
      const names = Object.keys(roles).sort();
      if (!names.length) { out.push(`${pad}roles: {}`); continue; }
      out.push(`${pad}roles:`);
      for (const name of names) {
        const role = isRecord(roles[name]) ? (roles[name] as Record<string, unknown>) : {};
        const body: string[] = [];
        writeSettings(body, role, `${pad}    `, false);
        if (body.length) out.push(`${pad}  ${yamlKey(name)}:`, ...body);
        else out.push(`${pad}  ${yamlKey(name)}: {}`);
      }
      continue;
    }
    if (hasOwn(SUB_KEYS, key)) {
      const map = isRecord(value) ? value : {};
      const fallback = (DEFAULT_POLICY as unknown as Record<string, Record<string, unknown>>)[key];
      const body: string[] = [];
      for (const sub of SUB_KEYS[key]) {
        let v = hasOwn(map, sub) ? map[sub] : undefined;
        if (v === undefined && complete) v = fallback[sub];
        if (v !== undefined) writeEntry(body, `${pad}  `, sub, v);
      }
      if (body.length) out.push(`${pad}${key}:`, ...body);
      else out.push(`${pad}${key}: {}`);
      continue;
    }
    writeEntry(out, pad, key, value);
  }
}

/** The YAML subset, every key in a fixed order, so the same policy always gives the same text. */
export function stringifyPolicy(policy: Policy): string {
  const out: string[] = [];
  writeSettings(out, isRecord(policy) ? (policy as unknown as Record<string, unknown>) : {}, '', true);
  return out.join('\n') + '\n';
}

/* ------------------------------------------------------------------ */
/* Roles                                                               */
/* ------------------------------------------------------------------ */

/** Everything off and nothing readable: what a policy that cannot be trusted turns into. */
function closedPolicy(): Policy {
  return {
    ...cloneData(DEFAULT_POLICY),
    enabled: false,
    mode: 'show',
    verbs: [],
    may_read: [],
    model_hosts: [],
    roles: {},
  };
}

/**
 * Merges roles[role] over the base (lists replace, maps merge one level) and returns a policy with no roles.
 * An unknown or missing role gives the base. A base or role that does not pass the same checks as
 * parsePolicy gives a policy that is turned off, never a looser one.
 */
export function resolvePolicy(policy: Policy, role?: string): Policy {
  if (!isRecord(policy)) return closedPolicy();
  const { roles, ...rest } = policy as Policy & Record<string, unknown>;
  const base = parsePolicy(rest as Partial<Policy>);
  if (!base.ok) return closedPolicy();
  const resolved = base.policy;
  resolved.roles = {};
  if (typeof role !== 'string' || !role || !isRecord(roles) || !hasOwn(roles, role)) return resolved;
  const override = roles[role];
  const errors: string[] = [];
  const patch = isMap(override) ? readSettings(override, `roles.${role}`, errors, true) : null;
  if (!patch || errors.length) return { ...resolved, enabled: false };
  const merged = applyPatch(resolved, patch);
  merged.roles = {};
  return merged;
}

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

function urlPath(url: string): string {
  if (typeof URL !== 'function') return plainPath(url);
  try {
    return new URL(url, 'http://openidiom.invalid').pathname;
  } catch {
    return '';
  }
}

/**
 * The page an app names after the #, as a path: "/billing" for "#/billing", "#!/billing" and "#billing". Rules that
 * keep something out look at it too. A rule that lets something in does not, because a link to any page can end in "#/deals".
 */
export function hashPath(url: unknown): string {
  const at = typeof url === 'string' ? url.indexOf('#') : -1;
  if (at < 0) return '';
  const route = (url as string).slice(at + 1).trim().replace(/^!/, '').replace(/[?&].*$/s, '').replace(/^\/+/, '');
  return route ? plainPath(`/${route}`) : '';
}

function pageCandidates(id: unknown, url: unknown): string[] {
  const out: string[] = [];
  if (typeof id === 'string' && id.trim()) out.push(id.trim());
  if (typeof url === 'string' && url.trim()) {
    const u = url.trim();
    out.push(u);
    const path = urlPath(u);
    if (path && path !== u) out.push(path);
  }
  return out;
}

/** Not in never_read, and in may_read. Patterns are tried against the page id, the full URL and the URL path, and never_read against the page after the # as well. */
export function canRead(policy: Policy, page: { id: string; url?: string }): boolean {
  return isRecord(page) && readState(policy, page.id, page.url) === 'read';
}

/* ------------------------------------------------------------------ */
/* Masking                                                             */
/* ------------------------------------------------------------------ */

const MASK = '\u2022';
const masked = (s: string): string => MASK.repeat(s.length);

const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const SECRET_PREFIXED = [
  /(?<![A-Za-z0-9])sk[-_][A-Za-z0-9_-]{16,}/g,
  /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/g,
];
const BASE64_RUN = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/_=-])/g;
const DIGIT_RUN = /(?<!\d)\d+(?:[ -]\d+)*/g;
const SSN = /(?<![\d-])\d{3}([- ])\d{2}\1\d{4}(?![\d-])/g;
const PHONE = /(?<![\w+])(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d{1,6}(?:[ .-]\d{1,6}){1,6}(?!\w)/g;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** Share of a run that sits in word-like pieces: "Northbeam", "Report", "HTTP". Identifiers score high, keys low. */
function wordiness(s: string): number {
  let n = 0;
  for (const m of s.matchAll(/[A-Z]?[a-z]{3,}|[A-Z]{2,}(?![a-z])/g)) n += m[0].length;
  return n / s.length;
}

/**
 * A run of base64 characters that reads like a key, not a word or an identifier: upper case, lower case
 * and digits mixed, few path or slug separators, not made of word-like pieces, and not repetitive.
 */
function looksLikeKey(run: string): boolean {
  const body = run.replace(/=+$/, '');
  if (body.length < 32 || !/[A-Z]/.test(body) || !/[a-z]/.test(body) || !/\d/.test(body)) return false;
  const allowed = 2 + Math.floor(body.length / 32);
  for (const sep of ['/', '-', '_', '+']) {
    if (body.split(sep).length - 1 > allowed) return false;
  }
  return wordiness(body) < 0.8 && entropy(body) >= 3.8;
}

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Masks every card number inside one run of digit groups. A card is 13 to 19 digits across whole groups and passes Luhn. */
function maskCards(run: string, found: () => void): string {
  const groups: { start: number; end: number }[] = [];
  const re = /\d+/g;
  for (let m = re.exec(run); m; m = re.exec(run)) groups.push({ start: m.index, end: m.index + m[0].length });
  let out = run;
  for (let i = 0; i < groups.length; i++) {
    let digits = '';
    let best = -1;
    for (let j = i; j < groups.length; j++) {
      digits += run.slice(groups[j].start, groups[j].end);
      if (digits.length > 19) break;
      if (digits.length >= 13 && luhn(digits)) best = j;
    }
    if (best < 0) continue;
    const start = groups[i].start;
    const end = groups[best].end;
    out = out.slice(0, start) + MASK.repeat(end - start) + out.slice(end);
    found();
    i = best;
  }
  return out;
}

/**
 * A leading + or a bracketed area code is a strong sign: 8 to 15 digits. Dashes or dots: 10 to 15 digits
 * with at most one single digit group. Spaces alone also separate lists of numbers and years, so they
 * count only in the 3-3-4 shape, with or without a leading 1.
 */
function isPhone(match: string): boolean {
  const digits = match.replace(/\D/g, '').length;
  const groups = match.split(/\D+/).filter(Boolean).map((g) => g.length);
  if (match.startsWith('+') || match.includes('(')) return digits >= 8 && digits <= 15;
  if (/[.-]/.test(match)) return digits >= 10 && digits <= 15 && groups.filter((g) => g === 1).length <= 1;
  const shape = groups.join('-');
  return shape === '3-3-4' || shape === '1-3-3-4';
}

const customCache = new Map<string, RegExp | null>();

function customRegex(entry: string): RegExp | null {
  if (customCache.has(entry)) return customCache.get(entry)!;
  let re: RegExp | null = null;
  const m = /^\/(.+)\/([a-z]*)$/s.exec(entry);
  if (m) {
    try {
      re = new RegExp(m[1], m[2].includes('g') ? m[2] : m[2] + 'g');
    } catch {
      re = null;
    }
  }
  if (customCache.size > 200) customCache.clear();
  customCache.set(entry, re);
  return re;
}

/**
 * Masks what the policy names before any text leaves the page. Every masked character becomes a bullet,
 * so the text keeps its length and passage offsets stay valid.
 */
export function redactText(policy: Policy, text: string): { text: string; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  if (typeof text !== 'string' || !text) return { text: typeof text === 'string' ? text : '', counts };
  const wanted = strings(policy, 'redact').map((r) => r.trim());
  const has = (name: string) => wanted.some((r) => r.toLowerCase() === name);
  const bump = (name: string) => {
    counts[name] = (counts[name] ?? 0) + 1;
  };
  let out = text;
  const apply = (name: string, re: RegExp, accept: (m: string) => boolean = () => true) => {
    out = out.replace(re, (m: string) => {
      if (!m || !accept(m)) return m;
      bump(name);
      return masked(m);
    });
  };

  if (has('email')) apply('email', EMAIL);
  if (has('secret')) {
    apply('secret', SECRET_PREFIXED[0], (m) => /\d/.test(m.slice(3)) && /[A-Za-z]/.test(m.slice(3)));
    for (const re of SECRET_PREFIXED.slice(1)) apply('secret', re);
    apply('secret', BASE64_RUN, looksLikeKey);
  }
  if (has('card')) out = out.replace(DIGIT_RUN, (run: string) => maskCards(run, () => bump('card')));
  if (has('ssn')) apply('ssn', SSN);
  if (has('phone')) apply('phone', PHONE, isPhone);
  for (const entry of wanted) {
    if (BUILT_IN_REDACTIONS.includes(entry.toLowerCase())) continue;
    const re = customRegex(entry);
    if (!re) continue;
    re.lastIndex = 0;
    try {
      apply(entry, re);
    } catch {
      /* a pattern that fails at run time masks nothing more */
    }
  }
  return { text: out, counts };
}

/* ------------------------------------------------------------------ */
/* Snapshot filter                                                     */
/* ------------------------------------------------------------------ */

type ReadState = 'read' | 'blind' | 'never';

function readState(policy: Policy, id: unknown, url: unknown): ReadState {
  const candidates = pageCandidates(id, url);
  if (!candidates.length) return 'blind';
  if (anyGlob(strings(policy, 'never_read'), [...candidates, hashPath(url)])) return 'never';
  return anyGlob(strings(policy, 'may_read'), candidates) ? 'read' : 'blind';
}

const OPENS = /^ (?:go to|open|show me|show|take me to|switch to|bring up) (?:(?:the|my|our) )?/;

const WHAT_ON = /^ what(?: is)? on (?:(?:the|my|our) )?/;

const INSIDE = ['in', 'inside', 'under'].flatMap((w) => [w, `${w} the`, `${w} my`, `${w} our`]);

/**
 * The first page that is never read and that the ask is for: "open billing", "what's in billing", "the billing
 * page". Null when there is none. Page names are often everyday words ("which deal is missing its status
 * reports?"), so a name in passing does not count, unless `mentioned` asks for those: a name or an id anywhere.
 */
export function offLimitsPage(policy: Policy, snap: Snapshot, ask: string, mentioned = false): PageInfo | null {
  const words = (s: unknown): string => ` ${String(s ?? '').toLowerCase().replace(/['\u2018\u2019]s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  const said = words(ask);
  for (const page of Array.isArray(snap?.pages) ? snap.pages : []) {
    if (!isRecord(page) || typeof page.id !== 'string') continue;
    if (readState(policy, page.id, typeof page.url === 'string' ? page.url : undefined) !== 'never') continue;
    const names = [page.name, page.id].map(words).filter((n) => n.trim());
    if (mentioned) {
      if (names.some((n) => said.includes(n))) return page as PageInfo;
      continue;
    }
    if (matchInstant(ask, { pages: [page as PageInfo], pending: false })?.kind === 'open') return page as PageInfo;
    names.push(...(Array.isArray(page.aliases) ? page.aliases : []).map(words).filter((n) => n.trim()));
    const after = (start: RegExp): string => (start.test(said) ? said.replace(start, ' ') : '');
    const opened = after(OPENS);
    if (names.some((n) => ['page', 'tab', 'screen'].some((w) => said.includes(`${n}${w} `)) || opened === n || opened.startsWith(`${n}and `) || opened.startsWith(`${n}then `) || after(WHAT_ON) === n || INSIDE.some((w) => said.endsWith(` ${w}${n}`)))) return page as PageInfo;
  }
  return null;
}

/** The pages this policy keeps from every model. The person can still open them. */
export function neverReadPages(policy: Policy, snap: Snapshot): PageInfo[] {
  return (Array.isArray(snap?.pages) ? snap.pages : []).filter((p) => isRecord(p) && typeof p.id === 'string' && readState(policy, p.id, typeof p.url === 'string' ? p.url : undefined) === 'never');
}

/**
 * What the model may see. Passages of pages the policy does not let it read are dropped (the page stays
 * in the map with loaded: false so it can still be opened; a never_read page leaves the map). Controls
 * named in off_limits or never, controls on pages that cannot be read, and every control when the policy
 * cannot fill or press are dropped. Passage text and control values are masked.
 */
export function filterSnapshot(
  policy: Policy,
  snap: Snapshot,
): {
  snapshot: Snapshot;
  withheld: { pages: number; passages: number; controls: number };
  /** The controls kept from the model, with the rule that kept each, for the gate. Never sent to a model. */
  withheldControls: Array<{ id: string; intent?: string; rule: string }>;
  redacted: Record<string, number>;
} {
  const withheld = { pages: 0, passages: 0, controls: 0 };
  const withheldControls: Array<{ id: string; intent?: string; rule: string }> = [];
  const redacted: Record<string, number> = {};
  const mask = (text: string): string => {
    const r = redactText(policy, text);
    for (const [k, v] of Object.entries(r.counts)) redacted[k] = (redacted[k] ?? 0) + v;
    return r.text;
  };
  const s: Partial<Snapshot> = isRecord(snap) ? snap : {};
  const current = typeof s.page === 'string' ? s.page : '';
  const currentUrl = typeof s.url === 'string' ? s.url : undefined;
  const states = new Map<string, ReadState>();
  const stateOf = (pageId: string): ReadState => {
    const key = idKey(pageId);
    const known = states.get(key);
    if (known) return known;
    const state = readState(policy, pageId, key === idKey(current) ? currentUrl : undefined);
    states.set(key, state);
    return state;
  };

  const pages: PageInfo[] = [];
  for (const page of Array.isArray(s.pages) ? s.pages : []) {
    if (!isRecord(page) || typeof page.id !== 'string' || !page.id.trim()) continue;
    const url = typeof page.url === 'string' ? page.url : idKey(page.id) === idKey(current) ? currentUrl : undefined;
    const state = readState(policy, page.id, url);
    if (!states.has(idKey(page.id))) states.set(idKey(page.id), state);
    if (state !== 'read') withheld.pages++;
    if (state === 'never') continue;
    const copy: PageInfo = { id: page.id, name: typeof page.name === 'string' ? mask(page.name) : page.id };
    if (typeof page.about === 'string') copy.about = mask(page.about);
    if (typeof page.url === 'string') copy.url = page.url;
    if (Array.isArray(page.aliases)) copy.aliases = page.aliases.filter((a): a is string => typeof a === 'string');
    if (state === 'blind') copy.loaded = false;
    else if (typeof page.loaded === 'boolean') copy.loaded = page.loaded;
    if (page.ahead === true && copy.loaded) copy.ahead = true;
    pages.push(copy);
  }

  const passages: Passage[] = [];
  for (const p of Array.isArray(s.passages) ? s.passages : []) {
    if (!isRecord(p) || typeof p.id !== 'string' || typeof p.page !== 'string' || typeof p.text !== 'string') continue;
    if (stateOf(p.page) !== 'read') {
      withheld.passages++;
      continue;
    }
    const copy: Passage = { id: p.id, page: p.page, text: mask(p.text) };
    if (typeof p.heading === 'string') copy.heading = mask(p.heading);
    if (typeof p.bias === 'number' && Number.isFinite(p.bias)) copy.bias = p.bias;
    passages.push(copy);
  }

  const verbs = strings(policy, 'verbs');
  const canAct = isRecord(policy) && policy.mode === 'act' && (verbs.includes('fill') || verbs.includes('press'));
  const offLimits = strings(policy, 'off_limits');
  const controls: ControlInfo[] = [];
  for (const c of Array.isArray(s.controls) ? s.controls : []) {
    if (!isRecord(c) || typeof c.id !== 'string' || !c.id.trim()) continue;
    const rule = !canAct
      ? 'policy.verb'
      : controlVerdict(policy, c).verdict === 'block'
        ? 'policy.never'
        : anyGlob(offLimits, [c.id.trim()])
          ? 'policy.off_limits'
          : typeof c.page === 'string' && c.page && stateOf(c.page) !== 'read'
            ? 'policy.read'
            : null;
    if (rule) {
      withheld.controls++;
      const entry: { id: string; intent?: string; rule: string } = { id: c.id.trim(), rule };
      if (typeof c.intent === 'string' && c.intent.trim()) entry.intent = c.intent.trim();
      withheldControls.push(entry);
      continue;
    }
    const copy: ControlInfo = {
      id: c.id,
      page: typeof c.page === 'string' ? c.page : '',
      kind: c.kind,
      label: typeof c.label === 'string' ? mask(c.label) : c.id,
      risk: c.risk,
    };
    if (typeof c.about === 'string') copy.about = mask(c.about);
    if (typeof c.intent === 'string') copy.intent = c.intent;
    if (Array.isArray(c.options)) copy.options = c.options.filter((o): o is string => typeof o === 'string');
    if (typeof c.value === 'string') copy.value = mask(c.value);
    if (typeof c.notReady === 'string') copy.notReady = mask(c.notReady);
    if (c.rereads === true) copy.rereads = true;
    controls.push(copy);
  }

  const out: Snapshot = { page: current, pages, passages, controls };
  if (typeof s.app === 'string') out.app = mask(s.app);
  const currentReadable = !current || stateOf(current) === 'read';
  if (typeof s.title === 'string' && currentReadable) out.title = mask(s.title);
  if (currentUrl !== undefined) out.url = currentUrl;
  if (typeof s.lang === 'string') out.lang = s.lang;
  const kept = new Set(passages.map((p) => p.id));
  if (Array.isArray(s.inView)) out.inView = s.inView.filter((id): id is string => typeof id === 'string' && kept.has(id));
  const sel = s.selection;
  if (isRecord(sel) && typeof sel.text === 'string') {
    const from = typeof sel.passage === 'string' && sel.passage ? sel.passage : '';
    if (from ? kept.has(from) : currentReadable) {
      out.selection = from ? { passage: from, text: mask(sel.text) } : { text: mask(sel.text) };
    }
  }
  const meant = [...(Array.isArray(s.also) ? s.also.slice(0, MAX_POINTS - 1) : []), s.point].flatMap((pt: unknown): PointedAt[] => {
    if (!isRecord(pt) || typeof pt.text !== 'string' || !pt.text.trim()) return [];
    // Pointing at something the policy withholds gives the model nothing, not even that it was pointed at.
    const passage = typeof pt.passage === 'string' ? pt.passage : '';
    const control = !passage && typeof pt.control === 'string' ? pt.control : '';
    const on = isRecord(pt.on) ? (pt.on as NonNullable<PointedAt['on']>) : null;
    const open = isRecord(s.slates) && isRecord(s.slates.open) && Array.isArray(s.slates.open.blocks) ? s.slates.open.blocks : [];
    const block = !on && !control && typeof pt.block === 'string' && open.some((b) => b.id === pt.block) ? pt.block : '';
    const ok = on ? canRead(policy, on) : passage ? kept.has(passage) : control ? controls.some((c) => c.id === control) : !!block || currentReadable;
    if (!ok) return [];
    const at = { ...(on ? { on } : passage ? { passage } : control ? { control } : {}), ...(block ? { block, ...(typeof pt.column === 'string' && pt.column ? { column: pt.column } : {}) } : {}) };
    return [{ ...at, text: mask(pt.text), ...(pt.loose === true ? { loose: true } : {}) }];
  });
  if (meant.length) out.point = meant.pop();
  if (meant.length) out.also = meant;
  if (isRecord(s.slates)) {
    // Only the outline goes to a model, and only the passages it may read are named in it.
    const open = s.slates.open;
    out.slates = {};
    if (isRecord(open) && Array.isArray(open.blocks)) {
      out.slates.open = {
        ...open,
        title: mask(String(open.title ?? '')),
        blocks: open.blocks.map((b) => ({ ...b, title: mask(String(b.title ?? '')), chunks: (b.chunks ?? []).filter((id) => kept.has(id)), ...(b.only ? { only: b.only.filter((id) => kept.has(id)) } : {}) })),
        ...(open.ask ? { ask: mask(String(open.ask)) } : {}),
      };
      // The person's own words stay. What they were written beside goes when its passage does.
      const notes = Array.isArray(s.slates.notes) ? s.slates.notes : [];
      if (notes.length) {
        out.slates.notes = notes.map(({ passage, about, ...n }) => (passage && !kept.has(passage) ? { ...n, about: '' } : { ...n, ...(passage ? { passage } : {}), about: mask(String(about ?? '')) }));
      }
    }
  }
  return { snapshot: out, withheld, withheldControls, redacted };
}

/* ------------------------------------------------------------------ */
/* Controls and navigation                                             */
/* ------------------------------------------------------------------ */

const STRICTNESS = { allow: 0, ask: 1, clickOnly: 2, block: 3 } as const;

/**
 * Candidates are the control id and its intent. never blocks, click_only asks with clickOnly,
 * needs_say_so asks, and otherwise the control's own risk decides. The stricter of the policy and the
 * control wins, so a policy can tighten what a control declares and never loosen it.
 */
export function controlVerdict(policy: Policy, control: ControlInfo): { verdict: Verdict; clickOnly: boolean; rule: string } {
  const c: Partial<ControlInfo> = isRecord(control) ? control : {};
  const candidates = [c.id, c.intent].filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim());
  if (anyGlob(strings(policy, 'never'), candidates)) return { verdict: 'block', clickOnly: false, rule: 'policy.never' };

  let level: keyof typeof STRICTNESS = 'allow';
  let rule = 'control.runs';
  if (c.risk === 'clickOnly') { level = 'clickOnly'; rule = 'control.clickOnly'; }
  else if (c.risk === 'asks') { level = 'ask'; rule = 'control.asks'; }
  else if (c.risk !== 'runs') { level = 'ask'; rule = 'control.risk_unknown'; }

  if (anyGlob(strings(policy, 'click_only'), candidates) && STRICTNESS.clickOnly > STRICTNESS[level]) {
    level = 'clickOnly';
    rule = 'policy.click_only';
  } else if (anyGlob(strings(policy, 'needs_say_so'), candidates) && STRICTNESS.ask > STRICTNESS[level]) {
    level = 'ask';
    rule = 'policy.needs_say_so';
  }
  if (level === 'allow') return { verdict: 'allow', clickOnly: false, rule };
  return { verdict: 'ask', clickOnly: level === 'clickOnly', rule };
}

function words(s: string): string {
  const w = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return w ? ` ${w} ` : '';
}

/** A pattern with * is a glob against the URL. A plain word or phrase is matched as whole words in the name, the id and the URL path. */
function navMatch(patterns: string[], wordsIn: string, urls: string[]): string | null {
  for (const pattern of patterns) {
    const p = pattern.trim();
    if (!p) continue;
    if (p.includes('*')) {
      if (urls.some((u) => globMatch(p, u))) return p;
      continue;
    }
    if (urls.some((u) => globMatch(p, u))) return p;
    const w = words(p);
    if (w && wordsIn.includes(w)) return p;
  }
  return null;
}

/**
 * Whether a navigation may happen. Leaving the current origin is blocked while same_origin is on,
 * navigation.never blocks and navigation.needs_say_so asks. A javascript: link is never opened, whatever
 * the policy says. A page with no URL passes the origin check, and so does every page when the current
 * URL is not known.
 */
export function navVerdict(policy: Policy, target: PageInfo, fromUrl?: string): { verdict: Verdict; rule: string; reason: string } {
  const t: Partial<PageInfo> = isRecord(target) ? target : {};
  const label = short(typeof t.name === 'string' && t.name.trim() ? t.name : t.id ?? 'that page');
  const raw = typeof t.url === 'string' ? t.url.trim() : '';
  let from: Address | null = null;
  if (typeof fromUrl === 'string' && fromUrl.trim()) {
    try {
      from = readAddress(fromUrl.trim());
    } catch {
      from = null;
    }
  }
  let abs: Address | null = null;
  if (raw) {
    try {
      abs = readAddress(raw, from?.href);
    } catch {
      abs = null;
    }
  }
  const navigation: Partial<Policy['navigation']> = isRecord(policy) && isRecord(policy.navigation) ? policy.navigation : {};
  const sameOrigin = navigation.same_origin !== false;

  if (/^\s*(?:javascript|vbscript):/i.test(raw)) {
    return { verdict: 'block', rule: 'nav.never', reason: `Opening ${label} would run a script, which is never allowed.` };
  }
  if (sameOrigin && raw && from) {
    const opaque = !abs || abs.origin === 'null' || from.origin === 'null';
    if (opaque || abs!.origin !== from.origin) {
      return { verdict: 'block', rule: 'nav.cross_origin', reason: `${label} is on another site, and the policy keeps navigation on this one.` };
    }
  }

  const urls: string[] = [];
  if (raw) urls.push(raw);
  if (abs) {
    if (abs.href !== raw) urls.push(abs.href);
    if (abs.pathname) urls.push(abs.pathname);
  }
  const route = hashPath(raw);
  if (route) urls.push(route);
  let urlWords = '';
  if (abs) urlWords = `${abs.pathname} ${abs.search} ${abs.hash}`;
  else if (raw) urlWords = raw;
  const text = [typeof t.name === 'string' ? t.name : '', typeof t.id === 'string' ? t.id : '', urlWords].map(words).join(' ');

  const never = navMatch(strings(policy, 'navigation', 'never'), text, urls);
  if (never) return { verdict: 'block', rule: 'nav.never', reason: `The policy never opens ${label} (it matches "${short(never, 30)}").` };
  const ask = navMatch(strings(policy, 'navigation', 'needs_say_so'), text, urls);
  if (ask) return { verdict: 'ask', rule: 'nav.needs_say_so', reason: `Opening ${label} needs your say-so (it matches "${short(ask, 30)}").` };
  return { verdict: 'allow', rule: 'nav.ok', reason: `Opening ${label} is allowed.` };
}

function hostCandidates(value: string): string[] {
  let h = value.trim().toLowerCase();
  if (!h) return [];
  if (h.includes('://')) {
    try {
      h = new URL(h).host;
    } catch {
      return [];
    }
  }
  h = h.replace(/[/?#].*$/, '').replace(/\.$/, '');
  if (!h) return [];
  const out = [h];
  const v6 = /^(\[[^\]]+\])(?::\d+)?$/.exec(h);
  if (v6 && v6[1] !== h) out.push(v6[1]);
  else if (!v6 && (h.match(/:/g) ?? []).length === 1) {
    const bare = h.replace(/:\d+$/, '').replace(/\.$/, '');
    if (bare !== h) out.push(bare);
  }
  return out;
}

function hostPattern(pattern: string): string {
  return pattern.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/\/.*$/, '');
}

/** Whether a model call may go to this host. "*" allows any host, "on-device" the browser's built-in model. */
export function hostAllowed(policy: Policy, host: string): boolean {
  if (typeof host !== 'string') return false;
  const candidates = hostCandidates(host);
  if (!candidates.length) return false;
  return anyGlob(strings(policy, 'model_hosts').map(hostPattern), candidates) !== null;
}

/**
 * Extension only: whether Open Idiom may run on this page. Host globs only, never the rest of the URL, so a
 * query string cannot satisfy an allow pattern. block wins, and an empty allow list allows every site
 * that is not blocked. Pages that are not http or https are never allowed.
 */
export function siteAllowed(policy: Policy, url: string): boolean {
  if (typeof url !== 'string') return false;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const hostname = u.hostname.toLowerCase().replace(/\.$/, '');
  const candidates = [hostname, u.host.toLowerCase()];
  if (anyGlob(strings(policy, 'sites', 'block').map(hostPattern), candidates)) return false;
  const allow = strings(policy, 'sites', 'allow').map(hostPattern);
  return !allow.length || anyGlob(allow, candidates) !== null;
}
