import type { SharedData, SharedResult } from '../handoff.js';
import type { Provider, OpenIdiom, Snapshot, SnapshotRequest } from '../types.js';
export type Line = Record<string, unknown>;
/** The part of the Open Idiom handle an assistant needs. */
export type LinkedOpenIdiom = Pick<OpenIdiom, 'ask' | 'on' | 'policy' | 'pending' | 'history' | 'trail'> & {
    adapter: {
        snapshot(request?: SnapshotRequest): Promise<Snapshot>;
    };
    bar?: {
        status(text: string): void;
    };
    give?(data: SharedData): Promise<SharedResult>;
};
export interface RelayParts {
    win: Window;
    /** Provider id, model and label, as the trail and the bar show them. */
    id: string;
    model: string;
    label: string;
    /** What a policy's model_hosts has to allow. */
    host: string;
    /** Who asks, in the trail. Never "typed" or "voice", which are the person's own words. */
    via: string;
    /** What the lines call the assistant: "Claude", "The assistant". */
    who: string;
    /** What the person calls this app. */
    name: string;
    /** The name of the tool that shows, for the follow-up lines. */
    show: string;
    /** Which page this is, for the assistant: ' on this screen', or nothing. */
    where: string;
    ready(): boolean;
    /** The lines above a request: what this is and how to answer it. */
    head(asked: string | null): string[];
    /**
     * Puts the person's ask in front of the assistant. False: it was not taken. A promise of 'over' says that the
     * assistant's turn has ended, so an ask it did not answer on the page is not waited for any longer.
     */
    tell(text: string, request: string): Promise<boolean | 'over'>;
    /** Shown while the ask waits. */
    waiting: string;
    /** The person answered a card. */
    decided(text: string): void;
}
export interface Relay {
    readonly provider: Provider;
    /** The assistant has called `show` and its lines are being carried out. */
    readonly answering: boolean;
    attach(openidiom: LinkedOpenIdiom): void;
    look(ask: string): Promise<string>;
    show(ask: string, lines: Line[]): Promise<string>;
    /** Rows a tool of the assistant's own brought back. Null when this page has nowhere to put them. */
    give(data: SharedData): Promise<SharedResult> | null;
    /** Says what is being waited for, or takes that away. */
    busy(text: string): void;
}
/** Some chats refuse a message with invisible characters or long runs of space in it. */
export declare const plain: (text: string) => string;
export declare function createRelay(parts: RelayParts): Relay;
