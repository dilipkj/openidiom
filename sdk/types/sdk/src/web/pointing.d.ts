import type { ThemeStops } from './tokens.js';
/** What the person means: some text on the page, or one of the app's controls. */
export interface PointTarget {
    /** The words, as the page shows them. */
    text: string;
    /** Where the text is. Left out for a control or a picture. */
    range?: Range;
    /** What the ring goes round when there is no range. */
    el?: Element;
    /** Its edge on screen, when no one element has it: a column of a table. */
    box?(): DOMRect | null;
    control?: string;
    /** Where it is in the open custom view. */
    view?: {
        block: string;
        column?: string;
        passage?: string;
    };
}
/** The same words or the same box, read from the page twice. */
export declare function sameTarget(a: PointTarget | null, b: PointTarget | null): boolean;
export interface TargetOptions {
    /** Where the page is read. Nothing outside it can be pointed at, except a control. */
    root: Element;
    /** Never read, and so never pointed at. */
    off(el: Element): boolean;
    /** The control this element is or is part of. */
    controlOf(el: Element): {
        id: string;
        label: string;
        el: Element;
    } | null;
}
export declare function elementAt(doc: Document, x: number, y: number): Element | null;
/** What is under the pointer, or null when there is nothing there to mean. */
export declare function targetAt(doc: Document, x: number, y: number, o: TargetOptions): PointTarget | null;
/** An arrow with the orb's dots at its tail. A browser that cannot draw it shows a crosshair. */
export declare function cursorOf(stops: ThemeStops): string;
export interface PointerOptions {
    doc: Document;
    win: Window;
    stops: ThemeStops;
    at(x: number, y: number): PointTarget | null;
    /** The next thing to point at with the arrow keys. */
    step(from: PointTarget | null, by: 1 | -1): PointTarget | null;
    /** The person clicked, tapped or pressed Enter on something. more: with Shift, so there is another to come. */
    onPick(target: PointTarget, more: boolean): void;
    onCancel(): void;
    /** A part of Open Idiom's own page that can be pointed at like the app's. Its buttons still work. */
    within?(): Element | null;
    /** What the ring is round now, for whoever says it out loud. */
    onKey?(target: PointTarget): void;
}
export declare class Pointer {
    private readonly o;
    private mode;
    private target;
    /** What was pointed at before `target`, each with a ring of its own. */
    private kept;
    private since;
    private host;
    private g;
    private ring;
    private others;
    private grad;
    private cursor;
    private readonly s;
    private pad;
    private shown;
    private raf;
    private last;
    private mouse;
    private stale;
    constructor(o: PointerOptions);
    get active(): boolean;
    get following(): boolean;
    /** Something was picked, and the ring sits round it. */
    get held(): boolean;
    get now(): PointTarget | null;
    /** Everything there is a ring round, in the order it was pointed at. */
    get all(): PointTarget[];
    /** Click what you mean. The page gets none of it until something is picked. add: along with what is held already. */
    pick(add?: boolean): void;
    /** While the person talks: whatever the pointer is on. */
    follow(): void;
    /** Stops following and keeps the ring where it is. Null when it is round nothing. */
    hold(target?: PointTarget | null): PointTarget | null;
    clear(): void;
    setColors(stops: ThemeStops): void;
    destroy(): void;
    private start;
    private release;
    private onMove;
    /** Open Idiom's own bar still works while pointing, so Cancel can be pressed. */
    private ours;
    private onPress;
    private onClick;
    private onKey;
    private build;
    private calm;
    private look;
    private aim;
    private boxOf;
    private wake;
    /** The rings of what is already picked sit still round it. */
    private drawKept;
    /** Runs while there is a ring, because the page under it can scroll or move at any time. */
    private frame;
}
