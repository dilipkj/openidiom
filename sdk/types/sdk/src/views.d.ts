import type { SavedView, Snapshot, ViewKind } from './types.js';
/** What each kind is called when the model gives no title. */
export declare const VIEW_NAMES: Record<ViewKind, string>;
/**
 * Turns a view line into a view the app can keep: seven kinds, text only. A row or item that cites a
 * passage the snapshot does not hold keeps its text and loses the citation, and `dropped` counts it.
 * Caps: 40 rows or items, 8 columns, 200 characters a cell. Null when nothing is left to show.
 */
export declare function normalizeView(action: unknown, snapshot: Snapshot): {
    view: Omit<SavedView, 'id' | 'ask' | 'at'>;
    dropped: number;
} | null;
