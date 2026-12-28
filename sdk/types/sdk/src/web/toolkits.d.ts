/**
 * Older business apps are often built with a widget library that draws its own dropdowns and icon
 * buttons, so the markup says little. The library itself still knows what each widget is called and how to
 * set it. This asks Ext JS, Dojo and SAP UI5 for what the markup leaves out.
 *
 * It only looks at a library the page has already loaded. A library that answers oddly is left out,
 * and the control is then read from the markup like any other.
 */
import type { ControlKind } from '../types.js';
export interface ToolkitHint {
    /** What the library calls it. Only used when the markup gives no name. */
    name?: string;
    kind?: ControlKind;
    options?: string[];
    get?(): string;
    set?(value: string | boolean): void;
}
/** What the page's widget library knows, by element. Empty on a page that has none. */
export declare function toolkitHints(win: Window): Map<Element, ToolkitHint>;
