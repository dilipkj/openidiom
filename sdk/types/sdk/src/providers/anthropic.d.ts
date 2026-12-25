/**
 * Claude through the official SDK. This is the only file that imports @anthropic-ai/sdk, so a
 * bundle that leaves this file out never carries the SDK.
 */
import Anthropic from '@anthropic-ai/sdk';
import { ProviderError } from '../types.js';
import type { Provider } from '../types.js';
export declare const CLAUDE_DEFAULT_MODEL = "claude-haiku-5-5";
export interface AnthropicOptions {
    /** Left out, the SDK resolves credentials from the environment. */
    apiKey?: string;
    model?: string;
    baseURL?: string;
    /** A ready client. When given, apiKey, baseURL and browser are not used. */
    client?: Anthropic;
    /** Only for a page or service worker that holds the person's own key on their own device. */
    browser?: boolean;
}
/** Maps SDK errors by class, never by message text. */
export declare function toProviderError(err: unknown, secret?: string): ProviderError;
export declare function anthropic(opts?: AnthropicOptions): Provider;
/** Claude's own model list, through the SDK. */
export declare function listAnthropicModels(opts?: {
    apiKey?: string;
    baseURL?: string;
    client?: unknown;
    browser?: boolean;
}): Promise<{
    id: string;
    name?: string;
}[]>;
