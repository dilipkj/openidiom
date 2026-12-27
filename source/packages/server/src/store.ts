/**
 * Counters for the free allowance. Keys carry the UTC day, so a new day starts from zero.
 * The memory store suits one process; the file store keeps counts across restarts. A store on
 * shared storage (a KV namespace, a Durable Object, Redis) implements the same interface.
 */

export interface CounterStore {
  /** Adds `by` (which may be negative) and returns the new total. Must be atomic per key. */
  add(key: string, by: number): Promise<number>;
  get(key: string): Promise<number>;
  /** Drops every counter whose key does not start with `prefix`. Called once a day. */
  keepOnly(prefix: string): Promise<void>;
  /** Waits until every change so far is stored. */
  flush(): Promise<void>;
}

class Counts {
  readonly map = new Map<string, number>();

  add(key: string, by: number): number {
    const next = (this.map.get(key) ?? 0) + (Number.isFinite(by) ? by : 0);
    if (next === 0) this.map.delete(key);
    else this.map.set(key, next);
    return next;
  }

  keepOnly(prefix: string): boolean {
    let dropped = false;
    for (const key of [...this.map.keys()]) {
      if (!key.startsWith(prefix)) {
        this.map.delete(key);
        dropped = true;
      }
    }
    return dropped;
  }
}

export function memoryStore(): CounterStore {
  const counts = new Counts();
  return {
    async add(key, by) {
      return counts.add(key, by);
    },
    async get(key) {
      return counts.map.get(key) ?? 0;
    },
    async keepOnly(prefix) {
      counts.keepOnly(prefix);
    },
    async flush() {},
  };
}

interface FileShape {
  v: 1;
  counters: Record<string, number>;
}

/**
 * Counts in one JSON file. Every change is written to a temporary file that is then renamed over
 * the old one, so a crash leaves either the old file or the new one, never half of one. Writes are
 * coalesced: one at a time, and the latest counts win. Node only.
 */
export async function fileStore(path: string): Promise<CounterStore> {
  // Named at run time so bundles for runtimes without node:fs (Workers, browsers) still build.
  const fsName = 'node:fs/promises';
  const fs = (await import(fsName)) as typeof import('node:fs/promises');
  const counts = new Counts();

  try {
    const parsed = JSON.parse(await fs.readFile(path, 'utf8')) as Partial<FileShape>;
    for (const [key, value] of Object.entries(parsed.counters ?? {})) {
      if (typeof value === 'number' && Number.isFinite(value)) counts.map.set(key, value);
    }
  } catch (err) {
    // No file yet is the normal first start. A damaged file must not be overwritten silently.
    if ((err as { code?: string }).code !== 'ENOENT') {
      throw new Error(`The counter file ${path} could not be read. Move it aside to start from zero.`);
    }
  }
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (slash > 0) await fs.mkdir(path.slice(0, slash), { recursive: true });

  let dirty = false;
  let writing: Promise<void> | null = null;
  let failure: unknown = null;

  async function writeOnce(): Promise<void> {
    dirty = false;
    const body: FileShape = { v: 1, counters: Object.fromEntries(counts.map) };
    const temp = `${path}.tmp`;
    await fs.writeFile(temp, JSON.stringify(body), { mode: 0o600 });
    await fs.rename(temp, path);
  }

  function schedule(): void {
    dirty = true;
    if (writing) return;
    writing = (async () => {
      try {
        while (dirty) await writeOnce();
        failure = null;
      } catch (err) {
        // Counting goes on in memory; the next change tries the file again.
        failure = err;
      } finally {
        writing = null;
      }
    })();
  }

  return {
    async add(key, by) {
      const next = counts.add(key, by);
      schedule();
      return next;
    },
    async get(key) {
      return counts.map.get(key) ?? 0;
    },
    async keepOnly(prefix) {
      if (counts.keepOnly(prefix)) schedule();
    },
    async flush() {
      while (writing) await writing;
      if (failure) throw failure;
    },
  };
}
