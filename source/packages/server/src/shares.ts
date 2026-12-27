/**
 * Copies of custom views that people share by link.
 *
 * The page locks a copy before it sends it, with a key that stands after the # in the link, and a browser
 * never sends that part to a server. So this server keeps bytes it cannot read, and the notes that come
 * back are locked with the same key. What it does hold is who may ask for what: a hash of the pass made
 * from the link, and a hash of a word only the browser that shared the view knows.
 *
 * A link that is wrong, turned off or past its day gets the same answer, so nobody can find out which
 * links exist by trying. docs/SERVER.md has the paths and docs/SECURITY.md what this does and does not
 * protect.
 */
import { readBody } from './input';
import { bearer, failure, isJson, json } from './reply';

export interface ShareNote {
  n: number;
  /** ISO time it arrived. */
  at: string;
  /** Locked, as base64url. */
  body: string;
}

export interface ShareRecord {
  v: 1;
  id: string;
  /** sha256 of the pass and of the owner's word, as base64url. The words themselves are never stored. */
  pass: string;
  owner: string;
  /** The locked copy, as base64url. */
  body: string;
  at: string;
  /** ISO time it stops working. */
  until: string;
  notes: ShareNote[];
  /** The number the next note gets. */
  next: number;
}

/** Where shared copies are kept. `shareFiles` keeps one file for each; a store on shared storage does the same four things. */
export interface ShareStore {
  get(id: string): Promise<ShareRecord | null>;
  put(record: ShareRecord): Promise<void>;
  remove(id: string): Promise<void>;
  /** Every copy, by id and the time it ends. Read once at the start and now and then after it. */
  list(): Promise<{ id: string; until: string }[]>;
}

export interface SharesOptions {
  store?: ShareStore;
  /** The page a link opens, as one HTML file. The built server carries its own. */
  page?: string;
  /** How long a link may work, in days. The last one is the longest. Default 1, 7 and 30. */
  days?: number[];
  /** How many copies the server holds at once. Default 2000. */
  most?: number;
  /** How many new links one network, or one install, may make a day. Default 20. */
  perDay?: number;
  now?: () => Date;
}

/** Who is calling, worked out by the handler the way it does for /v1/plan. */
export interface ShareCall {
  caller(): Promise<{ install: string | null } | Response>;
  ip: string;
}

export interface Shares {
  /** Answers a path of its own, or null when it is somebody else's. */
  handle(req: Request, path: string, call: ShareCall): Promise<Response | null>;
}

export const SHARE_CAPS = { view: 200 * 1024, note: 6 * 1024, notes: 200 };
export const SHARE_ID = /^[A-Za-z0-9_-]{22}$/;
/** Paths that a person holding a link uses. The page asks from the server's own address. */
export const GUEST_PATH = /\/v1\/shares\/[^/]+(?:\/notes)?$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const LOCKED = /^[A-Za-z0-9_-]+$/;
const DAY = 24 * 60 * 60 * 1000;

/** The server build puts the page here. */
declare global {
  var __OPENIDIOM_VIEW_PAGE__: string | undefined;
}

