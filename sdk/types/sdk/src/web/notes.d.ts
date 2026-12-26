/**
 * Notes on a custom view. The person points at a row, a block or the title, writes beside it, and sends
 * all of the notes together. Each answer comes back beside its note.
 *
 * This is only what is seen and pressed. The notes themselves belong to whoever makes this: slates.ts keeps
 * them on the view and sends them to the model, and the page behind a shared link sends them to its owner.
 */
import type { SlateNote } from '../types.js';
import type { Spot } from './sheet.js';
import type { ThemeStops } from './tokens.js';
export interface NotesOptions {
    doc: Document;
    win: Window;
    /** The scrolling part the view is drawn in, or null when none is on screen. */
    sheet(): HTMLElement | null;
    spots: WeakMap<Element, Spot>;
    theme(): {
        stops: ThemeStops;
        accent: string;
    };
    list(): SlateNote[];
    add(spot: Spot, text: string): void;
    edit(id: string, text: string): void;
    remove(ids: string[]): void;
    send(): void;
    /** Opens the passage an answer came from. */
    onSource?(note: SlateNote): void;
    /** Said for screen readers and shown in the bar. */
    status(text: string): void;
    /** False for a note that is not this person's to take away. */
    mayRemove?(note: SlateNote): boolean;
    /** One more thing to do on the strip once notes are answered. */
    after?(): {
        label: string;
        run(): void;
    } | null;
    /** What each text on the strip says, where it is not the usual one. */
    words?: Partial<Words>;
}
interface Words {
    /** Before the first note. */
    empty: string;
    send(n: number, theirs: number): string;
    sending: string;
    /** Under a note that was sent and has no answer. Nothing when left out. */
    sent?: string;
}
export interface NotesLayer {
    readonly active: boolean;
    /** Point at things and write beside them, until it is done. */
    start(): void;
    stop(): void;
    /** Puts the notes on a sheet that was just drawn. */
    draw(): void;
    setSending(on: boolean): void;
    /** Said out loud while a note is open: the words go in the note. False when none is open. */
    dictate(text: string): boolean;
    setTheme(): void;
    destroy(): void;
}
export declare function createNotes(o: NotesOptions): NotesLayer;
export {};
