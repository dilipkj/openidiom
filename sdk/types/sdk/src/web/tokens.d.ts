export declare const INK = "#191916";
export declare const PAPER = "#FCFBF7";
/**
 * Three colours, kept for callers that pass their own. The orb is drawn in one solid colour, the middle one,
 * so every built-in theme repeats its signal colour.
 */
export type ThemeStops = [string, string, string];
export interface Theme {
    name: string;
    /** The orb, and every mark the brand makes. One solid colour, no gradient. */
    signal: string;
    /** Text and focus colour. At least 4.5 to 1 on white and on the theme's paper. */
    accent: string;
    /** The signal colour on a dark surface. */
    reverse: string;
    /** Behind a control that is hovered or open. */
    wash: string;
    /** Behind a phrase worth noticing. */
    mark: string;
    paper: string;
    ink: string;
    /** The signal colour three times. See ThemeStops. */
    stops: ThemeStops;
}
export declare const DEFAULT_THEME = "cobalt";
export declare const THEMES: Record<string, Theme>;
/** Today's id for a theme, old names included. Null when there is no such theme. */
export declare function themeId(id: unknown): string | null;
/** A theme by its id. An unknown id gives the default theme. */
export declare function themeOf(id: string): Theme;
/** The colours to hand the orb. An unknown id gives the default theme. */
export declare function themeStops(id: string, dark?: boolean): ThemeStops;
/** Sets --openidiom-g1, -g2, -g3, -accent, -reverse, -wash and -mark on the host. An unknown id gives the default theme. */
export declare function applyTheme(host: ElementCSSInlineStyle, id: string): void;
