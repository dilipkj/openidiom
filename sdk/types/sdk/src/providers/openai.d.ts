import type { Provider } from '../types.js';
export interface OpenAICompatibleOptions {
    /** Left out for local servers that take none. */
    apiKey?: string;
    /** Up to and including the version part, for example http://localhost:11434/v1. */
    baseURL: string;
    /** No default. Pick one from listModels('openai', ...). */
    model: string;
    headers?: Record<string, string>;
    /** Extra fields for the request body, such as a reasoning setting. Cannot replace model, messages, stream or the token limit. */
    body?: Record<string, unknown>;
}
export declare function openaiCompatible(opts: OpenAICompatibleOptions): Provider;
