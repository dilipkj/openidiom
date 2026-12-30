/**
 * Finds the rows a tool brought back in the text of the app's own page. Careful on purpose: a row that could be two
 * lines of the page is not marked at all, because a mark on the wrong line is worse than none. Pure: no DOM.
 */
import type { Passage, TextRange } from '../types.js';
export interface RowMatch {
    passage: string;
    /** The row's name, in the passage. */
    range: TextRange;
    /** Columns whose value the passage does not say. */
    missing: number[];
}
/** A value the ways a page may write it: 4000 as $4,000, and 2026-12-04 as December 4, 2026. */
export declare function wordsOf(value: string): RegExp | null;
export declare function matchRows(columns: string[], rows: string[][], passages: Passage[]): Map<number, RowMatch>;
export declare namespace matchRows {
    var key: (columns: string[], rows: string[][], i: number) => string | null;
}
/** A date as a note writes it: Dec 4, 2026. Anything else stays as it is. */
export declare function shortDate(value: string): string;
