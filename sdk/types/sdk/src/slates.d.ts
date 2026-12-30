/**
 * Slates: pages a person asks for and the app never had. A slate is a few blocks, and a block is rows
 * plus a layout. Data and layout are kept apart, so "make it cards" changes one word and no value.
 *
 * Every row names the passage it came from. A figure or a date the passage does not hold is left out,
 * and a cell copied from its passage remembers the words around it, so opening the slate again reads
 * the value as it is now without asking a model.
 *
 * Pure: no DOM, no storage. The browser part is web/slates.ts.
 */
import type { SentNote, Slate, SlateAction, SlateBlock, SlateKind, SlateLink, SlateNote, SlateOutline, SlateReply, SlateRow, Snapshot } from './types.js';
export declare const SLATE_CAPS: {
    readonly blocks: 6;
    readonly rows: 40;
    readonly columns: 8;
    readonly sources: 4;
    readonly cell: 160;
    readonly title: 80;
    readonly changes: 12;
    readonly notes: 30;
    readonly note: 280;
    readonly send: 12;
    readonly reply: 220;
};
/** A slate is several blocks of rows, and one cut off half way is a line that never arrives. */
export declare const SLATE_MAX_TOKENS = 2400;
export declare const SLATE_KIND_NAMES: Record<SlateKind, string>;
/** A day as a sortable number (milliseconds, UTC), or null. A date with no year is not a day anyone can sort. */
export declare function parseDay(text: string): number | null;
/** An amount as a number, its sign, and whether it was rounded for show ("$1.24M"). */
export declare function parseAmount(text: string): {
    value: number;
    symbol: string;
    rounded: boolean;
} | null;
/**
 * Every number and month in the cell is in the passage. Words around them may be the model's own. A
 * number inside a code ("CHEM201") holds when the passage has the same code.
 */
export declare function figuresHold(text: string, cell: string): boolean;
/** The one value that now stands where the cell was copied from, or null when that is not certain. */
export declare function readLink(text: string, link: SlateLink): string | null;
type Holds = (text: string, value: string) => boolean;
/**
 * What a cell may say, given the text it comes from, or null when a figure in it is not there. Two things are put right
 * rather than thrown away: a year that was filled in goes ("Dec 16, 2026" where the page only says "December 16"), and
 * clauses may each come from a different one of the texts.
 */
export declare function asWritten(cell: string, texts: string[], holds?: Holds): string | null;
/** The start of a cell that did not hold: its first clause, and each one after it that the texts do have. Null when the first is not there. */
export declare function heldClauses(cell: string, texts: string[], holds?: Holds): string | null;
export interface SlateCheck {
    action: SlateAction;
    /** Rows left out because they named no passage the model was shown, or had nothing left. */
    rows: number;
    /** Cells emptied and answers left out because a figure or date in them is not in their passage. */
    figures: number;
}
/**
 * Turns a slate line into one the app can keep. `blocks` makes a new slate; `change` edits the one that is
 * open. Checking the result again gives the same result, because the server and the page both do it.
 */
export declare function checkSlate(raw: unknown, snapshot: Snapshot): SlateCheck | null;
export declare function makeSlate(action: SlateAction, snapshot: Snapshot, meta: {
    id: string;
    ask: string;
    at: string;
}): Slate;
/** A new slate with the change made. The one passed in is left alone, so it can be kept for undo. */
export declare function changeSlate(slate: Slate, action: SlateAction, snapshot: Snapshot, at?: string): Slate;
export interface SlateRefresh {
    slate: Slate;
    /** Cells whose value is not what it was. */
    changed: number;
    /** Rows whose passage is not there any more. */
    gone: number;
    /** Passages that joined a section the slate draws on. */
    fresh: {
        page: string;
        heading: string;
        count: number;
    }[];
}
/**
 * Reads every row's passage again. `snapshot` must be the filtered one: a row from a page this person may
 * not read comes back hidden, whatever the slate remembers. Nothing here calls a model.
 */
export declare function refreshSlate(slate: Slate, snapshot: Snapshot, at: string): SlateRefresh;
export type ColumnType = 'date' | 'amount' | 'text';
export interface SlateViewRow {
    /** Tells the row from the others in its block, and stays the same when its values change. */
    key: string;
    chunk: string;
    page: string;
    /** The other pages its values come from. */
    also?: string[];
    state?: SlateRow['state'];
    cells: {
        text: string;
        was?: string;
    }[];
}
/** Every page a row draws on, its own first. */
export declare const pagesOf: (row: SlateViewRow) => string[];
/** One block, ready to draw: columns left out, rows filtered, sorted and totalled. This is what an app's own component gets. */
export interface SlateBlockView {
    id: string;
    kind: SlateKind;
    title: string;
    columns: {
        name: string;
        type: ColumnType;
    }[];
    rows: SlateViewRow[];
    /** Rows under the values of the grouping column, in the order they first appear. One group with no name otherwise. */
    groups: {
        name: string;
        rows: SlateViewRow[];
    }[];
    total?: {
        column: string;
        text: string;
    };
    across: boolean;
    half: boolean;
    /** Which visible column plays which part. -1 when none does. */
    roles: {
        when: number;
        title: number;
        value: number;
    };
}
/** A row is known by the words it was found by, never by the words themselves, which this person may not be allowed to see any more. */
export declare function rowKeys(block: SlateBlock): Map<SlateRow, string>;
export declare function viewBlock(block: SlateBlock): SlateBlockView;
/** The notes that go to the model together, numbered in the order they stand on the slate. */
export declare function notesToSend(slate: Slate): {
    ids: string[];
    notes: SentNote[];
};
/** Puts each answer beside its note. `ids` are the notes in the order they were numbered. */
export declare function answerNotes(slate: Slate, replies: SlateReply[], ids: string[], snapshot: Snapshot): Slate;
/** A note from storage or from a shared link, or null when it is not one. */
export declare function reviveNote(value: unknown): SlateNote | null;
/** What the model is told about the open slate: its shape, never its values. */
export declare function outlineSlate(slate: Slate, closed?: boolean): SlateOutline;
/** A slate from storage, or null when it is not one. Anything may have written to that storage. */
export declare function reviveSlate(value: unknown): Slate | null;
export {};
