/**
 * The activity page: what people asked, for the one developer who runs the server. A page that has
 * `activity` set sends its trail here, and /admin shows it behind one password. It only shows: nothing
 * here changes the rules, the model or what anyone sees.
 *
 *   POST /v1/activity  a page sends entries of its trail. Asks the same questions as /v1/plan about who is calling.
 *   GET  /admin        the page. It holds no data.
 *   GET  /v1/admin     the asks and the settings, with the password as a bearer token.
 */
import { ADMIN_PAGE } from './admin-page';
import { bearer, failure, isJson, json } from './reply';
import { readBody } from './input';

/** One entry of a trail, cut down to what the page shows. No names, no addresses, no page text. */
export interface ActivityRow {
  /** ISO time the server got it. */
  at: string;
  /** A random id for one visit to the page. It does not say who. */
  visit: string;
  ask: string;
  seq: number;
  type: string;
  data: Record<string, string | number | boolean>;
}

export interface ActivityStore {
  load(): Promise<ActivityRow[]>;
  append(rows: ActivityRow[]): Promise<void>;
  replace(all: ActivityRow[]): Promise<void>;
}

export interface ActivityOptions {
  /** Opens /admin. At least 12 characters. */
  password: string;
  store?: ActivityStore;
  /** Days an entry is kept. Default 7. */
  days?: number;
  /** Entries held at once. The oldest go first. Default 20,000, which is about 3,000 asks. */
  most?: number;
  now?: () => Date;
}

/** Worked out by the handler, the way it does for /v1/plan. */
export interface ActivityCall {
  caller(): Promise<unknown | Response>;
  ip: string;
  /** What the server runs with, for the page's settings. */
  settings: Record<string, unknown>;
}

export interface Activity {
  handle(req: Request, path: string, call: ActivityCall): Promise<Response>;
}

/** shown and unshown are about rows the app's own assistant handed to the page. The others are about an ask. */
export type AskOutcome = 'shown' | 'unshown' | 'answered' | 'changed' | 'declined' | 'blocked' | 'unanswered' | 'waiting' | 'opened' | 'handed' | 'error' | 'unfinished';

export interface ActivityAsk {
  at: string;
  /** Null when the policy does not keep the words (`trail.ask_text: false`), and when nobody asked. */
  text: string | null;
  page: string;
  outcome: AskOutcome;
  /** What was approved, declined or left waiting, by control id. */
  about: string;
  /** The rule that said no, by name. */
  rule: string;
  ms: number | null;
  /** Rows the app's own assistant handed to the page: where they came from, how many there are and how many were marked. */
  rows?: { source: string; of: number; marked: number };
  /** The answer was written on the page before and brought over a page load, so no model was asked again. */
  kept?: true;
}

/** Visits, and how many ways of working each one joined up. A visit is one opening of the page, and says nothing about who. */
export interface ActivityVisits {
  opened: number;
  /** Someone asked at least once. Asks made by the app's own code are not counted. */
  asked: number;
  /** Asked, and also pointed at something, got a view, or said yes or no to a change. */
  joined: number;
  pointed: number;
  spoke: number;
  views: number;
  /** A card asked them to approve something. */
  cards: number;
  /** They said yes or no to one, and did not only walk away. */
  decided: number;
}

/** Paths of the activity page, wherever a proxy mounts it. */
export const ACTIVITY_PATH = /(^|\/)(admin|v1\/(activity|admin))$/;
export const MIN_PASSWORD = 12;
const MAX_BYTES = 128 * 1024;
const MAX_ENTRIES = 100;
const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;
/** Wrong passwords, and batches of entries, that one network may send a minute. */
const TRIES = 10;
const BATCHES = 120;

/** What is kept of each kind of entry. Anything else in an entry is dropped before it is stored. */
const KEEP: Record<string, string[]> = {
  ask: ['text', 'page', 'via', 'by_code', 'resumes'],
  // Only for rows an assistant handed over, pages read ahead and an answer brought along.
  read: ['via', 'source', 'of', 'shown', 'marked', 'rule'],
  policy: ['rule'],
  action: ['do', 'verdict', 'rule'],
  approval: ['target', 'decision'],
  ran: ['control'],
  instant: ['name'],
  error: ['code'],
  done: ['stop', 'ms', 'verified', 'went', 'acted', 'views', 'pointed', 'keyword', 'handed_off'],
};

