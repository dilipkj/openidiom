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
}
/**
 * The controls on the page right now. Ids stay with their element for as long as it lives, so a
 * control keeps its id from one ask to the next.
 */
export declare function discoverControls(opts: DiscoverOptions): DomControl[];
