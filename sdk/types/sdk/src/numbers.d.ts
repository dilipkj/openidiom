/**
 * The numbers in a spoken line. A highlight has to quote the page and a custom view has to name its
 * passage, but a spoken line is the model's own words, so each number in it is looked up in what the
 * model was given. Rounding is fine ("about 1.2 million"), and so are small counts, dates and years near
 * today. A number written as a word is not looked up.
 */
import type { Snapshot } from './types.js';
/**
 * The numbers in a line that nothing given to the model has, as they were written. `wrote` holds the values
 * it has filled in for this ask: "next Friday" becomes a date there first, and the line may then say it.
 */
export declare function unbackedNumbers(line: string, snap: Snapshot, ask?: string, wrote?: string[]): string[];
