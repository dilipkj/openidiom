/**
 * Slates on the page. A slate is drawn over the app's own content area in the app's own look, so it reads
 * as one more page of the app. It is changed by asking, or with the few buttons on it, and a saved one
 * gets a link in the app's menu.
 *
 * The engine part (checking, changing, refreshing) is ../slates.ts and never touches the page.
 */
import type { Policy, Slate, SlateKind, SlateNote } from '../types.js';
import type { SlateBlockView, SlateRefresh, SlateViewRow } from '../slates.js';
import type { DomAdapter, ElementLookup } from './adapter.js';
import type { Shelf } from './given.js';
import type { SlateLook } from './look.js';
import type { ShareConfig, SharedLink } from './share.js';
import type { ThemeStops } from './tokens.js';
/** Draws one block with the app's own component. Return null to have Open Idiom draw it. */
export type SlateComponent = (view: SlateBlockView, tools: {
    open(row: SlateViewRow): void;
}) => Element | null | undefined;
export interface SlateStore {
    load(): unknown[] | Promise<unknown[]>;
    save(slates: Slate[]): void | Promise<void>;
}
export interface SlatesConfig {
    /** The part of the app a slate takes the place of. Default: where Open Idiom reads the page. */
    mount?: ElementLookup;
    /** Selector of the menu that gets a link for each saved slate. The link copies one that is already there. */
    nav?: string;
    /** The app's own components, by kind. Any kind left out is drawn by Open Idiom in the app's look. */
    components?: Partial<Record<SlateKind, SlateComponent>>;
    /** Corrects what Open Idiom read off the page, such as `{ accent: '#0A66C2' }`. */
    look?: Partial<SlateLook>;
    /** Where saved slates are kept. Default: this browser's localStorage. */
    store?: SlateStore;
    /** Lets a person share a copy of a view by link, through an Open Idiom server that has sharing on. */
    share?: ShareConfig;
}
export interface SlateDesk {
    /** Saved slates, in the order they were saved. */
    readonly saved: Slate[];
    /** The slate on screen. */
    readonly open: Slate | null;
    show(id: string): Promise<boolean>;
    close(): void;
    save(title?: string): boolean;
    /** quiet: nothing is said in the bar, because what called this says it. */
    remove(id: string, quiet?: boolean): boolean;
    /** A saved one gets a new name. */
    rename(id: string, title: string): boolean;
    /** Saves a second one like it, next to it. */
    copy(id: string): boolean;
    /** One place up (-1) or down (1) in the menu. */
    move(id: string, by: number): boolean;
    /** Puts back one that was removed, where it was. */
    restore(id: string): boolean;
    undo(): boolean;
    refresh(): Promise<SlateRefresh | null>;
    /** Writes a note on the open view: beside a row, on a block, or on the whole view when nothing is named. Null when there is no such place. */
    addNote(text: string, at?: {
        block?: string;
        row?: string;
    }): SlateNote | null;
    removeNote(id: string): boolean;
    /** Sends every note that has not been sent, as one ask. False when there is none, or no view is open. */
    sendNotes(): Promise<boolean>;
    /** The link to a copy of a saved view, when it has one that works. */
    linkOf(id: string): SharedLink | null;
    /** Opens the box where the person can share the open view. Nothing is shared until they press the button in it. False when sharing is not available. */
    share(): Promise<boolean>;
    /** Turns a view's link off. False when the server could not be reached. */
    stopSharing(id: string): Promise<boolean>;
    /** Called when a slate is opened, closed, changed, saved or removed. */
    on(fn: () => void): () => void;
}
export interface DeskParts {
    doc: Document;
    win: Window;
    key: string;
    config: SlatesConfig;
    root?: ElementLookup;
    /** The page, with the rows the app's own tools brought back. */
    shelf: Shelf;
    /** Id of the app's page, as it says itself. */
    current(): string;
    policy(): Policy;
    storage: {
        get(key: string): string | null;
        set(key: string, value: string): void;
    };
    /** Resolves when the ask is over. */
    ask(text: string): Promise<unknown>;
    status(text: string): void;
    /** What the app is called. */
    app?: string;
    /** Writes a line in the trail. */
    trail(data: Record<string, unknown>): void;
    theme(): {
        stops: ThemeStops;
        pen: string;
        mark: string;
    };
    /** Opens the ask box for a new view. */
    compose?(): void;
}
export interface Desk extends SlateDesk {
    /** The adapter the runner gets: it can show slates, and puts the page back before it touches it. */
    readonly adapter: DomAdapter;
    readonly hasNav: boolean;
    /** The last slate that was open and is not saved, so it can be gone back to. */
    readonly draft: Slate | null;
    pageChanged(): void;
    recheck(): Promise<void>;
    /** The theme changed. */
    redress(): void;
    /** Said out loud while a note is being written: it goes in the note. */
    dictate(text: string): boolean;
    /** The open view, for a pointer that works on it as on the page. */
    readonly sheet: Element | null;
    destroy(): void;
}
export declare const SLATE_CHIPS: {
    back: string;
    save: string;
};
export declare function createDesk(parts: DeskParts): Desk;
