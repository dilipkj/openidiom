/**
 * Carries a message from Claude's tool call to the Open Idiom screen open in that person's chat, and the
 * screen's answer back. The screen holds one streaming GET open and posts its answers. Everything is in
 * memory and nothing is kept: a message lives until it is answered or its time is up.
 *
 * One process holds the screens it serves, so run one instance, or send each screen's calls to the same one.
 */
export interface RelayMessage {
    type: 'look' | 'show';
    ask?: string;
    lines?: Record<string, unknown>[];
}
export type RelayAnswer = {
    ok: true;
    text: string;
} | {
    ok: false;
    why: 'closed' | 'timeout';
};
export interface RelayOptions {
    /** Screens open at once. Default 500. */
    maxScreens?: number;
    /** How long a tool call waits for the screen to answer. Default 40 seconds. */
    answerMs?: number;
    /** How long it waits for a screen that is not connected, such as one that is just loading. Default 5 seconds. */
    connectMs?: number;
    /** How often an idle stream gets a comment, so proxies keep it open. Default 20 seconds. */
    pingMs?: number;
}
export interface Relay {
    /** The stream for a screen, or null when the server is full. A newer screen with the same id takes the place of an older one. */
    connect(id: string, signal?: AbortSignal): ReadableStream<Uint8Array> | null;
    /** The screen's answer to a message. False when nobody waits for it. */
    answer(id: string, call: string, text: string): boolean;
    /** Hands a message to the screen and waits for its answer. */
    deliver(id: string, message: RelayMessage): Promise<RelayAnswer>;
    readonly size: number;
    close(): void;
}
export declare function createRelay(opts?: RelayOptions): Relay;
