import type { Trail, TrailCheck, TrailEntry, TrailStore, TrailType } from './types';
import { sha256Hex, stableStringify } from './text';

const ZERO = '0'.repeat(64);
const HEX64 = /^[0-9a-f]{64}$/;
const DAY_MS = 86_400_000;

/**
 * A store may also say what its newest entry is. The trail then reads the tail before every append,
 * so a second tab or worker writing to the same store extends the chain instead of forking it.
 */
export type TailStore = TrailStore & { last(): Promise<TrailEntry | null> };

type Head = { seq: number; hash: string };

function copy(entry: TrailEntry): TrailEntry {
  return JSON.parse(JSON.stringify(entry)) as TrailEntry;
}

/** sha256 of prev + "\n" + the entry without its hash, keys sorted. Unknown extra keys are hashed too, so adding one is caught. */
async function hashOf(entry: Omit<TrailEntry, 'hash'> & { hash?: string }): Promise<string> {
  const { hash: _hash, ...rest } = entry;
  return sha256Hex(String(rest.prev) + '\n' + stableStringify(rest));
}

async function holds(entry: TrailEntry, before: TrailEntry | null): Promise<boolean> {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.hash !== 'string' || typeof entry.prev !== 'string') return false;
  if (!HEX64.test(entry.hash) || !HEX64.test(entry.prev)) return false;
  if (!Number.isInteger(entry.seq) || entry.seq < 1) return false;
  if (before) {
    if (entry.prev !== before.hash || entry.seq !== before.seq + 1) return false;
  } else if (entry.seq === 1 && entry.prev !== ZERO) {
    // Entry 1 starts the chain. Any later first entry is what a prune left, and its prev is the anchor.
    return false;
  }
  try {
    return (await hashOf(entry)) === entry.hash;
  } catch {
    return false;
  }
}

/**
 * Recompute every hash and check every link. `brokenAt` is the position in `entries` (from 0) of the
 * first entry that does not hold: an edited entry points at itself, a removed one at the entry after the gap.
 */
export async function verifyEntries(entries: TrailEntry[]): Promise<TrailCheck> {
  const count = entries.length;
  for (let i = 0; i < count; i++) {
    if (!(await holds(entries[i], i === 0 ? null : entries[i - 1]))) return { ok: false, count, brokenAt: i };
  }
  return { ok: true, count };
}

/** JSON Lines: one entry per line, newline terminated. */
export function toJSONL(entries: TrailEntry[]): string {
  return entries.map((entry) => JSON.stringify(entry) + '\n').join('');
}

/** Lines that are not a trail entry are skipped. A gap they leave shows up in `verifyEntries`. */
export function fromJSONL(text: string): TrailEntry[] {
  const out: TrailEntry[] = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed) as TrailEntry;
      if (value && typeof value === 'object' && typeof value.seq === 'number' && typeof value.hash === 'string') out.push(value);
    } catch {
      /* not JSON: skipped */
    }
  }
  return out;
}

export function memoryStore(initial: TrailEntry[] = []): TrailStore {
  let all = initial.map(copy);
  return {
    async load() {
      return all.map(copy);
    },
    async append(entry) {
      all.push(copy(entry));
    },
    async replace(next) {
      all = next.map(copy);
    },
  };
}

type TextStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

/** The whole trail as JSON Lines under one key. `storage` defaults to `globalThis.localStorage`. */
export function localStorageStore(key: string, storage?: TextStorage): TailStore {
  const box = (): TextStorage => {
    let found = storage;
    if (!found) {
      try {
        found = (globalThis as { localStorage?: TextStorage }).localStorage;
      } catch {
        found = undefined;
      }
    }
    if (!found) throw new Error('localStorage is not available here.');
    return found;
  };
  return {
    async load() {
      return fromJSONL(box().getItem(key) ?? '');
    },
    async append(entry) {
      const s = box();
      s.setItem(key, (s.getItem(key) ?? '') + JSON.stringify(entry) + '\n');
    },
    async replace(all) {
      if (all.length) box().setItem(key, toJSONL(all));
      else box().removeItem(key);
    },
    async last() {
      const text = (box().getItem(key) ?? '').trimEnd();
      if (!text) return null;
      const tail = fromJSONL(text.slice(text.lastIndexOf('\n') + 1))[0];
      if (tail) return tail;
      const all = fromJSONL(text);
      return all[all.length - 1] ?? null;
    },
  };
}

