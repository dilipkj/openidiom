/**
 * Shared stream reading for the fetch-based providers: URL helpers, a server-sent events parser,
 * a plain line parser, a reader loop that honours abort, and HTTP failure mapping.
 */
import { ProviderError } from '../types.js';
import type { ProviderErrorCode } from '../types.js';
/** Host of a URL as the policy sees it: lower case, with the port when it is not the default one. */
export declare function hostOf(url: string): string;
export declare function trimSlash(url: string): string;
export declare function clip(text: string, max: number): string;
export interface SSEEvent {
    /** Empty when the stream names no event type. */
    event: string;
    data: string;
}
export interface TextSink {
    push(text: string): void;
    end(): void;
}
/** Server-sent events: lines end with LF, CRLF or CR, a blank line sends the event. */
export declare function sseParser(onEvent: (event: SSEEvent) => void): TextSink;
/** Plain text, one line at a time. A last line with no newline is sent on end(). */
export declare function lineParser(onLine: (line: string) => void): TextSink;
/**
 * Reads a stream chunk by chunk. Returns 'aborted' as soon as the signal fires, 'done' when the
 * stream ends or `onChunk` returns true. A failed read becomes a network ProviderError, while
 * anything `onChunk` throws passes through untouched.
 */
export declare function pump<T>(body: ReadableStream<T> | null | undefined, signal: AbortSignal | undefined, onChunk: (chunk: T) => boolean | void, onReadError?: (err: unknown) => Error): Promise<'done' | 'aborted'>;
/** fetch that reports an abort as a value and a failed connection as a network ProviderError. */
export declare function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response | 'aborted'>;
export interface Failure {
    status: number;
    /** The first part of the response body, for checks that look for a field name. */
    text: string;
    json: unknown;
    /** The vendor's own message, when the body had one. */
    message: string;
}
declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function readFailure(res: Response): Promise<Failure>;
export declare function codeForStatus(status: number): ProviderErrorCode;
/** Vendor text for a person to read: one line, clipped, with the key taken out if it was echoed. */
export declare function scrub(text: string, secret?: string): string;
/**
 * A short plain sentence for each failure. The vendor's own words are added for bad requests and
 * server errors only: an auth error can echo part of the key.
 */
export declare function describe(code: ProviderErrorCode, host: string, status?: number, detail?: string): string;
export declare function httpError(failure: Failure, host: string, secret?: string): ProviderError;
export { isRecord };
