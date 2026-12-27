#!/usr/bin/env node
// Checks an Agent Skills folder against the rules in the Agent Skills specification (agentskills.io)
// and the limits Open Idiom holds its own skill to. Node built-ins only.
//
//   node scripts/validate-skill.mjs skills/openidiom [more folders]
//
// Exit code 0 when every folder passes, 1 when any has an error. Warnings never fail a folder.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';

const LIMITS = { name: 64, description: 1024, compatibility: 500, lines: 500, tokens: 5000 };
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KNOWN_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);

/* ---------------------------------------------------------------- */
/* A small YAML reader: enough for frontmatter and agents/*.yaml.     */
/* Block maps by indentation, plain and quoted scalars, block scalars */
/* (| and >), inline [lists] of scalars and block "- item" lists.    */
/* It records whether a scalar was quoted, so types can be checked.  */
/* ---------------------------------------------------------------- */

class YamlError extends Error {}

function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) {
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = null;
      } else if (c === '\\' && quote === '"') i++;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s\[,:]/.test(text[i - 1])) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function unquote(raw, lineNo) {
  const q = raw[0];
  if (raw.length < 2 || raw[raw.length - 1] !== q) throw new YamlError(`line ${lineNo}: unclosed quote`);
  const body = raw.slice(1, -1);
  if (q === "'") return body.replace(/''/g, "'");
  try {
    return JSON.parse(`"${body}"`);
  } catch {
    throw new YamlError(`line ${lineNo}: bad escape in a double-quoted string`);
  }
}

