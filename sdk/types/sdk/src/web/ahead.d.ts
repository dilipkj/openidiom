/**
 * Reads the pages an app links to before anyone opens them, so an answer on one of them takes one model
 * call and not two.
 *
 * It asks the server for the page the way a browser fetches a link ahead of time, draws the answer in a
 * hidden frame where no script can run, reads the words and throws the frame away. It is careful about what
 * it asks for, because asking is already a visit:
 *
 * - only links in the app's own menu, on this site, that the policy lets Open Idiom both open and read;
 * - never one whose name or address sounds like doing something, such as "Sign out" or "/items/3/archive";
 * - never a page that does not load Open Idiom itself, because the app left it out there;
 * - nothing before the person shows an interest in the bar, and nothing on a connection that saves data.
 *
 * What it read is kept in memory for a minute and dropped as soon as something is saved or changed. The
 * runner holds every answer from it against the real page.
 */
import type { PageInfo, Policy } from '../types.js';
import type { ReadPassage } from './adapter.js';
/** The name of the hidden frame. Open Idiom inside one with this name stays passive. */
export declare const READER = "openidiom-reader";
export interface AheadParts {
    doc: Document;
    win: Window;
    /** The app's pages now, the one on screen first or not. */
    pages(): PageInfo[];
    policy(): Policy | null;
    /** Let each page run its own scripts in the frame. For apps whose pages are empty until a script draws them. */
    scripts: boolean;
    /** Told which pages were read and every address that was asked for, for the trail. */
    log(data: Record<string, unknown>): void;
}
export interface Ahead {
    /** Reads what is not there or is getting old. Quiet, and safe to call often. */
    start(): void;
    read(pageId: string): ReadPassage[] | null;
    has(pageId: string): boolean;
    /** Something was changed, so nothing read before counts. */
    forget(): void;
    destroy(): void;
}
/** True when following the link may do more than show a page. */
export declare function mayAct(name: string, url: string): boolean;
export declare function createAhead(parts: AheadParts): Ahead;
/** The page says it is still loading: marked busy, a spinner, an empty main area, or a line such as "Loading deals...". */
export declare function stillLoading(doc: Document): boolean;
