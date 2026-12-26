/**
 * WebMCP: the app's pages and controls as tools that an agent in the browser can call.
 * Every call goes through openidiom.ask or openidiom.perform, so an outside agent meets the same gate, the same
 * approval card and the same trail as the model. There is no tool that approves: only the person can.
 */
import type { OpenIdiom, Snapshot } from '../types.js';
export interface WebMCPAnnotations {
    title?: string;
    /** The tool does not change the app's data. */
    readOnlyHint?: boolean;
    /** The tool can lead to something that is hard to undo. Here that always means an approval card. */
    consequentialHint?: boolean;
    /** What the tool returns holds text from the page or the model. */
    untrustedContentHint?: boolean;
}
export interface WebMCPResult {
    content: {
        type: 'text';
        text: string;
    }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export interface WebMCPTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    execute(input: Record<string, unknown>, ctx?: {
        signal?: AbortSignal;
    }): Promise<WebMCPResult>;
    annotations: WebMCPAnnotations;
}
/** The part of document.modelContext that Open Idiom uses. */
export interface ModelContextLike {
    registerTool(tool: WebMCPTool, opts?: {
        signal?: AbortSignal;
    }): unknown;
    unregisterTool?(name: string): unknown;
}
export interface WebMCPOptions {
    /** A stand-in for tests. Default: document.modelContext, then navigator.modelContext. */
    modelContext?: ModelContextLike;
    /** Where pages and controls come from. Default: the handle's adapter. */
    snapshot?: () => Promise<Snapshot>;
    /** Called with each tool once it is registered, or with the error when registration failed. */
    onRegistered?(name: string, error?: unknown): void;
}
type Host = OpenIdiom & {
    adapter?: {
        snapshot(): Promise<Snapshot>;
    };
};
/**
 * Registers Open Idiom's tools with WebMCP when the browser offers it, and does nothing otherwise.
 * Returns a function that takes them all away again. Controls the policy blocks get no tool at all.
 */
export declare function registerWebMCP(openidiom: Host, opts?: WebMCPOptions): () => void;
export {};
