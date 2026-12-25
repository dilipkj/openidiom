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
export declare function memoryStore(): CounterStore;
/**
 * Counts in one JSON file. Every change is written to a temporary file that is then renamed over
 * the old one, so a crash leaves either the old file or the new one, never half of one. Writes are
 * coalesced: one at a time, and the latest counts win. Node only.
 */
export declare function fileStore(path: string): Promise<CounterStore>;
