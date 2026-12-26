/**
 * Serves the handler with node:http. Response bodies are written as they arrive, and a client that
 * goes away aborts the request's signal, which stops the model call.
 */
import type http from 'node:http';
import type { OpenIdiomHandler } from './handler.js';
export interface NodeServerOptions {
    /** Default 8787. 0 picks a free port. */
    port?: number;
    /** Default 127.0.0.1. Use 0.0.0.0 in a container. */
    host?: string;
}
export interface NodeServer {
    server: http.Server;
    /** http://host:port */
    url: string;
    /** Stops taking requests, lets running ones finish for up to `graceMs` (default 5000), then closes the rest. */
    close(graceMs?: number): Promise<void>;
}
/**
 * The handler as a request listener, for an app that already has a server:
 *
 *   app.use('/api/openidiom', requireSignIn, nodeListener(openidiom));
 *
 * Mount it before anything that reads the body, such as express.json(): the handler reads the body
 * itself, with its own size cap.
 */
export declare function nodeListener(handler: OpenIdiomHandler): (req: http.IncomingMessage, res: http.ServerResponse) => void;
export declare function serveNode(handler: OpenIdiomHandler, opts?: NodeServerOptions): Promise<NodeServer>;
