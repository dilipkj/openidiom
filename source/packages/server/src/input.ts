/**
 * Reading and checking what a client sends. The body is read with a byte cap, and a PlanInput is
 * rebuilt field by field: wrong types are refused, unknown fields (a prompt, a role) are dropped,
 * and long lists are cut to the server's caps.
 */
import { MAX_POINTS, SLATE_CAPS, SLATE_KINDS } from './engine';
import type { ControlInfo, PageInfo, Passage, PlanInput, PointedAt, PointerMiss, SlateKind, Snapshot, Turn } from './engine';

/** More controls than one prompt holds may come in: buildPrompt keeps the ones the ask is about. */
export const CAPS = { ask: 400, pages: 60, controls: 200, passages: 800, history: 10, hop: 10 } as const;

const KINDS: ControlInfo['kind'][] = ['field', 'choice', 'toggle', 'button'];
const RISKS: ControlInfo['risk'][] = ['runs', 'asks', 'clickOnly'];

export type BodyRead = { ok: true; text: string } | { ok: false; status: 400 | 413; message: string };

export async function readBody(req: Request, limit: number): Promise<BodyRead> {
  const tooLarge: BodyRead = { ok: false, status: 413, message: `The body is larger than ${Math.round(limit / 1024)} KB.` };
  const declared = Number(req.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > limit) return tooLarge;
  if (!req.body) return { ok: true, text: '' };
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return tooLarge;
      }
      parts.push(value);
    }
  } catch {
    return { ok: false, status: 400, message: 'The body could not be read.' };
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, status: 400, message: 'The body is not UTF-8 text.' };
  }
}

class Invalid extends Error {}

