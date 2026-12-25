import type { Trail, TrailCheck, TrailEntry, TrailStore } from './types.js';
/**
 * A store may also say what its newest entry is. The trail then reads the tail before every append,
 * so a second tab or worker writing to the same store extends the chain instead of forking it.
 */
export type TailStore = TrailStore & {
    last(): Promise<TrailEntry | null>;
};
/**
 * Recompute every hash and check every link. `brokenAt` is the position in `entries` (from 0) of the
 * first entry that does not hold: an edited entry points at itself, a removed one at the entry after the gap.
 */
export declare function verifyEntries(entries: TrailEntry[]): Promise<TrailCheck>;
/** JSON Lines: one entry per line, newline terminated. */
export declare function toJSONL(entries: TrailEntry[]): string;
/** Lines that are not a trail entry are skipped. A gap they leave shows up in `verifyEntries`. */
export declare function fromJSONL(text: string): TrailEntry[];
export declare function memoryStore(initial?: TrailEntry[]): TrailStore;
type TextStorage = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
};
/** The whole trail as JSON Lines under one key. `storage` defaults to `globalThis.localStorage`. */
export declare function localStorageStore(key: string, storage?: TextStorage): TailStore;
/** One object store keyed by seq. Works in pages and in service workers. */
export declare function indexedDbStore(dbName: string): TailStore;
/**
 * The audit trail. Appends, reads, prunes and clears all go through one promise queue, so two appends
 * made in the same tick still get consecutive seq numbers and the chain never forks.
 */
export declare function createTrail(opts?: {
    store?: TrailStore;
    now?: () => Date;
}): Trail;
export {};
