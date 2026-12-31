import type { VoiceSource } from '../providers/speech.js';
import type { TinyASROptions } from './tinyasr.js';
type Loose = any;
export type ListenMode = 'hold' | 'handsfree';
export type ListenerState = 'idle' | 'listening' | 'denied' | 'unsupported';
/**
 * Listening on this device, with nothing sent anywhere. unknown: not asked yet. needs-download: the browser can,
 * once it has fetched the language. unavailable: it cannot, for this language or at all.
 */
export type DeviceState = 'unknown' | 'unavailable' | 'needs-download' | 'downloading' | 'ready';
/** Unclear means the recognizer withdrew its tentative words without settling on an ask. */
export type ListenTrouble = 'quiet' | 'no-microphone' | 'unclear';
export interface ListenerEvents {
    /** The phrase so far, with its unsettled tail. */
    partial: string;
    /** The phrase so far, settled words only. */
    final: string;
    /** A finished phrase, ready to be asked. Never empty. */
    submit: string;
    state: ListenerState;
    /** Only while listening on this device was asked for. */
    device: DeviceState;
    /** Why no words are coming. Null once there is sound after all. */
    trouble: ListenTrouble | null;
}
export interface ListenerOptions {
    /** BCP 47 tag. Defaults to the browser language. */
    lang?: string;
    /** Always local. Takes precedence over browser recognition. */
    tinyASR?: TinyASROptions;
    /** A SpeechRecognition constructor. Default: the browser's. */
    Recognition?: Loose;
    /** Hands-free: how long a phrase must stay settled before it is sent. Default 1100 ms. */
    pauseMs?: number;
    /**
     * Turn speech into words on this device only. Where the browser cannot, nothing is recorded: it never
     * falls back to a service. Default false, which leaves it to the browser, and most send the sound away.
     */
    onDevice?: boolean;
}
export interface Listener {
    readonly supported: boolean;
    /** Listening on this device only is in force. */
    readonly onDevice: boolean;
    readonly device: DeviceState;
    /** Whether this browser could listen on this device. Nothing is downloaded. */
    checkDevice(): Promise<DeviceState>;
    /** Call it from a click: turning it on fetches the language the first time, and browsers want a person behind that. */
    setOnDevice(on: boolean): void;
    /** True while a recognizer is open. */
    readonly listening: boolean;
    /** The mode in force. Hands-free stays in force while paused. */
    readonly mode: ListenMode | null;
    start(mode: ListenMode): void;
    /** Hold: send what was heard. Hands-free: send what was heard and leave the mode. */
    stop(): void;
    /** Hands-free only: shut the microphone, drop what is unsent, stay in the mode. */
    pause(): void;
    resume(): void;
    /** Discard any unfinished phrase and release the microphone and any local model. */
    destroy(): void;
    on<K extends keyof ListenerEvents>(event: K, fn: (payload: ListenerEvents[K]) => void): () => void;
}
export declare function createListener(opts?: ListenerOptions): Listener;
export interface SpeakHandlers {
    /** A word is being said. Index into the line's words, split on white space. */
    onWord?(index: number): void;
    /** The line is over. Called once per line, never after cancel(). */
    onEnd?(): void;
}
export interface SpeakerOptions {
    /** A speechSynthesis object. Default: the browser's. */
    synth?: Loose;
    /** A SpeechSynthesisUtterance constructor. Default: the browser's. */
    Utterance?: Loose;
    lang?: string;
    rate?: number;
    voiceName?: string;
    /** Never pick a browser voice that sends the line to a server. Default false. */
    localOnly?: boolean;
    /** The voice to try first, looked up for each line. The browser's voice speaks when there is none or it fails. */
    source?: () => VoiceSource | null | undefined;
    /** Plays decoded audio. Default: Web Audio, which a page's media rules do not block. */
    play?: PlayAudio;
    /** True while a microphone is open. Speech waits for it to close. */
    isListening?: () => boolean;
}
export interface Playing {
    /** Length in seconds. */
    duration: number;
    ended: Promise<void>;
    stop(): void;
}
export type PlayAudio = (audio: ArrayBuffer) => Promise<Playing>;
export interface Speaker {
    readonly supported: boolean;
    /** True from speak() until the last queued line has ended. */
    readonly speaking: boolean;
    speak(text: string, handlers?: SpeakHandlers): void;
    /** Empties the queue and silences the voice. No handler is called afterwards. */
    cancel(): void;
}
/**
 * The most natural browser voice for the language, or null to leave the choice to the browser. Only
 * voices whose names promise something better than the default are picked.
 */
export declare function bestVoice<V extends {
    name?: string;
    lang?: string;
    localService?: boolean;
}>(voices: readonly V[], lang: string, localOnly?: boolean): V | null;
export declare function createSpeaker(opts?: SpeakerOptions): Speaker;
export {};
