import type { AllowanceService } from './allowance.js';
import type { PolicyInput, Provider } from './engine.js';
import type { Activity } from './activity.js';
import type { Shares } from './shares.js';
import type { SpeechEngine } from './speech.js';
export declare const MAX_BODY_BYTES: number;
/** True lets the request through, false refuses it with 401, a Response is sent as it is, and { role } lets it through with that policy role. */
export type AuthorizeResult = boolean | Response | {
    role?: string;
};
export type Authorize = (req: Request) => AuthorizeResult | Promise<AuthorizeResult>;
export interface OpenIdiomHandlerOptions {
    /** Where the model call goes. Default: anthropic(), which reads ANTHROPIC_API_KEY from the environment. */
    provider?: Provider;
    /** Model for the default provider. Default claude-haiku-5-5. */
    model?: string;
    /** The server's own policy: an object, JSON text or the YAML subset. Default: the default policy. */
    policy?: PolicyInput;
    /** Assistant name in the prompt. Default "Open Idiom". */
    name?: string;
    /** Origins that may call from a browser, such as chrome-extension://<id> or http://localhost:5173. "*" allows any. */
    allowedOrigins?: string[];
    /**
     * The team's own auth for /v1/plan. Not asked for requests that carry a free allowance token.
     * It gets the request before the body is read, so it should look at headers only (or read a clone).
     */
    authorize?: Authorize;
    /** The free allowance. Without it, /v1/register and /v1/allowance answer 503 allowance_off. */
    allowance?: AllowanceService;
    /** The voice behind /v1/speak. Without it that path answers 503 voice_off and pages use the browser's voice. */
    speech?: SpeechEngine;
    /** US dollars a day for spoken lines asked for with a free allowance token. Default 1. */
    speechUsdPerDay?: number;
    /** Links to copies of custom views, made with createShares(). Without it, /v1/shares answers 503 sharing_off. */
    shares?: Shares;
    /** The activity page at /admin, made with createActivity(). Without it, its paths answer 503 activity_off. */
    activity?: Activity;
    /** Take the client address from the first x-forwarded-for hop. Only behind a proxy you run. */
    trustProxy?: boolean;
    /** Output token cap for one plan. Default 700, or 2400 for an app with slates on. */
    maxTokens?: number;
    /**
     * Whether a model key is in place. When given, /healthz says so as `model`, so a page can tell a
     * server that is up from one that can answer. Left out, /healthz says only `ok`.
     */
    modelReady?: boolean;
    /** Called with one line per request: time, method, path, status, ms, tokens, allowance left. Never content. */
    log?: (line: string) => void;
    now?: () => Date;
}
/** What the host knows about the connection and a Request does not carry. */
export interface ClientInfo {
    /** The peer address. Used only for the per-network count, as a salted hash, and never stored or logged. */
    ip?: string;
}
export type OpenIdiomHandler = (req: Request, info?: ClientInfo) => Promise<Response>;
export declare function createOpenIdiomHandler(opts?: OpenIdiomHandlerOptions): OpenIdiomHandler;
