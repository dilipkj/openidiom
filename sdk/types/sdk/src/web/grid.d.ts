/**
 * Long lists that draw only the rows on screen. The rest of their rows are not in the page, so nothing can
 * read them. This finds such a list and brings the row a person asks about into the page: through the
 * list's own search box when Open Idiom may fill it, and else by scrolling the list until the row is there.
 */
export interface LongList {
    el: Element;
    scroller: HTMLElement | null;
    /** Rows in the page now, headings left out. */
    drawn: number;
    /** Rows in all, when the list says so. */
    total?: number;
    name: string;
}
export interface Found {
    found: boolean;
    /** What brought the row in. */
    by?: 'here' | 'search' | 'scroll';
    /** False when the time ran out before the end of the list. */
    whole: boolean;
}
/** The list on the page with the most rows left out, or null when every list is all there. */
export declare function longList(root: Element, win: Window, off: (el: Element) => boolean): LongList | null;
/** The one search box that belongs to the list: the nearest place around it that has one, and has only one. */
export declare function searchBox(list: LongList): HTMLInputElement | null;
/** The list after its search box was emptied again. */
export declare const settled: (el: Element, win: Window) => Promise<void>;
/** Brings the row that holds every one of these words into the page. The list is put back when there is none. */
export declare function findRow(list: LongList, text: string, win: Window, box: HTMLInputElement | null, write: (el: HTMLInputElement, value: string) => void, ms?: number): Promise<Found>;
