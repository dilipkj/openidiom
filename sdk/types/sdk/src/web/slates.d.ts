/**
 * Slates on the page. A slate is drawn over the app's own content area in the app's own look, so it reads
 * as one more page of the app. It is changed by asking, or with the few buttons on it, and a saved one
 * gets a link in the app's menu.
 *
 * The engine part (checking, changing, refreshing) is ../slates.ts and never touches the page.
 */
import type { Policy, Slate, SlateKind } from '../types.js';
import type { SlateBlockView, SlateRefresh, SlateViewRow } from '../slates.js';
import type { DomAdapter, ElementLookup } from './adapter.js';
import type { SlateLook } from './look.js';
/** Draws one block with the app's own component. Return null to have Sayso draw it. */
export type SlateComponent = (view: SlateBlockView, tools: {
    open(row: SlateViewRow): void;
}) => Element | null | undefined;
export interface SlateStore {
    load(): unknown[] | Promise<unknown[]>;
    save(slates: Slate[]): void | Promise<void>;
}
export interface SlatesConfig {
    /** The part of the app a slate takes the place of. Default: where Sayso reads the page. */
    mount?: ElementLookup;
    /** Selector of the menu that gets a link for each saved slate. The link copies one that is already there. */
    nav?: string;
    /** The app's own components, by kind. Any kind left out is drawn by Sayso in the app's look. */
    components?: Partial<Record<SlateKind, SlateComponent>>;
    /** Corrects what Sayso read off the page, such as `{ accent: '#0A66C2' }`. */
    look?: Partial<SlateLook>;
    /** Where saved slates are kept. Default: this browser's localStorage. */
    store?: SlateStore;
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
    /** Called when a slate is opened, closed, changed, saved or removed. */
    on(fn: () => void): () => void;
}
export interface DeskParts {
    doc: Document;
    win: Window;
    key: string;
    config: SlatesConfig;
    root?: ElementLookup;
    adapter: DomAdapter;
    /** Id of the app's page, as it says itself. */
    current(): string;
    policy(): Policy;
    storage: {
        get(key: string): string | null;
        set(key: string, value: string): void;
    };
    ask(text: string): void;
    status(text: string): void;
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
    destroy(): void;
}
export declare const SLATE_CHIPS: {
    back: string;
    save: string;
};
export declare function createDesk(parts: DeskParts): Desk;
