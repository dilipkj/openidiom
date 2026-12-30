/**
 * Stand-ins for tests, evals and demos: an app held as data with no DOM, and a provider that streams
 * scripted lines. Both are environment-free, like the rest of the engine.
 */
import { hasTimers } from './host';
import type {
  Allowance,
  AppAdapter,
  ApprovalInfo,
  Box,
  ControlInfo,
  ControlKind,
  PageInfo,
  Passage,
  PlanPrompt,
  PlanRequest,
  PlanResult,
  Provider,
  Risk,
  RunOutcome,
  SavedView,
  ScrollCommand,
  Snapshot,
  TextRange,
} from './types';
import { stableStringify } from './text';

/* ------------------------------------------------------------------ */
/* The app as data                                                     */
/* ------------------------------------------------------------------ */

/** A passage in a fixture: plain text, or an object when it needs its own id or heading. */
export type FixturePassage = string | { text: string; id?: string; heading?: string };

export interface FixtureSection {
  heading?: string;
  passages?: FixturePassage[];
}

export interface FixturePage {
  id: string;
  name?: string;
  about?: string;
  url?: string;
  aliases?: string[];
  /** Page title shown on the page. Defaults to the name. */
  title?: string;
  /** Passage id prefix, such as D for Deals. Derived from the id when missing. */
  prefix?: string;
  sections?: FixtureSection[];
  /** A page with no sections may list its passages directly. */
  passages?: FixturePassage[];
}

export interface FixtureControl {
  id: string;
  page: string;
  kind: string;
  label?: string;
  about?: string;
  intent?: string;
  options?: string[];
  risk?: string;
  value?: string;
  /** Fixed reason the control is not available. Save buttons also report "nothing has changed yet" by themselves. */
  notReady?: string;
}

/** The shape of fixtures/northbeam.json. Loosely typed so another app's JSON of the same shape loads too. */
export interface AppFixture {
  app?: string;
  today?: string;
  pages: FixturePage[];
  controls?: FixtureControl[];
}

export interface MemoryAdapterOptions {
  /** all (default): every page's passages are in each snapshot. current: only the page the person is on; the rest are listed with loaded false. */
  loadedPages?: 'all' | 'current';
  /** Page the person starts on. Default the first page. */
  page?: string;
  /** Base of the page URLs. Default https://<first word of the app>.example */
  baseUrl?: string;
  /** Wait this long inside each adapter call, like a real app. Default 0. */
  delayMs?: number;
  /** How many passages of the current page count as on screen. Default 3. */
  inView?: number;
}

export interface AdapterCall {
  fn: string;
  args: unknown[];
}

export interface MemoryMark {
  kind: 'highlight' | 'ink';
  passage: string;
  page: string;
  range: TextRange;
  /** The marked text. */
  text: string;
  note?: string;
  shape?: 'circle' | 'underline';
}

export interface MemoryAdapter extends AppAdapter {
  fill(controlId: string, value: string): Promise<void>;
  setToggle(controlId: string, on: boolean): Promise<void>;
  describe(controlId: string): Promise<ApprovalInfo>;
  run(controlId: string): Promise<RunOutcome>;
  scroll(cmd: ScrollCommand): Promise<boolean>;
  back(): Promise<boolean>;
  showView(view: SavedView): Promise<void>;
  /** Every adapter call in order, for assertions. What the person does by hand is not in it. */
  readonly calls: AdapterCall[];
  /** Highlights and ink on the page now. */
  readonly marks: MemoryMark[];
  /** Views shown through showView, oldest first. */
  readonly shown: SavedView[];
  /** Ids of the controls that ran, in order. */
  readonly ran: string[];
  /** Id of the page the person is on. */
  readonly page: string;
  /** Calls to one adapter method. */
  callsTo(fn: string): AdapterCall[];
  /** Current value of a control: field text, choice, or "on" / "off". */
  value(controlId: string): string | undefined;
  /** Current text of a passage. */
  text(passageId: string): string | undefined;
  /** The person edits a field, picks a choice or flips a switch by hand. */
  setValue(controlId: string, value: string): void;
  /** The person opens a page by hand. */
  visit(pageId: string): void;
  /** Everything back to how it was made. */
  reset(): void;
}

