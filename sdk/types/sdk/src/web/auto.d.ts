import type { DomControl } from './adapter.js';
import type { OpenIdiomConfig, OpenIdiomHandle } from './index.js';
export interface AutoConfig extends Partial<Omit<OpenIdiomConfig, 'pages' | 'current' | 'go' | 'read' | 'controls' | 'provider'>> {
    /** A provider, or a function that picks one per ask. Left out, the offline keyword matcher answers. */
    provider?: OpenIdiomConfig['provider'];
    /** Find the page's controls so Open Idiom can fill and press them. Default true. False: it only shows. */
    act?: boolean;
    /** Selectors of buttons and toggles that may run without a say-so. */
    safe?: string[];
    /**
     * Names for controls the page gives no name to, by CSS selector, such as `{ 'input[name="btnSave"]': 'Save' }`.
     * For an app whose own markup cannot be changed. `npx openidiom-check --map` lists the ones to name.
     */
    names?: Record<string, string>;
    /** Controls the app declares itself. They are listed before the ones found, and win over them. */
    controls?: DomControl[] | (() => DomControl[]);
    /** Most same-site links offered to the model as pages. Default 40. */
    maxLinks?: number;
    /** Most controls found on a page. Default 30. */
    maxControls?: number;
    /**
     * Read the pages in the app's menu before they are opened, so an answer on one of them comes in one step.
     * true: ask the server for the page and read it with every script taken out. 'scripts': open each page in a
     * hidden frame and let it run, for an app whose pages are empty until a script draws them. That is a full
     * visit, so counters and anything else a visit sets off will see it. false: read a page only once it is open.
     * Default true.
     */
    ahead?: boolean | 'scripts';
    /**
     * Carry an ask over a full page load: when opening a page reloads the document, the ask is kept
     * in this tab's sessionStorage and asked again once Open Idiom starts on the new page. Default true.
     */
    resume?: boolean;
    /** How long a kept ask stays good, in milliseconds. Default 30000. */
    resumeWindowMs?: number;
    /** Status line shown while a page is opening. */
    leaving?: string;
}
export declare function auto(config?: AutoConfig): OpenIdiomHandle;
