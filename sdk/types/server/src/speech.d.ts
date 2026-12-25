/**
 * The spoken half of an answer: one short line in, audio out, with the server's own voice key. The
 * caller is counted like an asker, and the spending has a daily cap of its own, so a voice can never
 * use up what is set aside for answers.
 */
export interface SpeechEngine {
    /** Audio for the line. Throws when the voice service refuses or cannot be reached. */
    speak(text: string, opts: {
        lang?: string;
        signal?: AbortSignal;
    }): Promise<{
        body: ReadableStream<Uint8Array>;
        type: string;
    }>;
    /** What a line of this many characters costs, in micro-dollars. */
    micros(chars: number): number;
}
export interface ElevenLabsOptions {
    /** Read from the server's environment. Never logged and never sent to a page. */
    apiKey: string;
    voice: string;
    /** Default eleven_flash_v2_5, the low latency one. */
    model?: string;
    /** US dollars per 1,000 characters, for the daily cap. Default 0.1, which errs high. */
    usdPerThousand?: number;
    fetch?: typeof fetch;
}
export declare function elevenLabs(opts: ElevenLabsOptions): SpeechEngine;
