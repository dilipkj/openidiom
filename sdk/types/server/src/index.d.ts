/**
 * @openidiom/server: a stateless key proxy that re-runs the gate, and the capped free allowance.
 * The handler is web-standard; serveNode runs it on node:http. See docs/SERVER.md.
 */
export { createOpenIdiomHandler, MAX_BODY_BYTES } from './handler.js';
export type { Authorize, AuthorizeResult, ClientInfo, OpenIdiomHandler, OpenIdiomHandlerOptions } from './handler.js';
export { costMicros, createAllowance, INSTALL_ID, isInstallToken, OTHER_PRICE, priceOf, PRICES, TOKEN_PREFIX } from './allowance.js';
export type { Admission, AllowanceOptions, AllowanceScope, AllowanceService, AllowanceState } from './allowance.js';
export { fileStore, memoryStore } from './store.js';
export type { CounterStore } from './store.js';
export { CAPS, parsePlanInput } from './input.js';
export { SHARE_CAPS, createShares, shareFiles, shareMemory } from './shares.js';
export type { ShareNote, ShareRecord, ShareStore, Shares, SharesOptions } from './shares.js';
export { activityAsks, activityMemory, createActivity } from './activity.js';
export type { Activity, ActivityAsk, ActivityOptions, ActivityRow, ActivityStore, AskOutcome } from './activity.js';
export { elevenLabs } from './speech.js';
export type { ElevenLabsOptions, SpeechEngine } from './speech.js';
export { createOpenIdiomConnector, withConnector } from './connector.js';
export type { Connector, ConnectorOptions } from './connector.js';
export { nodeListener, serveNode } from './node.js';
export type { NodeServer, NodeServerOptions } from './node.js';
