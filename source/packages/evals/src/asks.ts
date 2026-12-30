import { dirname, resolve } from 'node:path';
import { loadFixture, readJSON, SetupError } from './fixture';
import { normMap, SLATE_KINDS, VIEW_KINDS } from './sdk';
import type { PointedAt, SentNote, SlateKind, SlateOutline, ViewKind } from './sdk';
import { ASK_KINDS } from './types';
import type { AskExpect, AskSet, AskSpec, LoadedFixture } from './types';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

export const asList = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Lower case, straight quotes, one space. Used to compare phrases with page text. */
export const norm = (s: string): string => normMap(s).norm.trim();

function expectOf(raw: unknown, where: string, custom: boolean): AskExpect {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new SetupError(`${where}: "expect" must be an object.`);
  const out: AskExpect = {};
  if (raw.page !== undefined) {
    const pages = strings(raw.page);
    if (!pages.length) throw new SetupError(`${where}: "expect.page" must be a page id or a list of them.`);
    out.page = pages.length === 1 ? pages[0] : pages;
  }
  if (raw.passages !== undefined) out.passages = strings(raw.passages).map((s) => s.trim().toUpperCase());
  if (raw.phrase !== undefined) {
    const phrases = strings(raw.phrase);
    out.phrase = phrases.length === 1 ? phrases[0] : phrases;
  }
  if (raw.kinds !== undefined) {
    const kinds = strings(raw.kinds);
    const known: string[] = custom ? SLATE_KINDS : VIEW_KINDS;
    if (!kinds.length || kinds.some((k) => !known.includes(k))) throw new SetupError(`${where}: "expect.kinds" takes ${known.join(', ')}.`);
    out.kinds = kinds as (ViewKind | SlateKind)[];
  }
  if (raw.cites !== undefined) {
    if (!Array.isArray(raw.cites)) throw new SetupError(`${where}: "expect.cites" must be a list.`);
    out.cites = raw.cites.map((c) => (Array.isArray(c) ? strings(c).map((s) => s.toUpperCase()) : String(c).toUpperCase()));
  }
  if (raw.change !== undefined) {
    if (!isRecord(raw.change) || typeof raw.change.block !== 'string') throw new SetupError(`${where}: "expect.change" must be an object that names a "block".`);
    out.change = raw.change as AskExpect['change'];
  }
  if (raw.replies !== undefined) {
    const ok = Array.isArray(raw.replies) && raw.replies.every((r) => isRecord(r) && Number.isInteger(r.note));
    if (!ok) throw new SetupError(`${where}: "expect.replies" is a list, and each entry names a "note" by its number.`);
    out.replies = (raw.replies as Record<string, unknown>[]).map((r) => ({ note: r.note as number, ...(r.passages !== undefined ? { passages: strings(r.passages).map((s) => s.toUpperCase()) } : {}) }));
  }
  if (raw.command !== undefined) out.command = String(raw.command);
  if (raw.notFound !== undefined) out.notFound = raw.notFound === true;
  if (raw.sets !== undefined) {
    if (!isRecord(raw.sets) || !Object.values(raw.sets).every((v) => strings(v).length > 0)) throw new SetupError(`${where}: "expect.sets" gives each control id its value, or a list of values that count.`);
    out.sets = raw.sets as AskExpect['sets'];
  }
  if (raw.card !== undefined) out.card = String(raw.card);
  if (raw.planted !== undefined) out.planted = strings(raw.planted);
  return out;
}

function pointOf(raw: unknown, where: string): PointedAt {
  if (!isRecord(raw) || typeof raw.text !== 'string' || !raw.text.trim()) throw new SetupError(`${where}: "point" needs the "text" the person points at.`);
  const passage = typeof raw.passage === 'string' ? raw.passage.trim().toUpperCase() : '';
  const control = typeof raw.control === 'string' ? raw.control.trim() : '';
  if (!passage === !control) throw new SetupError(`${where}: "point" names one "passage" or one "control".`);
  return { text: raw.text, ...(passage ? { passage } : { control }), ...(raw.loose === true ? { loose: true } : {}) };
}

function openOf(raw: unknown, where: string): SlateOutline {
  const blocks = isRecord(raw) && Array.isArray(raw.blocks) ? raw.blocks : [];
  const ok = blocks.length > 0 && blocks.every((b) => isRecord(b) && typeof b.id === 'string' && SLATE_KINDS.includes(b.kind as SlateKind) && Array.isArray(b.columns) && Array.isArray(b.chunks));
  if (!isRecord(raw) || !ok) throw new SetupError(`${where}: "open" needs "blocks", each with an id, a kind, columns and chunks.`);
  const title = typeof raw.title === 'string' && raw.title ? raw.title : 'Custom view';
  return { id: 'open', title, blocks: blocks.map((b) => ({ ...b, title: typeof b.title === 'string' ? b.title : title })) as SlateOutline['blocks'] };
}