export function activityMemory(): ActivityStore {
  let all: ActivityRow[] = [];
  return {
    async load() { return [...all]; },
    async append(rows) { all.push(...rows); },
    async replace(rows) { all = [...rows]; },
  };
}

function clean(raw: unknown, at: string, visit: string): ActivityRow | null {
  const e = (raw ?? {}) as { ask?: unknown; seq?: unknown; type?: unknown; data?: unknown };
  if (typeof e.ask !== 'string' || e.ask.length > 80 || typeof e.type !== 'string' || !Object.hasOwn(KEEP, e.type)) return null;
  if (typeof e.seq !== 'number' || !Number.isSafeInteger(e.seq) || e.seq < 1) return null;
  const from = (typeof e.data === 'object' && e.data !== null ? e.data : {}) as Record<string, unknown>;
  // Rows are handed over and pages read ahead with no ask. Everything else belongs to one, and what an ask read is not kept.
  if (e.ask ? e.type === 'read' && from.via !== 'kept' : e.type !== 'read' || (from.via !== 'tool' && from.via !== 'ahead')) return null;
  const data: ActivityRow['data'] = {};
  for (const key of KEEP[e.type]!) {
    const v = from[key];
    if (typeof v === 'string' && v) data[key] = v.slice(0, key === 'text' ? 500 : 120);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) data[key] = v;
  }
  if (e.type === 'read' && Array.isArray(from.pages)) {
    // The ids of pages read ahead mean something on that one document only, so they are counted.
    if (from.via === 'ahead') data.pages = Math.min(from.pages.length, 100);
    else if (typeof from.pages[0] === 'string') data.page = from.pages[0].slice(0, 120);
  }
  return { at, visit, ask: e.ask, seq: e.seq, type: e.type, data };
}

const words = (v: unknown): string => (typeof v === 'string' ? v : '');
const some = (v: unknown): boolean => typeof v === 'number' && v > 0;

/** One ask, from its entries in order. Null for what nobody asked, and for commands such as "scroll down" that no rule or card stopped. */
function askOf(rows: ActivityRow[]): ActivityAsk | null {
  if (!rows[0]!.ask) return rows[0]!.data.via === 'tool' ? rowsOf(rows[0]!) : null;
  const ask = rows.find((r) => r.type === 'ask');
  const instant = rows.find((r) => r.type === 'instant');
  const card = rows.filter((r) => r.type === 'approval' && r.data.decision !== 'held' && r.data.decision !== 'changed').at(-1);
  const done = rows.find((r) => r.type === 'done')?.data;
  // Only rules somebody wrote. A quote that is not on the page is refused too, but that is a miss.
  const rule = rows.map((r) => (r.type === 'policy' || (r.type === 'action' && r.data.verdict === 'block') ? words(r.data.rule).replace(/^server\./, '') : '')).find((r) => /^(policy|nav)\./.test(r)) ?? '';
  // The app's own confirm() has a card and no ask. The person still said yes or no to something.
  if (!card && (instant ? !rule : !ask)) return null;
  const ran = rows.find((r) => r.type === 'ran');
  const failed = rows.some((r) => r.type === 'error');

  let outcome: AskOutcome;
  if (ran || some(done?.acted)) outcome = 'changed';
  else if (card?.data.decision === 'approved') outcome = failed ? 'error' : 'changed';
  else if (card?.data.decision === 'declined') outcome = 'declined';
  else if (card?.data.decision === 'asked') outcome = 'waiting';
  else if (some(done?.views) || (some(done?.verified) && done?.keyword !== true)) outcome = 'answered';
  else if (done?.handed_off === true) outcome = 'handed';
  else if (failed || done?.stop === 'error') outcome = 'error';
  else if (rule) outcome = 'blocked';
  else if (!done) outcome = 'unfinished';
  else if (some(done.went)) outcome = 'opened';
  else outcome = 'unanswered';

  return {
    at: (ask ?? rows[0]!).at,
    text: words(ask?.data.text) || words(instant?.data.name) || null,
    page: words(ask?.data.page),
    outcome,
    about: words(card?.data.target) || words(ran?.data.control),
    rule: outcome === 'blocked' ? rule : '',
    ms: typeof done?.ms === 'number' ? done.ms : null,
    ...(rows.some((r) => r.type === 'read' && r.data.via === 'kept') ? { kept: true as const } : {}),
  };
}

