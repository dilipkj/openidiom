import type { Lines, PolicyInput, SavedView, OpenIdiom, OpenIdiomOptions, TrailStore } from '../types.js';
import type { VoiceSource } from '../providers/speech.js';
import type { ActivityConfig } from './activity.js';
import { OpenIdiomBar } from './bar.js';
import type { ColorScheme, OpenIdiomBarFeatures } from './bar.js';
import type { TinyASROptions } from './tinyasr.js';
import type { InkId, MarkStyle } from './marks.js';
import type { DomAdapter, DomAdapterConfig, DomControl, DomPage } from './adapter.js';
import type { SharedData, SharedResult } from '../handoff.js';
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
export { OpenIdiomBar } from './bar.js';
export type { OpenIdiomBarAbout, OpenIdiomBarFeatures, OpenIdiomBarOptions, OpenIdiomBarEvents, OpenIdiomBarLine, OpenIdiomBarLook, OpenIdiomBarNotice, OpenIdiomBarReplay, OpenIdiomBarReplayEvent, OpenIdiomBarView, OpenIdiomBarViewEvent, } from './bar.js';
export { OrbEngine, OrbFlight, defineOrbElement } from './orb.js';
export { THEMES, INK, PAPER, DEFAULT_THEME, applyTheme, themeId, themeStops } from './tokens.js';
export { createListener, createSpeaker } from './voice.js';
export type { Listener, Speaker, ListenerOptions, SpeakerOptions } from './voice.js';
export type { TinyASROptions } from './tinyasr.js';
export { readPage, collectLinks, readSelection } from './dom.js';
export { INKS, MARK_STYLES, Marks } from './marks.js';
export type { InkId, MarkStyle } from './marks.js';
export type { ActivityConfig } from './activity.js';
export { createDomAdapter } from './adapter.js';
export type { ColorScheme } from './bar.js';
export type { DomAdapter, DomAdapterConfig, DomControl, DomPage, ReadPassage, ElementLookup } from './adapter.js';
export type { ShareConfig, SharedLink } from './share.js';
export type { SlateComponent, SlateDesk, SlatesConfig, SlateStore } from './slates.js';
export { readLook } from './look.js';
export type { SlateLook } from './look.js';
export type { SlateNote } from '../types.js';
export { Pointer, targetAt } from './pointing.js';
export type { PointTarget, PointerOptions, TargetOptions } from './pointing.js';
export { registerWebMCP } from './webmcp.js';
export { discoverControls, surveyControls } from './discover.js';
export type { ControlGap, ControlSurvey, GapReason } from './discover.js';
export type { DiscoverOptions } from './discover.js';
export { auto } from './auto.js';
export type { AutoConfig } from './auto.js';
export type { ModelContextLike, WebMCPTool, WebMCPOptions } from './webmcp.js';
export interface OpenIdiomVoiceConfig {
    /** Spoken replies when the page opens. Default true. The person can turn them off in the bar. */
    speak?: boolean;
    /**
     * Offer the hands-free toggle. Default true. Hands-free always starts off: the microphone opens
     * only when the person turns it on.
     */
    handsFree?: boolean;
    /** BCP 47 language for listening and speaking. Default: the page's lang attribute. */
    lang?: string;
    /** Runs speech recognition on this device, even without Web Speech. Takes precedence over onDevice. */
    tinyASR?: TinyASROptions;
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
export interface OpenIdiomConfig {
    /** One line describing the app, for the planner. */
    app?: string;
    pages: DomPage[] | (() => DomPage[]);
    current(): string;
    go(pageId: string): void | Promise<void>;
    read?: DomAdapterConfig['read'];
    /** For a `read` that hands over copies fetched ahead of time: true for such a page, so an answer from it is checked once it is open. */
    isAhead?: DomAdapterConfig['isAhead'];
    controls?: DomControl[] | (() => DomControl[]);
    policy?: PolicyInput;
    /** A provider, or a function that picks one per ask. Null means the offline keyword matcher. */
    provider: OpenIdiomOptions['provider'];
    root?: DomAdapterConfig['root'];
    theme?: string;
    /** Whether the bar is light or dark. 'auto', the default, follows the computer. An app with its own switch passes it here and calls `setColorScheme` when it changes. */
    colorScheme?: ColorScheme;
    /**
     * Buttons on the page that `controls` does not list. 'ask', the default: the model may name one, and the person is
     * asked first, on an approval card, every time. 'off': they are never offered. A policy in show mode offers none either.
     */
    unlisted?: 'ask' | 'off';
    voice?: OpenIdiomVoiceConfig;
    /**
     * Lets people ask for pages of their own, made from what the app shows and drawn in its look: "put
     * every payment and date in one place". True, or options. Default off. Replaces the small view panel.
     */
    customViews?: boolean | SlatesConfig;
    /** The earlier name of `customViews`. It still works. */
    slates?: boolean | SlatesConfig;
    /** Called when nothing on the pages answered, before anything is said. Return true to take the ask. */
    onUnanswered?: OpenIdiomOptions['onUnanswered'];
    /** Ask the model once more when its highlights missed and nothing is marked. Default true. */
    retry?: boolean;
    /** Suggested asks per page id. The key "*" covers pages with none of their own, and "slate" an open slate. */
    chips?: Record<string, string[]>;
    /**
     * How answers are marked on the page: 'highlight-circle' (the default), 'highlight', 'highlight-line',
     * 'underline', 'circle', 'bracket', 'spotlight' or 'handwriting'. The person can pick another in the
     * settings, unless `features.marks` is false.
     */
    markStyle?: MarkStyle;
    /** The pen and highlighter: 'honey' (the default), 'aurora', 'ocean', 'blossom', 'moss' or 'graphite'. */
    markInk?: InkId;
    /**
     * The first steps, shown once in this browser on the bar itself: ask one thing, see where it is, and
     * learn that nothing changes unasked. Default: shown when the page has a chip to try. False turns it
     * off, and `{ ask }` picks what is tried.
     */
    welcome?: boolean | {
        ask?: string;
    };
    /**
     * Sends what is asked here to your Open Idiom server, for its activity page at /admin. The bar's settings
     * tell the person. Default: none, and the trail stays in this browser.
     */
    activity?: ActivityConfig;
    /** Where the trail is kept. Default: this browser's localStorage, or memory when that is not available. */
    trail?: TrailStore;
    actor?: string;
    /** The date and time the assistant goes by. Default: the browser's. */
    now?: () => Date;
    role?: string;
    position?: 'center' | 'right';
    /** What the assistant is called: in the prompt, the bar, its own lines and the trail's reasons. Default "Open Idiom". */
    name?: string;
    lines?: Partial<Lines>;
    placeholder?: string;
    /** Draws a saved view. Left out, a small built-in panel shows it. */
    showView?(view: SavedView): void | Promise<void>;
    back?: DomAdapterConfig['back'];
    /** Goes back or forward in the browser's own history when Open Idiom opened no page here itself. */
    browse?: DomAdapterConfig['browse'];
    scroller?: DomAdapterConfig['scroller'];
    /** The bar's host element. Default: a new element at the end of the body. */
    mount?: HTMLElement;
    /** Prefix of the keys this layer keeps in localStorage. Default "openidiom". */
    storageKey?: string;
    /** Turn parts of the bar off. Everything is on unless set to false. themes: false keeps everyone on the color the app set. */
    features?: OpenIdiomBarFeatures;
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
export interface OpenIdiomHandle extends OpenIdiom {
    readonly bar: OpenIdiomBar;
    readonly adapter: DomAdapter;
    /**
     * Rows the app's own agent or tool brought back. They are marked in the app's own list at once, with no model in
     * between, and can be asked about like a page of the app: the policy, the quote check and the masks all hold.
     * Only the app's code can call this.
     */
    give(data: SharedData): Promise<SharedResult>;
    /** Forgets rows that were given: those of one source, or all. */
    forget(source?: string): void;
    /** Null unless `customViews` is on. */
    readonly customViews: SlateDesk | null;
    /** The earlier name of `customViews`. */
    readonly slates: SlateDesk | null;
    /** For an app with its own light and dark switch. */
    setColorScheme(scheme: ColorScheme): void;
    destroy(): void;
}
export declare function init(config: OpenIdiomConfig): OpenIdiomHandle;