/** A scalar as text, with a note of what a YAML reader would make of it. */
function scalar(raw, lineNo) {
  const text = raw.trim();
  if (text.startsWith('"') || text.startsWith("'")) return { value: unquote(text, lineNo), quoted: true };
  if (/^[&*!|>%@`]/.test(text)) throw new YamlError(`line ${lineNo}: "${text.slice(0, 20)}" needs quotes`);
  if (/:\s/.test(text) || text.endsWith(':')) {
    throw new YamlError(`line ${lineNo}: a plain value cannot hold ": ". Quote it`);
  }
  return { value: text, quoted: false };
}

function inlineList(raw, lineNo) {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      buf += c;
      if (c === quote) quote = null;
      continue;
    }
    if ((c === '"' || c === "'") && !buf.trim()) {
      quote = c;
      buf += c;
    } else if (c === ',') {
      items.push(scalar(buf, lineNo));
      buf = '';
    } else if (c === '[' || c === ']' || c === '{' || c === '}') {
      throw new YamlError(`line ${lineNo}: nested brackets in an inline list. Quote the item`);
    } else buf += c;
  }
  if (quote) throw new YamlError(`line ${lineNo}: unclosed quote in an inline list`);
  items.push(scalar(buf, lineNo));
  return items;
}

function parseYaml(text, firstLine = 1) {
  const lines = text.split('\n').map((raw, i) => ({ raw: raw.replace(/\r$/, ''), no: firstLine + i }));
  let i = 0;

  function indentOf(raw) {
    const m = /^( *)/.exec(raw);
    if (/^ *\t/.test(raw)) throw new YamlError('tabs are not allowed for indentation');
    return m[1].length;
  }
  function skipBlank() {
    while (i < lines.length && stripComment(lines[i].raw).trim() === '') i++;
  }

  function blockScalar(header, parentIndent, lineNo) {
    const style = header[0];
    const chomp = header.includes('-') ? 'strip' : header.includes('+') ? 'keep' : 'clip';
    const body = [];
    let indent = null;
    while (i < lines.length) {
      const raw = lines[i].raw;
      if (raw.trim() === '') {
        body.push('');
        i++;
        continue;
      }
      const ind = indentOf(raw);
      if (ind <= parentIndent) break;
      if (indent === null) indent = ind;
      if (ind < indent) break;
      body.push(raw.slice(indent));
      i++;
    }
    if (indent === null) throw new YamlError(`line ${lineNo}: empty block scalar`);
    while (body.length && body[body.length - 1] === '' && chomp !== 'keep') body.pop();
    let value;
    if (style === '|') value = body.join('\n');
    else {
      value = '';
      for (let k = 0; k < body.length; k++) {
        const line = body[k];
        if (k === 0) value = line;
        else if (line === '') value += '\n';
        else if (body[k - 1] === '' || /^\s/.test(line)) value += line;
        else value += ` ${line}`;
      }
    }
    if (chomp === 'clip') value += '';
    return { value, quoted: true, block: true };
  }

  function parseList(indent) {
    const out = [];
    while (true) {
      skipBlank();
      if (i >= lines.length) break;
      const { raw, no } = lines[i];
      const ind = indentOf(raw);
      if (ind !== indent || !/^ *- ?/.test(raw)) break;
      const rest = stripComment(raw.slice(ind + 1)).trim();
      i++;
      if (rest.startsWith('[')) out.push({ list: inlineList(rest, no) });
      else out.push(scalar(rest, no));
    }
    return { list: out };
  }

  function parseMap(indent) {
    const out = {};
    while (true) {
      skipBlank();
      if (i >= lines.length) break;
      const { raw, no } = lines[i];
      const ind = indentOf(raw);
      if (ind < indent) break;
      if (ind > indent) throw new YamlError(`line ${no}: unexpected indentation`);
      const content = stripComment(raw).trim();
      const m = /^("[^"]*"|'[^']*'|[^:\s][^:]*?)\s*:(?:\s+(.*))?$/.exec(content);
      if (!m) throw new YamlError(`line ${no}: expected "key: value"`);
      const key = m[1].startsWith('"') || m[1].startsWith("'") ? unquote(m[1], no) : m[1];
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`line ${no}: "${key}" appears twice`);
      const rest = (m[2] ?? '').trim();
      i++;
      if (rest === '') {
        skipBlank();
        if (i < lines.length && indentOf(lines[i].raw) > indent) {
          const child = indentOf(lines[i].raw);
          out[key] = /^ *- ?/.test(lines[i].raw) ? parseList(child) : { map: parseMap(child) };
        } else if (i < lines.length && indentOf(lines[i].raw) === indent && /^ *- /.test(lines[i].raw)) {
          out[key] = parseList(indent);
        } else out[key] = { value: '', quoted: false, empty: true };
      } else if (/^[|>][-+]?$/.test(rest)) {
        out[key] = blockScalar(rest, indent, no);
      } else if (rest.startsWith('[')) {
        if (!rest.endsWith(']')) throw new YamlError(`line ${no}: an inline list must close on the same line`);
        out[key] = { list: inlineList(rest, no) };
      } else if (rest.startsWith('{')) {
        throw new YamlError(`line ${no}: inline maps are not supported here. Use an indented block`);
      } else {
        out[key] = scalar(rest, no);
        if (!out[key].quoted) {
          // A plain scalar may continue on more-indented lines.
          while (i < lines.length && lines[i].raw.trim() && indentOf(lines[i].raw) > indent) {
            out[key].value += ` ${stripComment(lines[i].raw).trim()}`;
            i++;
          }
        }
      }
    }
    return out;
  }

  skipBlank();
  const root = parseMap(0);
  skipBlank();
  if (i < lines.length) throw new YamlError(`line ${lines[i].no}: could not read this line`);
  return root;
}

/** What a YAML reader would turn a plain scalar into. Anything but "string" is a type change. */
function plainType(text) {
  if (text === '' || /^(null|Null|NULL|~)$/.test(text)) return 'null';
  if (/^(true|True|TRUE|false|False|FALSE)$/.test(text)) return 'boolean';
  if (/^(yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|y|Y|n|N)$/.test(text)) return 'boolean in YAML 1.1 readers';
  if (/^[-+]?(0|[1-9][0-9_]*)$/.test(text) || /^0o[0-7]+$/.test(text) || /^0x[0-9a-fA-F]+$/.test(text)) return 'number';
  if (/^[-+]?(\.[0-9]+|[0-9][0-9_]*(\.[0-9_]*)?)([eE][-+]?[0-9]+)?$/.test(text)) return 'number';
  if (/^[-+]?\.(inf|Inf|INF)$/.test(text) || /^\.(nan|NaN|NAN)$/.test(text)) return 'number';
  if (/^\d{4}-\d{2}-\d{2}([Tt ].*)?$/.test(text)) return 'date in some readers';
  return 'string';
}

function asString(node) {
  if (!node || node.map || node.list) return null;
  if (node.quoted) return { text: node.value };
  const type = plainType(node.value);
  return type === 'string' ? { text: node.value } : { text: node.value, type };
}

/* ---------------------------------------------------------------- */
/* Links                                                             */
/* ---------------------------------------------------------------- */

function markdownLinks(body) {
  const links = [];
  const lines = body.split('\n');
  let fence = null;
  lines.forEach((line, idx) => {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) {
      if (!fence) fence = f[1];
      else if (line.trim().startsWith(fence)) fence = null;
      return;
    }
    if (fence) return;
    const visible = line.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length));
    const inline = /!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
    let m;
    while ((m = inline.exec(visible))) links.push({ target: m[1], line: idx + 1 });
    const ref = /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/.exec(visible);
    if (ref) links.push({ target: ref[1], line: idx + 1 });
  });
  return links;
}

/* ---------------------------------------------------------------- */
/* Checks                                                            */
/* ---------------------------------------------------------------- */

function checkFolder(folderArg) {
  const folder = resolve(folderArg);
  const errors = [];
  const warnings = [];
  const facts = [];
  const skillPath = resolve(folder, 'SKILL.md');

  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    return { folder, errors: ['not a folder'], warnings, facts };
  }
  if (!existsSync(skillPath)) return { folder, errors: ['SKILL.md is missing'], warnings, facts };

  const text = readFileSync(skillPath, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split('\n');
  if (lines[0].trim() !== '---') {
    errors.push('SKILL.md must start with a "---" line that opens the YAML frontmatter');
    return { folder, errors, warnings, facts };
  }
  const close = lines.findIndex((l, k) => k > 0 && l.trim() === '---');
  if (close < 0) {
    errors.push('the frontmatter has no closing "---" line');
    return { folder, errors, warnings, facts };
  }

  let fm = {};
  try {
    fm = parseYaml(lines.slice(1, close).join('\n'), 2);
  } catch (err) {
    errors.push(`frontmatter: ${err instanceof YamlError ? err.message : String(err)}`);
  }

  for (const key of Object.keys(fm)) {
    if (!KNOWN_KEYS.has(key)) errors.push(`frontmatter: unknown field "${key}" (allowed: ${[...KNOWN_KEYS].join(', ')})`);
  }

  // name
  const name = asString(fm.name);
  if (!fm.name) errors.push('name is required');
  else if (!name) errors.push('name must be a single string');
  else {
    if (name.type) errors.push(`name "${name.text}" would be read as a ${name.type}`);
    if (name.text.length < 1 || name.text.length > LIMITS.name) errors.push(`name must be 1 to ${LIMITS.name} characters (it is ${name.text.length})`);
    if (!NAME_RE.test(name.text)) {
      errors.push(`name "${name.text}" may hold only lowercase letters, digits and single hyphens, not at the start or end`);
    }
    const folderName = basename(folder);
    if (name.text !== folderName) errors.push(`name "${name.text}" must match the folder name "${folderName}"`);
    facts.push(`name: ${name.text}`);
  }

  // description
  const desc = asString(fm.description);
  if (!fm.description) errors.push('description is required');
  else if (!desc) errors.push('description must be a single string');
  else {
    if (desc.type) errors.push(`description would be read as a ${desc.type}. Quote it`);
    const len = desc.text.trim().length;
    if (len === 0) errors.push('description is empty');
    if (len > LIMITS.description) errors.push(`description is ${len} characters, over the limit of ${LIMITS.description}`);
    if (/<[a-z/][^>]*>/i.test(desc.text)) warnings.push('description holds something that looks like an HTML or XML tag');
    facts.push(`description: ${len} of ${LIMITS.description} characters`);
  }

  // license
  if (fm.license !== undefined) {
    const lic = asString(fm.license);
    if (!lic || lic.type) errors.push('license must be a string');
    else facts.push(`license: ${lic.text}`);
  }

  // compatibility
  if (fm.compatibility !== undefined) {
    const comp = asString(fm.compatibility);
    if (!comp || comp.type) errors.push('compatibility must be a string');
    else {
      const len = comp.text.trim().length;
      if (len === 0) errors.push('compatibility is empty: leave the field out instead');
      if (len > LIMITS.compatibility) errors.push(`compatibility is ${len} characters, over the limit of ${LIMITS.compatibility}`);
      facts.push(`compatibility: ${len} of ${LIMITS.compatibility} characters`);
    }
  }

  // metadata: string keys to string values
  if (fm.metadata !== undefined) {
    if (!fm.metadata.map) errors.push('metadata must be a map of string keys to string values');
    else {
      for (const [key, node] of Object.entries(fm.metadata.map)) {
        const v = asString(node);
        if (!v) errors.push(`metadata.${key} must be a string, not a list or a map`);
        else if (v.type) errors.push(`metadata.${key} "${v.text}" would be read as a ${v.type}. Quote it`);
      }
      facts.push(`metadata: ${Object.keys(fm.metadata.map).length} entries`);
    }
  }

  // allowed-tools (experimental in the spec)
  if (fm['allowed-tools'] !== undefined) {
    const tools = asString(fm['allowed-tools']);
    if (!tools || tools.type) errors.push('allowed-tools must be a space-separated string');
  }

  // size
  const body = lines.slice(close + 1).join('\n');
  const lineCount = text.endsWith('\n') ? lines.length - 1 : lines.length;
  const tokens = Math.round(text.length / 4);
  if (lineCount >= LIMITS.lines) errors.push(`SKILL.md has ${lineCount} lines. Keep it under ${LIMITS.lines}`);
  if (tokens > LIMITS.tokens) warnings.push(`SKILL.md is about ${tokens} tokens (characters / 4). Aim for about ${LIMITS.tokens}`);
  facts.push(`SKILL.md: ${lineCount} lines, about ${tokens} tokens`);

  // relative links
  let checked = 0;
  for (const { target, line } of markdownLinks(body)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('//')) continue;
    checked++;
    const where = `SKILL.md line ${close + 1 + line}`;
    const clean = decodeURIComponent(target.split('#')[0].split('?')[0]);
    if (clean.startsWith('/')) {
      errors.push(`${where}: "${target}" is an absolute path. Use a path relative to the skill folder`);
      continue;
    }
    const abs = resolve(dirname(skillPath), clean);
    const rel = relative(folder, abs);
    if (rel.startsWith('..') || rel === '') {
      errors.push(`${where}: "${target}" points outside the skill folder`);
      continue;
    }
    if (!existsSync(abs)) {
      errors.push(`${where}: "${target}" does not exist`);
      continue;
    }
    if (rel.split(sep).length > 2) warnings.push(`${where}: "${target}" is more than one folder deep. Keep references one level deep`);
  }
  facts.push(`relative links: ${checked} checked`);

  // agents/openai.yaml (read by Codex), when present
  const openai = resolve(folder, 'agents', 'openai.yaml');
  if (existsSync(openai)) {
    try {
      const doc = parseYaml(readFileSync(openai, 'utf8'));
      const iface = doc.interface?.map;
      if (!iface) errors.push('agents/openai.yaml: "interface" must be a map');
      else {
        for (const key of ['display_name', 'short_description', 'default_prompt']) {
          const v = asString(iface[key]);
          if (iface[key] !== undefined && (!v || v.type)) errors.push(`agents/openai.yaml: interface.${key} must be a string`);
        }
        const color = asString(iface.brand_color);
        if (iface.brand_color !== undefined && !(color && /^#[0-9a-fA-F]{6}$/.test(color.text))) {
          errors.push('agents/openai.yaml: interface.brand_color must be a hex color such as "#FF7A59"');
        }
      }
      const policy = doc.policy?.map;
      if (policy?.allow_implicit_invocation !== undefined) {
        const v = policy.allow_implicit_invocation;
        if (v.quoted || !/^(true|false)$/.test(v.value)) {
          errors.push('agents/openai.yaml: policy.allow_implicit_invocation must be true or false');
        }
      }
      facts.push('agents/openai.yaml: read');
    } catch (err) {
      errors.push(`agents/openai.yaml: ${err instanceof YamlError ? err.message : String(err)}`);
    }
  }

  return { folder, errors, warnings, facts };
}

const args = process.argv.slice(2);
if (!args.length) {
  console.error('Usage: node scripts/validate-skill.mjs <skill folder> [more folders]');
  process.exit(2);
}

let failed = 0;
for (const arg of args) {
  const { folder, errors, warnings, facts } = checkFolder(arg);
  console.log(`${errors.length ? 'FAIL' : 'PASS'}  ${folder}`);
  for (const f of facts) console.log(`      ${f}`);
  for (const e of errors) console.log(`  error  ${e}`);
  for (const w of warnings) console.log(`  warn   ${w}`);
  if (errors.length) failed++;
}
process.exit(failed ? 1 : 0);
