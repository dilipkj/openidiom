/**
 * Sharing a custom view by link, on the side of the person who shares it: makes the link, renews the copy,
 * turns it off and fetches the notes people left. What goes in a copy and how it is locked is in
 * ../shared.ts, and the server's part in packages/server/src/shares.ts.
 *
 * The link and the word that controls it stay in this browser's storage. They are never given to the
 * app's own store of views, because whoever has them can read the copy or turn it off.
 */
import type { Slate, SlateNote } from '../types.js';
import { packView } from '../shared.js';
import type { SharedView } from '../shared.js';
export interface ShareConfig {
    /** Base address of an Open Idiom server with sharing on, such as "/openidiom" or "https://openidiom.example.com". */
    endpoint: string;
    /** Sent when a link is made, when the server asks who is calling. A server with the free allowance needs none. */
    token?: string | (() => string | null | undefined | Promise<string | null | undefined>);
}
/** A link that works now. */
export interface SharedLink {
    url: string;
    /** ISO time it stops working. */
    until: string;
}
export interface SharingParts {
    win: Window;
    key: string;
    config: ShareConfig;
    storage: {
        get(key: string): string | null;
        set(key: string, value: string): void;
    };
    pack(slate: Slate): SharedView;
}
export interface Sharing {
    /** How long a link may work, in days, or null while the server has not said that it shares. */
    readonly days: number[] | null;
    /** Asks the server once whether it shares. */
    ready(): Promise<boolean>;
    of(slate: string): SharedLink | null;
    /** Ids of the views that have a link that works. */
    live(): string[];
    /** True when the view is not what the link shows any more. */
    behind(slate: Slate): boolean;
    make(slate: Slate, days: number): Promise<SharedLink>;
    update(slate: Slate): Promise<SharedLink>;
    /** False when the server could not be reached, and the link may still work. */
    stop(slate: string): Promise<boolean>;
    /** Notes that came in since the last time, at most `room` of them. */
    fetch(slate: Slate, room: number): Promise<SlateNote[]>;
}
export declare class ShareError extends Error {
}
export declare function createSharing(o: SharingParts): Sharing;
export { packView };
export interface ShareBoxOptions {
    doc: Document;
    /** What the copy would hold now. */
    view: SharedView;
    link: SharedLink | null;
    behind: boolean;
    days: number[];
    busy: boolean;
    trouble: string;
    make(days: number): void;
    copy(url: string): void;
    update(): void;
    stop(): void;
    close(): void;
}
/** Says what the link will show before it is made, and holds everything there is to do with it afterwards. */
export declare function drawShareBox(o: ShareBoxOptions): HTMLElement;
/** How many more notes a view can take in. */
export declare const roomFor: (slate: Slate) => number;
