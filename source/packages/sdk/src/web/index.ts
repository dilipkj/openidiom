/**
 * Open Idiom for a web app. `init(config)` wires the adapter, the bar, voice, marks, the orb flight and the
 * runner, and returns the Open Idiom handle. The script build puts this module on window.OpenIdiom, so a page
 * with no build step calls `OpenIdiom.init({...})`.
 */
import { adoptOldNames } from './old-names';
import type {
  AskResult,
  Finding,
  Lines,
  OrbState,
  PolicyInput,
  SavedView,
  OpenIdiom,
  OpenIdiomEvents,
  OpenIdiomOptions,
  TrailStore,
} from '../types';
import { createOpenIdiom } from '../runner';
import { canRead, controlVerdict, filterSnapshot, hostAllowed } from '../policy';
import type { VoiceSource } from '../providers/speech';
import { createActivityLink } from './activity';
import type { ActivityConfig } from './activity';
import { createTrail, localStorageStore, memoryStore } from '../trail';
import { clip, globMatch } from '../text';
import { MAX_CONTROLS } from '../planner';
import { OpenIdiomBar } from './bar';
import type { ColorScheme, OpenIdiomBarAbout, OpenIdiomBarFeatures } from './bar';
import { MAX_POINTS } from '../types';
import { discoverControls } from './discover';
import { OrbFlight } from './orb';
import { SANS, SERIF } from './sans';
import { DEFAULT_THEME, themeId, themeOf, themeStops } from './tokens';
import { Pointer } from './pointing';
import type { PointTarget } from './pointing';
import { createListener, createSpeaker } from './voice';
import type { TinyASROptions } from './tinyasr';
import { DEFAULT_INK, DEFAULT_MARK, INKS, MARK_STYLES, Marks } from './marks';
import type { InkId, MarkStyle } from './marks';
import { createReplay } from './replay';
import { createDomAdapter } from './adapter';
import type { DomAdapter, DomAdapterConfig, DomControl, DomPage } from './adapter';
import type { SharedData, SharedResult } from '../handoff';
import { createShelf } from './given';
import { createDesk, SLATE_CHIPS } from './slates';
import type { SlateDesk, SlatesConfig } from './slates';

/* The engine, the providers that only need fetch, and every web piece. providers/anthropic is left out
   on purpose so the script build carries no Claude SDK: import it from 'openidiom/providers' in a bundler. */
export * from '../index';
export { openaiCompatible } from '../providers/openai';
export type { OpenAICompatibleOptions } from '../providers/openai';
export { gemini } from '../providers/gemini';
export type { GeminiOptions } from '../providers/gemini';
export { proxy, registerInstall, getAllowance } from '../providers/proxy';
export type { ProxyOptions } from '../providers/proxy';
export { onDevice, onDeviceState, prepareOnDevice } from '../providers/ondevice';
export type { OnDeviceOptions, OnDeviceState, PrepareOptions } from '../providers/ondevice';
export { serverVoice } from '../providers/speech';
export type { ServerVoiceOptions, VoiceSource } from '../providers/speech';
export { mock } from '../providers/mock';
export type { MockOptions, MockProvider, MockScript } from '../providers/mock';
export { hostOf } from '../providers/sse';
export { OpenIdiomBar } from './bar';
export type {
  OpenIdiomBarAbout, OpenIdiomBarFeatures, OpenIdiomBarOptions, OpenIdiomBarEvents, OpenIdiomBarLine, OpenIdiomBarLook, OpenIdiomBarNotice, OpenIdiomBarReplay, OpenIdiomBarReplayEvent, OpenIdiomBarView, OpenIdiomBarViewEvent,
} from './bar';
export { OrbEngine, OrbFlight, defineOrbElement } from './orb';
export { THEMES, INK, PAPER, DEFAULT_THEME, applyTheme, themeId, themeStops } from './tokens';
export { createListener, createSpeaker } from './voice';
export type { Listener, Speaker, ListenerOptions, SpeakerOptions } from './voice';
export type { TinyASROptions } from './tinyasr';
export { readPage, collectLinks, readSelection } from './dom';
export { INKS, MARK_STYLES, Marks } from './marks';
export type { InkId, MarkStyle } from './marks';
export type { ActivityConfig } from './activity';
export { createDomAdapter } from './adapter';
export type { ColorScheme } from './bar';
export type { DomAdapter, DomAdapterConfig, DomControl, DomPage, ReadPassage, ElementLookup } from './adapter';
export type { ShareConfig, SharedLink } from './share';
export type { SlateComponent, SlateDesk, SlatesConfig, SlateStore } from './slates';
export { readLook } from './look';
export type { SlateLook } from './look';
export type { SlateNote } from '../types';
export { Pointer, targetAt } from './pointing';
export type { PointTarget, PointerOptions, TargetOptions } from './pointing';
export { registerWebMCP } from './webmcp';
export { discoverControls, surveyControls } from './discover';
export type { ControlGap, ControlSurvey, GapReason } from './discover';
export type { DiscoverOptions } from './discover';
export { auto } from './auto';
export type { AutoConfig } from './auto';
export type { ModelContextLike, WebMCPTool, WebMCPOptions } from './webmcp';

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
  welcome?: boolean | { ask?: string };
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

