/**
 * Rows the app's own agent or tool brought back, shown where the person already looks: on the app's own page.
 * Each one is looked for in the list, table or cards on screen, marked there, and what the page does not say is
 * written beside it. Nothing new is drawn. A table of its own is made by the desk, when somebody asks for one.
 */
import { rowsFrom } from '../handoff.js';
import type { SharedData, SharedResult } from '../handoff.js';
import type { Policy, Snapshot } from '../types.js';
import type { DomAdapter } from './adapter.js';
/** Rows one tool handed over. */
export interface Given {
    /** The id a policy can name: "tool:hubspot-open-deals". */
    id: string;
    source: string;
    title: string;
    name: string;
    /** Its number in the ids of its rows: G1R1, G1R2. */
    n: number;
    at: number;
    columns: string[];
    rows: string[][];
    total: number;
    url?: string;
    again?(): unknown;
}
export declare const givenName: (id: string) => string;
/** "the first 40 of 312 rows", or "12 rows" when that is all of them. */
export declare const howMany: (g: Given, most?: number) => string;
export interface ShelfParts {
    doc: Document;
    win: Window;
    adapter: DomAdapter;
    policy(): Policy;
    /** An approval card is open. Nothing may be drawn over what it is about. */
    asking(): boolean;
    /** The list on screen may be scrolled to find a row: the page may be read, and the policy does not rule out "find_in_list". */
    mayLook(): boolean;
    /** Writes in the trail that rows were handed over: where from and how many, never what they say. */
    log(data: Record<string, unknown>): void;
}
/** What custom views add, when the app has them on. */
export interface ShelfViews {
    /** Draws the rows as a table of their own. */
    draw(g: Given, snap: Snapshot): Promise<boolean>;
    /** Reads the page, the part under an open view too. */
    read(): Promise<Snapshot>;
    /** A view is over the page. */
    covered(): boolean;
    /** Takes an open view away, so that marks on the page can be seen. */
    uncover(): void;
    /** Tool pages with rows on the open view. */
    onShow(): Set<string>;
}
export interface Shelf {
    /** The page's adapter, which also knows the rows. */
    readonly adapter: DomAdapter;
    readonly list: readonly Given[];
    views: ShelfViews | null;
    give(data: SharedData): Promise<SharedResult>;
    forget(source?: string): void;
    row(chunk: string): {
        g: Given;
        i: number;
    } | null;
    /** Keeps the rows, in place of the ones the same source gave under the same title. */
    take(data: SharedData, read: NonNullable<ReturnType<typeof rowsFrom>>): Given;
    /** The row's values as the policy lets them be shown. */
    cells(g: Given, i: number, allowed: string): string[];
    destroy(): void;
}
export declare function createShelf(parts: ShelfParts): Shelf;
