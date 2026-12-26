/**
 * A copy of a custom view that can leave the app: what goes in it, and the lock on it.
 *
 * A copy holds only what was on screen. Hidden columns, rows the policy keeps from this person, the
 * passages behind the rows and everything else in the app stay where they are. It is locked in the page
 * with a key that stands after the # in the link, which a browser never sends to a server.
 *
 * Pure apart from Web Crypto: no DOM, no storage. The browser part is web/share.ts, the page a link opens
 * is apps/view, and the server part is packages/server/src/shares.ts.
 */
import type { Slate, SlateNote } from './types.js';
import type { SlateBlockView } from './slates.js';
/** One view as the person with the link gets it. */
export interface SharedView {
    v: 1;
    title: string;
    /** What the app is called. */
    app?: string;
    /** ISO time its values were read in the app. */
    checked: string;
    /** The app's names of the pages its rows are from, by id. */
    pages: Record<string, string>;
    /** The app's look, as the custom properties the sheet is drawn with. */
    look: Record<string, string>;
    blocks: SlateBlockView[];
    /** What people with the link wrote and was answered. */
    notes: SlateNote[];
}
/** A note on its way back from someone with the link. */
export interface GuestNote {
    id: string;
    block: string;
    row?: string;
    about: string;
    text: string;
    by: string;
}
export declare const SHARED_NAME = 40;
export declare function packView(slate: Slate, more: {
    app?: string;
    pageName(id: string): string;
    look: Record<string, string>;
}): SharedView;
/** Emails and phone numbers in a copy, so the person can be told before they hand it on. */
export declare function personalIn(view: SharedView): {
    emails: number;
    phones: number;
};
/** A copy that was unlocked, checked part by part before it is drawn. Null when it is not one. */
export declare function readView(raw: unknown): SharedView | null;
/** A note from a link as it is kept on the view. Its words are a guest's: they are shown, and only sent to the model when the person sends them. */
export declare function readGuestNote(raw: unknown, slate: Slate, at: string): SlateNote | null;
/** 32 random bytes, as they stand in a link. */
export declare const newSecret: () => string;
export declare const isSecret: (text: unknown) => text is string;
/** What the server keeps instead of a word it must recognise. */
export declare const hashOf: (text: string) => Promise<string>;
export interface ViewLock {
    /** Sent to the server to show that the caller holds the link. The key cannot be worked out from it. */
    pass: string;
    seal(what: 'view' | 'note', value: unknown): Promise<string>;
    /** Null when it was not locked with this key, was changed on the way, or is the other kind of thing. */
    open(what: 'view' | 'note', locked: string): Promise<unknown>;
}
/** The key and the pass, both made from the secret in the link. */
export declare function lockOf(secret: string): Promise<ViewLock>;
