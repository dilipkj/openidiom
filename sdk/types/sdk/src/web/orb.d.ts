import type { Box, OrbState } from '../types.js';
import type { ThemeStops } from './tokens.js';
export type RGB = [number, number, number];
export declare function parseColor(value: string | undefined): RGB | null;
export interface Dot {
    lat: number;
    lon: number;
    cl: number;
    sl: number;
    /** Phase, so no two dots breathe or bubble together. */
    n: number;
    /** How heavily it trails. */
    w: number;
    /** One dot in three opens into the ring when the orb asks. */
    halo: boolean;
    /** Where on the ring it goes. */
    ring: number;
    /** Trail offset and its velocity, in radii. */
    lx: number;
    ly: number;
    lvx: number;
    lvy: number;
}
export declare function makeDots(rings: number): Dot[];
export interface OrbEngineOptions {
    /** CSS pixels. Default 44. */
    size?: number;
    colors?: ThemeStops;
    /** The neutral the "cant" grey takes its tint from. Default is the brand ink. */
    ink?: string;
    /** False: nothing is scheduled until start(). Draw frames yourself with tick(). Default true. */
    autoplay?: boolean;
}
export declare class OrbEngine {
    private readonly canvas;
    private readonly win;
    private readonly ctx;
    private readonly mq;
    private readonly core;
    private pal;
    private stops;
    private ink;
    private size;
    private current;
    private readonly x;
    private readonly y;
    private readonly r;
    private readonly trip;
    private readonly go;
    private dwell;
    private stretch;
    private fedAt;
    private beatAt;
    private beat;
    private shotAt;
    private running;
    private destroyed;
    private raf;
    private parkTimer;
    private last;
    private reduced;
    private stillFrom;
    private stillTo;
    private fade;
    private fadeRaf;
    private fadeLast;
    constructor(canvas: HTMLCanvasElement, opts?: OrbEngineOptions);
    get state(): OrbState;
    setState(s: OrbState): void;
    /** Voice or word energy, 0 to 1. It lifts the orb at once and dies away by itself. */
    setLevel(level: number): void;
    setColors(c: ThemeStops): void;
    resize(size: number): void;
    start(): void;
    stop(): void;
    destroy(): void;
    /** Advance the orb's own clock by dtMs and draw one frame. Deterministic: it never reads the wall clock. */
    tick(dtMs: number): void;
    private loop;
    private wake;
    /** Off the page there is nothing to draw. Look again now and then, without keeping the engine alive for it. */
    private park;
    private halt;
    private onVisibility;
    private onMotion;
    private advance;
    private sim;
    private fit;
    private paint;
    private drawLive;
    private refresh;
    private scratch;
    /** Pose the orb as the state looks at its most telling moment, with nothing moving. */
    private settleLive;
    private renderStill;
    private changeStill;
    private fadeLoop;
}
export interface OrbFlightOptions {
    colors?: ThemeStops;
    ink?: string;
    /** False: nothing is scheduled. Step the flight yourself with tick(). Default true. */
    autoplay?: boolean;
}
export declare class OrbFlight {
    private canvas;
    private ctx;
    private readonly core;
    private pal;
    private ink;
    private readonly autoplay;
    private readonly x;
    private readonly y;
    private readonly r;
    private base;
    private phase;
    private clock;
    private alpha;
    private ring;
    private still;
    private waiters;
    private raf;
    private last;
    private failsafe;
    private destroyed;
    constructor(opts?: OrbFlightOptions);
    setColors(c: ThemeStops): void;
    /** Fly from one viewport box to another. A call during a flight sends the same orb to the new place. */
    fly(from: Box, to: Box): Promise<void>;
    /** Advance the flight by dtMs and draw one frame. Deterministic: it never reads the wall clock. */
    tick(dtMs: number): void;
    destroy(): void;
    private active;
    private ensure;
    private show;
    private loop;
    private onVisibility;
    private advance;
    private sim;
    private land;
    /** Reduced motion: no flight. The orb shows where it landed, with one ring, and fades. */
    private showStill;
    private settleWaiters;
    private finish;
    private draw;
    /** The ripple: a ring of dots in the orb's own colours, widening and thinning out. */
    private drawRing;
}
/**
 * Registers the optional custom element. Attributes: state, size, theme.
 * Does nothing where custom elements are unavailable (a content script's world) or the tag is taken.
 */
export declare function defineOrbElement(tag?: string): void;
