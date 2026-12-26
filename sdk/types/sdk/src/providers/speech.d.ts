/** Something that turns one line into audio the browser can decode. Any voice service or in-page model fits. */
export interface VoiceSource {
    id: string;
    /** Host the line goes to, checked against Policy.model_hosts. "on-device" for a model in the page. */
    host: string;
    /** The audio of the line, or null when this voice cannot say it and the browser's voice should. */
    speech(text: string, opts: {
        lang?: string;
        signal: AbortSignal;
    }): Promise<ArrayBuffer | null>;
}
export interface ServerVoiceOptions {
    /** Base URL of the Open Idiom server, without /v1/speak. */
    url: string;
    /** Sent as a bearer token when given: the team's own, or a free allowance token. */
    token?: string;
    /** The same random id `proxy` takes. The voice gets its own free allowance token with it. */
    install?: string;
    headers?: Record<string, string>;
}
export declare function serverVoice(opts: ServerVoiceOptions): VoiceSource;