const base64url = (bytes: Uint8Array): string => {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const digest = async (text: string): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

/** Compares in time that does not depend on where the texts differ. Both are hashes of the same length. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let off = 0;
  for (let i = 0; i < a.length; i++) off |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return off === 0;
}

export function shareMemory(): ShareStore {
  const all = new Map<string, ShareRecord>();
  return {
    async get(id) {
      const found = all.get(id);
      return found ? structuredClone(found) : null;
    },
    async put(record) {
      all.set(record.id, structuredClone(record));
    },
    async remove(id) {
      all.delete(id);
    },
    async list() {
      return [...all.values()].map(({ id, until }) => ({ id, until }));
    },
  };
}

/** One file for each copy, readable by this user only. Written beside the old one and renamed over it, so a crash leaves a whole file. Node only. */
export async function shareFiles(dir: string): Promise<ShareStore> {
  // Named at run time so bundles for runtimes without node:fs (Workers, browsers) still build.
  const fsName = 'node:fs/promises';
  const fs = (await import(fsName)) as typeof import('node:fs/promises');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = (id: string): string => {
    if (!SHARE_ID.test(id)) throw new Error('Not the id of a shared view.');
    return `${dir}/${id}.json`;
  };
  const read = async (id: string): Promise<ShareRecord | null> => {
    try {
      const record = JSON.parse(await fs.readFile(file(id), 'utf8')) as ShareRecord;
      return record?.v === 1 && record.id === id ? record : null;
    } catch {
      return null;
    }
  };
  return {
    get: read,
    async put(record) {
      const temp = `${file(record.id)}.tmp`;
      await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
      await fs.rename(temp, file(record.id));
    },
    async remove(id) {
      await fs.rm(file(id), { force: true });
    },
    async list() {
      const out: { id: string; until: string }[] = [];
      for (const name of await fs.readdir(dir)) {
        const id = name.replace(/\.json$/, '');
        const record = SHARE_ID.test(id) ? await read(id) : null;
        if (record) out.push({ id, until: record.until });
      }
      return out;
    },
  };
}

export function createShares(opts: SharesOptions = {}): Shares {
  const store = opts.store ?? shareMemory();
  const page = opts.page ?? globalThis.__OPENIDIOM_VIEW_PAGE__ ?? '';
  const days = [...(opts.days ?? [1, 7, 30])].sort((a, b) => a - b);
  const longest = days[days.length - 1] ?? 30;
  const most = opts.most ?? 2000;
  const perDay = opts.perDay ?? 20;
  const now = opts.now ?? (() => new Date());

  /** Ends of every copy held, so the count and the clearing need no read of the store. */
  let held: Promise<Map<string, number>> | null = null;
  const ends = (): Promise<Map<string, number>> => (held ??= store.list().then((all) => new Map(all.map((s) => [s.id, Date.parse(s.until)]))));
  let swept = 0;
  async function sweep(): Promise<void> {
    const at = now().getTime();
    if (at - swept < 60_000) return;
    swept = at;
    const all = await ends();
    for (const [id, until] of [...all]) {
      if (until > at) continue;
      all.delete(id);
      await store.remove(id);
    }
  }

  /** New links by network and install, today. Kept in memory only, with the address as a salted hash. */
  const salt = base64url(crypto.getRandomValues(new Uint8Array(16)));
  let today = '';
  let made = new Map<string, number>();
  async function tooMany(ip: string, install: string | null): Promise<boolean> {
    const day = now().toISOString().slice(0, 10);
    if (day !== today) [today, made] = [day, new Map()];
    const who = await Promise.all([`ip:${ip}`, ...(install ? [`in:${install}`] : [])].map(async (w) => base64url(await digest(`${salt}${w}`))));
    if (who.some((w) => (made.get(w) ?? 0) >= perDay)) return true;
    for (const w of who) made.set(w, (made.get(w) ?? 0) + 1);
    return false;
  }

  /** One change at a time for each copy, so two notes at once cannot lose one. */
  const queue = new Map<string, Promise<unknown>>();
  function inTurn<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (queue.get(id) ?? Promise.resolve()).then(run, run);
    const done = next.catch(() => undefined).then(() => {
      if (queue.get(id) === done) queue.delete(id);
    });
    queue.set(id, done);
    return next;
  }

  const missing = (): Response => failure(404, 'not_found', 'There is no shared view here. The link may be wrong, turned off or past its day.');

  /** The copy, when the caller holds the right word for it. Anything else is the same 404. */
  async function open(req: Request, id: string, as: 'pass' | 'owner'): Promise<ShareRecord | null> {
    const word = bearer(req);
    const record = SHARE_ID.test(id) ? await store.get(id) : null;
    const hash = base64url(await digest(word ?? ''));
    if (!record || !word || !same(hash, record[as]) || Date.parse(record.until) <= now().getTime()) return null;
    return record;
  }

  async function body(req: Request, cap: number): Promise<Record<string, unknown> | Response> {
    if (!isJson(req)) return failure(415, 'unsupported_media_type', 'Send the body as application/json.');
    const got = await readBody(req, cap + 1024);
    if (!got.ok) return failure(got.status, got.status === 413 ? 'too_large' : 'bad_request', got.message);
    try {
      const raw = JSON.parse(got.text) as Record<string, unknown> | null;
      if (raw && typeof raw === 'object') {
        if (typeof raw.body !== 'string' || !LOCKED.test(raw.body)) return failure(400, 'bad_request', 'The body must be the locked copy, as base64url.');
        if (raw.body.length > cap) return failure(413, 'too_large', 'That is too much to share.');
        return raw;
      }
    } catch {
      // Answered below.
    }
    return failure(400, 'bad_request', 'The body is not JSON.');
  }
  const untilOf = (value: unknown): string | null => {
    const n = value === undefined ? days[Math.min(1, days.length - 1)]! : value;
    return typeof n === 'number' && n > 0 && n <= longest ? new Date(now().getTime() + n * DAY).toISOString() : null;
  };

  async function create(req: Request, call: ShareCall): Promise<Response> {
    const who = await call.caller();
    if (who instanceof Response) return who;
    const raw = await body(req, SHARE_CAPS.view);
    if (raw instanceof Response) return raw;
    const { pass, owner } = raw;
    if (typeof pass !== 'string' || !HASH.test(pass) || typeof owner !== 'string' || !HASH.test(owner)) return failure(400, 'bad_request', 'pass and owner must be sha256 hashes, as base64url.');
    const until = untilOf(raw.days);
    if (!until) return failure(400, 'bad_request', `days must be a number up to ${longest}.`);
    await sweep();
    const all = await ends();
    if (all.size >= most) return failure(503, 'unavailable', 'This server holds as many shared views as it can. Try again later.');
    if (await tooMany(call.ip, who.install)) return failure(429, 'rate_limited', 'That is as many new links as one person can make in a day.');
    const id = base64url(crypto.getRandomValues(new Uint8Array(16)));
    await store.put({ v: 1, id, pass, owner, body: raw.body as string, at: now().toISOString(), until, notes: [], next: 1 });
    all.set(id, Date.parse(until));
    return json(201, { id, until });
  }

  /** The page asks for the copy itself, once it has read the key from the link. It is the same page for every link. */
  let shown: Promise<Response> | null = null;
  async function viewer(): Promise<Response> {
    shown ??= (async () => {
      const scripts = await Promise.all([...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(async (m) => {
        const bytes = await digest(m[1]!);
        return `'sha256-${btoa(String.fromCharCode(...bytes))}'`;
      }));
      return new Response(page, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache',
          'content-security-policy': `default-src 'none'; script-src ${scripts.join(' ') || "'none'"}; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'x-robots-tag': 'noindex, nofollow',
          'cross-origin-opener-policy': 'same-origin',
          'permissions-policy': 'camera=(), geolocation=(), microphone=()',
        },
      });
    })();
    return (await shown).clone();
  }

  return {
    async handle(req, path, call) {
      const method = req.method.toUpperCase();
      const only = (...methods: string[]): Response | null => (methods.includes(method) ? null : failure(405, 'method_not_allowed', `Use ${methods.join(' or ')}.`, { allow: methods.join(', ') }));

      if (/(^|\/)view\/[^/]*$/.test(path)) return page ? (only('GET', 'HEAD') ?? (await viewer())) : null;
      if (/(^|\/)v1\/shares$/.test(path)) {
        const no = only('GET', 'POST');
        if (no) return no;
        return method === 'POST' ? create(req, call) : json(200, { on: true, days });
      }
      const at = /(?:^|\/)v1\/shares\/([^/]+)(\/notes)?$/.exec(path);
      if (!at) return null;
      const id = at[1]!;

      if (!at[2]) {
        const no = only('GET', 'PUT', 'DELETE');
        if (no) return no;
        if (method === 'GET') {
          const record = await open(req, id, 'pass');
          return record ? json(200, { body: record.body, until: record.until }) : missing();
        }
        const raw = method === 'PUT' ? await body(req, SHARE_CAPS.view) : null;
        if (raw instanceof Response) return raw;
        return inTurn(id, async () => {
          const record = await open(req, id, 'owner');
          if (!record) return missing();
          if (!raw) {
            await store.remove(id);
            (await ends()).delete(id);
            return new Response(null, { status: 204 });
          }
          const until = raw.days === undefined ? record.until : untilOf(raw.days);
          if (!until) return failure(400, 'bad_request', `days must be a number up to ${longest}.`);
          await store.put({ ...record, body: raw.body as string, until });
          (await ends()).set(id, Date.parse(until));
          return json(200, { until });
        });
      }

      const no = only('GET', 'POST');
      if (no) return no;
      if (method === 'GET') {
        const record = await open(req, id, 'owner');
        if (!record) return missing();
        const after = Number(new URL(req.url).searchParams.get('after') ?? 0) || 0;
        return json(200, { notes: record.notes.filter((n) => n.n > after), until: record.until });
      }
      const raw = await body(req, SHARE_CAPS.note);
      if (raw instanceof Response) return raw;
      return inTurn(id, async () => {
        const record = await open(req, id, 'pass');
        if (!record) return missing();
        if (record.notes.length >= SHARE_CAPS.notes) return failure(429, 'rate_limited', 'This view has as many notes as it can hold.');
        const n = record.next;
        await store.put({ ...record, notes: [...record.notes, { n, at: now().toISOString(), body: raw.body as string }], next: n + 1 });
        return json(201, { n });
      });
    },
  };
}