/** One object store keyed by seq. Works in pages and in service workers. */
export function indexedDbStore(dbName: string): TailStore {
  const STORE = 'entries';
  let opening: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (opening) return opening;
    const attempt = new Promise<IDBDatabase>((resolve, reject) => {
      let factory: IDBFactory | undefined;
      try {
        factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
      } catch {
        factory = undefined;
      }
      if (!factory) {
        reject(new Error('IndexedDB is not available here.'));
        return;
      }
      const req = factory.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'seq' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const forget = () => {
          if (opening === attempt) opening = null;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened.'));
      req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab.'));
    });
    opening = attempt;
    attempt.catch(() => {
      if (opening === attempt) opening = null;
    });
    return attempt;
  }

  async function tx<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T | undefined> {
    const db = await open();
    return new Promise<T | undefined>((resolve, reject) => {
      let t: IDBTransaction;
      try {
        t = db.transaction(STORE, mode);
      } catch (err) {
        // The connection was closed under us. The next call opens a fresh one.
        opening = null;
        reject(err);
        return;
      }
      let result: T | undefined;
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error ?? new Error('IndexedDB request failed.'));
      t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction was aborted.'));
      try {
        work(t.objectStore(STORE), (value) => {
          result = value;
        });
      } catch (err) {
        reject(err);
        try {
          t.abort();
        } catch {
          /* already finished */
        }
      }
    });
  }

  return {
    async load() {
      const all = await tx<TrailEntry[]>('readonly', (store, done) => {
        const req = store.getAll();
        req.onsuccess = () => done(req.result as TrailEntry[]);
      });
      return all ?? [];
    },
    async append(entry) {
      // add, not put: a second writer that picked the same seq fails here instead of overwriting.
      await tx<void>('readwrite', (store) => {
        store.add(entry);
      });
    },
    async replace(all) {
      await tx<void>('readwrite', (store) => {
        store.clear();
        for (const entry of all) store.put(entry);
      });
    },
    async last() {
      const found = await tx<TrailEntry | null>('readonly', (store, done) => {
        const req = store.openCursor(null, 'prev');
        req.onsuccess = () => done(req.result ? (req.result.value as TrailEntry) : null);
      });
      return found ?? null;
    },
  };
}

/**
 * The audit trail. Appends, reads, prunes and clears all go through one promise queue, so two appends
 * made in the same tick still get consecutive seq numbers and the chain never forks.
 */
export function createTrail(opts: { store?: TrailStore; now?: () => Date } = {}): Trail {
  const store: TrailStore & { last?: TailStore['last'] } = opts.store ?? memoryStore();
  const now = opts.now ?? (() => new Date());
  const listeners = new Set<(entry: TrailEntry) => void>();
  let head: Head | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function serial<T>(op: () => Promise<T>): Promise<T> {
    const run = queue.then(op);
    queue = run.catch(() => undefined);
    return run;
  }

  async function tail(): Promise<Head> {
    if (typeof store.last === 'function') {
      const last = await store.last();
      if (last) head = { seq: last.seq, hash: last.hash };
      // An empty store keeps the head we remember: after a prune of everything the chain goes on from its anchor.
      return (head ??= { seq: 0, hash: ZERO });
    }
    if (!head) {
      const all = await store.load();
      const last = all[all.length - 1];
      head = last ? { seq: last.seq, hash: last.hash } : { seq: 0, hash: ZERO };
    }
    return head;
  }

  function stamp(): string {
    try {
      const d = now();
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d.toISOString();
    } catch {
      /* a broken clock falls back to the system one */
    }
    return new Date().toISOString();
  }

  async function write(ask: string, type: TrailType, data: Record<string, unknown>, ms: number): Promise<TrailEntry> {
    // Through JSON once, so what is hashed is exactly what a store or an export will hold.
    const clean = JSON.parse(JSON.stringify(data ?? {})) as Record<string, unknown>;
    const elapsed = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0;
    for (let attempt = 0; ; attempt++) {
      const at = await tail();
      const body: Omit<TrailEntry, 'hash'> = {
        v: 1, seq: at.seq + 1, ts: stamp(), ask: String(ask), type, ms: elapsed, data: clean, prev: at.hash,
      };
      const entry: TrailEntry = { ...body, hash: await hashOf(body) };
      try {
        await store.append(entry);
      } catch (err) {
        // With a tail-reading store the likely cause is another writer. Read the tail again, once.
        if (typeof store.last === 'function' && attempt === 0) continue;
        throw err;
      }
      head = { seq: entry.seq, hash: entry.hash };
      for (const fn of [...listeners]) {
        try {
          fn(entry);
        } catch {
          /* a listener must not break the chain */
        }
      }
      return entry;
    }
  }

  return {
    append(ask, type, data, ms = 0) {
      return serial(() => write(ask, type, data, ms));
    },
    entries(filter) {
      return serial(async () => {
        const all = await store.load();
        return filter?.ask ? all.filter((entry) => entry.ask === filter.ask) : all;
      });
    },
    verify() {
      return serial(async () => verifyEntries(await store.load()));
    },
    prune(keepDays) {
      return serial(async () => {
        const days = Number(keepDays);
        if (!Number.isFinite(days)) return 0;
        const all = await store.load();
        const cutoff = now().getTime() - Math.max(0, days) * DAY_MS;
        // Only a run of old entries at the front goes, so what is left is still one unbroken chain.
        let drop = 0;
        while (drop < all.length && Date.parse(all[drop].ts) < cutoff) drop++;
        if (!drop) return 0;
        const last = all[all.length - 1];
        await store.replace(all.slice(drop));
        head = { seq: last.seq, hash: last.hash };
        return drop;
      });
    },
    clear() {
      return serial(async () => {
        await store.replace([]);
        head = { seq: 0, hash: ZERO };
      });
    },
    on(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
