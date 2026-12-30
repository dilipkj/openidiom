import type { PageInfo, ScrollCommand } from './types.js';
/**
 * A request that is matched locally and never sent to a model.
 * `half` on `again` means "a little more": repeat the last scroll at half the distance.
 */
export type InstantCommand = {
    name: string;
} & ({
    kind: 'scroll';
    cmd: ScrollCommand;
} | {
    kind: 'again';
    half?: boolean;
} | {
    kind: 'clear';
} | {
    kind: 'stop';
} | {
    kind: 'back';
} | {
    kind: 'forward';
} | {
    kind: 'repeat';
} | {
    kind: 'reshow';
} | {
    kind: 'help';
} | {
    kind: 'open';
    page: string;
} | {
    kind: 'decide';
    approve: boolean;
});
/**
 * Match a typed or spoken request against the commands that need no model.
 * Pure and synchronous. The caller runs the command and keeps what "again" needs (the last scroll).
 */
export declare function matchInstant(raw: string, ctx: {
    pages: PageInfo[];
    pending: boolean;
}): InstantCommand | null;