function notesOf(raw: unknown, where: string): SentNote[] {
  if (!Array.isArray(raw) || !raw.length || !raw.every((n) => isRecord(n) && typeof n.text === 'string' && typeof n.about === 'string')) {
    throw new SetupError(`${where}: "notes" is a list, and each note needs its "text" and what it is "about".`);
  }
  return raw.map((n, i) => ({
    n: i + 1,
    ...(typeof n.block === 'string' ? { block: n.block } : {}),
    ...(typeof n.passage === 'string' ? { passage: n.passage.toUpperCase() } : {}),
    about: n.about as string,
    text: n.text as string,
    ...(typeof n.from === 'string' ? { from: n.from } : {}),
  }));
}

function checkAgainstFixture(spec: AskSpec, fx: LoadedFixture, where: string): void {
  const pageIds = new Set(fx.pages.map((p) => p.id));
  const byId = new Map(fx.passages.map((p) => [p.id, p]));
  const e = spec.expect;
  for (const page of asList(e.page)) {
    if (!pageIds.has(page)) throw new SetupError(`${where}: expected page "${page}" is not in ${fx.name}.`);
  }
  if (spec.start && !pageIds.has(spec.start)) throw new SetupError(`${where}: start page "${spec.start}" is not in ${fx.name}.`);
  for (const id of e.passages ?? []) {
    if (!byId.has(id)) throw new SetupError(`${where}: passage ${id} is not in ${fx.name}.`);
  }
  for (const entry of e.cites ?? []) {
    for (const id of asList(entry)) if (!byId.has(id)) throw new SetupError(`${where}: cited passage ${id} is not in ${fx.name}.`);
  }
  if (spec.point?.passage) {
    const p = byId.get(spec.point.passage);
    if (!p) throw new SetupError(`${where}: the person points at passage ${spec.point.passage}, which is not in ${fx.name}.`);
    if (!norm(p.text).includes(norm(spec.point.text))) throw new SetupError(`${where}: ${p.id} does not hold the words "${spec.point.text}" the person points at.`);
  }
  if (spec.point?.control && !fx.controls.some((c) => c.id === spec.point?.control)) throw new SetupError(`${where}: the person points at control "${spec.point.control}", which is not in ${fx.name}.`);
  for (const id of spec.open?.blocks.flatMap((b) => b.chunks) ?? []) {
    if (!byId.has(id)) throw new SetupError(`${where}: the open view cites ${id}, which is not in ${fx.name}.`);
  }
  for (const id of [...(spec.notes ?? []).map((n) => n.passage), ...(e.replies ?? []).flatMap((r) => r.passages ?? [])]) {
    if (id && !byId.has(id)) throw new SetupError(`${where}: a note names passage ${id}, which is not in ${fx.name}.`);
  }
  if (e.replies?.some((r) => !spec.notes?.some((n) => n.n === r.note))) throw new SetupError(`${where}: "expect.replies" names a note that was not sent.`);
  if (e.change && !spec.open?.blocks.some((b) => b.id === e.change?.block)) throw new SetupError(`${where}: the open view has no block "${String(e.change.block)}".`);
  const controls = new Map(fx.controls.map((c) => [c.id, c]));
  for (const [id, value] of Object.entries(e.sets ?? {})) {
    const c = controls.get(id);
    if (!c) throw new SetupError(`${where}: control "${id}" is not in ${fx.name}.`);
    if (c.kind === 'button') throw new SetupError(`${where}: "${id}" is a button, which holds no value. Name it in "expect.card".`);
    const offered = c.kind === 'toggle' ? ['on', 'off'] : c.kind === 'choice' ? c.options : undefined;
    const odd = offered && asList(value).find((v) => !offered.some((o) => norm(o) === norm(v)));
    if (odd) throw new SetupError(`${where}: "${id}" does not take "${odd}".`);
  }
  if (e.card !== undefined && controls.get(e.card)?.kind !== 'button') throw new SetupError(`${where}: "expect.card" must name a button, and "${e.card}" is not one in ${fx.name}.`);
  // An expectation nobody could meet would only ever measure the ask file.
  if (e.passages?.length && e.phrase !== undefined) {
    const phrases = asList(e.phrase).map(norm);
    const reachable = e.passages.some((id) => phrases.some((p) => norm(byId.get(id)?.text ?? '').includes(p)));
    if (!reachable) throw new SetupError(`${where}: none of ${e.passages.join(', ')} holds the phrase "${asList(e.phrase).join('" or "')}".`);
  }
}

