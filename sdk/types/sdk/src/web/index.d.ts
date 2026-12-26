/**
 * Sayso for a web app. `init(config)` wires the adapter, the bar, voice, marks, the orb flight and the
 * runner, and returns the Sayso handle. The script build puts this module on window.Sayso, so a page
 * with no build step calls `Sayso.init({...})`.
 */
import type { Lines, PolicyInput, SavedView, Sayso, SaysoOptions, TrailStore } from '../types.js';
import type { VoiceSource } from '../providers/speech.js';
import { SaysoBar } from './bar.js';
import type { SaysoBarFeatures } from './bar.js';
import type { MarkStyle } from './marks.js';
import type { DomAdapter, DomAdapterConfig, DomControl, DomPage } from './adapter.js';
import type { SlateDesk, SlatesConfig } from './slates.js';
export * from '../index.js';
export { openaiCompatible } from '../providers/openai.js';
export type { OpenAICompatibleOptions } from '../providers/openai.js';
export { gemini } from '../providers/gemini.js';
export type { GeminiOptions } from '../providers/gemini.js';
export { proxy, registerInstall, getAllowance } from '../providers/proxy.js';
export type { ProxyOptions } from '../providers/proxy.js';
export { onDevice, onDeviceState, prepareOnDevice } from '../providers/ondevice.js';
export type { OnDeviceOptions, OnDeviceState, PrepareOptions } from '../providers/ondevice.js';
export { serverVoice } from '../providers/speech.js';
export type { ServerVoiceOptions, VoiceSource } from '../providers/speech.js';
export { mock } from '../providers/mock.js';
export type { MockOptions, MockProvider, MockScript } from '../providers/mock.js';
export { hostOf } from '../providers/sse.js';
export { SaysoBar } from './bar.js';
export type { SaysoBarAbout, SaysoBarFeatures, SaysoBarOptions, SaysoBarEvents, SaysoBarLine, SaysoBarLook, SaysoBarNotice, SaysoBarReplay, SaysoBarReplayEvent, SaysoBarView, SaysoBarViewEvent, } from './bar.js';
export { OrbEngine, OrbFlight, defineOrbElement } from './orb.js';
export { THEMES, INK, PAPER, DEFAULT_THEME, applyTheme, themeStops } from './tokens.js';
export { createListener, createSpeaker } from './voice.js';
export type { Listener, Speaker, ListenerOptions, SpeakerOptions } from './voice.js';
export { readPage, collectLinks, readSelection } from './dom.js';
export { MARK_STYLES, Marks } from './marks.js';
export type { MarkStyle } from './marks.js';
export { createDomAdapter } from './adapter.js';
export type { DomAdapter, DomAdapterConfig, DomControl, DomPage, ReadPassage, ElementLookup } from './adapter.js';
export type { ShareConfig, SharedLink } from './share.js';
export type { SlateComponent, SlateDesk, SlatesConfig, SlateStore } from './slates.js';
export { readLook } from './look.js';
export type { SlateLook } from './look.js';
export type { SlateNote } from '../types.js';
export { Pointer, targetAt } from './pointing.js';
export type { PointTarget, PointerOptions, TargetOptions } from './pointing.js';
export { registerWebMCP } from './webmcp.js';
export { discoverControls } from './discover.js';
export type { DiscoverOptions } from './discover.js';
export { auto } from './auto.js';
export type { AutoConfig } from './auto.js';
export type { ModelContextLike, WebMCPTool, WebMCPOptions } from './webmcp.js';
export interface SaysoVoiceConfig {
    /** Spoken replies when the page opens. Default true. The person can turn them off in the bar. */
    speak?: boolean;
    /**
     * Offer the hands-free toggle. Default true. Hands-free always starts off: the microphone opens
     * only when the person turns it on.
     */
    handsFree?: boolean;
    /** BCP 47 language for listening and speaking. Default: the page's lang attribute. */
    lang?: string;
    /**
     * A natural voice, such as `serverVoice({ url })`, or a function that picks one per line. The
     * browser's voice speaks when it is left out, fails, or is on a host the policy does not allow.
     */
    source?: VoiceSource | null | (() => VoiceSource | null);
    /** Only browser voices that run on this device. Default false. */
    localOnly?: boolean;
    /**
     * Turn speech into words on this device only. True: always, and where the browser cannot, the microphone
     * is refused rather than sent to a service. False: never offered. Left out: the person finds a switch in
     * the settings where their browser can do it.
     */
    onDevice?: boolean;
}
export interface SaysoConfig {
    /** One line describing the app, for the planner. */
    app?: string;
    pages: DomPage[] | (() => DomPage[]);
    current(): string;
    go(pageId: string): void | Promise<void>;
    read?: DomAdapterConfig['read'];
    controls?: DomControl[] | (() => DomControl[]);
    policy?: PolicyInput;
    /** A provider, or a function that picks one per ask. Null means the offline keyword matcher. */
    provider: SaysoOptions['provider'];
    root?: DomAdapterConfig['root'];
    theme?: string;
    voice?: SaysoVoiceConfig;
    /**
     * Lets people ask for pages of their own, made from what the app shows and drawn in its look: "put
     * every payment and date in one place". True, or options. Default off. Replaces the small view panel.
     */
    slates?: boolean | SlatesConfig;
    /** Ask the model once more when its highlights missed and nothing is marked. Default true. */
    retry?: boolean;
    /** Suggested asks per page id. The key "*" covers pages with none of their own, and "slate" an open slate. */
    chips?: Record<string, string[]>;
    /**
     * How answers are marked on the page: 'highlight' (the default), 'underline', 'circle', 'bracket' or
     * 'spotlight'. The person can pick another in the settings, unless `features.marks` is false.
     */
    markStyle?: MarkStyle;
    /**
     * The first steps, shown once in this browser on the bar itself: ask one thing, see where it is, and
     * learn that nothing changes unasked. Default: shown when the page has a chip to try. False turns it
     * off, and `{ ask }` picks what is tried.
     */
    welcome?: boolean | {
        ask?: string;
    };
    /** Where the trail is kept. Default: this browser's localStorage, or memory when that is not available. */
    trail?: TrailStore;
    actor?: string;
    role?: string;
    position?: 'center' | 'right';
    /** Assistant name in the prompt. Default "Sayso". */
    name?: string;
    lines?: Partial<Lines>;
    placeholder?: string;
    /** Draws a saved view. Left out, a small built-in panel shows it. */
    showView?(view: SavedView): void | Promise<void>;
    back?: DomAdapterConfig['back'];
    scroller?: DomAdapterConfig['scroller'];
    /** The bar's host element. Default: a new element at the end of the body. */
    mount?: HTMLElement;
    /** Prefix of the keys this layer keeps in localStorage. Default "sayso". */
    storageKey?: string;
    /** Turn parts of the bar off. Everything is on unless set to false, except the colors: themes: true offers them. */
    features?: SaysoBarFeatures;
    /** The key that talks while it is held, such as "Alt+S" (the default) or "Ctrl+Shift+K". False: the microphone button only. */
    hotkey?: string | false;
    /**
     * What is answering, shown beside each answer and in the settings: "Live model", "Demo, scripted".
     * Default: nothing, or "No model" for the keyword matcher.
     */
    mode?: string | (() => string | null);
    /**
     * Leave room for the pill at the end of the page, so the last line can be scrolled clear of it.
     * Default true. It pads the scroller, or the body, and takes the padding away on destroy().
     */
    reserve?: boolean;
}
export interface SaysoHandle extends Sayso {
    readonly bar: SaysoBar;
    readonly adapter: DomAdapter;
    /** Null unless `slates` is on. */
    readonly slates: SlateDesk | null;
    destroy(): void;
}
export declare function init(config: SaysoConfig): SaysoHandle;