const nameKey = (label: unknown): string => String(label ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** A found button, with a card that says nobody vouched for it. It asks even where the page marks it as safe. */
function unlistedControl(c: DomControl): DomControl {
  return {
    ...c,
    risk: c.risk === 'clickOnly' ? 'clickOnly' : 'asks',
    async describe() {
      const info = (await c.describe?.()) ?? {};
      const own = info.detail && !info.detail.startsWith('This control was found') ? `${info.detail} ` : '';
      return { ...info, detail: `${own}Are you sure? This app has not told me what this button does.` };
    },
  };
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

interface Stash {
  /** Something kept here is still there on the next visit. */
  readonly lasts: boolean;
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** localStorage that never throws: private windows, full disks and sandboxed frames all say no in their own way. */
function stash(win: Window): Stash {
  let store: Storage | null = null;
  try {
    store = win.localStorage;
    const probe = '__openidiom_probe__';
    store.setItem(probe, '1');
    store.removeItem(probe);
  } catch {
    store = null;
  }
  return {
    lasts: store !== null,
    get(key) {
      try {
        return store ? store.getItem(key) : null;
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        store?.setItem(key, value);
      } catch {
        // Full or refused. The setting lasts for this page only.
      }
    },
  };
}

function trailStore(win: Window, key: string): TrailStore {
  try {
    const probe = `${key}:probe`;
    win.localStorage.setItem(probe, '1');
    win.localStorage.removeItem(probe);
    return localStorageStore(key);
  } catch {
    return memoryStore();
  }
}

const pickTheme = (id: unknown): string => themeId(id) ?? DEFAULT_THEME;

/** An ask for a custom view. The orb says so while it is made. */
const VIEW_ASK = /\bcustom view\b|^\s*(?:please\s+)?(?:make|build|create|put together)\b.*\b(?:view|page|board|dashboard)\b/i;

function msText(ms: number): string {
  if (!(ms >= 0)) return '';
  return ms < 10 ? `${ms.toFixed(1)} ms` : ms < 10000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** What the closed pill and the gap above it take, in pixels. */
const PILL_ROOM = 84;

function scrollerOf(at: OpenIdiomConfig['scroller'], doc: Document): Element | null {
  try {
    return (typeof at === 'function' ? at() : typeof at === 'string' ? doc.querySelector(at) : at) ?? null;
  } catch {
    return null;
  }
}

/** Pads the end of the scroller by the height of the pill. Returns what takes it off again. */
function makeRoom(doc: Document, win: Window, scroller: Element | null): () => void {
  const root = doc.documentElement;
  const page = !scroller || scroller === root || scroller === doc.body;
  const padded = (page ? doc.body : scroller) as HTMLElement;
  const scrolls = (page ? root : scroller) as HTMLElement;
  const now = win.getComputedStyle(padded);
  // A page that never scrolls as a whole has its own scroller somewhere inside, and padding it would only squeeze the layout.
  if (page && /hidden|clip/.test(`${now.overflowY} ${win.getComputedStyle(root).overflowY}`)) return () => undefined;
  const was = { pad: padded.style.paddingBottom, scroll: scrolls.style.scrollPaddingBottom };
  const pad = `${(parseFloat(now.paddingBottom) || 0) + PILL_ROOM}px`;
  padded.style.paddingBottom = pad;
  scrolls.style.scrollPaddingBottom = `${PILL_ROOM}px`;
  return () => {
    // A page that has set its own since keeps it.
    if (padded.style.paddingBottom === pad) padded.style.paddingBottom = was.pad;
    if (scrolls.style.scrollPaddingBottom === `${PILL_ROOM}px`) scrolls.style.scrollPaddingBottom = was.scroll;
    for (const el of [padded, scrolls]) if (!el.getAttribute('style')) el.removeAttribute('style');
  };
}

/** How the ask went, in numbers, for the end of the trail. */
function summary(r: AskResult, slates: boolean): string {
  if (r.instant) return `Ran "${clip(r.instant, 60)}" in ${msText(r.ms)} without calling a model.`;
  if (r.handedOff) return 'Nothing here answered, so the app took it';
  const bits: string[] = [];
  // A keyword match is only a place to look, so it never counts as a verified answer.
  if (r.keyword && r.verified) bits.push('Keyword match, not an answer');
  if (!r.keyword && r.firstHighlightMs != null) bits.push(`First highlight at ${msText(r.firstHighlightMs)}`);
  if (!r.keyword && r.verified) bits.push(`${r.verified} quote${r.verified === 1 ? '' : 's'} verified`);
  if (r.blocked) bits.push(`${r.blocked} blocked`);
  if (r.views && !slates) bits.push(`${r.views} view${r.views === 1 ? '' : 's'} saved`);
  if (r.asked) bits.push('waiting for your say-so');
  if (r.label || r.engine) bits.push(clip(r.label || r.engine, 60));
  return bits.join(' · ');
}

export function init(config: OpenIdiomConfig): OpenIdiomHandle {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('OpenIdiom.init runs in a web page. Elsewhere, use createOpenIdiom with your own adapter.');
  }
  const doc = document;
  const win = window;
  adoptOldNames();
  const key = clip(config.storageKey, 40) || 'openidiom';
  const saved = stash(win);
  const voice = config.voice ?? {};
  const lang = voice.lang || doc.documentElement.lang || undefined;

  // The app sets the first color, and what a person picked wins, but only where they can still change it.
  let theme = pickTheme((config.features?.themes !== false ? saved.get(`${key}:theme`) : null) ?? config.theme);
  const voicePref = saved.get(`${key}:voice`);
  let speak = voicePref === 'off' ? false : voicePref === 'on' ? true : voice.speak !== false;
  let handsFree = false;
  let resumeAfterSpeech = false;
  /** How the words now coming in are being said. A yes counts only from a held talk key, whatever the switch says by the time it arrives. */
  let talk: 'hold' | 'handsfree' = 'hold';
  /** With hands-free on, the talk key or button is down since then. A tap ends hands-free, a hold talks. */
  let pressed: { at: number; cutIn: boolean } | null = null;
  /** The person let go of a hold, and hands-free goes on after it. */
  let backToFree = false;
  let runnerState: OrbState = 'idle';
  let dead = false;
  const accent = (): string => themeOf(theme).accent;

  const deviceSwitch = voice.tinyASR === undefined && voice.onDevice === undefined;
  const listener = createListener({ lang, tinyASR: voice.tinyASR, onDevice: voice.onDevice ?? saved.get(`${key}:ondevice`) === 'on' });
  const speaker = createSpeaker({
    lang,
    localOnly: voice.localOnly,
    isListening: () => listener.listening,
    source: voice.source
      ? () => {
          const source = typeof voice.source === 'function' ? voice.source() : voice.source;
          return source && runner && hostAllowed(runner.policy, source.host) ? source : null;
        }
      : undefined,
  });
  // Like the theme: what the person picked counts only where they can change it back.
  const pickMarks = config.features?.marks !== false;
  const look = ((): { style: MarkStyle; note: boolean; ink: InkId } => {
    let was: { style?: unknown; note?: unknown; ink?: unknown } = {};
    try {
      if (pickMarks) was = (JSON.parse(saved.get(`${key}:look`) ?? '{}') ?? {}) as typeof was;
    } catch {
      // Whatever was there, the app's own choice does.
    }
    const known = (v: unknown): MarkStyle | undefined => MARK_STYLES.find((s) => s === v);
    const ink = [was.ink, config.markInk].find((v): v is InkId => typeof v === 'string' && Object.hasOwn(INKS, v)) ?? DEFAULT_INK;
    return { style: known(was.style) ?? known(config.markStyle) ?? DEFAULT_MARK, note: was.note !== false, ink };
  })();
  const marks = new Marks({ ink: look.ink, style: look.style, notes: look.note });
  const flight = new OrbFlight({ colors: themeStops(theme) });
  const panel = config.showView ? null : createViewPanel(doc, (id, at) => void adapter.reveal(id, at));

  /**
   * The app's own controls, then the buttons on the page it did not list. Those always ask: nobody has said what
   * they do. A button that carries the name of a listed control, or a name the policy rules out, is left alone.
   */
  function withUnlisted(): DomControl[] {
    const list = typeof config.controls === 'function' ? config.controls() : config.controls;
    const own = Array.isArray(list) ? list : [];
    const policy = runner?.policy;
    if (!policy || policy.mode !== 'act') return own;
    const taken = new Set<Element>();
    const names = new Set<string>();
    for (const c of own) {
      names.add(nameKey(c.label));
      try {
        const el = typeof c.el === 'function' ? c.el() : typeof c.el === 'string' ? doc.querySelector(c.el) : c.el;
        if (el) taken.add(el);
      } catch {
        // An element that cannot be looked up now is matched by its name.
      }
    }
    const barred = [...policy.never, ...policy.off_limits];
    const found = discoverControls({ page: here(), root: doc.body, offLimits: policy.off_limits, max: 200 })
      .filter((c) => c.kind === 'button' && !(c.el instanceof Element && [...taken].some((t) => t === c.el || t.contains(c.el as Element) || (c.el as Element).contains(t))))
      .filter((c) => !names.has(nameKey(c.label)) && !barred.some((p) => globMatch(p, nameKey(c.label).replace(/ /g, '-'))));
    return [...own, ...found.slice(0, Math.max(0, MAX_CONTROLS - own.length)).map(unlistedControl)];
  }

  // The runner is made below. Until then nothing reads the page, so these defaults are never used.
  let runner: OpenIdiom | null = null;
  const page = createDomAdapter({
    app: config.app,
    pages: config.pages,
    current: config.current,
    go: config.go,
    read: config.read,
    isAhead: config.isAhead,
    browse: config.browse,
    controls: config.unlisted === 'off' ? config.controls : withUnlisted,
    root: config.root,
    scroller: config.scroller,
    back: config.back,
    showView: config.showView ?? ((view) => panel?.show(view)),
    marks,
    ink: () => INKS[look.ink].stroke,
    offLimits: () => runner?.policy.off_limits ?? [],
    canRead: (page) => (runner ? canRead(runner.policy, page) : false),
    canPoint: (c) => !!runner && filterSnapshot(runner.policy, {
      page: '', pages: [], passages: [], controls: [{ id: c.id, page: '', kind: c.kind, label: c.label, risk: c.risk, intent: c.intent }],
    }).snapshot.controls.length > 0,
  });

  const shelf = createShelf({
    doc,
    win,
    adapter: page,
    policy: () => engine.policy,
    asking: () => !!runner?.pending,
    mayLook: () => {
      const id = here();
      return canRead(engine.policy, pageOf(id) ?? { id }) && controlVerdict(engine.policy, { id: 'find_in_list', page: id, kind: 'field', label: '', risk: 'runs', intent: 'find' }).verdict !== 'block';
    },
    log: (data) => void trail.append('', 'read', data),
  });
  const customViews = config.customViews ?? config.slates;
  const desk = customViews
    ? createDesk({
        doc,
        win,
        key,
        config: customViews === true ? {} : customViews,
        root: config.root,
        shelf,
        current: here,
        policy: () => engine.policy,
        storage: saved,
        ask: (text) => engine.ask(text, { via: 'typed' }),
        status: (text) => bar.status(text),
        app: config.app,
        trail: (data) => void trail.append('', 'share', data),
        theme: () => ({ stops: themeStops(theme), pen: INKS[look.ink].stroke, mark: INKS[look.ink].fill }),
        compose: () => bar.askForView(),
      })
    : null;
  const adapter = desk?.adapter ?? shelf.adapter;

  const trail = createTrail({ store: config.trail ?? trailStore(win, `${key}:trail`) });
  const engine = createOpenIdiom({
    adapter,
    provider: config.provider,
    policy: config.policy,
    role: config.role,
    actor: config.actor,
    now: config.now,
    trail,
    name: config.name,
    lines: config.lines,
    retry: config.retry,
    onUnanswered: config.onUnanswered,
  });
  runner = engine;
  void trail.prune(engine.policy.trail.keep_days).catch(() => 0);
  const activity = config.activity?.url !== undefined ? createActivityLink(win, config.activity, () => bar.setSeen(null)) : null;

  const features: OpenIdiomBarFeatures = { ...config.features, marks: pickMarks, point: config.features?.point !== false };
  if (!listener.supported) {
    features.mic = false;
    features.handsFree = false;
  }
  if (voice.handsFree === false) features.handsFree = false;
  if (!speaker.supported) features.voice = false;

  const chipsFor = (at: string): string[] => {
    const own = config.chips?.[at] ?? config.chips?.['*'] ?? [];
    if (!desk) return own;
    const { open, draft } = desk;
    if (open) return [...(config.chips?.slate ?? []), ...(open.id === draft?.id ? [SLATE_CHIPS.save] : [])];
    return [...(draft ? [SLATE_CHIPS.back] : []), ...own];
  };
  function here(): string {
    try {
      return String(config.current() ?? '');
    } catch {
      return '';
    }
  }

  const host = config.mount ?? doc.body.appendChild(doc.createElement('div'));
  const bar = new OpenIdiomBar(host, {
    theme,
    colorScheme: config.colorScheme,
    name: config.name,
    placeholder: config.placeholder,
    chips: chipsFor(here()),
    features,
    position: config.position,
    hotkey: config.hotkey,
  });
  const modeNow = (): string => {
    try {
      const own = typeof config.mode === 'function' ? config.mode() : config.mode;
      if (own != null) return own;
    } catch {
      // Nothing to say then.
    }
    return config.provider === null ? 'No model' : '';
  };
  bar.setMode(modeNow());
  const giveBack = config.reserve === false ? null : makeRoom(doc, win, scrollerOf(config.scroller, doc));
  bar.setToggles({ handsFree: false, voice: speak });
  // The browser itself is only asked once the person turns it on: some stripped-down builds of Chromium list
  // the feature and then take the whole tab down when a page asks about it.
  if (deviceSwitch && listener.supported && (listener.device !== 'unavailable' || listener.onDevice)) bar.setToggles({ onDevice: listener.onDevice });
  bar.setLook(look);
  const showViews = (): void => {
    if (!desk) return;
    bar.setViews(desk.saved.map((s) => ({ id: s.id, title: s.title, changed: s.blocks.reduce((n, b) => n + b.rows.reduce((m, r) => m + r.cells.filter((c) => c.was).length, 0), 0) })));
  };
  showViews();

  const pageOf = (id: string): DomPage | undefined => {
    try {
      return (typeof config.pages === 'function' ? config.pages() : config.pages).find((p) => p.id === id);
    } catch {
      return undefined;
    }
  };
  const replay = createReplay({
    win,
    current: here,
    pageName: (id) => pageOf(id)?.name ?? id,
    canRead: (id) => canRead(engine.policy, pageOf(id) ?? { id }),
    go: async (id) => {
      await adapter.go(id);
      pageMaybeChanged();
    },
    mark: async (m) => {
      const box = m.ink ? await adapter.ink(m.chunk, m.range, m.ink) : await adapter.highlight(m.chunk, m.range, m.note);
      if (box && box.w) void flight.fly(bar.orbBox(), box);
    },
    clear: async () => void (await adapter.clearMarks?.('all')),
    show: (r) => bar.setReplay(r),
  });

  /* ---- recent asks, kept in this browser only ---- */

  type Recent = { ask: string; said: string };
  let recent: Recent[] = [];
  try {
    const parsed: unknown = JSON.parse(saved.get(`${key}:history`) ?? '[]');
    if (Array.isArray(parsed)) {
      recent = parsed
        .filter((x): x is Recent => !!x && typeof x.ask === 'string')
        .map((x) => ({ ask: clip(x.ask, 200), said: clip(x.said, 200) }))
        .slice(0, 12);
    }
  } catch {
    recent = [];
  }
  bar.setHistory(recent);
  bar.setSeen(!activity ? null : config.activity?.words === false ? 'counts' : 'words');

  function remember(r: AskResult): void {
    if (r.instant || !r.ask) return;
    const ask = clip(r.ask, 200);
    recent = [{ ask, said: clip(r.said.join(' '), 200) }, ...recent.filter((x) => x.ask !== ask)].slice(0, 12);
    saved.set(`${key}:history`, JSON.stringify(recent));
    bar.setHistory(recent);
  }

  /* ---- events this layer adds: the microphone and what the person said ---- */

  type Fn = (payload: unknown) => void;
  const local = new Map<keyof OpenIdiomEvents, Set<Fn>>();
  function emitLocal<K extends keyof OpenIdiomEvents>(event: K, payload: OpenIdiomEvents[K]): void {
    for (const fn of [...(local.get(event) ?? [])]) {
      try {
        fn(payload);
      } catch (err) {
        win.setTimeout(() => {
          throw err;
        });
      }
    }
  }
  function on<K extends keyof OpenIdiomEvents>(event: K, fn: (payload: OpenIdiomEvents[K]) => void): () => void {
    const offEngine = engine.on(event, fn);
    const set = local.get(event) ?? new Set<Fn>();
    local.set(event, set);
    set.add(fn as Fn);
    return () => {
      offEngine();
      set.delete(fn as Fn);
    };
  }

  /** A press shorter than this is a tap. */
  const TAP_MS = 350;

  /** Words of the last session can still come in while the next one starts, so `talk` changes after. */
  function listen(how: 'hold' | 'handsfree'): void {
    listener.start(how);
    talk = how;
  }

  function listenFree(): void {
    if (listener.mode === 'handsfree') listener.resume();
    else listen('handsfree');
  }

  function setHandsFree(on: boolean): void {
    handsFree = on;
    backToFree = false;
    pressed = null;
    bar.setToggles({ handsFree: on });
    if (on) listen('handsfree');
    else listener.stop();
  }

  /** Listening came to an end. With hands-free on, it either goes on or the switch goes off: it never says on with the microphone shut. */
  function freeEnded(): void {
    if (dead || !handsFree || pressed || listener.mode !== null) return;
    if (backToFree) {
      backToFree = false;
      if (speaker.speaking) resumeAfterSpeech = true;
      else listenFree();
      return;
    }
    setHandsFree(false);
    if (!troubled) bar.status('I stopped listening. Turn Hands-free on again, or hold the microphone to talk.');
  }

  /* ---- speaking ---- */

  function sayLine(text: string): void {
    const line = bar.say(text);
    if (!speak || !speaker.supported) return;
    // Pause even while the model is loading, so the mic cannot open halfway through a spoken reply.
    if (handsFree && listener.mode === 'handsfree') {
      listener.pause();
      resumeAfterSpeech = true;
    }
    speaker.speak(text, {
      onWord: (i) => line.word(i),
      onEnd: () => {
        line.done();
        if (resumeAfterSpeech && !speaker.speaking) {
          resumeAfterSpeech = false;
          if (handsFree && !dead) listenFree();
        }
      },
    });
  }

  function hush(): void {
    speaker.cancel();
    bar.hush();
    if (resumeAfterSpeech) {
      resumeAfterSpeech = false;
      if (handsFree && !dead) listenFree();
    }
  }

  /* ---- pointing: what the person means by "this" ---- */

  /** The ring stays a while after the answer, like the marks do. */
  const RING_MS = 9000;
  /** Held the talk key over something, then said nothing. */
  const UNASKED_MS = 4000;
  let tRing = 0;
  /** The ask that what was pointed at belongs to. Empty until there is one. */
  let pointedIn = '';
  const pointer = new Pointer({
    doc,
    win,
    stops: themeStops(theme),
    at: (x, y) => adapter.pointAt(x, y),
    step: (from, by) => adapter.pointStep(from, by),
    within: () => desk?.sheet ?? null,
    onPick: (t, more) => {
      pointer.hold(t);
      if (more && pointer.all.length < MAX_POINTS) { pointer.pick(true); return; }
      picked();
    },
    onCancel: () => {
      // One more was called off. What was shown before it stays.
      const before = pointer.all.filter((t) => t !== pointer.now).at(-1);
      if (before) { pointer.hold(before); picked(); return; }
      unpoint();
      bar.setPointing(false);
      bar.open(true);
    },
    onKey: (t) => bar.setPointing(true, t.text),
  });

  const kindOf = (t: PointTarget): OpenIdiomBarAbout['kind'] => {
    if (t.view) return t.view.column && !t.view.passage ? 'column' : t.view.passage ? 'row' : 'block';
    return t.control ? 'control' : /\p{N}/u.test(t.text) && t.text.length < 24 ? 'figure' : 'words';
  };

  /** Everything with a ring round it goes with the next ask, and sits in the pill until then. */
  function picked(): void {
    const all = pointer.all;
    means(all);
    bar.setPointing(false);
    bar.setAbout(all.length > 1 ? { text: '', kind: 'several', all: all.map((t) => t.text) } : { text: all[0]!.text, kind: kindOf(all[0]!) });
  }

  function means(t: PointTarget[] | null, loose = false): void {
    win.clearTimeout(tRing);
    pointedIn = '';
    adapter.point(t, loose);
  }

  function unpoint(): void {
    means(null);
    pointer.clear();
  }

  /** The ring goes round what is under the pointer while the talk key is down, so "this" can be said out loud. */
  function followVoice(down: boolean): void {
    if (config.features?.point === false) return;
    // Something already picked is what the person means, whatever the pointer rests on now.
    if (down) {
      if (pointer.active) bar.setPointing(false);
      if (pointer.active || !pointer.held) { unpoint(); pointer.follow(); }
    } else if (pointer.following) {
      const t = pointer.hold();
      means(pointer.all, true);
      if (t) tRing = win.setTimeout(unpoint, UNASKED_MS);
    }
  }

  /** A view that opened, closed or was drawn again takes what was pointed at with it. */
  let viewOpen = '';
  function viewChanged(): void {
    const open = desk?.open?.id ?? '';
    const gone = pointer.all.some((t) => t.el && !t.el.isConnected);
    if (open === viewOpen && !gone) return;
    viewOpen = open;
    // The ask that changed the view may still be running, and it has what it needs.
    if (pointer.active) bar.setPointing(false);
    if (pointer.all.length) { unpoint(); bar.setAbout(null); }
  }

  /* ---- the page the person is on ---- */

  let lastPage = here();
  function pageMaybeChanged(): void {
    desk?.pageChanged();
    const at = here();
    if (at === lastPage) return;
    lastPage = at;
    if (pointer.active) { unpoint(); bar.setPointing(false); }
    bar.setChips(chipsFor(at));
  }
  win.addEventListener('hashchange', pageMaybeChanged);
  win.addEventListener('popstate', pageMaybeChanged);

  function setTheme(id: string): void {
    theme = pickTheme(id);
    saved.set(`${key}:theme`, theme);
    bar.setTheme(theme);
    flight.setColors(themeStops(theme));
    pointer.setColors(themeStops(theme));
    panel?.setAccent(accent());
    desk?.redress();
  }
  panel?.setAccent(accent());

  async function openFinding(f: Finding): Promise<void> {
    if (!f.passage) return;
    await adapter.reveal(f.passage, f.page);
    pageMaybeChanged();
  }

  /** On a small screen the card can sit on the very button it asks about. The page moves up to show it. */
  function clearOfCard(): void {
    const box = bar.cardBox();
    const el = doc.querySelector<HTMLElement>('[data-openidiom-target]');
    if (dead || !box || !el) return;
    const r = el.getBoundingClientRect();
    if (r.bottom <= box.y || r.top >= box.y + box.h || r.right <= box.x || r.left >= box.x + box.w) return;
    let scroller: Element = scrollerOf(config.scroller, doc) ?? doc.scrollingElement ?? doc.documentElement;
    for (let e = el.parentElement; e && e !== doc.body; e = e.parentElement) {
      if (e.scrollHeight > e.clientHeight && /auto|scroll/.test(win.getComputedStyle(e).overflowY)) { scroller = e; break; }
    }
    const by = r.bottom - box.y + 16;
    const left = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    // Inside the main part, so a menu that stays put beside it keeps its full height.
    const padded = (scroller === doc.documentElement || scroller === doc.body ? el.closest<HTMLElement>('main') ?? doc.body : scroller) as HTMLElement;
    // At the end of the page there is nothing left to scroll, so the page is longer while the card is open.
    if (left < by && !unpad) {
      const was = padded.style.paddingBottom;
      padded.style.paddingBottom = `${(parseFloat(win.getComputedStyle(padded).paddingBottom) || 0) + by - left}px`;
      unpad = () => { padded.style.paddingBottom = was; unpad = null; };
    }
    scroller.scrollBy({ top: by, behavior: win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  let unpad: (() => void) | null = null;

  /* ---- runner to view ---- */

  /** The ask the replay is being recorded from. */
  let replaying = '';
  const offs: (() => void)[] = [
    ...(desk ? [desk.on(() => { bar.setChips(chipsFor(here())); showViews(); viewChanged(); })] : []),
    engine.on('action', (a) => {
      if (a.ask !== replaying) {
        replaying = a.ask;
        replay.begin();
      }
      replay.action(a.decision);
    }),
    engine.on('state', (s) => {
      runnerState = s.state;
      if (!(listener.listening && s.state === 'idle')) bar.setState(s.state);
      if (s.state === 'landed' && s.box) void flight.fly(bar.orbBox(), s.box);
      pageMaybeChanged();
    }),
    engine.on('say', (s) => {
      sayLine(s.text);
      if (s.ask === replaying) replay.say(s.text);
    }),
    engine.on('hush', () => hush()),
    engine.on('approval', (a) => {
      bar.approval(a.card);
      // After the page has scrolled to the target, and the card has poured out.
      if (a.card) win.setTimeout(clearOfCard, 650);
      else unpad?.();
    }),
    engine.on('finding', (f) => bar.finding(f)),
    engine.on('trail', (e) => {
      bar.trail(e);
      activity?.add(e);
      if (e.type === 'instant' && e.data?.name === 'clear') unpoint();
      if (e.type !== 'ask') return;
      bar.setBuilding(!!desk && VIEW_ASK.test(String(e.data?.text ?? '')));
      win.clearTimeout(tRing);
      // The first ask after something was pointed at is about it. The next one starts clean.
      if (pointedIn) unpoint();
      else if (pointer.now) pointedIn = e.ask;
    }),
    engine.on('status', (s) => bar.status(s.text)),
    engine.on('error', (e) => { if (!e.said) bar.status(clip(e.message, 200)); }),
    engine.on('done', (r) => {
      if (pointedIn === r.id) {
        means(null);
        if (r.instant) pointer.clear();
        else tRing = win.setTimeout(() => pointer.clear(), RING_MS);
      }
      remember(r);
      bar.summary(summary(r, !!desk));
      if (r.notice) bar.status(clip(r.notice, 200));
      replay.done();
      bar.welcomeAnswered();
      if (r.allowance) bar.setMeter(`${r.allowance.remaining} of ${r.allowance.limit} free asks left today`);
      // An ask that something else answered has no count to show. An instant one leaves it as it was.
      else if (!r.instant) bar.setMeter(null);
      // Another model may have answered than the one the app names, and the person should know which.
      const mode = modeNow();
      bar.setMode((mode && !r.instant && r.label) || mode);
      pageMaybeChanged();
      void desk?.recheck();
    }),
  ];

  /* ---- view to runner. Approval only ever comes from the card's buttons or the person's own words. ---- */

  offs.push(
    bar.on('ask', (text) => {
      void engine.ask(text, { via: 'typed', byCode: !bar.byHand });
    }),
    bar.on('stop', () => {
      engine.stop();
      hush();
    }),
    bar.on('decide', (approve) => {
      void engine.decide(approve, 'click');
    }),
    bar.on('point', (on) => {
      if (!on) { unpoint(); return; }
      hush();
      if (on !== 'more') unpoint();
      win.clearTimeout(tRing);
      bar.setPointing(true);
      pointer.pick(on === 'more');
    }),
    bar.on('mic', (down) => {
      const cutIn = speaker.speaking;
      if (down && cutIn) hush();
      if (handsFree) {
        if (down) {
          pressed = { at: Date.now(), cutIn };
          listen('hold');
          return;
        }
        const tap = !!pressed && !pressed.cutIn && Date.now() - pressed.at < TAP_MS;
        pressed = null;
        if (tap) { setHandsFree(false); return; }
        backToFree = true;
        listener.stop();
        // A release during loading or a permission prompt can end the hold without a state change.
        if (listener.mode === null) queueMicrotask(() => { if (backToFree) freeEnded(); });
        return;
      }
      followVoice(down);
      if (down) listen('hold');
      else listener.stop();
    }),
    bar.on('toggle', (t) => {
      if (t.voice != null) {
        speak = !!t.voice;
        saved.set(`${key}:voice`, speak ? 'on' : 'off');
        if (!speak) speaker.cancel();
      }
      if (t.onDevice != null) {
        saved.set(`${key}:ondevice`, t.onDevice ? 'on' : 'off');
        listener.setOnDevice(!!t.onDevice);
      }
      if (t.handsFree != null) {
        setHandsFree(!!t.handsFree);
      }
    }),
    bar.on('theme', (id) => setTheme(id)),
    bar.on('look', (l) => {
      if (l.style) marks.setStyle(look.style = l.style);
      if (l.note != null) marks.setNotes(look.note = l.note);
      if (l.ink) {
        marks.setInk(look.ink = l.ink);
        desk?.redress();
      }
      saved.set(`${key}:look`, JSON.stringify(look));
    }),
    bar.on('view', (v) => {
      if (!desk) return;
      if (v.do === 'open') void desk.show(v.id);
      else if (v.do === 'rename') desk.rename(v.id, v.title ?? '');
      else if (v.do === 'copy') desk.copy(v.id);
      else if (v.do === 'remove') desk.remove(v.id, true);
      else if (v.do === 'undo') desk.restore(v.id);
      else desk.move(v.id, v.do === 'up' ? -1 : 1);
    }),
    bar.on('replay', (e) => replay.event(e)),
    bar.on('welcomed', () => saved.set(`${key}:welcome`, 'done')),
    bar.on('finding-open', (f) => {
      void openFinding(f);
    }),
  );

  /* ---- the microphone ---- */

  let deviceFetched = false;
  /** What went wrong is on screen already. */
  let troubled = false;

  offs.push(
    listener.on('partial', (text) => {
      if (speaker.speaking) hush();
      bar.heard(text, false);
      emitLocal('heard', { text, final: false });
    }),
    listener.on('final', (text) => {
      bar.heard(text, true);
      emitLocal('heard', { text, final: true });
    }),
    listener.on('submit', (text) => {
      if (desk?.dictate(text)) {
        bar.heard('', true);
        return;
      }
      bar.heard(text, true);
      void engine.ask(text, { via: 'voice', handsFree: talk === 'handsfree' });
    }),
    listener.on('state', (s) => {
      if (s === 'listening') {
        troubled = false;
        bar.setState('listening');
        emitLocal('state', { state: 'listening' });
      } else if (s === 'idle') {
        bar.setState(runnerState);
        emitLocal('state', { state: runnerState });
        // After this turn, when it is known whether another session follows at once.
        queueMicrotask(freeEnded);
      } else if (s === 'denied') {
        handsFree = backToFree = false;
        pressed = null;
        bar.setToggles({ handsFree: false });
        bar.setState(runnerState);
        bar.status('The microphone is blocked for this site. Allow it in the browser to talk, or type instead.');
      } else if (s === 'unsupported') {
        bar.status('This browser cannot listen. Type your ask instead.');
      }
    }),
    listener.on('device', (s) => {
      if (s === 'downloading') {
        deviceFetched = true;
        bar.status(voice.tinyASR ? 'Loading speech recognition. Wait for the microphone before you speak.' : 'Getting your language ready, just this once.');
      } else if (s === 'ready') {
        if (deviceFetched) bar.status(voice.tinyASR && listener.mode ? '' : 'Ready. Your voice stays on this device.');
        deviceFetched = false;
      } else if (s === 'unavailable') {
        if (handsFree) bar.setToggles({ handsFree: handsFree = false });
        if (voice.tinyASR) {
          bar.heard('', true);
          bar.status('Speech recognition failed on this device. Try again or type your ask.');
          return;
        }
        bar.status(`This browser cannot listen on this device, so nothing was recorded. Type instead${deviceSwitch ? ', or turn off Listen on device in the settings' : ''}.`);
      }
    }),
    listener.on('trouble', (t) => {
      troubled = t !== null;
      if (t === 'quiet') bar.status('I can\u2019t hear you. Check that the right microphone is on and not muted.');
      else if (t === 'no-microphone') {
        if (handsFree) setHandsFree(false);
        bar.status('I can\u2019t find a microphone. Plug one in, or type instead.');
      } else if (t === 'unclear') {
        bar.heard('', true);
        bar.status('I didn\u2019t catch that. Try again or type your ask.');
      }
      // There is sound after all.
      else bar.status('');
    }),
  );

  const first = clip(typeof config.welcome === 'object' ? config.welcome.ask : '', 120) || chipsFor(here())[0];
  // Someone who has asked before needs no introduction, and one that comes back on every visit is a nuisance.
  if (first && config.welcome !== false && !recent.length && !saved.get(`${key}:welcome`) && (saved.lasts || config.welcome)) bar.welcome(first);

  // `openidiom-check` lists what a page still needs. This tells it what the app has settled already.
  const onMap = (e: Event): void => {
    const d = (e as CustomEvent<{ offLimits?: string[]; els?: Element[] } | null>).detail;
    d?.offLimits?.push(...engine.policy.off_limits);
    const list = typeof config.controls === 'function' ? config.controls() : config.controls ?? [];
    for (const { el } of list) {
      const at = typeof el === 'function' ? el() : typeof el === 'string' ? doc.querySelector(el) : el;
      if (at) d?.els?.push(at);
    }
  };
  doc.addEventListener('openidiom:map', onMap);

  function destroy(): void {
    if (dead) return;
    dead = true;
    doc.removeEventListener('openidiom:map', onMap);
    engine.stop();
    for (const off of offs) off();
    local.clear();
    win.removeEventListener('hashchange', pageMaybeChanged);
    win.removeEventListener('popstate', pageMaybeChanged);
    listener.destroy();
    speaker.cancel();
    unpad?.();
    replay.destroy();
    win.clearTimeout(tRing);
    pointer.destroy();
    activity?.destroy();
    bar.destroy();
    if (!config.mount) host.remove();
    giveBack?.();
    flight.destroy();
    panel?.destroy();
    desk?.destroy();
    adapter.destroy();
    shelf.destroy();
    marks.destroy();
  }

  return {
    // Any script on the page can reach this handle, so nothing that comes through it can approve.
    ask: (text, opts) => engine.ask(text, { ...opts, byCode: true }),
    confirm: (request) => engine.confirm(request),
    perform: (action, opts) => engine.perform(action, opts),
    // A click that Open Idiom's own run() made is not the person pressing the button.
    personPress: (controlId) => (adapter.running(controlId) ? Promise.resolve() : engine.personPress(controlId)),
    decide: (approve, how) => {
      if (approve && engine.pending) console.warn('Open Idiom: decide(true) does not approve. The person approves on the card, or by typing or saying yes in the bar.');
      return engine.decide(approve, how, { byCode: true });
    },
    stop: () => {
      engine.stop();
      hush();
    },
    on,
    setPolicy: (policy) => {
      const result = engine.setPolicy(policy);
      void desk?.recheck();
      return result;
    },
    setRole: (role) => {
      engine.setRole(role);
      void desk?.recheck();
    },
    get policy() {
      return engine.policy;
    },
    get pending() {
      return engine.pending;
    },
    get history() {
      return engine.history;
    },
    get findings() {
      return engine.findings;
    },
    get views() {
      return engine.views;
    },
    get trail() {
      return engine.trail;
    },
    get busy() {
      return engine.busy;
    },
    bar,
    adapter,
    give: (data) => shelf.give(data),
    forget: (source) => shelf.forget(source),
    customViews: desk,
    slates: desk,
    setColorScheme: (scheme: ColorScheme) => bar.setColorScheme(scheme),
    destroy,
  };
}

/* ------------------------------------------------------------------ */
/* The built-in view panel, for apps that do not draw views themselves */
/* ------------------------------------------------------------------ */

interface ViewPanel {
  show(view: SavedView): void;
  hide(): void;
  setAccent(color: string): void;
  destroy(): void;
}

const KIND_NAMES: Record<string, string> = {
  table: 'Table',
  timeline: 'Timeline',
  steps: 'Steps',
  checklist: 'Checklist',
  numbers: 'Key figures',
  bars: 'Comparison',
  cards: 'Cards',
};

const PANEL_CSS = `
:host{all:initial!important;position:fixed!important;z-index:2147482990!important;top:84px!important;right:20px!important;width:min(540px,calc(100vw - 40px))!important;display:block!important}
:host([hidden]){display:none!important}
@media (max-width:640px){:host{top:auto!important;left:12px!important;right:12px!important;bottom:calc(84px + env(safe-area-inset-bottom,0px))!important;width:auto!important}}
*,*::before,*::after{box-sizing:border-box}
.p{--ink:#191916;--ink2:#35352F;--mut:#606A79;--line:#DFE3E9;--pap:#F0F2F5;--acc:#2846C6;display:flex;flex-direction:column;max-height:calc(100vh - 200px);background:#fff;color:var(--ink);border:1px solid var(--line);border-radius:18px;box-shadow:0 1px 2px rgba(20,22,31,.07),0 22px 48px -22px rgba(20,22,31,.38);font:400 14px/1.45 ${SANS};overflow:hidden;animation:rise .22s cubic-bezier(.2,.8,.2,1)}
@media (max-width:640px){.p{max-height:58vh}}
@keyframes rise{from{opacity:0;transform:translateY(8px)}}
@media (prefers-reduced-motion:reduce){.p{animation:none}}
.hd{display:flex;align-items:flex-start;gap:12px;padding:14px 8px 10px 18px;border-bottom:1px solid var(--line)}
.ht{flex:1;min-width:0}
.k{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;color:var(--mut)}
.k::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--acc)}
h2{margin:2px 0 0;font:400 22px/1.2 ${SERIF};letter-spacing:-.01em;overflow-wrap:anywhere}
.ask{margin:2px 0 0;font-size:12.5px;color:var(--mut);overflow-wrap:anywhere}
.x{appearance:none;flex:none;display:grid;place-items:center;width:44px;height:44px;margin:-6px 0 0;padding:0;border:0;border-radius:12px;background:none;color:var(--mut);font:inherit;font-size:22px;line-height:1;cursor:pointer}
.x:hover{color:var(--ink);background:var(--pap)}
button:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.bd{padding:12px 18px 16px;overflow:auto;scrollbar-width:thin}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th{text-align:left;font-size:12px;font-weight:600;color:var(--mut);padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:9px 8px;border-bottom:1px solid #EEF0F3;vertical-align:top;overflow-wrap:break-word}
tr:last-child td{border-bottom:0}
.src{appearance:none;display:inline-flex;align-items:center;min-height:24px;margin:0;padding:0 7px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--ink2);font:inherit;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap}
.src:hover{border-color:var(--ink)}
ol,ul{list-style:none;margin:0;padding:0}
.tl li,.st li,.ck li,.cd article{display:flex;gap:10px;align-items:flex-start;padding:9px 0;border-bottom:1px solid #EEF0F3}
.tl li:last-child,.st li:last-child,.ck li:last-child,.cd article:last-child{border-bottom:0}
.when{flex:none;width:104px;font-weight:600;color:var(--ink2)}
.grow{flex:1;min-width:0;overflow-wrap:anywhere}
.n{flex:none;display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--pap);font-size:12px;font-weight:700}
.t{display:block;font-weight:600}
.d{display:block;color:var(--ink2)}
.ck input{width:18px;height:18px;margin:2px 0 0;accent-color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}
.tile{display:flex;flex-direction:column;gap:2px;padding:12px;border:1px solid var(--line);border-radius:12px}
.lab{font-size:12.5px;color:var(--mut)}
.val{font-size:20px;font-weight:700;letter-spacing:-.02em}
.bars li{display:grid;grid-template-columns:minmax(80px,32%) 1fr auto;gap:10px;align-items:center;padding:6px 0}
.track{height:10px;border-radius:5px;background:var(--pap);overflow:hidden}
.bar{height:100%;border-radius:5px;background:var(--acc)}
.num{font-weight:600;font-variant-numeric:tabular-nums}
.ft{padding:10px 18px 12px;border-top:1px solid var(--line);font-size:12.5px;color:var(--mut)}
`;

function make<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function createViewPanel(doc: Document, onSource: (passageId: string, page?: string) => void): ViewPanel {
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;
  let accent = themeOf(DEFAULT_THEME).accent;

  function ensure(): ShadowRoot {
    if (!host || !host.isConnected || !root) {
      host = make(doc, 'div');
      host.setAttribute('data-openidiom-ui', '');
      root = host.attachShadow({ mode: 'open' });
      doc.body.append(host);
    }
    host.hidden = false;
    return root;
  }

  const text = (v: unknown, max: number): string => clip(v, max);

  function source(chunk: unknown): HTMLElement | null {
    const id = text(chunk, 24);
    if (!id) return null;
    const b = make(doc, 'button', 'src', id);
    b.type = 'button';
    b.title = `Show passage ${id}`;
    b.setAttribute('aria-label', `Show the source, passage ${id}`);
    b.addEventListener('click', () => onSource(id));
    return b;
  }

  function withSource(node: HTMLElement, chunk: unknown): HTMLElement {
    const b = source(chunk);
    if (b) node.append(b);
    return node;
  }

  function body(view: SavedView): HTMLElement {
    const items = Array.isArray(view.items) ? view.items : [];
    switch (view.kind) {
      case 'table': {
        const t = make(doc, 'table');
        const cols = (view.columns ?? []).map((c) => text(c, 60));
        const rows = view.rows ?? [];
        const withSources = rows.some((r) => r.chunk);
        if (cols.length) {
          const tr = make(doc, 'tr');
          for (const c of cols) {
            const th = make(doc, 'th', '', c);
            th.scope = 'col';
            tr.append(th);
          }
          if (withSources) tr.append(make(doc, 'th', '', 'Source'));
          const thead = make(doc, 'thead');
          thead.append(tr);
          t.append(thead);
        }
        const tb = make(doc, 'tbody');
        for (const r of rows) {
          const tr = make(doc, 'tr');
          for (const c of r.cells ?? []) tr.append(make(doc, 'td', '', text(c, 200)));
          if (withSources) tr.append(withSource(make(doc, 'td'), r.chunk));
          tb.append(tr);
        }
        t.append(tb);
        return t;
      }
      case 'timeline': {
        const ol = make(doc, 'ol', 'tl');
        for (const it of items) {
          const li = make(doc, 'li');
          li.append(make(doc, 'span', 'when', text(it.when, 40)), make(doc, 'span', 'grow', text(it.what, 220)));
          const b = source(it.chunk);
          if (b) li.append(b);
          ol.append(li);
        }
        return ol;
      }
      case 'steps':
      case 'cards': {
        const list = view.kind === 'steps' ? make(doc, 'ol', 'st') : make(doc, 'div', 'cd');
        items.forEach((it, i) => {
          const row = view.kind === 'steps' ? make(doc, 'li') : make(doc, 'article');
          if (view.kind === 'steps') row.append(make(doc, 'span', 'n', String(i + 1)));
          const grow = make(doc, 'div', 'grow');
          grow.append(make(doc, 'span', 't', text(it.title, 120)));
          const detail = text(it.detail, 260);
          if (detail) grow.append(make(doc, 'span', 'd', detail));
          row.append(grow);
          const b = source(it.chunk);
          if (b) row.append(b);
          list.append(row);
        });
        return list;
      }
      case 'checklist': {
        const ul = make(doc, 'ul', 'ck');
        items.forEach((it, i) => {
          const li = make(doc, 'li');
          const box = make(doc, 'input');
          box.type = 'checkbox';
          box.id = `ck-${i}`;
          const label = make(doc, 'label', 'grow', text(it.text, 220));
          label.htmlFor = box.id;
          li.append(box, label);
          const b = source(it.chunk);
          if (b) li.append(b);
          ul.append(li);
        });
        return ul;
      }
      case 'numbers': {
        const tiles = make(doc, 'div', 'tiles');
        for (const it of items) {
          const tile = make(doc, 'div', 'tile');
          tile.append(make(doc, 'span', 'lab', text(it.label, 60)), make(doc, 'span', 'val', text(it.value, 40)));
          const note = text(it.note, 140);
          if (note) tile.append(make(doc, 'span', 'lab', note));
          const b = source(it.chunk);
          if (b) tile.append(b);
          tiles.append(tile);
        }
        return tiles;
      }
      case 'bars': {
        const ul = make(doc, 'ul', 'bars');
        const values = items.map((it) => Number(String(it.value ?? '').replace(/[^0-9.-]/g, '')));
        const max = Math.max(1, ...values.filter(Number.isFinite).map(Math.abs));
        items.forEach((it, i) => {
          const li = make(doc, 'li');
          const track = make(doc, 'div', 'track');
          const fill = make(doc, 'div', 'bar');
          const v = values[i] ?? 0;
          fill.style.width = `${Math.max(1, (Math.abs(Number.isFinite(v) ? v : 0) / max) * 100)}%`;
          track.append(fill);
          const num = make(doc, 'span', 'num', text(it.display ?? it.value, 30));
          li.append(make(doc, 'span', 'lab', text(it.label, 60)), track, withSource(num, it.chunk));
          ul.append(li);
        });
        return ul;
      }
      default:
        return make(doc, 'p', '', 'This kind of view cannot be shown here.');
    }
  }

  function show(view: SavedView): void {
    const r = ensure();
    const p = make(doc, 'section', 'p');
    p.setAttribute('role', 'region');
    p.setAttribute('aria-labelledby', 'vt');
    p.style.setProperty('--acc', accent);
    const hd = make(doc, 'div', 'hd');
    const ht = make(doc, 'div', 'ht');
    ht.append(make(doc, 'span', 'k', `${KIND_NAMES[view.kind] ?? 'View'}, saved`));
    const h = make(doc, 'h2', '', text(view.title, 120) || KIND_NAMES[view.kind] || 'View');
    h.id = 'vt';
    ht.append(h);
    const ask = text(view.ask, 200);
    if (ask) ht.append(make(doc, 'p', 'ask', `You asked: ${ask}`));
    const x = make(doc, 'button', 'x', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close this view');
    x.addEventListener('click', () => hide());
    hd.append(ht, x);
    const bd = make(doc, 'div', 'bd');
    try {
      bd.append(body(view));
    } catch {
      bd.append(make(doc, 'p', '', 'This view could not be drawn.'));
    }
    p.append(hd, bd);
    if (view.leftOut) p.append(make(doc, 'div', 'ft', `${view.leftOut === 1 ? 'One was' : `${view.leftOut} were`} left out, because nothing on the pages backs ${view.leftOut === 1 ? 'it' : 'them'}.`));
    if ([...(view.rows ?? []), ...(view.items ?? [])].some((x) => !!(x as { chunk?: unknown }).chunk)) {
      p.append(make(doc, 'div', 'ft', 'Each source button shows the passage the row came from.'));
    }
    r.replaceChildren(make(doc, 'style', '', PANEL_CSS), p);
  }

  function hide(): void {
    if (host) host.hidden = true;
  }

  return {
    show,
    hide,
    setAccent(color) {
      accent = color;
      root?.querySelector<HTMLElement>('.p')?.style.setProperty('--acc', color);
    },
    destroy() {
      host?.remove();
      host = null;
      root = null;
    },
  };
}
