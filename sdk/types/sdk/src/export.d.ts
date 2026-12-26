import type { OpenIdiom, TrailEntry } from './types.js';
export type OTLPValue = {
    stringValue: string;
} | {
    intValue: string;
} | {
    doubleValue: number;
} | {
    boolValue: boolean;
};
export interface OTLPAttribute {
    key: string;
    value: OTLPValue;
}
export interface OTLPEvent {
    timeUnixNano: string;
    name: string;
    attributes: OTLPAttribute[];
}
export interface OTLPSpan {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    name: string;
    /** 1 internal (the ask), 3 client (a model call). */
    kind: number;
    startTimeUnixNano: string;
    endTimeUnixNano: string;
    attributes: OTLPAttribute[];
    events: OTLPEvent[];
    /** 1 ok, 2 error. */
    status: {
        code: number;
        message?: string;
    };
}
export interface OTLPTraces {
    resourceSpans: {
        resource: {
            attributes: OTLPAttribute[];
        };
        scopeSpans: {
            scope: {
                name: string;
                version: string;
            };
            spans: OTLPSpan[];
        }[];
    }[];
}
export interface OTLPOptions {
    /** service.name on the resource. Default "openidiom". */
    serviceName?: string;
    /** More resource attributes, such as deployment.environment. */
    resource?: Record<string, string>;
}
export interface PostOTLPOptions extends OTLPOptions {
    /** Collector auth and the like. */
    headers?: Record<string, string>;
    signal?: AbortSignal;
    fetch?: typeof fetch;
}
/**
 * One trace per ask: an `openidiom.ask` root span, a client span per model call with GenAI attributes,
 * and every action, approval, read, policy, instant, ran and error entry as an event on the root.
 * The same entries always give the same payload.
 */
export declare function toOTLP(entries: TrailEntry[], opts?: OTLPOptions): Promise<OTLPTraces>;
/** Posts the traces to `<endpoint>/v1/traces`. An endpoint that already ends in /v1/traces is used as it is. */
export declare function postOTLP(endpoint: string, entries: TrailEntry[], opts?: PostOTLPOptions): Promise<{
    ok: boolean;
    status: number;
}>;
interface Stamp {
    timestamp: number;
}
export type AGUIEvent = (Stamp & {
    type: 'RUN_STARTED';
    threadId: string;
    runId: string;
}) | (Stamp & {
    type: 'RUN_FINISHED';
    threadId: string;
    runId: string;
    result?: {
        askId?: string;
        stop: string;
    };
}) | (Stamp & {
    type: 'RUN_ERROR';
    message: string;
    code?: string;
}) | (Stamp & {
    type: 'STEP_STARTED';
    stepName: string;
}) | (Stamp & {
    type: 'STEP_FINISHED';
    stepName: string;
}) | (Stamp & {
    type: 'TEXT_MESSAGE_START';
    messageId: string;
    role: 'assistant';
}) | (Stamp & {
    type: 'TEXT_MESSAGE_CONTENT';
    messageId: string;
    delta: string;
}) | (Stamp & {
    type: 'TEXT_MESSAGE_END';
    messageId: string;
}) | (Stamp & {
    type: 'TOOL_CALL_START';
    toolCallId: string;
    toolCallName: string;
}) | (Stamp & {
    type: 'TOOL_CALL_ARGS';
    toolCallId: string;
    delta: string;
}) | (Stamp & {
    type: 'TOOL_CALL_END';
    toolCallId: string;
}) | (Stamp & {
    type: 'CUSTOM';
    name: string;
    value: unknown;
});
export interface AGUIStream {
    subscribe(fn: (event: AGUIEvent) => void): () => void;
}
/**
 * Live runner events as AG-UI events. A run starts when an ask starts thinking and ends at `done`
 * (RUN_ERROR when the ask stopped on an error). Each model call is a step, each spoken line a text
 * message, each fill or press a tool call, and the rest CUSTOM events named openidiom.*. Events that come
 * after an ask is done, such as a decision on an approval card, get a short run of their own.
 * The stream stays well formed whatever order the trail and the live events arrive in.
 */
export declare function createAGUIStream(openidiom: Pick<OpenIdiom, 'on'>, opts?: {
    threadId?: string;
    now?: () => number;
}): AGUIStream;
export {};
