import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { ControlInfo, Passage } from './sdk';
import type { FixtureFile, LoadedFixture } from './types';

/** A problem with the setup (a file, a flag, a key), as opposed to a failed ask. The CLI exits 2 on it. */
export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readJSON(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new SetupError(`Cannot read the ${what} at ${path}.`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new SetupError(`The ${what} at ${path} is not valid JSON: ${(err as Error).message}`);
  }
}

/**
 * Turns a fixture file into pages, passages and controls. Passage ids are the page prefix plus a
 * running number in document order across the page's sections, the same rule the sample app uses.
 */
export function parseFixture(raw: unknown, path: string): LoadedFixture {
  const where = `fixture ${path}`;
  if (!isRecord(raw) || !Array.isArray(raw.pages)) throw new SetupError(`The ${where} needs a "pages" list.`);
  const file = raw as unknown as FixtureFile;
  const pages: LoadedFixture['pages'] = [];
  const passages: Passage[] = [];
  const pageIds = new Set<string>();
  const passageIds = new Set<string>();
  const prefixes = new Map<string, string>();

  for (const [i, page] of file.pages.entries()) {
    if (!isRecord(page) || typeof page.id !== 'string' || !page.id.trim()) throw new SetupError(`Page ${i + 1} in the ${where} needs an id.`);
    const id = page.id.trim();
    if (pageIds.has(id)) throw new SetupError(`Page id "${id}" appears twice in the ${where}.`);
    pageIds.add(id);
    const prefix = (typeof page.prefix === 'string' && page.prefix.trim() ? page.prefix.trim() : id.slice(0, 1)).toUpperCase();
    const owner = prefixes.get(prefix);
    if (owner) throw new SetupError(`Pages "${owner}" and "${id}" share the passage prefix "${prefix}" in the ${where}. Give each page its own prefix.`);
    prefixes.set(prefix, id);
    pages.push({
      id,
      name: typeof page.name === 'string' && page.name ? page.name : id,
      ...(typeof page.about === 'string' ? { about: page.about } : {}),
      ...(Array.isArray(page.aliases) ? { aliases: page.aliases.filter((a): a is string => typeof a === 'string') } : {}),
      ...(typeof page.url === 'string' ? { url: page.url } : {}),
      ...(typeof page.title === 'string' ? { title: page.title } : {}),
    });
    let n = 0;
    for (const section of Array.isArray(page.sections) ? page.sections : []) {
      if (!isRecord(section) || !Array.isArray(section.passages)) continue;
      for (const item of section.passages) {
        n++;
        const text = typeof item === 'string' ? item : isRecord(item) && typeof item.text === 'string' ? item.text : '';
        const given = isRecord(item) && typeof item.id === 'string' && item.id.trim() ? item.id.trim().toUpperCase() : '';
        const pid = given || `${prefix}${n}`;
        if (!text.trim()) throw new SetupError(`Passage ${pid} in the ${where} has no text.`);
        if (passageIds.has(pid)) throw new SetupError(`Passage id ${pid} appears twice in the ${where}.`);
        passageIds.add(pid);
        passages.push({ id: pid, page: id, text, ...(typeof section.heading === 'string' ? { heading: section.heading } : {}) });
      }
    }
  }
  if (!pages.length) throw new SetupError(`The ${where} has no pages.`);

  const controls: ControlInfo[] = [];
  for (const [i, c] of (Array.isArray(file.controls) ? file.controls : []).entries()) {
    if (!isRecord(c) || typeof c.id !== 'string' || typeof c.page !== 'string' || typeof c.kind !== 'string') {
      throw new SetupError(`Control ${i + 1} in the ${where} needs an id, a page and a kind.`);
    }
    if (!pageIds.has(c.page)) throw new SetupError(`Control "${c.id}" in the ${where} sits on page "${c.page}", which the fixture does not have.`);
    if (c.risk !== 'runs' && c.risk !== 'asks' && c.risk !== 'clickOnly') {
      throw new SetupError(`Control "${c.id}" in the ${where} needs a risk of runs, asks or clickOnly.`);
    }
    controls.push({ ...(c as unknown as ControlInfo) });
  }

  return {
    path,
    name: basename(path),
    ...(typeof file.app === 'string' ? { app: file.app } : {}),
    ...(typeof file.today === 'string' ? { today: file.today } : {}),
    ...(typeof file.lang === 'string' ? { lang: file.lang } : {}),
    pages,
    passages,
    controls,
    ...(file.policy !== undefined ? { policy: file.policy } : {}),
  };
}

export function loadFixture(path: string): LoadedFixture {
  return parseFixture(readJSON(path, 'app fixture'), path);
}