/** What the visits in these rows add up to. */
export function activityVisits(rows: ActivityRow[]): ActivityVisits {
  const by = new Map<string, ActivityRow[]>();
  for (const row of rows) by.set(row.visit, [...(by.get(row.visit) ?? []), row]);
  const all = [...by.values()].map((list) => {
    const code = new Set(list.filter((r) => r.data.by_code === true).map((r) => r.ask));
    const own = list.filter((r) => !code.has(r.ask));
    const has = (type: string, fits: (d: ActivityRow['data']) => boolean = () => true): boolean => own.some((r) => r.type === type && fits(r.data));
    const asked = has('ask') || has('instant');
    const pointed = has('done', (d) => some(d.pointed));
    const views = has('done', (d) => some(d.views));
    const cards = has('approval', (d) => d.decision === 'asked');
    const decided = has('approval', (d) => d.decision === 'approved' || d.decision === 'declined');
    return { asked, joined: asked && (pointed || views || decided), pointed, spoke: has('ask', (d) => d.via === 'voice'), views, cards, decided };
  });
  const count = (key: keyof (typeof all)[number]): number => all.filter((v) => v[key]).length;
  return { opened: all.length, asked: count('asked'), joined: count('joined'), pointed: count('pointed'), spoke: count('spoke'), views: count('views'), cards: count('cards'), decided: count('decided') };
}

function rowsOf({ at, data }: ActivityRow): ActivityAsk {
  const rows = { source: words(data.source), of: Number(data.of) || 0, marked: Number(data.marked) || 0 };
  return { at, text: null, page: words(data.page), outcome: data.rule ? 'blocked' : data.shown === true ? 'shown' : 'unshown', about: '', rule: words(data.rule), ms: null, rows };
}

