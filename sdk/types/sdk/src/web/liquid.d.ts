export declare class Liquid {
    private readonly frame;
    private readonly source;
    private readonly win;
    private readonly calm;
    private readonly right;
    private readonly svg;
    private readonly filter;
    private readonly blur;
    private readonly edges;
    private readonly skins;
    private readonly drops;
    private raf;
    private last;
    private guard;
    /**
     * `frame` is the dock. While something moves it carries data-flow, and its surfaces drop their own paint.
     * `source` is the surface the others pour out of.
     */
    constructor(frame: HTMLElement, source: string, win: Window, calm: () => boolean, right?: boolean);
    /** Call after the layout changed, with every surface on screen now. */
    to(surfaces: Record<string, HTMLElement>): void;
    /** The window changed size: nothing pours, everything is simply where it is. */
    reset(surfaces: Record<string, HTMLElement>): void;
    destroy(): void;
    private measure;
    private seed;
    private springsTo;
    private add;
    private rest;
    private remove;
    private start;
    /** Only the part of the screen that something crosses goes through the blur, which is what costs. */
    private frameFilter;
    private stop;
    private settle;
    private readonly tick;
    private draw;
}
