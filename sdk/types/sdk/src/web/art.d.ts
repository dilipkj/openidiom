export type ArtKind = 'edit' | 'send' | 'remove' | 'leaves' | 'wait';
export declare const ART_CSS = "\n.art{position:relative;flex:none;height:108px;margin:-8px -10px 12px;border-radius:18px 18px 12px 12px;background:var(--pap);overflow:hidden}\n.art canvas{display:block;width:100%;height:100%}\n@media (max-width:480px),(max-height:560px){.art{height:72px}}\n";
/** 0 before `a`, 1 after `b`, smooth between. */
export declare const ease: (a: number, b: number, n: number) => number;
/** The same number for the same dot every time, 0 to 1. */
export declare const chance: (i: number, salt?: number) => number;
/** One dot, in units where the picture is 108 high and (0, 0) is its middle. */
export interface Speck {
    x: number;
    y: number;
    r: number;
    /** Where it falls in the theme's colors, 0 to 1. */
    hue: number;
    alpha: number;
    /** 1 is not yet, or no longer, lit. */
    grey?: number;
}
/** A dot of an orb, about to be drawn. px, py run from -1 to 1 across it, pz is how near it is. */
export interface OrbDot extends Speck {
    i: number;
    px: number;
    py: number;
    pz: number;
}
export interface Brush {
    /** Half the width of the picture. */
    half: number;
    dot(s: Speck): void;
    glow(x: number, y: number, r: number, strength: number): void;
    /** The orb, as the bar draws it. `each` may move a dot, dim it, or return false to leave it out. */
    orb(x: number, y: number, r: number, o?: {
        spin?: number;
        rings?: number;
        grey?: number;
        alpha?: number;
        glow?: number;
        each?: (d: OrbDot) => boolean | void;
    }): void;
}
/** Draws the picture at t seconds. push goes to 1 while the button is held. */
export type Scene = (b: Brush, t: number, push: number) => void;
/** A picture that plays. `push` is for a button that is held: the picture goes along with it. */
export interface Picture {
    el: HTMLCanvasElement;
    push(on: boolean): void;
}
/** Plays a scene for as long as it is on screen. With reduced motion it is one still frame. */
export declare function play(scene: Scene): Picture;
export declare function picture(kind: ArtKind): Picture;
/** Which picture fits, from the words on the card. */
export declare function artFor(title: string, button: string): ArtKind;