interface PageRec {
  info: PageInfo;
  title: string;
  passages: Passage[];
}

interface ControlRec {
  id: string;
  page: string;
  kind: ControlKind;
  label: string;
  about?: string;
  intent?: string;
  options?: string[];
  risk: Risk;
  start: string;
  fixedNotReady?: string;
}

const KINDS: ControlKind[] = ['field', 'choice', 'toggle', 'button'];
const RISKS: Risk[] = ['runs', 'asks', 'clickOnly'];
const SAVE_INTENTS = new Set(['change', 'edit', 'save', 'update']);

function str(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function lowerFirst(s: string): string {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function upperFirst(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function wait(ms: number): Promise<void> {
  return ms > 0 && hasTimers() ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Prefixes from the fixture first, then one made from the page id that no other page uses. */
function prefixes(pages: FixturePage[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const p of pages) {
    const given = str(p.prefix).trim().toUpperCase();
    if (given) {
      out.set(p.id, given);
      taken.add(given);
    }
  }
  for (const p of pages) {
    if (out.has(p.id)) continue;
    const letters = p.id.replace(/[^a-z0-9]/gi, '').toUpperCase() || 'P';
    let made = '';
    for (let n = 1; n <= letters.length && !made; n++) if (!taken.has(letters.slice(0, n))) made = letters.slice(0, n);
    for (let n = 2; !made; n++) if (!taken.has(`${letters}${n}`)) made = `${letters}${n}`;
    out.set(p.id, made);
    taken.add(made);
  }
  return out;
}

function buildPages(fixture: AppFixture, baseUrl: string): PageRec[] {
  const pages = fixture.pages.filter((p) => p && typeof p.id === 'string' && p.id);
  const prefix = prefixes(pages);
  return pages.map((p) => {
    const sections: FixtureSection[] = Array.isArray(p.sections) ? p.sections : [{ passages: p.passages ?? [] }];
    const passages: Passage[] = [];
    let n = 0;
    for (const section of sections) {
      for (const item of section?.passages ?? []) {
        const text = typeof item === 'string' ? item : str(item?.text);
        if (!text) continue;
        n++;
        const own = typeof item === 'object' && item ? str(item.id).trim().toUpperCase() : '';
        const heading = (typeof item === 'object' && item ? str(item.heading) : '') || str(section?.heading);
        const passage: Passage = { id: own || `${prefix.get(p.id)}${n}`, page: p.id, text };
        if (heading) passage.heading = heading;
        passages.push(passage);
      }
    }
    const info: PageInfo = { id: p.id, name: str(p.name) || p.id, url: str(p.url) || `${baseUrl}/${p.id}` };
    if (p.about) info.about = str(p.about);
    if (Array.isArray(p.aliases)) info.aliases = p.aliases.map(str).filter(Boolean);
    return { info, title: str(p.title) || info.name, passages };
  });
}

function buildControls(fixture: AppFixture): ControlRec[] {
  const list = Array.isArray(fixture.controls) ? fixture.controls : [];
  return list
    .filter((c) => c && typeof c.id === 'string' && c.id && typeof c.page === 'string')
    .map((c) => {
      const kind = (KINDS as string[]).includes(c.kind) ? (c.kind as ControlKind) : 'button';
      const risk = (RISKS as string[]).includes(str(c.risk)) ? (c.risk as Risk) : kind === 'button' ? 'asks' : 'runs';
      const rec: ControlRec = {
        id: c.id,
        page: c.page,
        kind,
        label: str(c.label) || c.id,
        risk,
        start: kind === 'toggle' ? (str(c.value).toLowerCase() === 'on' ? 'on' : 'off') : str(c.value),
      };
      if (c.about) rec.about = str(c.about);
      if (c.intent) rec.intent = str(c.intent);
      if (Array.isArray(c.options)) rec.options = c.options.map(str).filter(Boolean);
      if (c.notReady) rec.fixedNotReady = str(c.notReady);
      return rec;
    });
}

/**
 * An AppAdapter over an app held as data, such as fixtures/northbeam.json. No DOM. It keeps the
 * current page, control values, marks and a log of every call, so a test can drive the runner and
 * then look at exactly what happened.
 *
 * Save buttons (intent change, edit, save or update) work for real: they cover the fields and choices
 * on their page that share their id prefix (acme-save covers acme-close-date, acme-stage, acme-note),
 * say "nothing has changed yet" until one of them differs from the saved value, and on run write the new
 * values into the passage that showed the old ones (D2 for acme-save).
 */
export function createMemoryAdapter(fixture: AppFixture, opts: MemoryAdapterOptions = {}): MemoryAdapter {
  if (!fixture || !Array.isArray(fixture.pages) || !fixture.pages.length) {
    throw new TypeError('createMemoryAdapter needs a fixture with a pages list.');
  }
  const app = str(fixture.app);
  const slug = (app.split(/[\s,]+/)[0] || 'app').toLowerCase().replace(/[^a-z0-9-]/g, '') || 'app';
  const baseUrl = (opts.baseUrl ?? `https://${slug}.example`).replace(/\/+$/, '');
  const loadedPages = opts.loadedPages === 'current' ? 'current' : 'all';
  const delay = Math.max(0, Number(opts.delayMs) || 0);
  const inViewCount = Math.max(0, Math.floor(opts.inView ?? 3));

  const pages = buildPages(fixture, baseUrl);
  const controls = buildControls(fixture);
  const startPage = pages.some((p) => p.info.id === opts.page) ? String(opts.page) : pages[0].info.id;
  const startText = new Map<string, string>();
  for (const p of pages) for (const passage of p.passages) startText.set(passage.id, passage.text);

  const calls: AdapterCall[] = [];
  const marks: MemoryMark[] = [];
  const shown: SavedView[] = [];
  const ran: string[] = [];
  const values = new Map<string, string>();
  const saved = new Map<string, string>();
  const stack: string[] = [];
  let page = startPage;

  function reset(): void {
    calls.length = 0;
    marks.length = 0;
    shown.length = 0;
    ran.length = 0;
    stack.length = 0;
    page = startPage;
    values.clear();
    saved.clear();
    for (const c of controls) {
      values.set(c.id, c.start);
      saved.set(c.id, c.start);
    }
    for (const p of pages) for (const passage of p.passages) passage.text = startText.get(passage.id) ?? passage.text;
  }
  reset();

  const log = (fn: string, args: unknown[]): void => {
    calls.push({ fn, args: JSON.parse(JSON.stringify(args ?? [])) as unknown[] });
  };
  const pageRec = (id: string): PageRec | undefined => pages.find((p) => p.info.id === id);
  const findPassage = (id: string): Passage | undefined => {
    const key = String(id ?? '').replace(/[[\]\s]/g, '').toUpperCase();
    for (const p of pages) {
      const found = p.passages.find((x) => x.id === key);
      if (found) return found;
    }
    return undefined;
  };
  const control = (id: string): ControlRec => {
    const key = String(id ?? '').trim().toLowerCase();
    const found = controls.find((c) => c.id.toLowerCase() === key);
    if (!found) throw new Error(`No control called ${String(id)}.`);
    return found;
  };
  const isSave = (c: ControlRec): boolean =>
    c.kind === 'button' && (SAVE_INTENTS.has(str(c.intent).toLowerCase()) || /\bsave\b/i.test(`${c.id.replace(/-/g, ' ')} ${c.label}`));
  /** The fields and choices a save button covers. */
  const fieldsOf = (button: ControlRec): ControlRec[] => {
    const here = controls.filter((c) => c.page === button.page && (c.kind === 'field' || c.kind === 'choice'));
    const stem = button.id.split('-')[0];
    const mine = here.filter((c) => c.id.split('-')[0] === stem);
    return mine.length ? mine : here;
  };
  const changesOf = (button: ControlRec): { field: ControlRec; from: string; to: string }[] =>
    fieldsOf(button)
      .filter((f) => (values.get(f.id) ?? '') !== (saved.get(f.id) ?? ''))
      .map((f) => ({ field: f, from: saved.get(f.id) ?? '', to: values.get(f.id) ?? '' }));
  const notReadyOf = (c: ControlRec): string | undefined => {
    if (c.fixedNotReady) return c.fixedNotReady;
    if (isSave(c) && fieldsOf(c).length && !changesOf(c).length) return 'nothing has changed yet';
    return undefined;
  };
  const boxFor = (passage: Passage): Box => {
    const index = Math.max(0, pageRec(passage.page)?.passages.indexOf(passage) ?? 0);
    return { x: 96, y: 120 + index * 32, w: 480, h: 24 };
  };
  const mark = (kind: 'highlight' | 'ink', passageId: string, range: TextRange, extra: Partial<MemoryMark>): Box => {
    const passage = findPassage(passageId);
    if (!passage) throw new Error(`No passage called ${String(passageId)}.`);
    const start = Math.max(0, Math.min(passage.text.length, Math.floor(Number(range?.start) || 0)));
    const end = Math.max(start, Math.min(passage.text.length, Math.floor(Number(range?.end) || 0)));
    marks.push({ kind, passage: passage.id, page: passage.page, range: { start, end }, text: passage.text.slice(start, end), ...extra });
    return boxFor(passage);
  };
  const isLoaded = (id: string): boolean => loadedPages === 'all' || id === page;
  const infoOf = (c: ControlRec): ControlInfo => {
    const info: ControlInfo = { id: c.id, page: c.page, kind: c.kind, label: c.label, risk: c.risk };
    if (c.about) info.about = c.about;
    if (c.intent) info.intent = c.intent;
    if (c.options) info.options = [...c.options];
    if (c.kind !== 'button') info.value = values.get(c.id) ?? '';
    const why = notReadyOf(c);
    if (why) info.notReady = why;
    return info;
  };

  const adapter: MemoryAdapter = {
    get calls() {
      return calls;
    },
    get marks() {
      return marks;
    },
    get shown() {
      return shown;
    },
    get ran() {
      return ran;
    },
    get page() {
      return page;
    },
    callsTo(fn) {
      return calls.filter((c) => c.fn === fn);
    },
    value(controlId) {
      try {
        return values.get(control(controlId).id);
      } catch {
        return undefined;
      }
    },
    text(passageId) {
      return findPassage(passageId)?.text;
    },
    setValue(controlId, value) {
      const c = control(controlId);
      values.set(c.id, c.kind === 'toggle' ? (/^(on|true|yes)$/i.test(String(value)) ? 'on' : 'off') : String(value ?? ''));
    },
    visit(pageId) {
      const p = pageRec(pageId);
      if (!p) throw new Error(`No page called ${String(pageId)}.`);
      if (p.info.id !== page) stack.push(page);
      page = p.info.id;
    },
    reset,

    async snapshot(request) {
      log('snapshot', request ? [request] : []);
      await wait(delay);
      const here = pageRec(page);
      const snap: Snapshot = {
        page,
        title: here?.title ?? page,
        url: here?.info.url,
        lang: 'en',
        pages: pages.map((p) => ({ ...p.info, ...(p.info.aliases ? { aliases: [...p.info.aliases] } : {}), loaded: isLoaded(p.info.id) })),
        passages: pages.filter((p) => isLoaded(p.info.id)).flatMap((p) => p.passages.map((x) => ({ ...x }))),
        controls: controls.map(infoOf),
      };
      if (app) snap.app = app;
      if (here && isLoaded(page) && inViewCount) snap.inView = here.passages.slice(0, inViewCount).map((x) => x.id);
      return snap;
    },
    async go(pageId) {
      log('go', [pageId]);
      await wait(delay);
      const key = String(pageId ?? '').trim().toLowerCase();
      const p = pages.find((x) => x.info.id.toLowerCase() === key);
      if (!p) throw new Error(`No page called ${String(pageId)}.`);
      if (p.info.id !== page) stack.push(page);
      page = p.info.id;
    },
    async highlight(passageId, range, note) {
      log('highlight', note === undefined ? [passageId, range] : [passageId, range, note]);
      await wait(delay);
      return mark('highlight', passageId, range, note ? { note } : {});
    },
    async ink(passageId, range, shape) {
      log('ink', [passageId, range, shape]);
      await wait(delay);
      return mark('ink', passageId, range, { shape: shape === 'circle' ? 'circle' : 'underline' });
    },
    async clearMarks(scope) {
      log('clearMarks', [scope]);
      for (let i = marks.length - 1; i >= 0; i--) if (scope === 'all' || marks[i].kind === 'highlight') marks.splice(i, 1);
    },
    async fill(controlId, value) {
      log('fill', [controlId, value]);
      await wait(delay);
      const c = control(controlId);
      if (c.kind !== 'field' && c.kind !== 'choice') throw new Error(`${c.id} is not a field.`);
      values.set(c.id, String(value ?? ''));
    },
    // Looking is not an action, so capture is not in the log. Putting a value back is.
    async capture(controlId) {
      const c = control(controlId);
      if (c.kind === 'button') return undefined;
      const v = values.get(c.id) ?? '';
      return c.kind === 'toggle' ? v === 'on' : v;
    },
    async restore(controlId, value) {
      log('restore', [controlId, value]);
      await wait(delay);
      values.set(control(controlId).id, typeof value === 'boolean' ? (value ? 'on' : 'off') : value);
    },
    async setToggle(controlId, on) {
      log('setToggle', [controlId, on]);
      await wait(delay);
      const c = control(controlId);
      if (c.kind !== 'toggle') throw new Error(`${c.id} is not a switch.`);
      values.set(c.id, on ? 'on' : 'off');
    },
    async describe(controlId) {
      log('describe', [controlId]);
      await wait(delay);
      const c = control(controlId);
      const askLine = `Ready to ${lowerFirst(c.label)}. Approve?`;
      if (isSave(c)) {
        const fields = fieldsOf(c);
        const detail = fields
          .map((f) => {
            const now = values.get(f.id) ?? '';
            const was = saved.get(f.id) ?? '';
            return `${f.label}: ${now || 'empty'}${now === was ? '' : ` (was ${was || 'empty'})`}.`;
          })
          .join(' ');
        const snap = stableStringify({ control: c.id, values: Object.fromEntries(fields.map((f) => [f.id, values.get(f.id) ?? ''])) });
        return { title: c.label, detail, snap, askLine };
      }
      const snap = stableStringify({ control: c.id, value: values.get(c.id) ?? '', ran: ran.filter((id) => id === c.id).length });
      return { title: c.label, detail: c.about ?? '', snap, askLine };
    },
    async run(controlId) {
      log('run', [controlId]);
      await wait(delay);
      const c = control(controlId);
      const why = notReadyOf(c);
      if (why) throw new Error(`${c.label} is not available: ${why}.`);
      ran.push(c.id);
      if (c.kind === 'toggle') {
        values.set(c.id, values.get(c.id) === 'on' ? 'off' : 'on');
        return { say: `${c.label} is ${values.get(c.id)}.` };
      }
      if (!isSave(c)) return { say: `Done: ${lowerFirst(c.label)}.`, receipt: `${c.label}: done.` };

      const changes = changesOf(c);
      // The passage that showed the most of the old values now shows the new ones.
      let record: Passage | undefined;
      let best = 0;
      for (const passage of pageRec(c.page)?.passages ?? []) {
        const hits = changes.filter((ch) => ch.from && passage.text.includes(ch.from)).length;
        if (hits > best) {
          best = hits;
          record = passage;
        }
      }
      if (record) for (const ch of changes) if (ch.from && ch.to) record.text = record.text.split(ch.from).join(ch.to);
      for (const f of fieldsOf(c)) saved.set(f.id, values.get(f.id) ?? '');
      const first = changes[0];
      const outcome: RunOutcome = {
        say: first ? `Saved. ${upperFirst(first.field.label)} is now ${first.to || 'empty'}.` : 'Saved.',
        receipt: changes.length
          ? `${c.label}: ${changes.map((ch) => `${ch.field.label} changed from ${ch.from || 'empty'} to ${ch.to || 'empty'}`).join('; ')}.`
          : `${c.label}: saved with no changes.`,
      };
      if (record) outcome.passage = record.id;
      return outcome;
    },
    async scroll(cmd) {
      log('scroll', [cmd]);
      return true;
    },
    async back() {
      log('back', []);
      const prev = stack.pop();
      if (!prev) return false;
      page = prev;
      return true;
    },
    async showView(view) {
      log('showView', [view]);
      shown.push(JSON.parse(JSON.stringify(view)) as SavedView);
    },
  };
  return adapter;
}

/* ------------------------------------------------------------------ */
/* A provider that streams scripted lines                              */
/* ------------------------------------------------------------------ */

/** One line of a script: raw text (prose and broken JSON are fine) or an object that is sent as JSON. */
export type ScriptLine = string | Record<string, unknown>;
export type Script = ScriptLine[] | ((req: PlanRequest, call: number) => ScriptLine[] | Promise<ScriptLine[]>);

export interface ScriptedOptions {
  /** Provider id. Default "scripted". */
  id?: string;
  /** Host checked against Policy.model_hosts. Default "scripted.test". */
  host?: string;
  model?: string;
  /** Characters per piece. Default 7, so most lines arrive split. */
  chunk?: number;
  /** Wait before each piece, in milliseconds. Default 1. */
  delayMs?: number;
  /** How the plan ends. Default "end". */
  stop?: Exclude<PlanResult['stop'], 'aborted'>;
  usage?: { input?: number; output?: number };
  allowance?: Allowance;
  /** Thrown after `failAfter` lines have streamed, such as a ProviderError. */
  fail?: Error | ((req: PlanRequest, call: number) => Error | null | undefined);
  /** Lines to stream before `fail` is thrown. Default 0. */
  failAfter?: number;
}

export interface ScriptedProvider extends Provider {
  /** Every request, oldest first. */
  readonly requests: PlanRequest[];
  /** Every prompt sent, oldest first. */
  readonly prompts: PlanPrompt[];
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted || !hasTimers()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * A Provider that streams the given lines in small pieces with a small delay, honours the abort
 * signal and records every request. `script` is a list of lines or a function of the request and the
 * call number (0 for the first plan), so a test can answer a second plan differently.
 */
export function scriptedProvider(script: Script, opts: ScriptedOptions = {}): ScriptedProvider {
  const requests: PlanRequest[] = [];
  const model = opts.model ?? 'scripted';
  const size = Math.max(1, Math.floor(opts.chunk ?? 7));
  const delay = Math.max(0, opts.delayMs ?? 1);
  return {
    id: opts.id ?? 'scripted',
    host: opts.host ?? 'scripted.test',
    model,
    requests,
    get prompts() {
      return requests.map((r) => r.prompt);
    },
    async plan(req, call) {
      const n = requests.length;
      requests.push(req);
      const aborted: PlanResult = { stop: 'aborted', model };
      if (call.signal?.aborted) return aborted;
      const given = typeof script === 'function' ? await script(req, n) : script;
      const lines = (Array.isArray(given) ? given : []).map((l) => (typeof l === 'string' ? l : JSON.stringify(l)));
      const failure = typeof opts.fail === 'function' ? opts.fail(req, n) : opts.fail;
      const count = failure ? Math.min(lines.length, Math.max(0, Math.floor(opts.failAfter ?? 0))) : lines.length;
      const text = lines.slice(0, count).map((l) => `${l}\n`).join('');
      for (let at = 0; at < text.length; at += size) {
        await pause(delay, call.signal);
        if (call.signal?.aborted) return aborted;
        call.onText(text.slice(at, at + size));
      }
      if (failure) throw failure;
      const prompt = `${req.prompt?.system ?? ''}${req.prompt?.user ?? ''}`;
      const result: PlanResult = {
        stop: opts.stop ?? 'end',
        usage: { input: opts.usage?.input ?? Math.ceil(prompt.length / 4), output: opts.usage?.output ?? Math.ceil(text.length / 4) },
        model,
      };
      if (opts.allowance) result.allowance = { ...opts.allowance };
      return result;
    },
  };
}
