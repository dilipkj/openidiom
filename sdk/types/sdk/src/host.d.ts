/**
 * What the engine asks of the program that runs it, beyond the JavaScript language. A bare engine, like
 * JavaScriptCore inside a native app, has none of these, and an ask still has to work there.
 */
/** The part of AbortController an ask uses. Hosts without one get a stand-in, so a provider can still hear a stop. */
export declare function createStop(): AbortController;
export declare const hasTimers: () => boolean;
/** What the trail is missing here, in words, or null when it can be written. */
export declare function trailNeeds(): string | null;
/**
 * The path of an address, as `new URL(url, base).pathname` gives it, for hosts that have no URL. A page is kept from the
 * model by its path too, so this may never come back empty just because the host is bare.
 */
export declare function plainPath(url: string): string;
/** The parts of an address the policy looks at. */
export type Address = Pick<URL, 'href' | 'origin' | 'pathname' | 'search' | 'hash'>;
/** `new URL(url, base)`, or a plain reading of http(s) addresses where the host has no URL. Throws on what it cannot read, as URL does. */
export declare function readAddress(url: string, base?: string): Address;
