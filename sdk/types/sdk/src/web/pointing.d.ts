/**
 * Pointing: the person shows Open Idiom what they mean by "this". Works out what is under the pointer (a figure,
 * a line, a cell, a card, a control), draws a ring of dots round it, the orb's own dots, and hands it over.
 * The ring only follows. It never sits between the person and the page.
 */
import type { ThemeStops } from './tokens.js';
/** What the person means: some text on the page, or one of the app's controls. */
export interface PointTarget {
    /** The words, as the page shows them. */
    text: string;
    /** Where the text is. Left out for a control or a picture. */
    range?: Range;
    /** What the ring goes round when there is no range. */
    el?: Element;
    control?: string;
}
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
    /** The person clicked, tapped or pressed Enter on something. */
    onPick(target: PointTarget): void;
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
    private host;
    private g;
    private ring;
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
    /** Click what you mean. The page gets none of it until something is picked. */
    pick(): void;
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
    /** Runs while there is a ring, because the page under it can scroll or move at any time. */
    private frame;
}
