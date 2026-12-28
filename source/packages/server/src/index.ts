/**
 * @openidiom/server: a stateless key proxy that re-runs the gate, and the capped free allowance.
 * The handler is web-standard; serveNode runs it on node:http. See docs/SERVER.md.
 */
export { createOpenIdiomHandler, MAX_BODY_BYTES } from './handler';
export type { Authorize, AuthorizeResult, ClientInfo, OpenIdiomHandler, OpenIdiomHandlerOptions } from './handler';
export { costMicros, createAllowance, INSTALL_ID, isInstallToken, OTHER_PRICE, priceOf, PRICES, TOKEN_PREFIX } from './allowance';
export type { Admission, AllowanceOptions, AllowanceScope, AllowanceService, AllowanceState } from './allowance';
export { fileStore, memoryStore } from './store';
export type { CounterStore } from './store';
export { CAPS, parsePlanInput } from './input';
export { SHARE_CAPS, createShares, shareFiles, shareMemory } from './shares';
export type { ShareNote, ShareRecord, ShareStore, Shares, SharesOptions } from './shares';
export { activityAsks, activityMemory, createActivity } from './activity';
export type { Activity, ActivityAsk, ActivityOptions, ActivityRow, ActivityStore, AskOutcome } from './activity';
export { elevenLabs } from './speech';
export type { ElevenLabsOptions, SpeechEngine } from './speech';
export { createOpenIdiomConnector, withConnector } from './connector';
export type { Connector, ConnectorOptions } from './connector';
export { nodeListener, serveNode } from './node';
export type { NodeServer, NodeServerOptions } from './node';
