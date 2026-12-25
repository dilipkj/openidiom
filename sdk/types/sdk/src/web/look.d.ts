/**
 * Reads an app's look off its own page, so a slate can be drawn to match: fonts, the page and card
 * grounds, corners, lines, table heads and the main button. It only reads computed styles.
 */
export interface SlateLook {
    font: string;
    size: string;
    ink: string;
    muted: string;
    page: string;
    card: string;
    border: string;
    radius: string;
    shadow: string;
    line: string;
    /** The app's main button, also used for bars and timeline dots. */
    accent: string;
    onAccent: string;
    buttonRadius: string;
    titleSize: string;
    titleWeight: string;
    titleSpacing: string;
    headSize: string;
    headWeight: string;
    headFont: string;
    thSize: string;
    thWeight: string;
    thCase: string;
    thSpacing: string;
}
export declare const PLAIN_LOOK: SlateLook;
export declare function contrast(a: string, b: string): number;
export declare function readLook(root: Element, own?: Partial<SlateLook>): SlateLook;
