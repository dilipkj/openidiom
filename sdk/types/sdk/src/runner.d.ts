import type { Lines, OpenIdiom, OpenIdiomOptions } from './types.js';
/** What the app says itself. Short and plain; override any of them with OpenIdiomOptions.lines. */
export declare const DEFAULT_LINES: Lines;
/**
 * Makes the runner. The adapter is its eyes and hands, the provider its model (or null for the
 * offline matcher), the policy its rules, the trail its record.
 */
export declare function createOpenIdiom(opts: OpenIdiomOptions): OpenIdiom;
