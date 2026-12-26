export declare const INK = "#14161F";
export declare const PAPER = "#F3F4F6";
export type ThemeStops = [string, string, string];
export interface Theme {
    name: string;
    /** Light to deep. The orb runs them from its top left to its bottom right. */
    stops: ThemeStops;
    /** Text and focus colour. At least 4.5 to 1 on white. */
    accent: string;
}
export declare const DEFAULT_THEME = "honey";
export declare const THEMES: Record<string, Theme>;
/** The three gradient stops of a theme. An unknown id gives the default theme. */
export declare function themeStops(id: string): ThemeStops;
/** Sets --openidiom-g1, --openidiom-g2, --openidiom-g3 and --openidiom-accent on the host. An unknown id gives the default theme. */
export declare function applyTheme(host: ElementCSSInlineStyle, id: string): void;
