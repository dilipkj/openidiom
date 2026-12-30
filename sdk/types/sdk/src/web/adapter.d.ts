/**
 * The adapter for an app that owns its pages. It reads the app as passages, operates the controls the
 * app declares, and marks verified quotes. It never decides anything: the runner and its gate do.
 */
import type { AppAdapter, ApprovalInfo, Box, ControlKind, PageInfo, Passage, Risk, RunOutcome, SavedView, SnapshotRequest, TextRange } from '../types.js';
import type { PointTarget } from './pointing.js';
import { Marks } from './marks.js';
type Maybe<T> = T | Promise<T>;
/** A selector, an element, or a function that finds the element when it is needed. */
export type ElementLookup = string | Element | (() => Element | null | undefined);
export interface DomPage extends PageInfo {
    /** Id prefix for passages read with readPage on this page, such as "D" for D1, D2. Default "P". */
    prefix?: string;
    /** Title of the page as the person sees it. Default: its name. */
    title?: string;
}
/** A passage handed over by `read(pageId)`. The page is filled in when it is missing. */
export type ReadPassage = Omit<Passage, 'page'> & {
    page?: string;
};
export interface DomControl {
    id: string;
    page: string;
    kind: ControlKind;
    label: string;
    about?: string;
    /** One word the policy can name: change, send, delete, filter ... */
    intent?: string;
    risk: Risk;
    /** For a choice. Read from a select element when left out. */
    options?: string[];
    /**
     * The element. With only `el`: fill sets its value and sends input and change, a toggle sets
     * checked (or clicks a switch), and run clicks it.
     */
    el?: ElementLookup;
    /** Where the ring goes when Open Idiom fills or sets it. Default: the element, or the label around a checkbox. */
    ring?: ElementLookup;
    /** Current value: text for a field or choice, true or "on" for a toggle that is on. */
    get?(): string | boolean | null | undefined;
    /** Sets the value: text for a field or choice, a boolean for a toggle. */
    set?(value: string | boolean): Maybe<void>;
    /** Why the control cannot be used right now, as a sentence the app can speak. Empty when it can. */
    ready?(): string | null | undefined | false;
    /**
     * What the approval card is about, marked on the page while it is open: the row a delete removes, the
     * form a save sends. Default: the control itself.
     */
    target?: ElementLookup;
    /** The approval card for a button, built from the real values. snap must change when what would run changes. */
    describe?(): Maybe<Partial<ApprovalInfo>>;
    /** Does the thing. Only ever called after the person approved, for a control that asks. */
    run?(): Maybe<RunOutcome | void>;
    /** Using it only changes what of the page can be read. The ask is put again after it. */
    rereads?: boolean;
}
export interface DomAdapterConfig {
    /** One line describing the app, for the planner. */
    app?: string;
    pages: DomPage[] | (() => DomPage[]);
    /** Id of the page on screen now. */
    current(): string;
    /** Navigate with the app's own router. */
    go(pageId: string): Maybe<void>;
    /**
     * Passages of a page that is not on screen. Leave it out and such pages are "not loaded". `request.ask` is what
     * the person asked, so a long list can hand over only the rows that match. Without it, hand over everything.
     */
    read?(pageId: string, request: SnapshotRequest): Maybe<ReadPassage[] | null | undefined>;
    controls?: DomControl[] | (() => DomControl[]);
    /** Where the current page is read. Default: [data-openidiom-read], then main, then the body. */
    root?: ElementLookup;
    /** The element that scrolls, when it is not the document. */
    scroller?: ElementLookup;
    back?(): Maybe<boolean>;
    /** True for a page whose passages `read` took from a copy, before it was opened. */
    isAhead?(pageId: string): boolean;
    /** The browser's own way back or forward, tried when no page was opened here yet. False when there is none. */
    browse?(way: 'back' | 'forward'): boolean;
    showView?(view: SavedView): Maybe<void>;
    /** Shared with the rest of the layer. Made here when left out. */
    marks?: Marks;
    /** Colour of the ring on a filled field. */
    ink?: string | (() => string);
    /** CSS selectors that are never read or touched. Usually the policy's off_limits. */
    offLimits?: string[] | (() => string[]);
    /** Pages the policy lets the model read. Text of the others is not even gathered. */
    canRead?(page: PageInfo): boolean;
    /** Whether a control can be pointed at. One the policy withholds would be a question nobody can answer. */
    canPoint?(control: DomControl): boolean;
}
export interface DomAdapter extends AppAdapter {
    readonly marks: Marks;
    /** still: the page is not moved, because the person is scrolling it. */
    highlight(passageId: string, range: TextRange, note?: string, still?: boolean): Promise<Box | void | false>;
    /** The page on screen, as the app says it. */
    here(): string;
    /** Scrolls a list that draws only some of its rows until one with these words is there. False when there is no such list or row. */
    bring(text: string, ms: number): Promise<boolean>;
    /** Brings a passage into view and flashes it, for a person's own click on a finding or a source. */
    reveal(passageId: string, page?: string): Promise<boolean>;
    /** What is at this place on the screen, for a person who points at it. Null over nothing, and over what may not be read. */
    pointAt(x: number, y: number): PointTarget | null;
    /** The passage after or before the one pointed at, for pointing with the keyboard. */
    pointStep(from: PointTarget | null, by: 1 | -1): PointTarget | null;
    /** What the person means by "this" in the next ask, or by "these" when there are several. loose: the pointer only rested there. Null forgets it. */
    point(target: PointTarget | PointTarget[] | null, loose?: boolean): void;
    /** True while run() is carrying out this control, so the app can tell its own clicks from Open Idiom's. */
    running(controlId: string): boolean;
    destroy(): void;
}
export declare function createDomAdapter(config: DomAdapterConfig): DomAdapter;
export {};
