import type { SavedView, Snapshot, ViewKind } from './types.js';
/** What each kind is called when the model gives no title. */
export declare const VIEW_NAMES: Record<ViewKind, string>;
/**
 * Turns a view line into a view the app can keep: seven kinds, text only. It keeps to the rule of custom views:
 * a row or item that names no passage the snapshot holds is left out, and so is a figure that is not in its passage,
 * with the clause it stands in. A year that was only filled in goes, and the day stays.
 * `dropped` counts both, and `leftOut` on the view counts the rows and items.
 * Caps: 40 rows or items, 8 columns, 200 characters a cell. Null when nothing is left to show.
 */
export declare function normalizeView(action: unknown, snapshot: Snapshot): {
    view: Omit<SavedView, 'id' | 'ask' | 'at'>;
    dropped: number;
} | null;