/** Every ask in these rows, newest first. */
export function activityAsks(rows: ActivityRow[]): ActivityAsk[] {
  const by = new Map<string, ActivityRow[]>();
  const resumed = new Set<unknown>();
  for (const row of rows) {
    if (row.data.resumes) resumed.add(row.data.resumes);
    const id = `${row.visit}/${row.ask || `#${row.seq}`}`;
    const list = by.get(id);
    if (list) list.push(row);
    else by.set(id, [row]);
  }
  return [...by.values()]
    .map((list) => {
      const one = askOf(list.sort((a, b) => a.seq - b.seq));
      // The page closed under it and the next one carried on, so it is listed there.
      return one?.outcome === 'unfinished' && resumed.has(list[0]!.ask) ? null : one;
    })
    .filter((a): a is ActivityAsk => a !== null)
    // Asks that came in one batch have the same time, and the later one is the newer.
    .reverse()
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** How many times a page was read in the background before anyone opened it. */
export function activityAhead(rows: ActivityRow[]): number {
  return rows.reduce((sum, r) => sum + (r.type === 'read' && r.data.via === 'ahead' ? Number(r.data.pages) || 0 : 0), 0);
}

const digest = async (text: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

export function createActivity(opts: ActivityOptions): Activity {
  if (opts.password.length < MIN_PASSWORD) throw new Error(`The admin password must be at least ${MIN_PASSWORD} characters.`);
  const store = opts.store ?? activityMemory();
  const days = opts.days ?? 7;
  const most = opts.most ?? 20_000;
  const now = opts.now ?? (() => new Date());
  // The page sends it encoded, because a header carries plain letters only.
  const secret = digest(encodeURIComponent(opts.password));
  const inline = async (tag: string): Promise<string> => {
    const body = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(ADMIN_PAGE)?.[1] ?? '';
    return `'sha256-${btoa(String.fromCharCode(...(await digest(body))))}'`;
  };

  let rows: ActivityRow[] = [];
  const seen = new Set<string>();
  const keyOf = (r: ActivityRow): string => `${r.visit}/${r.seq}`;
  const ready = store.load().then((all) => {
    rows = all;
    for (const r of rows) seen.add(keyOf(r));
  });
  // One write at a time, so the file never holds half of two.
  let queue: Promise<unknown> = ready;
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => undefined);
    return next;
  };

  /** Drops what is too old or too much. True when something went. */
  function prune(): boolean {
    const from = new Date(now().getTime() - days * DAY).toISOString();
    let first = rows.findIndex((r) => r.at >= from);
    if (first < 0) first = rows.length;
    // A tenth more than needed, so a full log is not written again for every ask.
    if (rows.length - first > most) first = rows.length - Math.floor(most * 0.9);
    if (first <= 0) return false;
    for (const r of rows.slice(0, first)) seen.delete(keyOf(r));
    rows = rows.slice(first);
    return true;
  }

  const counts = new Map<string, { until: number; n: number }>();
  function countOf(key: string): { until: number; n: number } {
    const t = now().getTime();
    if (counts.size > 5000) for (const [k, c] of counts) if (c.until <= t) counts.delete(k);
    let c = counts.get(key);
    if (!c || c.until <= t) counts.set(key, (c = { until: t + MINUTE, n: 0 }));
    return c;
  }

  async function add(req: Request, call: ActivityCall): Promise<Response> {
    const who = await call.caller();
    if (who instanceof Response) return who;
    if (++countOf(`add ${call.ip}`).n > BATCHES) return failure(429, 'rate_limited', 'Too many entries at once. Try again in a minute.');
    if (!isJson(req)) return failure(415, 'unsupported_media_type', 'Send the body as application/json.');
    const body = await readBody(req, MAX_BYTES);
    if (!body.ok) return failure(body.status, body.status === 413 ? 'too_large' : 'bad_request', body.message);
    let raw: { visit?: unknown; entries?: unknown } | null;
    try {
      raw = JSON.parse(body.text) as typeof raw;
    } catch {
      raw = null;
    }
    const visit = raw?.visit;
    const entries = raw?.entries;
    if (typeof visit !== 'string' || !/^[A-Za-z0-9-]{16,64}$/.test(visit) || !Array.isArray(entries) || entries.length > MAX_ENTRIES) {
      return failure(400, 'bad_request', `Send { visit, entries } with at most ${MAX_ENTRIES} entries.`);
    }
    return inTurn(async () => {
      const at = now().toISOString();
      const fresh: ActivityRow[] = [];
      // The first batch of a visit counts it, also when nobody asked anything.
      const open: ActivityRow = { at, visit, ask: '', seq: 0, type: 'open', data: {} };
      if (!seen.has(keyOf(open))) {
        seen.add(keyOf(open));
        fresh.push(open);
      }
      for (const e of entries) {
        const row = clean(e, at, visit);
        // A page that did not hear back sends the same entries again.
        if (!row || seen.has(keyOf(row))) continue;
        seen.add(keyOf(row));
        fresh.push(row);
      }
      if (fresh.length) {
        rows.push(...fresh);
        if (prune()) await store.replace(rows);
        else await store.append(fresh);
      }
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    });
  }

  async function read(req: Request, call: ActivityCall): Promise<Response> {
    // Only the page itself reads this, and a browser sends no origin when a page asks its own address.
    if (req.headers.get('origin') !== null) return failure(403, 'forbidden', 'Open /admin on this server.');
    const tries = countOf(`read ${call.ip}`);
    if (tries.n >= TRIES) return failure(429, 'rate_limited', 'Too many wrong passwords. Try again in a minute.');
    const given = await digest(bearer(req) ?? '');
    const wanted = await secret;
    let off = 0;
    for (let i = 0; i < wanted.length; i++) off |= wanted[i]! ^ given[i]!;
    if (off) {
      tries.n++;
      return failure(401, 'unauthorized', 'That is not the password.');
    }
    return inTurn(async () => {
      if (prune()) await store.replace(rows);
      return json(200, { asks: activityAsks(rows).slice(0, 1000), visits: activityVisits(rows), ahead: activityAhead(rows), days, settings: call.settings });
    });
  }

  async function page(): Promise<Response> {
    return new Response(ADMIN_PAGE, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': `default-src 'none'; script-src ${await inline('script')}; style-src ${await inline('style')}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'x-robots-tag': 'noindex, nofollow',
      },
    });
  }

  return {
    async handle(req, path, call) {
      const wanted = path.endsWith('/v1/activity') ? 'POST' : 'GET';
      if (req.method.toUpperCase() !== wanted) return failure(405, 'method_not_allowed', `Use ${wanted}.`, { allow: wanted });
      if (wanted === 'POST') return add(req, call);
      return path.endsWith('/v1/admin') ? read(req, call) : page();
    },
  };
}
