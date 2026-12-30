/**
 * Sends this page's trail to an Open Idiom server that has its activity page on, so the developer who
 * runs the app can see what was asked. Off unless the app sets `activity`. What the policy leaves out of
 * the trail (`trail.ask_text`, `trail.quote_text`) is not in what is sent, and neither is who asked.
 * One empty batch goes first, so the server can count a visit where nobody asked anything.
 */
import type { TrailEntry } from '../types.js';
export interface ActivityConfig {
    /** Base address of the Open Idiom server, such as "/openidiom" or "https://openidiom.example.com". */
    url: string;
    /** Sent as a bearer token, where the server asks who is calling. The same one `proxy()` gets. */
    token?: string | (() => string | null | undefined | Promise<string | null | undefined>);
    /** False counts how the app is used and never sends what was asked. The bar's settings say which. Default true. */
    words?: boolean;
}
export interface ActivityLink {
    add(entry: TrailEntry): void;
    destroy(): void;
}
/** `onOff` is told once, when the server says its activity page is off. Nothing more is sent then. */
export declare function createActivityLink(win: Window, config: ActivityConfig, onOff?: () => void): ActivityLink;
