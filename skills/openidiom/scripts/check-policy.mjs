#!/usr/bin/env node
// Quick check of an Open Idiom policy file, with Node built-ins only.
//
//   node scripts/check-policy.mjs openidiom.policy.yaml [more files] [--print]
//
// Reads JSON or the small YAML subset Open Idiom accepts (key: value, [a, b] and "- item" lists,
// nested maps, # comments, quoted strings) and checks every key and type.
// This is a quick check that mirrors the rules. The SDK's parsePolicy is the authority:
// a file that passes here can still be refused there, and then Open Idiom keeps the last good policy.
//
// Exit codes: 0 every file passed, 1 a file has errors, 2 usage error.

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const VERBS = ['go', 'fill', 'press', 'highlight', 'say', 'finding', 'ink', 'view'];
const MASKS = ['email', 'phone', 'card', 'ssn', 'secret'];
const DEFAULT_OFF_LIMITS = ['input[type=password]', '[autocomplete^="cc-"]', '[data-openidiom="off"]', '[data-private]'];
const DEFAULT_REDACT = ['card', 'ssn', 'secret'];

/* ---------------- the YAML subset ---------------- */

class Fail extends Error {}

/** Cuts a trailing comment: a # outside quotes with a space or the line start before it. */
function stripComment(line) {
  let single = false;
  let double = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (double) {
      if (ch === '\\') i++;
      else if (ch === '"') double = false;
    } else if (single) {
      if (ch === "'") {
        if (line[i + 1] === "'") i++;
        else single = false;
      }
    } else if (ch === '"') double = true;
    else if (ch === "'") single = true;
    else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

function scalar(raw, n) {
  const s = raw.trim();
  if (s === '') throw new Fail(`line ${n}: empty value. Quote values that start with #`);
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) throw new Fail(`line ${n}: a double-quoted value is not closed: ${s}`);
    try {
      return JSON.parse(s);
    } catch {
      const hint = s.includes('\\') ? '. Put patterns with \\ in single quotes' : '';
      throw new Fail(`line ${n}: bad double-quoted value: ${s}${hint}`);
    }
  }
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) throw new Fail(`line ${n}: a single-quoted value is not closed: ${s}`);
    const inner = s.slice(1, -1);
    if (/'(?!')/.test(inner.replace(/''/g, ''))) throw new Fail(`line ${n}: write a ' inside single quotes as '': ${s}`);
    return inner.replace(/''/g, "'");
  }
  if (s.startsWith('[')) throw new Fail(`line ${n}: a list inside a list. Quote CSS selectors such as "[data-private]"`);
  if (s.startsWith('{')) throw new Fail(`line ${n}: inline maps are not part of the subset. Put each key on its own line, or use JSON`);
  if (/^[|>]/.test(s)) throw new Fail(`line ${n}: block text (| or >) is not part of the subset`);
  if (/^[&*!%@`]/.test(s)) throw new Fail(`line ${n}: quote this value: ${s}`);
  if (/:\s/.test(s) || s.endsWith(':')) throw new Fail(`line ${n}: quote this value, it holds ": " : ${s}`);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  return s;
}

function inlineList(raw, n) {
  const s = raw.trim();
  if (!s.endsWith(']')) throw new Fail(`line ${n}: a [ list must close on the same line`);
  const inner = s.slice(1, -1);
  if (inner.trim() === '') return [];
  const items = [];
  let cur = '';
  let single = false;
  let double = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (double) {
      cur += ch;
      if (ch === '\\') cur += inner[++i] ?? '';
      else if (ch === '"') double = false;
    } else if (single) {
      cur += ch;
      if (ch === "'") single = false;
    } else if (ch === '"') {
      double = true;
      cur += ch;
    } else if (ch === "'") {
      single = true;
      cur += ch;
    } else if (ch === ',') {
      items.push(cur);
      cur = '';
    } else if (ch === '[' || ch === ']') {
      throw new Fail(`line ${n}: a list inside a list. Quote CSS selectors such as "[data-private]"`);
    } else {
      cur += ch;
    }
  }
  items.push(cur);
  return items.map((item) => {
    if (item.trim() === '') throw new Fail(`line ${n}: an empty item in a [ list (a stray comma?)`);
    return scalar(item, n);
  });
}

function value(raw, n) {
  const s = raw.trim();
  return s.startsWith('[') ? inlineList(s, n) : scalar(s, n);
}

/** Parses the subset. Returns the object and the line each dotted key was set on. */
function parseSubset(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const root = {};
  const where = new Map();
  const stack = [{ indent: 0, kind: 'map', node: root, path: [] }];
  let open = null;

  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const lead = lines[i].match(/^[ \t]*/)[0];
    if (lead.includes('\t')) throw new Fail(`line ${n}: indent with spaces, not tabs`);
    const body = stripComment(lines[i]).replace(/\s+$/, '');
    if (body.trim() === '') continue;
    const indent = body.length - body.trimStart().length;
    const text = body.trim();

    if (open) {
      const isList = text === '-' || text.startsWith('- ');
      // A block list may sit under its key or level with it, as in plain YAML.
      if (indent > open.indent || (isList && indent === open.indent)) {
        const node = isList ? [] : {};
        open.parent[open.key] = node;
        stack.push({ indent, kind: isList ? 'list' : 'map', node, path: open.path });
      } else {
        throw new Fail(`line ${open.line}: "${open.path.join('.')}" has no value. Write [] for an empty list`);
      }
      open = null;
    }

    while (stack.length > 1 && indent < stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (indent !== top.indent) throw new Fail(`line ${n}: the indent does not line up with the lines above`);

    if (top.kind === 'list') {
      if (!(text === '-' || text.startsWith('- '))) throw new Fail(`line ${n}: expected a "- item" line`);
      const rest = text.slice(1);
      if (/^\s*[A-Za-z0-9_-]+:(\s|$)/.test(rest)) throw new Fail(`line ${n}: list items must be single values, not keys`);
      top.node.push(scalar(rest, n));
      continue;
    }

    if (text.startsWith('- ') || text === '-') throw new Fail(`line ${n}: a list item where a key was expected`);
    const m = text.match(/^([A-Za-z0-9_][A-Za-z0-9_-]*)\s*:(?:\s+(.*))?$/);
    if (!m) throw new Fail(`line ${n}: expected "key: value"`);
    const key = m[1];
    if (Object.hasOwn(top.node, key)) throw new Fail(`line ${n}: "${[...top.path, key].join('.')}" is set twice`);
    const path = [...top.path, key];
    where.set(path.join('.'), n);
    if (m[2] === undefined || m[2].trim() === '') {
      top.node[key] = undefined;
      open = { parent: top.node, key, indent: top.indent, line: n, path };
    } else {
      top.node[key] = value(m[2], n);
    }
  }
  if (open) throw new Fail(`line ${open.line}: "${open.path.join('.')}" has no value. Write [] for an empty list`);
  return { data: root, where };
}

/* ---------------- the policy schema ---------------- */

const SCHEMA = {
  version: 'version',
  enabled: 'bool',
  mode: 'mode',
  verbs: 'verbs',
  may_read: 'strings',
  never_read: 'strings',
  off_limits: 'strings',
  redact: 'masks',
  needs_say_so: 'strings',
  click_only: 'strings',
  spoken_approval: 'spoken',
  never: 'strings',
  navigation: { same_origin: 'bool', needs_say_so: 'strings', never: 'strings' },
  model_hosts: 'hosts',
  sites: { allow: 'strings', block: 'strings' },
  say_max_words: 'positive',
  limits: { highlights: 'count', findings: 'count', inks: 'count', hops: 'count', prompt_chars: 'count' },
  trail: { keep_days: 'count', ask_text: 'bool', quote_text: 'bool' },
  roles: 'roles',
};

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const intOf = (v) => typeof v === 'number' && Number.isInteger(v);

function checkPolicy(data, where) {
  const errors = [];
  const warnings = [];
  const at = (path) => {
    const n = where.get(path);
    return n ? `line ${n}: ` : '';
  };
  const err = (path, msg) => errors.push(`${at(path)}${path ? `"${path}" ` : ''}${msg}`);
  const warn = (path, msg) => warnings.push(`${at(path)}${path ? `"${path}" ` : ''}${msg}`);

  const strings = (path, v) => {
    if (!Array.isArray(v)) return err(path, 'must be a list of text, such as [a, b] or []');
    v.forEach((item, i) => {
      if (typeof item !== 'string') err(path, `item ${i + 1} must be text, got ${JSON.stringify(item)}. Quote it`);
      else if (item.trim() === '') err(path, `item ${i + 1} is empty`);
    });
    const dupes = v.filter((item, i) => v.indexOf(item) !== i);
    if (dupes.length) warn(path, `lists ${JSON.stringify(dupes[0])} more than once`);
    return true;
  };

  function checkValue(path, kind, v) {
    if (v === undefined || v === null) return err(path, 'has no value');
    if (isMap(kind)) {
      if (!isMap(v)) return err(path, 'must be a map of keys');
      for (const [k, sub] of Object.entries(v)) {
        const p = `${path}.${k}`;
        if (!Object.hasOwn(kind, k)) err(p, `is not a key here. Known: ${Object.keys(kind).join(', ')}`);
        else checkValue(p, kind[k], sub);
      }
      return;
    }
    switch (kind) {
      case 'version':
        if (v !== 1) err(path, 'must be 1');
        return;
      case 'bool':
        if (typeof v !== 'boolean') err(path, `must be true or false, got ${JSON.stringify(v)}`);
        return;
      case 'mode':
        if (v !== 'show' && v !== 'act') err(path, `must be show or act, got ${JSON.stringify(v)}`);
        return;
      case 'spoken':
        // A bare off in YAML may already have been read as false.
        if (v !== 'off' && v !== false && v !== 'push_to_talk' && v !== 'any') err(path, `must be off, push_to_talk or any, got ${JSON.stringify(v)}`);
        return;
      case 'count':
        if (!intOf(v) || v < 0) err(path, `must be a whole number, 0 or more, got ${JSON.stringify(v)}`);
        return;
      case 'positive':
        if (!intOf(v) || v < 1) err(path, `must be a whole number, 1 or more, got ${JSON.stringify(v)}`);
        return;
      case 'strings':
        strings(path, v);
        return;
      case 'verbs':
        if (!Array.isArray(v)) return err(path, `must be a list of verbs: ${VERBS.join(', ')}`);
        for (const verb of v) if (!VERBS.includes(verb)) err(path, `has an unknown verb ${JSON.stringify(verb)}. Known: ${VERBS.join(', ')}`);
        return;
      case 'masks':
        if (!Array.isArray(v)) return err(path, 'must be a list of masks');
        for (const mask of v) {
          if (typeof mask !== 'string') {
            err(path, `has ${JSON.stringify(mask)}, which is not text`);
            continue;
          }
          const re = mask.match(/^\/(.+)\/([a-z]*)$/s);
          if (re) {
            if (/[^dgimsuyv]/.test(re[2])) err(path, `pattern ${mask} has unknown flags "${re[2]}"`);
            else {
              try {
                new RegExp(re[1], re[2]);
              } catch (e) {
                err(path, `pattern ${mask} does not compile: ${e.message}`);
              }
            }
          } else if (!MASKS.includes(mask)) {
            err(path, `has ${JSON.stringify(mask)}, which is not a built-in mask (${MASKS.join(', ')}) or a /pattern/flags. Nothing would be masked`);
          }
        }
        return;
      case 'hosts':
        if (!strings(path, v)) return;
        for (const host of v) {
          if (typeof host === 'string' && (host.includes('://') || host.includes('/'))) {
            warn(path, `has ${JSON.stringify(host)}, a URL, which never matches a provider's host. List hosts such as api.anthropic.com or 127.0.0.1:8787`);
          }
        }
        return;
      case 'roles':
        if (!isMap(v)) return err(path, 'must be a map of role names');
        for (const [name, role] of Object.entries(v)) {
          const p = `${path}.${name}`;
          if (!/^[A-Za-z0-9_-]+$/.test(name)) err(p, 'role names use letters, digits, - and _');
          if (!isMap(role)) {
            err(p, 'must be a map of the keys this role changes');
            continue;
          }
          for (const [k, sub] of Object.entries(role)) {
            const q = `${p}.${k}`;
            if (k === 'roles' || k === 'version') err(q, 'cannot be set inside a role');
            else if (!Object.hasOwn(SCHEMA, k)) err(q, 'is not a policy key');
            else checkValue(q, SCHEMA[k], sub);
          }
        }
        return;
      default:
        err(path, 'has a type this checker does not know');
    }
  }

  if (!isMap(data)) {
    errors.push('the file must hold a map of policy keys');
    return { errors, warnings };
  }
  for (const [key, v] of Object.entries(data)) {
    if (!Object.hasOwn(SCHEMA, key)) err(key, `is not a policy key. Known: ${Object.keys(SCHEMA).join(', ')}`);
    else checkValue(key, SCHEMA[key], v);
  }

  // Not errors, but worth a second look before release.
  if (!Object.hasOwn(data, 'version')) warn('', 'add "version: 1" at the top');
  if (data.enabled === false) warn('enabled', 'is false: Open Idiom stops every ask');
  const verbs = Array.isArray(data.verbs) ? data.verbs : VERBS;
  if (data.mode === 'show' && Array.isArray(data.verbs) && verbs.some((v) => v === 'fill' || v === 'press')) {
    warn('verbs', 'lists fill or press, which show mode ignores');
  }
  if (Array.isArray(data.model_hosts) && data.model_hosts.includes('*')) {
    warn('model_hosts', 'allows any host. Before release, list where page text may go: your server behind the proxy, api.anthropic.com, or "on-device"');
  }
  if (Array.isArray(data.off_limits)) {
    const dropped = DEFAULT_OFF_LIMITS.filter((s) => !data.off_limits.includes(s));
    if (dropped.length) warn('off_limits', `replaces the defaults and no longer covers ${dropped.join(', ')}`);
  }
  if (Array.isArray(data.redact)) {
    const dropped = DEFAULT_REDACT.filter((s) => !data.redact.includes(s));
    if (dropped.length) warn('redact', `replaces the defaults and no longer masks ${dropped.join(', ')}`);
  }
  if (intOf(data.say_max_words) && data.say_max_words > 30) warn('say_max_words', 'is long for speech. 24 is the default');
  if (isMap(data.trail) && data.trail.quote_text === true) warn('trail.quote_text', 'is true: quote text is stored in the trail, not only its hash');
  if (isMap(data.navigation) && data.navigation.same_origin === false) warn('navigation.same_origin', 'is false: Open Idiom may open links to other sites');
  return { errors, warnings };
}

