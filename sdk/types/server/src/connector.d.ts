import type { Relay, RelayOptions } from './relay.js';
import type { OpenIdiomHandler } from './handler.js';
export interface ConnectorOptions {
    /** The app's page as one HTML document with everything it needs inside it. Without it there is no open_app tool. */
    app?: string;
    /** What the app is called, and one line on what it holds, for Claude. */
    name?: string;
    about?: string;
    /** The reading page, for open_document. Without it there is no such tool. */
    reader?: string;
    /**
     * This server's public address, such as https://openidiom.example.com. The screen may only talk to this
     * address. Left out, it is taken from the request's Host header.
     */
    publicUrl?: string;
    /** Signs the key each screen gets. Keep it the same across restarts, or older chats have to open their screen again. */
    secret?: string;
    /** Hosts the app's own page calls, such as its API. */
    connectDomains?: string[];
    version?: string;
    relay?: RelayOptions;
    /** Called with one line per request: time, method, path, status, ms. Never content. */
    log?: (line: string) => void;
    now?: () => Date;
}
export interface Connector {
    handler: OpenIdiomHandler;
    /** True for the paths this connector answers. */
    owns(path: string): boolean;
    readonly relay: Relay;
    close(): void;
}
export declare function createOpenIdiomConnector(opts: ConnectorOptions): Connector;
/** Answers the connector's paths and hands everything else on. */
export declare function withConnector(rest: OpenIdiomHandler, connector: Connector): OpenIdiomHandler;
