import type { Box } from '../types.js';
/** How a quote is marked. The person picks one, and every highlight on the page takes it. */
export declare const MARK_STYLES: readonly ['highlight-circle', 'highlight', 'highlight-line', 'underline', 'circle', 'bracket', 'spotlight', 'handwriting'];
export type MarkStyle = (typeof MARK_STYLES)[number];
export declare const DEFAULT_MARK: MarkStyle;
/** What the marks are drawn with: a pen, and a highlighter that goes with it. */
export declare const INKS: {
    readonly honey: {
        readonly name: 'Honey';
        readonly stroke: '#C2356F';
        readonly fill: '#FFB54A';
    };
    readonly aurora: {
        readonly name: 'Aurora';
        readonly stroke: '#6D45D6';
        readonly fill: '#2DD4BF';
    };
    readonly ocean: {
        readonly name: 'Ocean';
        readonly stroke: '#1D4ED8';
        readonly fill: '#6CCBFF';
    };
    readonly blossom: {
        readonly name: 'Blossom';
        readonly stroke: '#B4237A';
        readonly fill: '#FF9EC4';
    };
    readonly moss: {
        readonly name: 'Moss';
        readonly stroke: '#1F7A4D';
        readonly fill: '#A9DB45';
    };
    readonly graphite: {
        readonly name: 'Graphite';
        readonly stroke: '#3B4150';
        readonly fill: '#C5CAD3';
    };
};
export type InkId = keyof typeof INKS;
export declare const DEFAULT_INK: InkId;
export declare class Marks {
    private readonly doc;
    private readonly win;
    private readonly native;
    private overlay;
    private style;
    private adopted;
    private hl;
    private marks;
    private fill;
    private stroke;
    /** The highlight rule is written for a dark page. */
    private darkFill;
    private look;
    private notes;
    /** Shades the page round the quotes in the spotlight style. */
    private shade;
    private raf;
    private ro;
    private listening;
    private dead;
    /** The scroll a highlight started: later highlights in the same moment do not move the page again. */
    private settle;
    private readonly onResize;
    private readonly onScroll;
    constructor(opts?: {
        ink?: string;
        style?: MarkStyle;
        notes?: boolean;
    });
    /**
     * Highlights the range, brings it into view and adds the margin note. Returns where the quote
     * will be once the scroll ends, in viewport pixels, clamped to the viewport. still: the page is not moved.
     */
    highlight(range: Range, note?: string, still?: boolean): Box;
    /** The words that are highlighted now. */
    words(): string[];
    /** Circles or underlines the range in the ink colour. Does not scroll. */
    ink(range: Range, shape: 'circle' | 'underline'): Box;
    /** highlights: highlights and their notes. all: ink as well. */
    clear(scope: 'highlights' | 'all'): void;
    /** Handwriting is nothing but the note. */
    private noted;
    /** An ink by its name, or any colour: notes and strokes take it, and so does the highlight. */
    setInk(color: string): void;
    /** Every highlight, the ones on the page too, is marked this way from now on. */
    setStyle(style: MarkStyle): void;
    /** Whether highlights carry their margin note. */
    setNotes(on: boolean): void;
    destroy(): void;
    private dress;
    /** The fill behind the words, where the style is one with a fill. */
    private tint;
    private redress;
    /** One sheet over the page with a hole for each quote, so two quotes do not shade each other. */
    private placeShade;
    private usable;
    private mount;
    private writeRules;
    private listen;
    private schedule;
    private layout;
    /**
     * Brings the quote into view when it is not comfortably on screen. The scroll is made at once,
     * measured, undone and then made again smoothly, so `measure` sees where things will land.
     */
    private reveal;
    /** The quote sits clear of a sticky header at the top and of the Open Idiom pill at the bottom. */
    private comfortable;
    /** The start element can be taller than the screen: then move the quote itself to the middle. */
    private nudge;
    /** Positions a mark's elements from its line boxes. `fresh` is the first placement. */
    private place;
    private placeBoxes;
    private placeNote;
    /** Sets the note's text and look for where it sits, and returns its size. */
    private dressNote;
    /** How much writing a box would hide, in square pixels. The quote's own words count, since they are the answer. */
    private covers;
    /** How far a loop round one line may reach before it runs into the letters beside it. */
    private roomBeside;
    /** True when the margin spot holds nothing but the quote's own containers. */
    private isFree;
    private placeInk;
    /** The stroke draws itself over about 450 ms. */
    private draw;
    private recolor;
    private drop;
    private fillCss;
    /** A note that sits over the text is a small label tinted with the highlight colour. */
    private chipOf;
    /** The ink, made readable on the page colour behind the quote. */
    private strokeFor;
    private strokeRgb;
    /** Resolves any CSS colour to RGB through the overlay's computed style. */
    private probe;
    private backdropOf;
    private viewport;
    /** The overlay's corner in viewport pixels: subtract it to get document coordinates. */
    private origin;
    private clampBox;
}
