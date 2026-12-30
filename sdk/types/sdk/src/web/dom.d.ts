import type { PageInfo, Passage, Snapshot, TextRange } from '../types.js';
export interface ReadPageOptions {
    /** Where to read. Default: the body. */
    root?: Element;
    /** Page id written on every passage. Default "here". */
    page?: string;
    /** Passage id prefix. Default "P", giving P1, P2, ... */
    prefix?: string;
    /** CSS selectors that are never read. Open Idiom's own UI and [data-openidiom="off"] are always skipped. */
    offLimits?: string[];
    /** A block longer than this splits at sentence ends. Default 600. */
    maxPassageChars?: number;
    /** Default 800. On a long page the passages kept are the ones around the screen. */
    maxPassages?: number;
}
export interface PageReading {
    passages: Passage[];
    /** Heading elements in document order. */
    headings: Element[];
    /** Ids of passages whose first block meets the viewport. */
    inView: string[];
    /** Maps passage offsets back to the DOM. Null when the passage is unknown or its text changed or left the page. */
    rangeFor(passageId: string, range: TextRange): Range | null;
    /** The block of the passage's first text. */
    elementFor(passageId: string): Element | null;
}
export interface CollectLinksOptions {
    root?: Element;
    /** Default 40. */
    max?: number;
    /** Count links such as "#/deals" and "#deals" as pages, for an app whose router uses the fragment. Default false. */
    hashPages?: boolean;
}
/**
 * Reads the visible text of the page as numbered passages in document order.
 * Never throws: a page it cannot read gives an empty reading.
 */
export declare function readPage(opts?: ReadPageOptions): PageReading;
/** What the person has selected, limited to text the reading could read. */
export declare function readSelection(reading: PageReading): Snapshot['selection'];
/** The text inside a range, limited to what the reading could read, and the passage it starts in. */
export declare function readRange(reading: PageReading, range: Range): {
    passage?: string;
    text: string;
} | undefined;
/**
 * Same-origin http and https links as pages the model may open, N1, N2, ... Links inside nav or
 * header come first, then the rest, each in document order. A link that hands over a file or
 * calls an API is an action, not a page, and is left out (see links.ts).
 */
export declare function collectLinks(opts?: CollectLinksOptions): PageInfo[];
