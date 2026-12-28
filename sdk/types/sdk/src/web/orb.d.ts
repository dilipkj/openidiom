import type { Box, OrbState } from '../types.js';
import type { ThemeStops } from './tokens.js';
export type RGB = [number, number, number];
export declare function parseColor(value: string | undefined): RGB | null;
/** A dot's fixed place on the sphere, and three numbers of its own between 0 and 1. */
export interface Dot {
    lat: number;
    flat: number;
    y: number;
    angle: number;
    u: number;
    v: number;
    rand: number;
}
/** Rows of dots from pole to pole, evenly spaced on the sphere. */
export declare function grid(rows: number): Dot[];
/** Rows for an orb of this radius: few and bold when it is small, fine when it is large. */
export declare function rowsFor(radius: number): number;
/** Dots are sized for 33 rows. Fewer rows get bigger dots, a touch bolder still when there are very few. */
export declare function dotScale(rows: number): number;
/**
 * sphere: at rest. bands: listening. digits: reading. coil: reading, held still. ring: waiting for a yes.
 * check: done. halves: it cannot. wave: speaking. reach: pointing at something. bars: building a view.
 */
export type Shape = 'sphere' | 'bands' | 'digits' | 'coil' | 'ring' | 'check' | 'halves' | 'wave' | 'reach' | 'bars';
/** What a shape needs besides the dot: the clock, how far the sphere has turned, and how loud it is. */
export interface Beat {
    t: number;
    spin: number;
    level: number;
}
/** Where a dot goes in a shape, and its size. All three are in radii. Size 0 is a dot on the far side. */
export declare function place(shape: Shape, d: Dot, { t, spin, level }: Beat, out: [number, number, number]): void;
export interface OrbEngineOptions {
    /** CSS pixels. Default 44. */
    size?: number;
    colors?: ThemeStops;
    /** False: nothing is scheduled until start(). Draw frames yourself with tick(). Default true. */
    autoplay?: boolean;
}
export declare class OrbEngine {
    private readonly canvas;
    private readonly win;
    private readonly ctx;
    private readonly mq;
    private readonly core;
    private rgb;
    private size;
    private current;
    private readonly x;
    private readonly y;
    private readonly r;
    private readonly trip;
    private readonly go;
    private dwell;
    private stretch;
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
    /** False: nothing is scheduled. Step the flight yourself with tick(). Default true. */
    autoplay?: boolean;
}
export declare class OrbFlight {
    private canvas;
    private ctx;
    private readonly core;
    private rgb;
    private readonly autoplay;
    private readonly x;
    private readonly y;
    private readonly r;
    private base;
    private phase;
    private clock;
    private alpha;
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
}
/**
 * Registers the optional custom element. Attributes: state, size, theme.
 * Does nothing where custom elements are unavailable (a content script's world) or the tag is taken.
 */
export declare function defineOrbElement(tag?: string): void;
