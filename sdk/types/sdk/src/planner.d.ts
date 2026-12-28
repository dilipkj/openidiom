import type { Action, PlanInput, PlanPrompt, Policy, Snapshot } from './types.js';
/** The most controls one request describes. */
export declare const MAX_CONTROLS = 40;
/**
 * Build the prompt for one plan. `system` is stable, `user` carries everything that changes.
 * The snapshot is filtered against the policy again here, so text the policy withholds cannot
 * reach a prompt even when a caller hands over an unfiltered snapshot.
 */
export declare function buildPrompt(input: PlanInput, opts: {
    policy: Policy;
    name?: string;
}): {
    prompt: PlanPrompt;
    sent: {
        pages: string[];
        passages: number;
        chars: number;
        truncated: boolean;
        controlsLeftOut: number;
    };
};
/**
 * Turns streamed model text into parsed objects, one call per object, in order.
 * A line may arrive in any number of pieces, hold prose or code fences around the JSON, or hold several objects.
 */
export declare function createLineFeeder(onObject: (obj: unknown) => void): {
    push(delta: string): void;
    end(): void;
};
/**
 * The keyword matcher used when no model is available: the best passage, its best sentence,
 * and a spoken line that says this is the offline matcher. The actions go through the gate like any others.
 */
export declare function offlinePlan(snapshot: Snapshot, ask: string, opts?: {
    say?: string;
    none?: string;
    view?: string;
}): Action[];