/* ---------------- command line ---------------- */

function checkFile(file, print) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    return { file, errors: [`cannot read the file: ${e.code || e.message}`], warnings: [] };
  }
  let data;
  let where = new Map();
  let form = 'YAML subset';
  try {
    if (/^\s*[{[]/.test(text.replace(/^\uFEFF/, ''))) {
      form = 'JSON';
      data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } else {
      ({ data, where } = parseSubset(text));
    }
  } catch (e) {
    const message = e instanceof Fail ? e.message : `not valid JSON: ${e.message}`;
    return { file, form, errors: [message], warnings: [] };
  }
  const { errors, warnings } = checkPolicy(data, where);
  if (print) console.log(JSON.stringify(data, null, 2));
  return { file, form, data, errors, warnings };
}

const args = process.argv.slice(2);
const print = args.includes('--print');
const files = args.filter((a) => !a.startsWith('--'));
if (!files.length || args.includes('--help')) {
  console.log('Usage: node scripts/check-policy.mjs <policy file> [more files] [--print]');
  console.log('A quick check of an Open Idiom policy file. The SDK\'s parsePolicy is the authority.');
  process.exit(files.length || args.includes('--help') ? 0 : 2);
}

let failed = false;
for (const file of files) {
  const r = checkFile(file, print);
  const ok = r.errors.length === 0;
  failed ||= !ok;
  const facts = [];
  if (r.form) facts.push(r.form);
  if (ok && r.data) {
    facts.push(`mode ${r.data.mode ?? 'act (default)'}`);
    facts.push(`${Object.keys(r.data).length} keys set, the rest default`);
    if (isMap(r.data.roles) && Object.keys(r.data.roles).length) facts.push(`roles: ${Object.keys(r.data.roles).join(', ')}`);
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${basename(r.file)}${facts.length ? `  (${facts.join(', ')})` : ''}`);
  for (const e of r.errors) console.log(`  error  ${e}`);
  for (const w of r.warnings) console.log(`  warn   ${w}`);
}
console.log("This is a quick check. The SDK's parsePolicy is the authority.");
process.exit(failed ? 1 : 0);
