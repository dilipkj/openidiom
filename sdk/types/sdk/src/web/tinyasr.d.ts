export interface TinyASROptions {
    /** Same-origin URL of the language pack, next to the worker, audio worklet, WASM and Silero VAD. */
    model: string;
    /** Names the app expects people to say. Nothing is taken from the page automatically. */
    hints?: readonly string[];
}
interface Events {
    ready(): void;
    open(): void;
    result(final: string, partial: string, joined?: boolean): void;
    end(): void;
    error(code: 'not-allowed' | 'audio-capture' | 'tinyasr'): void;
}
/** Keep the model warm across holds, but never keep a microphone open between them. */
export declare class TinyASR {
    private lang;
    private events;
    private model?;
    private hints?;
    private worker?;
    private loadTimer?;
    private current?;
    private next;
    constructor(opts: TinyASROptions, lang: string, events: Events);
    get supported(): boolean;
    private send;
    load(): void;
    start(): Promise<void>;
    stop(): void;
    private release;
    private close;
    abort(): void;
    destroy(): void;
}
export {};
