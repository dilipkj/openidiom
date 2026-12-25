import type { Allowance, Provider } from '../types.js';
export interface ProxyOptions {
    /** Base URL of the server, without /v1/plan. */
    url: string;
    /** Sent as a bearer token when given: the free allowance token, or the team's own. */
    token?: string;
    /**
     * A random id this install made for itself. With it and no `token`, the provider asks the server
     * for a free allowance token before the first ask, and once more if the server stops accepting
     * it. A server that has the allowance switched off is called without a token.
     */
    install?: string;
    headers?: Record<string, string>;
}
/** A token for `install`, or null when the server has the allowance switched off or has no register path at all. */
export declare function tokenFor(base: string, install: string, signal?: AbortSignal): Promise<string | null | 'aborted'>;
export declare function proxy(opts: ProxyOptions): Provider;
/** Gets an anonymous token for the free allowance. `installId` is a random id the install made for itself. */
export declare function registerInstall(url: string, installId: string): Promise<{
    token: string;
}>;
/** How many free asks are left today. Does not use one up. */
export declare function getAllowance(url: string, token: string): Promise<Allowance>;
