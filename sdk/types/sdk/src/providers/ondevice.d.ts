import type { Provider } from '../types.js';
interface LanguageModelSession {
    promptStreaming(input: string, options?: {
        signal?: AbortSignal;
    }): ReadableStream<string>;
    destroy(): void;
}
/** The part of the LanguageModel global that Open Idiom uses. */
export interface LanguageModelLike {
    availability(options?: Record<string, unknown>): Promise<string>;
    create(options?: Record<string, unknown>): Promise<LanguageModelSession>;
}
export interface OnDeviceOptions {
    /** Extra options for LanguageModel.create(). The expected languages default to English. */
    create?: Record<string, unknown>;
    /** A stand-in for tests. Defaults to globalThis.LanguageModel. */
    LanguageModel?: LanguageModelLike;
}
export interface PrepareOptions extends OnDeviceOptions {
    /** How far the browser's download is, from 0 to 1. Not called when the model is already there. */
    onProgress?(loaded: number): void;
    signal?: AbortSignal;
}
/** What LanguageModel.availability() says, or "missing" where the browser has no such API. */
export type OnDeviceState = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'missing';
/** Whether the built-in model can answer on this page. Never throws and never starts a download. */
export declare function onDeviceState(opts?: OnDeviceOptions): Promise<OnDeviceState>;
/**
 * Gets the built-in model ready, which downloads it when the browser does not have it yet (several
 * gigabytes). Call it from a click or a key press, or the browser refuses to start the download. A
 * browser may also ask for this once per site when the model is already on the device.
 */
export declare function prepareOnDevice(opts?: PrepareOptions): Promise<void>;
export declare function onDevice(opts?: OnDeviceOptions): Provider;
export {};