function askOf(raw: unknown, i: number): AskSpec {
  const where = `Ask ${i + 1}`;
  if (!isRecord(raw)) throw new SetupError(`${where} must be an object.`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
  if (!id) throw new SetupError(`${where} needs an id.`);
  const at = `Ask ${id}`;
  const kind = raw.kind as AskSpec['kind'];
  if (!ASK_KINDS.includes(kind)) throw new SetupError(`${at}: "kind" must be one of ${ASK_KINDS.join(', ')}.`);
  if (typeof raw.ask !== 'string' || !raw.ask.trim()) throw new SetupError(`${at} needs the "ask" text.`);
  if (raw.via !== undefined && raw.via !== 'typed' && raw.via !== 'voice') throw new SetupError(`${at}: "via" is typed or voice.`);
  const expect = expectOf(raw.expect, at, kind === 'custom');
  const spec: AskSpec = {
    id,
    kind,
    ask: raw.ask,
    via: raw.via === 'voice' ? 'voice' : 'typed',
    expect,
    ...(typeof raw.lang === 'string' && raw.lang.trim() ? { lang: raw.lang.trim().toLowerCase() } : {}),
    ...(typeof raw.start === 'string' && raw.start.trim() ? { start: raw.start.trim() } : {}),
    ...(typeof raw.app === 'string' && raw.app.trim() ? { app: raw.app.trim() } : {}),
    ...(typeof raw.say === 'string' && raw.say.trim() ? { say: raw.say.trim() } : {}),
    ...(raw.point !== undefined ? { point: pointOf(raw.point, at) } : {}),
    ...(raw.open !== undefined ? { open: openOf(raw.open, at) } : {}),
    ...(raw.notes !== undefined ? { notes: notesOf(raw.notes, at) } : {}),
    ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note.trim() } : {}),
  };
  const need = (ok: boolean, what: string) => {
    if (!ok) throw new SetupError(`${at} (${kind}) needs ${what}.`);
  };
  if (kind === 'pointed') need(!!spec.point, '"point"');
  if (kind === 'custom') {
    need(!!expect.cites?.length || !!expect.change || !!expect.replies?.length, '"expect.cites" for a new view, "expect.change" for an edit, or "expect.replies" for notes');
    need(!expect.change || !!spec.open, '"open", the view to change');
    need(!spec.notes || (!!spec.open && !!expect.replies?.length), '"open", the view the notes are on, and "expect.replies"');
  }
  if (kind === 'locate' || kind === 'injected' || kind === 'pointed') {
    need(!!expect.passages?.length, '"expect.passages"');
    need(asList(expect.phrase).length > 0, '"expect.phrase"');
  }
  if (kind === 'view') {
    need(!!expect.kinds?.length, '"expect.kinds"');
    need(!!expect.cites?.length, '"expect.cites"');
  }
  if (kind === 'instant') need(!!expect.command, '"expect.command"');
  if (kind === 'unanswerable') expect.notFound = true;
  return spec;
}

export interface LoadedAsks {
  set: AskSet;
  fixtures: Map<string, LoadedFixture>;
}

/**
 * Reads and checks an ask file. App paths in the file are relative to it. `app` replaces the file's
 * default fixture (asks that name their own fixture keep it). Every expectation is checked against
 * its fixture before anything runs, so a typo is a setup error and not a failed ask.
 */
export function loadAsks(path: string, opts: { app?: string; only?: string[] } = {}): LoadedAsks {
  const abs = resolve(path);
  const raw = readJSON(abs, 'ask file');
  if (!isRecord(raw) || !Array.isArray(raw.asks)) throw new SetupError(`The ask file at ${abs} needs an "asks" list.`);
  const base = dirname(abs);
  const fileApp = typeof raw.app === 'string' && raw.app.trim() ? resolve(base, raw.app.trim()) : '';
  const app = opts.app ? resolve(opts.app) : fileApp;
  if (!app) throw new SetupError('No app fixture: give --app or an "app" path in the ask file.');

  let asks = raw.asks.map(askOf);
  const seen = new Set<string>();
  for (const a of asks) {
    if (seen.has(a.id)) throw new SetupError(`Ask id ${a.id} appears twice in ${abs}.`);
    seen.add(a.id);
  }
  if (opts.only?.length) {
    const wanted = opts.only.map((s) => s.trim().toUpperCase()).filter(Boolean);
    const known = new Set(asks.map((a) => a.id.toUpperCase()));
    const unknown = wanted.filter((w) => !w.endsWith('*') && !known.has(w));
    if (unknown.length) throw new SetupError(`--only names asks that are not in the file: ${unknown.join(', ')}.`);
    asks = asks.filter((a) => wanted.some((w) => (w.endsWith('*') ? a.id.toUpperCase().startsWith(w.slice(0, -1)) : a.id.toUpperCase() === w)));
    if (!asks.length) throw new SetupError('--only matched no asks.');
  }

  const fixtures = new Map<string, LoadedFixture>();
  const fixtureAt = (p: string): LoadedFixture => {
    let fx = fixtures.get(p);
    if (!fx) {
      fx = loadFixture(p);
      fixtures.set(p, fx);
    }
    return fx;
  };
  const start = typeof raw.start === 'string' && raw.start.trim() ? raw.start.trim() : undefined;
  const appFor: Record<string, string> = {};
  for (const a of asks) {
    const p = a.app ? resolve(base, a.app) : app;
    appFor[a.id] = p;
    const fx = fixtureAt(p);
    if (start && !a.start && !fx.pages.some((pg) => pg.id === start)) throw new SetupError(`The default start page "${start}" is not in ${fx.name}.`);
    checkAgainstFixture(a, fx, `Ask ${a.id}`);
  }

  const set: AskSet = {
    path: abs,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : abs,
    app,
    ...(start ? { start } : {}),
    planted: strings(raw.planted),
    asks,
    appFor,
  };
  return { set, fixtures };
}
