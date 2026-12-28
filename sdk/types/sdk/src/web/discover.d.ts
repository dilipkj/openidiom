/**
 * Finds the controls of a page nobody described to Open Idiom: buttons, fields, choices and toggles, each
 * with the name a person would call it by. For apps that have not declared their controls, and for
 * the bookmarklet.
 *
 * The stance does not change: everything found that can be pressed or switched asks for a say-so.
 * That includes links that act instead of opening a page, such as a download.
 * An app lifts that for one control with data-openidiom-risk="runs" on the element, or with a selector
 * in `safe`. Policy still has the last word (never, off_limits, click_only, needs_say_so).
 */
import type { ControlKind } from '../types.js';
import type { DomControl } from './adapter.js';
export interface DiscoverOptions {
    /** Page id the controls belong to. */
    page: string;
    /** Where to look. Default: the body. */
    root?: Element;
    /** CSS selectors that are never touched. Usually the policy's off_limits. */
    offLimits?: string[];
    /** Selectors of buttons and toggles that may run without a say-so. */
    safe?: string[];
    /** Most controls to return. Default 30, the most an Open Idiom server takes. */
    max?: number;
    /** Names for controls the page gives no name to, by CSS selector. They win over what the page says. */
    names?: Record<string, string>;
}
/**
 * Why a control cannot be used. no-name: nothing on the page says what it is. dropdown: it draws its own
 * list, and only its library could set it. frame: it is a page from another site, which cannot be read.
 */
export type GapReason = 'no-name' | 'dropdown' | 'frame';
export interface ControlGap {
    why: GapReason;
    kind: ControlKind | 'frame';
    /** A selector that finds this one element, inside its own frame when it is in one. */
    selector: string;
    el: Element;
    /** The section it is in. */
    near?: string;
    /** What the page calls it in code, such as the file name of its picture. A hint for a person, never used as a name. */
    hint?: string;
}
export interface ControlSurvey {
    controls: DomControl[];
    /** Controls named only by the words beside them. Usually right, and worth a look. */
    guessed: DomControl[];
    gaps: ControlGap[];
    /** Same-site frames whose controls were found. The words inside them are not read. */
    frames: number;
}
/**
 * The controls on the page right now. Ids stay with their element for as long as it lives, so a
 * control keeps its id from one ask to the next.
 */
export declare function discoverControls(opts: DiscoverOptions): DomControl[];
/** The controls on the page right now, and what stands in the way of the rest. */
export declare function surveyControls(opts: DiscoverOptions): ControlSurvey;