function fail(message: string): never {
  throw new Invalid(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  return isRecord(value) ? value : fail(`${where} must be an object.`);
}

function list(value: unknown, where: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${where} must be a list.`);
}

function text(value: unknown, where: string, max: number): string {
  if (typeof value !== 'string') fail(`${where} must be text.`);
  if (value.length > max) fail(`${where} is longer than ${max} characters.`);
  return value;
}

function maybeText(value: unknown, where: string, max: number): string | undefined {
  return value === undefined || value === null ? undefined : text(value, where, max);
}

function id(value: unknown, where: string, max = 80): string {
  const s = text(value, where, max).trim();
  return s || fail(`${where} is empty.`);
}

function texts(value: unknown, where: string, maxItems: number, maxLength: number): string[] {
  const items = list(value, where);
  if (items.length > maxItems) fail(`${where} has more than ${maxItems} entries.`);
  return items.map((item, i) => text(item, `${where}[${i}]`, maxLength));
}

/** Leaves out the keys whose value is undefined, so the rebuilt object has only what was sent. */
function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}

/** Which page some words were on, for the policy to look at. */
function pageRef(value: unknown, where: string): Pick<PageInfo, 'id' | 'url'> {
  const p = record(value, where);
  return compact({ id: id(p.id, `${where}.id`), url: maybeText(p.url, `${where}.url`, 2000) });
}

function page(value: unknown, where: string): PageInfo {
  const p = record(value, where);
  const loaded = p.loaded;
  if (loaded !== undefined && loaded !== null && typeof loaded !== 'boolean') fail(`${where}.loaded must be true or false.`);
  return compact({
    id: id(p.id, `${where}.id`),
    name: text(p.name, `${where}.name`, 300),
    about: maybeText(p.about, `${where}.about`, 600),
    url: maybeText(p.url, `${where}.url`, 2000),
    aliases: p.aliases === undefined || p.aliases === null ? undefined : texts(p.aliases, `${where}.aliases`, 20, 80),
    loaded: typeof loaded === 'boolean' ? loaded : undefined,
    ahead: p.ahead === true ? true : undefined,
  });
}

function passage(value: unknown, where: string): Passage {
  const p = record(value, where);
  const bias = p.bias;
  if (bias !== undefined && bias !== null && (typeof bias !== 'number' || !Number.isFinite(bias))) fail(`${where}.bias must be a number.`);
  return compact({
    id: id(p.id, `${where}.id`, 40),
    page: id(p.page, `${where}.page`),
    text: text(p.text, `${where}.text`, 20_000),
    heading: maybeText(p.heading, `${where}.heading`, 300),
    bias: typeof bias === 'number' ? bias : undefined,
  });
}

function control(value: unknown, where: string): ControlInfo {
  const c = record(value, where);
  const kind = c.kind as ControlInfo['kind'];
  const risk = c.risk as ControlInfo['risk'];
  if (!KINDS.includes(kind)) fail(`${where}.kind must be one of ${KINDS.join(', ')}.`);
  if (!RISKS.includes(risk)) fail(`${where}.risk must be one of ${RISKS.join(', ')}.`);
  return compact({
    id: id(c.id, `${where}.id`),
    page: id(c.page, `${where}.page`),
    kind,
    label: text(c.label, `${where}.label`, 300),
    about: maybeText(c.about, `${where}.about`, 600),
    intent: maybeText(c.intent, `${where}.intent`, 60),
    options: c.options === undefined || c.options === null ? undefined : texts(c.options, `${where}.options`, 100, 200),
    risk,
    value: maybeText(c.value, `${where}.value`, 2000),
    notReady: maybeText(c.notReady, `${where}.notReady`, 300),
  });
}

function turn(value: unknown, where: string): Turn {
  const t = record(value, where);
  return {
    ask: text(t.ask, `${where}.ask`, 2000),
    said: text(t.said, `${where}.said`, 2000),
    pointed: t.pointed === undefined || t.pointed === null ? [] : texts(t.pointed, `${where}.pointed`, 40, 40),
    ...(t.about === undefined || t.about === null ? {} : { about: texts(t.about, `${where}.about`, MAX_POINTS, 600) }),
    ...(t.on === undefined || t.on === null ? {} : { on: pageRef(t.on, `${where}.on`) }),
    ...(t.slate === undefined || t.slate === null ? {} : { slate: text(t.slate, `${where}.slate`, 200) }),
  };
}

function miss(value: unknown, where: string): PointerMiss {
  const m = record(value, where);
  return { chunk: text(m.chunk, `${where}.chunk`, 40), quote: text(m.quote, `${where}.quote`, 600) };
}

function slates(value: unknown): Snapshot['slates'] {
  if (value === undefined || value === null) return undefined;
  const s = record(value, 'snapshot.slates');
  if (s.open === undefined || s.open === null) return {};
  const where = 'snapshot.slates.open';
  const open = record(s.open, where);
  const blocks = list(open.blocks, `${where}.blocks`)
    .slice(0, SLATE_CAPS.blocks)
    .map((raw, i) => {
      const at = `${where}.blocks[${i}]`;
      const b = record(raw, at);
      const kind = b.kind as SlateKind;
      if (!SLATE_KINDS.includes(kind)) fail(`${at}.kind must be one of ${SLATE_KINDS.join(', ')}.`);
      return compact({
        id: id(b.id, `${at}.id`, 20),
        kind,
        title: text(b.title, `${at}.title`, 200),
        columns: texts(b.columns, `${at}.columns`, SLATE_CAPS.columns, 80),
        hidden: b.hidden === undefined || b.hidden === null ? undefined : texts(b.hidden, `${at}.hidden`, SLATE_CAPS.columns, 80),
        sort: maybeText(b.sort, `${at}.sort`, 80),
        group: maybeText(b.group, `${at}.group`, 80),
        chunks: texts(b.chunks, `${at}.chunks`, SLATE_CAPS.rows, 40),
        only: b.only === undefined || b.only === null ? undefined : texts(b.only, `${at}.only`, SLATE_CAPS.rows, 40),
      });
    });
  const notes =
    s.notes === undefined || s.notes === null
      ? undefined
      : list(s.notes, 'snapshot.slates.notes')
          .slice(0, SLATE_CAPS.send)
          .map((raw, i) => {
            const at = `snapshot.slates.notes[${i}]`;
            const n = record(raw, at);
            if (typeof n.n !== 'number' || !Number.isInteger(n.n)) fail(`${at}.n must be a whole number.`);
            return compact({
              n: n.n,
              block: maybeText(n.block, `${at}.block`, 20),
              passage: maybeText(n.passage, `${at}.passage`, 40),
              about: text(n.about, `${at}.about`, 400),
              text: text(n.text, `${at}.text`, SLATE_CAPS.note * 2),
              from: maybeText(n.from, `${at}.from`, 80),
            });
          });
  return compact({ open: compact({ id: id(open.id, `${where}.id`), title: text(open.title, `${where}.title`, 200), ...(open.closed === true ? { closed: true } : {}), ask: maybeText(open.ask, `${where}.ask`, 400), blocks }), notes });
}

function snapshot(value: unknown): Snapshot {
  const s = record(value, 'snapshot');
  const current = id(s.page, 'snapshot.page');

  let pages = list(s.pages, 'snapshot.pages').map((p, i) => page(p, `snapshot.pages[${i}]`));
  if (pages.length > CAPS.pages) {
    const here = pages.find((p) => p.id === current);
    pages = pages.slice(0, CAPS.pages);
    if (here && !pages.includes(here)) pages[pages.length - 1] = here;
  }
  const passages = list(s.passages, 'snapshot.passages')
    .slice(0, CAPS.passages)
    .map((p, i) => passage(p, `snapshot.passages[${i}]`));
  const controls = list(s.controls, 'snapshot.controls')
    .slice(0, CAPS.controls)
    .map((c, i) => control(c, `snapshot.controls[${i}]`));

  let selection: Snapshot['selection'];
  if (s.selection !== undefined && s.selection !== null) {
    const sel = record(s.selection, 'snapshot.selection');
    selection = compact({ passage: maybeText(sel.passage, 'snapshot.selection.passage', 40), text: text(sel.text, 'snapshot.selection.text', 4000) });
  }

  const pointedAt = (v: unknown, where: string): PointedAt => {
    const pt = record(v, where);
    return compact({
      passage: maybeText(pt.passage, `${where}.passage`, 40),
      control: maybeText(pt.control, `${where}.control`, 80),
      block: maybeText(pt.block, `${where}.block`, 20),
      column: maybeText(pt.column, `${where}.column`, 80),
      text: text(pt.text, `${where}.text`, 2000),
      loose: pt.loose === true ? true : undefined,
      on: pt.on === undefined || pt.on === null ? undefined : pageRef(pt.on, `${where}.on`),
    });
  };
  const point = s.point === undefined || s.point === null ? undefined : pointedAt(s.point, 'snapshot.point');
  const also = !point || s.also === undefined || s.also === null ? [] : list(s.also, 'snapshot.also').slice(0, MAX_POINTS - 1).map((p, i) => pointedAt(p, `snapshot.also[${i}]`));

  return compact({
    app: maybeText(s.app, 'snapshot.app', 300),
    page: current,
    title: maybeText(s.title, 'snapshot.title', 300),
    url: maybeText(s.url, 'snapshot.url', 2000),
    lang: maybeText(s.lang, 'snapshot.lang', 35),
    pages,
    passages,
    controls,
    inView: s.inView === undefined || s.inView === null ? undefined : texts(s.inView, 'snapshot.inView', 2000, 40),
    selection,
    point,
    also: also.length ? also : undefined,
    slates: slates(s.slates),
  });
}

/** A clean PlanInput, or the first thing wrong with the body, in one sentence. */
export function parsePlanInput(body: unknown): { ok: true; input: PlanInput } | { ok: false; message: string } {
  try {
    const b = record(body, 'The body');
    const ask = text(b.ask, 'ask', 10_000).trim();
    if (!ask) fail('ask is empty.');
    if (ask.length > CAPS.ask) fail(`The ask is longer than ${CAPS.ask} characters.`);

    let hop = 0;
    if (b.hop !== undefined && b.hop !== null) {
      if (typeof b.hop !== 'number' || !Number.isInteger(b.hop) || b.hop < 0 || b.hop > CAPS.hop) fail(`hop must be a whole number from 0 to ${CAPS.hop}.`);
      hop = b.hop;
    }
    const history =
      b.history === undefined || b.history === null
        ? []
        : list(b.history, 'history')
            .slice(-CAPS.history)
            .map((t, i) => turn(t, `history[${i}]`));
    const retry = b.retry === undefined || b.retry === null ? undefined : list(b.retry, 'retry').slice(0, 3).map((m, i) => miss(m, `retry[${i}]`));
    // The role is checked for type but not kept: on the server a role comes from the server's own auth.
    maybeText(b.role, 'role', 60);

    return {
      ok: true,
      input: compact({ ask, snapshot: snapshot(b.snapshot), history, hop, today: maybeText(b.today, 'today', 60), retry }),
    };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, message: err.message };
    throw err;
  }
}
