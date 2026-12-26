import type { Passage, TextRange } from './types.js';
/**
 * Collapses whitespace, straightens curly quotes and dashes, writes out ligatures, the one-character
 * ellipsis and full-width forms, lower-cases.
 * map[i] is the raw offset of the character that produced norm[i].
 */
export declare function normMap(s: string): {
    norm: string;
    map: number[];
};
/** Where a quote sits in a passage. loose: only the letters and figures match, not the punctuation. */
export interface QuotePlaces {
    ranges: TextRange[];
    loose: boolean;
}
/**
 * Every place the quote sits in the text, in order. The first pass compares the words as written after
 * normMap, then again without quote marks and punctuation at the ends. Only when that finds nothing, the
 * second pass compares letters and figures alone, so a missing comma or hyphen does not lose the place.
 * A match never cuts a figure (48 is not in 48,000) and never starts inside a word (art is not in started).
 * One that ends inside a word counts only when no whole one is there. A single character matches only when
 * it is the whole text. A quote that is not there gives no ranges, never the whole passage.
 */
export declare function findQuotes(text: string, quote: string): QuotePlaces;
/** The first place the quote sits in the text, or null. See findQuotes. */
export declare function findQuote(text: string, quote: string): TextRange | null;
/** What tells two places with the same words apart: words said to sit beside the right one, and places already marked. */
export interface QuoteHints {
    near?: (string | undefined)[];
    marked?: TextRange[];
}
export type QuoteFound = {
    range: TextRange;
    loose: boolean;
} | {
    range: null;
    miss: 'not_found' | 'ambiguous';
    count: number;
};
/**
 * The one place the quote means. When the words are there more than once, the hints decide, first hint
 * first: a place inside the hint, else the one place closest to it. With no hint that settles it the
 * answer is "ambiguous", because marking the wrong one of two equal figures is worse than marking none.
 */
export declare function locateQuote(text: string, quote: string, hints?: QuoteHints): QuoteFound;
/** The run of words in the text that shares the most with the quote, for telling a model what is really there. */
export declare function closestText(text: string, quote: string): string | null;
/** Passage ids are compared without brackets or spaces, in upper case: "[p2]" and " p2 " both mean P2. */
export declare function passageKey(id: unknown): string;
/** Page and control ids are compared trimmed, in lower case. */
export declare function idKey(id: unknown): string;
export declare function keywords(q: string): string[];
/**
 * Whether word starts a word somewhere in haystack, so "win" finds "wins" and "winning" but not
 * "Northwind". Keywords are stems, so matching the start of a word is what keeps plurals and tenses.
 */
export declare function startsWord(haystack: string, word: string): boolean;
/** Best first. Ties keep document order. */
export declare function rankPassages(passages: Passage[], ask: string, currentPage?: string): {
    passage: Passage;
    score: number;
}[];
export declare function countWords(s: string): number;
/**
 * Cuts to at most max words. The cut lands on the last sentence end inside the limit when there is one.
 * Otherwise it goes back to where a phrase starts, so "120 seats on a one year term" ends at "120 seats"
 * and not at "on a one year". A condition is never cut in half that way. The result ends with a full stop.
 */
export declare function clampWords(s: string, max: number): {
    text: string;
    trimmed: boolean;
};
/** Strips markdown marks, code fences and newlines from a line that will be spoken. */
export declare function cleanSay(s: string): string;
/**
 * Collapses whitespace, trims and cuts to max characters. Anything that is not text, a number
 * or a boolean gives "". Stops reading once it has enough, so a huge input costs nothing.
 */
export declare function clip(s: unknown, max: number): string;
/**
 * JSON with keys sorted by code unit at every level, so equal data always gives equal text.
 * Like JSON.stringify it drops undefined and functions in objects and writes them as null in
 * arrays. Unlike it, it never throws: a cycle is written as "[Circular]" and a value that cannot
 * be read as "[Unreadable]".
 */
export declare function stableStringify(value: unknown): string;
export declare function sha256Hex(s: string): Promise<string>;
/** Case-insensitive. "*" matches any run of characters, including none. The whole value must match. */
export declare function globMatch(pattern: string, value: string): boolean;
/** True when any pattern matches any candidate. Empty and missing candidates are skipped. */
export declare function matchAny(patterns: string[], candidates: (string | undefined | null)[]): boolean;
