/** Gemini through the Generative Language API. Plain fetch, no SDK. */
import { ProviderError } from '../types.js';
import type { Provider } from '../types.js';
import type { Failure } from './sse.js';
export interface GeminiOptions {
    apiKey: string;
    /** No default. Pick one from listModels('gemini', ...). */
    model: string;
    baseURL?: string;
    /** Extra generationConfig fields, such as a thinking setting. Cannot replace maxOutputTokens. */
    generationConfig?: Record<string, unknown>;
}
export declare const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";
export declare function geminiError(failure: Failure, host: string, secret?: string): ProviderError;
export declare function gemini(opts: GeminiOptions): Provider;
