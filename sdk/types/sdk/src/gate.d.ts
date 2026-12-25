import type { Decision, Policy, RunCounters, Snapshot } from './types.js';
/** A control the policy kept from the model, and the rule that kept it. */
export interface WithheldControl {
    id: string;
    intent?: string;
    rule: string;
}
/**
 * What the gate reads. `snapshot` is the filtered snapshot: exactly what the model saw. `withheld` lists the
 * controls the policy kept out of it, so a line that names one is refused under the policy's own rule and
 * the trail says why, instead of reading as a made-up id.
 */
export interface GateContext {
    snapshot: Snapshot;
    policy: Policy;
    counters: RunCounters;
    withheld?: ReadonlyArray<WithheldControl>;
}
/** Remembers a placed pointer line, so a later one with the same words lands beside it. */
export declare function countMark(counters: RunCounters, decision: Decision): void;
/**
 * Checks one action line before anything runs. Pure: it never touches an adapter, never changes its
 * inputs and never throws. Whatever it cannot read is blocked.
 */
export declare function checkAction(raw: unknown, ctx: GateContext): Decision;
