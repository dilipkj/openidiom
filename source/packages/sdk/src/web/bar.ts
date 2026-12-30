import type { ApprovalCard, Box, Finding, OrbState, TrailEntry } from '../types';
import { ART_CSS, artFor, picture } from './art';
import type { Picture } from './art';
import { Liquid } from './liquid';
import { HAND, loadHand } from './hand';
import { DEFAULT_INK, DEFAULT_MARK, INKS, MARK_STYLES } from './marks';
import type { InkId, MarkStyle } from './marks';
import { OrbEngine } from './orb';
import { SANS, SERIF, loadSans } from './sans';
import { DEFAULT_THEME, INK, PAPER, THEMES, applyTheme, themeId, themeStops } from './tokens';

export interface OpenIdiomBarFeatures { mic?: boolean; handsFree?: boolean; voice?: boolean; themes?: boolean; trail?: boolean; marks?: boolean; point?: boolean }

export type ColorScheme = 'light' | 'dark' | 'auto';

export interface OpenIdiomBarOptions {
  theme?: string;
  /** What the assistant is called. Default "Open Idiom". */
  name?: string;
  colorScheme?: ColorScheme;
  placeholder?: string;
  chips?: string[];
  /**
   * Everything is on unless it is set to false, except marks. themes is the choice of the orb's color: the
   * app sets the first one, and themes: false keeps it at that. marks offers the person a mark style, and is there for whoever
   * draws the marks to turn on. point is the button for showing what "this" is, and needs whoever follows
   * the pointer. mic covers the microphone button and the talk key.
   */
  features?: OpenIdiomBarFeatures;
  position?: 'center' | 'right';
  /**
   * Held down, it talks: "Alt+S", "Ctrl+Shift+K", "F8". Default "Alt+S". "Space" is there for an app that
   * owns its whole page. False leaves the microphone button only.
   */
  hotkey?: string | false;
}

/** A card with something to read and two ways on, for a question that is not an approval. */
export interface OpenIdiomBarNotice { label: string; title: string; detail: string; note?: string; yes: string; no: string }

/** What the card draws, whichever kind it is. */
interface CardFace { key: string; by: string; title: string; detail: string; note: string; yes: string; no: string; final: boolean; hold: boolean }

interface Chord { code: string; alt: boolean; ctrl: boolean; meta: boolean; shift: boolean; bare: boolean; label: string; aria: string }

export interface OpenIdiomBarToggles {
  handsFree?: boolean;
  voice?: boolean;
  /** Turn speech into words on this device only. The switch is there once it has been given a value. */
  onDevice?: boolean;
}

/** How marks look on the page, as this person likes them. */
export interface OpenIdiomBarLook { style?: MarkStyle; note?: boolean; ink?: InkId }

/** One saved custom view, as the settings list shows it. */
export interface OpenIdiomBarView { id: string; title: string; changed?: number }

export interface OpenIdiomBarViewEvent { do: 'open' | 'rename' | 'copy' | 'remove' | 'undo' | 'up' | 'down'; id: string; title?: string }

/** What the person pointed at, as the pill shows it. */
export interface OpenIdiomBarAbout {
  text: string;
  /** several: more than one thing on the page. The last three are parts of the open custom view. */
  kind: 'figure' | 'words' | 'control' | 'several' | 'column' | 'row' | 'block';
  /** Each thing, when there is more than one. */
  all?: string[];
}

/** The last ask, step by step, for watching it again. */
export interface OpenIdiomBarReplay { steps: { name: string; text: string }[]; at: number; playing: boolean; speed: number }

export interface OpenIdiomBarReplayEvent { do: 'open' | 'play' | 'pause' | 'prev' | 'next' | 'seek' | 'speed' | 'close'; at?: number }

type Panel = 'list' | 'voice' | 'finds' | 'trail' | 'recent' | 'marks' | 'views' | 'replay';

export interface OpenIdiomBarEvents {
  ask: string;
  stop: void;
  decide: boolean;
  mic: boolean;
  /** True: the person wants to show what they mean on the page. more: another thing beside the one shown. False: never mind, or what was shown is dropped. */
  point: boolean | 'more';
  toggle: OpenIdiomBarToggles;
  theme: string;
  'open-trail': void;
  'finding-open': Finding;
  look: OpenIdiomBarLook;
  view: OpenIdiomBarViewEvent;
  replay: OpenIdiomBarReplayEvent;
  /** The first-use steps are over, finished or skipped. */
  welcomed: void;
}

/** Drives one caption line. word(i) says word i is being spoken now. done() says the line is over. */
export interface OpenIdiomBarLine { word(index: number): void; done(): void }

interface Line { words: string[]; said: number; done: boolean; els: HTMLElement[]; timer: number; rolled: boolean }

const NEED = 'Needs your say-so';
const SVG = 'http://www.w3.org/2000/svg';
const MIC = 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4M8 22h8';
const SEND = 'M12 19V5M6 11l6-6 6 6';
const POINT = 'M4 3l6 17 3-7 7-3ZM15 15l5 5';
const CROSS = 'M7 7l10 10M17 7L7 17';
const CHECK = 'M4 12l5 5L20 6';
const GEAR = 'M4 7h6m4 0h6M4 17h3m4 0h9M14 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0';
const DEVICE = 'M6.5 5h11A1.5 1.5 0 0 1 19 6.5V15H5V6.5A1.5 1.5 0 0 1 6.5 5zM3 18.5h18M10 10h.01M14 10h.01M12 8h.01M12 12h.01';
const VOICE = 'M3 9h4l5-4v14l-5-4H3ZM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14';
const STEPS = 'M8 5h12M8 12h12M8 19h12M3 5h.3M3 12h.3M3 19h.3';
const AGAIN = 'M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5M10.5 9.2v5.6l4.4-2.8z';
const CLOCK = 'M3 11a9 9 0 1 1 2 7M3 4v7h7';
const PEN = 'M4 16 16 4l4 4L8 20H4ZM14 6l4 4M12 20h9';
const VIEW = 'M3 4h18v16H3ZM3 10h18M10 10v10';
const DOWN = 'M6 9l6 6 6-6';
const LEFT = 'M14.5 6l-6 6 6 6';
const RIGHT = 'M9.5 6l6 6-6 6';
const PLAY = 'M8 5.5v13l10.5-6.5z';
const PAUSE = 'M8.5 6v12M15.5 6v12';
const PREV = 'M18 6v12l-9-6zM6 6v12';
const NEXT = 'M6 6v12l9-6zM18 6v12';
const DOTS = 'M6 12h.01M12 12h.01M18 12h.01';
const PANEL_NAMES: Record<Panel, string> = { list: 'Settings', voice: 'Voice options', finds: 'Findings', trail: 'What it did', recent: 'Recent asks', marks: 'On-screen ink', views: 'Custom views', replay: 'Watch it again' };
const MARK_NAMES: Record<MarkStyle, string> = { highlight: 'Highlight', underline: 'Underline', circle: 'Circle', bracket: 'Brackets', spotlight: 'Spotlight', handwriting: 'Handwriting', 'highlight-circle': 'Both', 'highlight-line': 'With a line' };
const MARK_TITLES: Partial<Record<MarkStyle, string>> = { 'highlight-circle': 'Highlight and circle', 'highlight-line': 'Highlight and line' };
/** What cannot be undone is held down this long. Under a second, so a page that checks for a fresh press still sees one. */
const HOLD_MS = 900;
const HOLD_NOTE = 'Keep the button pressed for a second. A word is not enough for this one.';
/** An answer stays this long after it was said, then the pill goes back to the orb. */
const REST_MS = 9000;
const TIP_MS = 7000;
/** What people ask about a thing they point at, by what it is. */
const ABOUT: Record<OpenIdiomBarAbout['kind'], string[]> = {
  figure: ['Where does this come from?', 'What does this include?'],
  words: ['What is this?', 'Explain this simply'],
  control: ['What does this do?'],
  several: ['Compare these', 'What is different?'],
  column: ['Drop this column', 'Sort by this'],
  row: ['What is this?', 'Take this row out'],
  block: ['Make this a chart', 'Make these cards'],
};
/** The suggestion that asks nothing yet: it lets the person show one more thing. */
const ANOTHER = 'Point at one more';
const NEW_VIEW = 'Make a custom view: ';
const FIELD = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role=textbox],[role=searchbox],[role=combobox]';
/** Where the person types. An iframe hides its own focus, so it counts as one. */
const TYPING = `${FIELD},iframe`;
const PRESSED = 'button,a[href],summary,audio,video,[role=button],[role=link],[role=checkbox],[role=switch],[role=radio],[role=tab],[role^=menuitem],[role=option],[role=slider],[role=spinbutton]';

const DARK = '--ink:#FCFBF7;--ink2:#DCDBD4;--mut:#ABAAA2;--dim:#918F87;--line:#3B3B36;--sur:#21211E;--pap:#2D2D29;--soft:#2D2D29;--paper:#191916;--warn:#FF9B8A;--shade:0,0,0;--sig:var(--openidiom-reverse,#95B1FF);--acc:var(--openidiom-reverse,#95B1FF);--wash:color-mix(in srgb,var(--sig) 20%,var(--sur));--on:#191916;color-scheme:dark';

const CSS = `
:host{all:initial!important;position:fixed!important;z-index:2147483000!important;inset:auto 0 calc(14px + env(safe-area-inset-bottom,0px)) 0!important;width:fit-content!important;max-width:100%!important;margin:0 auto!important;display:block!important;pointer-events:none!important}
:host([data-openidiom-pos=right]){left:auto!important;right:max(12px,env(safe-area-inset-right,0px))!important;margin:0!important}
:host([hidden]){display:none!important}
[hidden]{display:none!important}
*,*::before,*::after{box-sizing:border-box}
.dock{--ink:${INK};--ink2:#3E4148;--mut:#5B6472;--dim:#6B7482;--line:#DFE3E9;--sur:#FFFFFF;--pap:#F3F4F6;--soft:#F0F2F5;--paper:${PAPER};--warn:#B42318;--shade:27,37,56;--sig:var(--openidiom-g2,#3157EC);--acc:var(--openidiom-accent,#2846C6);--wash:var(--openidiom-wash,#DDE7FF);--on:#FFFFFF;--ease:cubic-bezier(.2,.8,.2,1);display:flex;flex-direction:column;align-items:center;gap:8px;font:400 14px/1.4 ${SANS};color:var(--ink);text-align:start;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}
@media (prefers-color-scheme:dark){:host(:not([data-openidiom-scheme=light])) .dock{${DARK}}}
:host([data-openidiom-scheme=dark]) .dock{${DARK}}
:host([data-openidiom-pos=right]) .dock{align-items:flex-end}
button{appearance:none;margin:0;padding:0;border:0;background:none;font:inherit;color:inherit;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.orb[data-quiet]:focus-visible{outline:0}
.hit{display:grid;place-items:center;flex:none;min-width:44px;min-height:44px}
.hit>span{transition:border-color .16s,background-color .16s,color .16s}
.hit:focus-visible{outline:0}
.hit:focus-visible>span{outline:2px solid var(--acc);outline-offset:2px}

.dock{position:relative;gap:10px}
.goo{position:absolute;left:50%;bottom:0;width:1px;height:1px;overflow:visible;pointer-events:none;visibility:hidden;filter:drop-shadow(0 2px 2px rgba(var(--shade),.04)) drop-shadow(0 8px 12px rgba(var(--shade),.09))}
:host([data-openidiom-pos=right]) .goo{left:100%}
.goo-edge{fill:var(--line)}
.goo-skin{fill:var(--sur)}
.dock[data-flow] .goo{visibility:visible}
.sf{position:relative;pointer-events:auto;max-width:calc(100vw - 24px);border:1px solid var(--line);background:var(--sur);box-shadow:0 2px 4px rgba(var(--shade),.04),0 8px 26px rgba(var(--shade),.1)}
/* While it moves the liquid layer paints every surface, and only what is on them stays here. */
.dock[data-flow] .sf{border-color:transparent;background:none;box-shadow:none;will-change:transform}

.base{position:relative;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 24px)}
.shell{min-width:62px;border-radius:31px;overflow:hidden}
.row{display:flex;align-items:center;min-width:0;min-height:60px;padding:6px}
.orb{position:relative;flex:none;width:48px;height:48px;border-radius:50%}
.fb{position:absolute;inset:5px;border-radius:50%;background:radial-gradient(circle,var(--sig) 1.1px,transparent 1.5px) 0 0/5px 5px;-webkit-mask-image:radial-gradient(circle,#000 58%,transparent 72%);mask-image:radial-gradient(circle,#000 58%,transparent 72%);animation:breathe 3.6s ease-in-out infinite}
.live .fb{display:none}
.orb canvas{position:absolute;inset:0;pointer-events:none}
.dock[data-state=listening] .fb{animation-duration:1.1s}
.dock[data-state=thinking] .fb,.dock[data-state=going] .fb{animation-duration:.7s}
.dock[data-state=speaking] .fb{animation-duration:.9s}
.dock[data-state=cant] .fb{animation:none;filter:grayscale(1);opacity:.7}
@keyframes breathe{50%{transform:scale(1.08)}}
@keyframes rise{from{opacity:0;transform:translateY(6px)}}
@keyframes show{from{opacity:0}}
@keyframes pop{from{transform:scale(0)}}
@keyframes pulse{50%{box-shadow:0 0 0 5px var(--wash)}}

/* The caption stays in the page when it is not on show, because it is what a screen reader listens to. */
.cap{position:absolute;width:1px;height:1px;margin:0;overflow:hidden;clip-path:inset(50%)}
.dock[data-show=cap] .cap{position:static;display:flex;flex-direction:column;justify-content:center;flex:0 1 auto;width:auto;height:auto;min-width:0;max-width:min(400px,calc(100vw - 110px - var(--fw,0px)));margin:0 14px 0 10px;clip-path:none;overflow:visible;overflow-wrap:anywhere;animation:show .14s ease-out}
.dock[data-show=cap][data-busy=true]{--fw:62px}
.k{display:block;font-size:13px;line-height:17px;font-weight:500;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.k.need{color:var(--acc);font-weight:700}
.m{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;font-size:16px;line-height:21px;font-weight:500}
/* A spoken line longer than the three lines rolls up as it is said, so the word being said stays in view. */
.m.roll{display:block;max-height:63px;scroll-behavior:smooth}
.w,.heard{color:var(--dim);transition:color .16s linear}
.w.on,.heard.final{color:var(--ink)}
.m .heard{font-weight:500}
.k .heard{color:inherit}
.mode{color:var(--mut);font-weight:500}
.mode+*::before{content:" \\00b7  "}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.badge,.stop{display:none!important}
.dock[data-show=cap] .badge:not([hidden]),.dock[data-busy=true][data-typed=false] .stop:not([hidden]){display:grid!important}
.dock[data-point=true] .stop{display:none!important}
.dock[data-point=true] .end:not([hidden]){display:grid!important}
.dock[data-point=true][data-show=cap]{--fw:76px}
.dock[data-show=none] .stop{margin-left:4px}
.fr{display:none;color:var(--mut);touch-action:none;-webkit-user-select:none;user-select:none}
.dock[data-free=true]:is([data-show=cap],[data-show=none]):not([data-point=true]) .fr{display:grid}
.dock[data-free=true][data-show=cap] .cap{max-width:min(400px,calc(100vw - 148px - var(--fw,0px)))}
.badge{margin-left:-8px}
.badge>span{min-width:26px;height:26px;padding:0 8px;border-radius:13px;border:1px solid transparent;background:var(--pap);font-size:12.5px;font-weight:600;line-height:24px;text-align:center;font-variant-numeric:tabular-nums}
.stop{margin:0 3px 0 -6px}
.stop>span{height:30px;padding:0 13px;border-radius:15px;border:1px solid var(--line);font-size:13px;font-weight:600;line-height:28px}
.stop:hover>span,.badge:hover>span,.badge[aria-expanded=true]>span{border-color:var(--ink)}

/* No box to type in: the words appear in the pill, and it grows with them. */
.ask{display:none;align-items:center;flex:1 1 auto;min-width:0;margin:0 0 0 10px}
.dock[data-show=field] .ask{display:flex;animation:show .14s ease-out}
.field{display:inline-grid;align-items:center;flex:1 1 auto;min-width:0;height:44px;overflow:hidden}
.field>*{grid-area:1/1;min-width:0;font:inherit;font-size:16px}
.size{visibility:hidden;min-width:150px;max-width:min(460px,calc(100vw - 236px - var(--pw,0px) - var(--vw,0px)));padding-right:4px;overflow:hidden;white-space:pre;font-weight:500}
.dock[data-typed=true] .size{max-width:min(520px,calc(100vw - 150px - var(--pw,0px)))}
.box{width:100%;height:100%;margin:0;padding:0;border:0;border-radius:0;background:none;color:var(--ink);font-weight:500!important;caret-color:var(--acc);outline:0}
.box{text-overflow:ellipsis}
/* A phone has room for the words or for the button, not for both. */
@media (max-width:480px){.vo{display:none!important}.pt,.dock[data-typed=false] .mic{min-width:38px}.pt{margin:0 -8px 0 -8px}.ask{margin-left:6px}.dock[data-about=true] .pt,.dock[data-typed=true] .pt{display:none}}
.box::placeholder{color:var(--mut);font-weight:400;opacity:1}
.mic>span,.fr>span,.pt>span,.send>span,.ib>span{display:grid;place-items:center;width:40px;height:40px;border-radius:50%}
.mic{touch-action:none;-webkit-user-select:none;user-select:none}
/* Talking, and how it talks back, share one capsule. */
.vox{position:relative;display:flex;align-items:center;flex:none}
.vox::before{content:"";position:absolute;inset:2px;border-radius:20px;background:var(--soft)}
.vox>*{position:relative}
.vo{min-width:44px;margin:0 -5px 0 -9px}
.vo::before{content:"";position:absolute;left:6px;top:14px;height:16px;width:1px;background:var(--line)}
.vo>span{display:grid;place-items:center;width:30px;height:36px;border-radius:16px}
.vo svg{width:17px;height:17px}
.has-vo{--vw:32px}
@media (max-width:480px){.has-vo{--vw:0px}}
.pt{margin-right:-2px}
.mic:hover>span,.fr:hover>span,.pt:hover>span,.vo:hover>span,.vo[aria-expanded=true]>span{background:var(--wash);color:var(--acc)}
.dock[data-typed=true] .pt{margin-right:0}
/* What was pointed at, in the same ring of dots it has on the page. */
.about{position:relative;display:flex;align-items:center;gap:2px;flex:none;min-width:0;max-width:min(200px,30vw);height:34px;margin-right:10px;padding:0 5px 0 13px;border-radius:17px;font-size:14.5px;font-weight:600;animation:show .14s ease-out}
.about::after{content:"";position:absolute;inset:-5px 0}
.aw{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:plaintext}
.aw.two{display:flex;white-space:pre}
.aw.two span{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.about>svg:last-child{flex:none;width:18px;height:18px;color:var(--mut)}
.about:hover>svg:last-child{color:var(--ink)}
.ring{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.ring rect{fill:none;stroke:var(--sig);stroke-width:2.8;stroke-linecap:round;stroke-dasharray:.01 6}
.dock[data-about=true] .size{min-width:112px}
:is(.mic,.fr)[aria-pressed=true]>span{color:var(--on);background:var(--acc);animation:pulse 1.3s ease-in-out infinite}
.send{display:none}
.send>span{background:var(--ink);color:var(--sur)}
.dock[data-typed=true] .send{display:grid;animation:pop .32s cubic-bezier(.3,1.7,.5,1)}
.dock[data-typed=true] :is(.vox,.sx-mic){display:none}

.points{--pw:40px}
.points[data-about=true]{--pw:calc(50px + min(200px,30vw))}
.more{display:none}
.dock[data-more=true] .more{display:block}
.chips{display:flex;flex-direction:column;align-items:center;gap:8px}
:host([data-openidiom-pos=right]) .chips{align-items:flex-end}
.chip{display:block;min-height:44px;border-radius:22px;font-size:14.5px;font-weight:500}
.chip>span{display:block;padding:0 18px;line-height:42px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;animation:show .12s .05s ease-out both}
.chip:hover{border-color:var(--ink)}
.chip:focus-visible,.act:focus-visible{outline:2px solid var(--acc)!important;outline-offset:2px}

.slot{display:none;flex:none;width:50px;height:50px}
.dock[data-gear=true] .slot{display:block}
.gear{display:grid;place-items:center;width:50px;height:50px;border-radius:25px}
.dock:not([data-flow]) .gear:is(:hover,[aria-expanded=true]){background:var(--wash);border-color:transparent;color:var(--acc)}
.gear[hidden]{display:none!important}
.panel{position:absolute;z-index:2;left:0;bottom:0;width:min(330px,calc(100vw - 24px));max-height:min(68vh,520px);border-radius:22px;overflow-x:hidden;overflow-y:auto;scrollbar-width:thin}
.panel:is([data-kind=list],[data-kind=voice]){width:min(314px,calc(100vw - 24px))}
.panel:is([data-kind=marks],[data-kind=replay]){width:min(372px,calc(100vw - 24px))}
.panel>*{animation:show .14s .05s ease-out both}
.set{padding:12px}
.set hr{height:1px;margin:7px 6px;border:0;background:var(--line)}
.set hr:is(:first-child,:last-child){display:none}
.tg,.go{display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:0 11px;border-radius:11px;font-size:14.5px;font-weight:450;text-align:start}
.tg:hover,.go:hover,.hrow:hover,.find:hover,.ib:hover>span{background:var(--pap)}
.tg:focus-visible,.go:focus-visible,.hrow:focus-visible,.find:focus-visible{outline-offset:-2px}
.tg>span,.go>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tg svg,.go svg{flex:none}
.go small{font-size:13px;font-weight:700;color:var(--mut)}
.go .nx{width:16px;height:16px;color:var(--dim)}
.sw{position:relative;flex:none;width:34px;height:20px;border-radius:10px;background:var(--dim);transition:background .2s}
.sw::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;border-radius:50%;background:var(--sur);transition:transform .28s cubic-bezier(.3,1.5,.5,1)}
[aria-pressed=true]>.sw{background:var(--acc)}
[aria-pressed=true]>.sw::after{transform:translateX(14px)}
.foot{display:flex;flex-wrap:wrap;gap:2px 12px;margin:4px 12px 6px;font-size:12.5px;color:var(--mut);font-variant-numeric:tabular-nums}

.pop{padding:8px 10px 12px}
.pop-h{display:flex;align-items:center;gap:0;font-size:14.5px;font-weight:700;color:var(--acc)}
.pop-h .ib{color:var(--ink)}
.ib{flex:none}
.pop-l{list-style:none;margin:0;padding:0}
.none{margin:4px 8px 8px;color:var(--mut)}
.hrow,.find{display:block;width:100%;min-height:44px;padding:7px 10px;border-radius:12px;text-align:start}
.hq,.ha{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hq{font-size:14.5px;font-weight:550}
.ha{font-size:13px;color:var(--mut)}
.claim{display:block;font-size:14.5px;line-height:1.35;overflow-wrap:anywhere}
.src{display:flex;align-items:center;gap:8px;margin-top:2px;font-size:12.5px;color:var(--mut)}
.rc{display:inline-flex;align-items:center;gap:3px;color:var(--ink2);font-weight:600}
.rc svg{width:14px;height:14px}
.step{display:flex;align-items:baseline;gap:12px;padding:6px 10px;font-size:14.5px;font-weight:550;line-height:1.35}
.step::before{content:"";flex:none;width:9px;height:9px;border-radius:50%;background:var(--sig)}
.step.warn::before{background:none;box-shadow:inset 0 0 0 2px var(--ink)}
.step>:first-child{flex:1;min-width:0;overflow-wrap:anywhere}
.step>:last-child{flex:none;font-size:12.5px;font-weight:400;color:var(--mut);font-variant-numeric:tabular-nums}
.sum{margin:6px 10px 0;font-size:12.5px;color:var(--mut)}
.wide{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:44px;margin-top:10px;border:1px solid var(--line);border-radius:22px;font-size:14px;font-weight:700}
.wide:hover{border-color:transparent;background:var(--wash);color:var(--acc)}

.vrow{display:flex;align-items:center;border-radius:14px}
.vrow .go{flex:1;min-width:0;width:auto}
.chg{padding:2px 9px;border-radius:11px;background:var(--pap);color:var(--ink2)!important}
.vacts{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;padding:4px 6px 8px}
.vacts button,.undo{min-height:44px;padding:0 14px;border:1px solid var(--line);border-radius:22px;font-size:14px;font-weight:600}
.vacts button:hover,.undo:hover{border-color:var(--ink)}
.vacts button:disabled{opacity:.45;cursor:default}
.vname{flex:1;min-width:0;height:44px;margin:0;padding:0 14px;border:1px solid var(--ink);border-radius:14px;background:none;color:var(--ink);font:inherit;font-size:16px;font-weight:550}
.vgone{display:flex;align-items:center;gap:10px;min-height:46px;padding:0 4px 0 12px;color:var(--mut)}
.vgone span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.tiles{--pen:var(--ink-s);display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:0 4px}
.ti{display:grid;gap:3px;justify-items:center;align-content:center;min-height:76px;padding:6px 2px;border:1px solid var(--line);border-radius:14px;font-size:12px;font-weight:500;line-height:1.2;text-align:center;transition:border-color .2s,transform .25s cubic-bezier(.3,1.6,.5,1)}
.ti:hover{border-color:var(--dim)}
.ti:active{transform:scale(.95)}
.ti[aria-checked=true]{border-color:var(--acc);background:var(--wash);color:var(--acc);font-weight:700}
.ti svg{max-width:100%}
.ti svg text{font:600 13.5px ${SANS};fill:var(--ink)}
.ti svg .hand{font:600 20px/1 ${HAND};fill:var(--pen)}
@media (prefers-color-scheme:dark){:host(:not([data-openidiom-scheme=light])) .tiles{--pen:var(--ink-f)}}
:host([data-openidiom-scheme=dark]) .tiles{--pen:var(--ink-f)}
.pick{display:flex;align-items:center;margin:8px 0 0 12px}
.pick>b{flex:1;font-size:14.5px;font-weight:450}
.dots{display:flex}
.dot{min-width:44px}
.dot>span{display:grid;place-items:center;width:38px;height:38px;border:1px solid transparent;border-radius:50%}
.dot[aria-pressed=true]>span{border-color:var(--acc)}
.nib{width:22px;height:22px;border-radius:50%;background:linear-gradient(135deg,var(--f) 50%,var(--s) 50.5%)}
.pop .tg{margin-top:6px}
.dot canvas{pointer-events:none}

.now{min-height:42px;margin:2px 10px 0;font-size:14.5px;line-height:1.4}
.now b{display:block;font-weight:650}
.now span{display:block;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tl{position:relative;height:44px;margin:0 18px}
.tl input{position:absolute;inset:0 -8px;width:calc(100% + 16px);height:44px;margin:0;opacity:0;cursor:pointer;z-index:2}
.tl i{position:absolute;left:0;top:20px;height:4px;width:100%;border-radius:2px;background:var(--line)}
.tl i+i{width:var(--at);background:var(--sig);transition:width .3s linear}
.tl em{position:absolute;top:14px;width:16px;height:16px;margin-left:-8px;border-radius:50%;border:3px solid var(--line);background:var(--sur);transition:transform .3s cubic-bezier(.3,1.8,.5,1),background .2s,border-color .2s}
.tl em.past{border-color:var(--sig);background:var(--sig)}
.tl em.here{transform:scale(1.35)}
.tl input:focus-visible~em.here{outline:2px solid var(--acc);outline-offset:3px}
.ctl{position:relative;display:flex;align-items:center;justify-content:center;gap:4px}
.ctl .main>span{background:var(--ink)!important;color:var(--sur)}
.ctl svg{fill:currentColor}
.ctl .speed{position:absolute;right:4px;min-width:52px;min-height:44px;border:1px solid var(--line);border-radius:22px;font-size:14px;font-weight:700}

.info{z-index:3;min-height:44px;padding:11px 18px;border-radius:22px;font-size:14.5px;font-weight:550;line-height:20px;max-width:min(440px,calc(100vw - 24px));overflow-wrap:anywhere}
.info>span{animation:show .14s .05s ease-out both}
.card,.hi{display:flex;flex-direction:column;gap:2px;width:min(420px,calc(100vw - 24px));max-height:calc(100vh - 96px);overflow-y:auto;padding:16px 18px;border-radius:22px}
.card>*,.hi>*{animation:show .14s .05s ease-out both}
.by{font-size:13px;font-weight:700;color:var(--acc)}
.title{font:400 24px/1.2 ${SERIF};letter-spacing:-.01em;overflow-wrap:anywhere}
.detail{font-size:14.5px;line-height:1.45;color:var(--ink2);overflow-wrap:anywhere;white-space:pre-line}
.note{margin-top:4px;font-size:12.5px;color:var(--mut)}
.acts{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:14px}
.act{position:relative;min-width:96px;min-height:46px;padding:0 20px;border-radius:23px;border:1px solid var(--line);overflow:hidden;font-size:14px;font-weight:700}
.act:hover{border-color:var(--ink)}
.act.solid{border-color:var(--ink);background:var(--ink);color:var(--sur)}
.act.hold{touch-action:none;-webkit-user-select:none;user-select:none}
.act span{position:relative}
.act .fill{position:absolute;inset:0;background:color-mix(in srgb,var(--sig) 38%,var(--sur));transform:scaleX(0);transform-origin:0 50%;transition:transform .3s var(--ease)}
.act.down .fill{transform:scaleX(1);transition:transform var(--hold) linear}
.hi .row2{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:12px}
.hi .try{width:100%;min-height:48px;margin-top:12px;padding:8px 18px;border:1px solid var(--line);border-radius:24px;background:var(--wash);color:var(--acc);font-size:16px;font-weight:700}
.hi .try:hover{border-color:var(--acc)}
.hi .how{display:flex;flex-wrap:wrap;align-items:center;gap:7px;color:var(--ink2)}
.hi kbd{display:inline-grid;place-items:center;min-width:34px;height:32px;padding:0 9px;border:1px solid var(--dim);border-radius:9px;background:var(--sur);box-shadow:0 3px 0 var(--dim);font:600 14px/1 inherit;font-family:inherit;animation:key 2.4s infinite}
@keyframes key{0%,60%,100%{transform:none;box-shadow:0 3px 0 var(--dim)}30%,50%{transform:translateY(3px);box-shadow:0 0 0 var(--dim)}}
.at{display:flex;gap:6px}
.at i{width:6px;height:6px;border-radius:3px;background:var(--line)}
.at i.on{width:18px;background:var(--sig)}
.quiet{min-width:44px;min-height:44px;padding:0 12px;font-size:14px;font-weight:550;color:var(--mut)}
.quiet:hover{color:var(--ink)}
${ART_CSS}@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** A button whose own box is the 44 px touch target and whose span is what the eye sees. */
function hit(cls: string, face: string | Node, label?: string): HTMLButtonElement {
  const b = el('button', `${cls} hit`);
  b.type = 'button';
  const s = el('span');
  s.append(face);
  b.append(s);
  if (label) b.setAttribute('aria-label', label);
  return b;
}

function icon(d: string): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  const set = { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(set)) s.setAttribute(k, v);
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, set: Record<string, string>): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(set)) e.setAttribute(k, v);
  return e;
}

/** The orb's dots, in a ring round what holds them. */
function dotted(): SVGSVGElement {
  const s = svg('svg', { class: 'ring', 'aria-hidden': 'true' });
  s.append(svg('rect', { x: '0', y: '0', width: '100%', height: '100%', rx: '17' }));
  return s;
}

/** A word marked in one of the styles, small, for the settings. */
function markSample(style: MarkStyle): SVGSVGElement {
  const s = svg('svg', { viewBox: '-14 -9 66 36', width: '66', height: '36', fill: 'none', 'aria-hidden': 'true' });
  const pen = { stroke: 'var(--pen)', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  const hand = style === 'handwriting';
  if (style.startsWith('highlight')) s.append(svg('rect', { x: '-1', y: '1', width: '40', height: '17', rx: '3', fill: 'var(--ink-f)', 'fill-opacity': '.55' }));
  if (style === 'underline' || style === 'highlight-line') s.append(svg('path', { ...pen, d: 'M-1 20.5C9 18.5 20 22.5 39 19.5' }));
  if (style === 'circle' || style === 'highlight-circle') s.append(svg('path', { ...pen, d: 'M9-4C-9-3-13 7-8 15 0 26 46 26 47 9 48-7 22-9 4-3' }));
  if (style === 'bracket') s.append(svg('path', { ...pen, d: 'M-3-2H-8V20H-3M41-2H46V20H41' }));
  if (style === 'spotlight') s.append(svg('rect', { x: '-13', y: '-8', width: '64', height: '34', rx: '7', fill: 'var(--dim)', 'fill-opacity': '.35' }), svg('rect', { x: '-4', y: '-2', width: '46', height: '22', rx: '5', fill: 'var(--sur)' }));
  const word = svg('text', { x: '19', y: '14', 'text-anchor': 'middle', ...(hand ? { class: 'hand' } : {}) });
  word.textContent = hand ? 'a note' : '$48k';
  s.append(word);
  return s;
}

const clip = (v: unknown, max: number): string => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, max);
const matches = (e: Element | null, sel: string): boolean => !!e && (e.matches(sel) || (sel !== PRESSED && (e as HTMLElement).isContentEditable === true));

/** "Alt+S" as the event has it. The key goes by its place on the keyboard, because Option+S types a letter of its own on a Mac. */
function readChord(text: string | undefined, mac: boolean): Chord | null {
  const parts = String(text ?? 'Alt+S').split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = parts.map((p) => p.toLowerCase());
  const has = (...names: string[]): boolean => mods.some((m) => names.includes(m));
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : /^space$/i.test(key) ? 'Space' : /^f([1-9]|1[0-9])$/i.test(key) ? key.toUpperCase() : '';
  if (!code) return null;
  const c = { alt: has('alt', 'option'), ctrl: has('ctrl', 'control'), meta: has('meta', 'cmd', 'command'), shift: has('shift') };
  const bare = !c.alt && !c.ctrl && !c.meta;
  // One letter on its own would take a key the page or the person may need.
  if (bare && /^(Key|Digit)/.test(code)) return null;
  const name = code === 'Space' ? 'Space' : code.replace(/^(Key|Digit)/, '');
  const label = mac && !(bare && !c.shift)
    ? `${c.ctrl ? '\u2303' : ''}${c.alt ? '\u2325' : ''}${c.shift ? '\u21e7' : ''}${c.meta ? '\u2318' : ''}${name}`
    : [c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', name].filter(Boolean).join('+');
  const aria = [c.ctrl && 'Control', c.alt && 'Alt', c.shift && 'Shift', c.meta && 'Meta', name].filter(Boolean).join('+');
  return { ...c, code, bare, label, aria };
}

/** The keys of a chord, one by one, for drawing them. */
const keysOf = (c: Chord): string[] => (c.label.includes('+') ? c.label.split('+') : [...c.label.matchAll(/[\u2303\u2325\u21e7\u2318]|[^\u2303\u2325\u21e7\u2318]+/g)].map((m) => m[0]));

/** What the pill says beside each first step: small, then large. */
const HELLO: [string, string][] = [['', 'Hi. Ask me here.'], ['Your turn', 'Go ahead'], ['', ''], ['One more thing', 'I ask before I act']];

/** The focused element, through any shadow root that hides it. */
function activeIn(doc: Document): HTMLElement | null {
  let at = doc.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at instanceof HTMLElement && at !== doc.body && at !== doc.documentElement ? at : null;
}

/** One trail entry as a short plain line, or nothing for the bookkeeping a person has no use for. */
function stepText(e: TrailEntry): string {
  const d = e.data ?? {};
  const s = (k: string): string => (typeof d[k] === 'string' || typeof d[k] === 'number' ? clip(d[k], 120) : '');
  const named = (k: string): string => s(k).replace(/[-_]+/g, ' ').trim();
  const join = (...parts: string[]): string => parts.filter(Boolean).join(' ');
  switch (e.type) {
    case 'ask': return join('You asked:', s('text'));
    case 'read': {
      const n = Array.isArray(d.pages) ? d.pages.length : 0;
      const pages = `${n} page${n === 1 ? '' : 's'}`;
      if (d.via === 'kept') return 'Gave the answer brought from the page before';
      return d.via === 'ahead' ? `Read ${pages} ahead` : `Read ${s('passages') || 0} passages on ${pages}`;
    }
    case 'model': return join('Asked', s('model') || 'the model', s('host') && `at ${s('host')}`);
    case 'action': {
      const [does, did] = ACTIONS[s('do')] ?? [s('do'), s('do')];
      // A passage has an id nobody knows it by.
      const what = /^(?:say|slate|highlight|ink|finding)$/.test(s('do')) ? '' : named('target');
      if (s('verdict') === 'block') return join('Stopped: not allowed to', does, what);
      return s('verdict') === 'ask' ? join('Asked first, to', does, what) : join(did.charAt(0).toUpperCase() + did.slice(1), what);
    }
    case 'approval': return join('You said', /yes|approve|allow/i.test(s('decision')) ? 'yes to' : 'no to', named('target'));
    case 'ran': return join('Did', named('control'));
    case 'reverted': return s('result') === 'kept' ? join('Kept the edit in', named('control')) : join(s('result') === 'restored' ? 'Put back' : 'Could not put back', named('control'));
    case 'instant': return join('Did it at once:', s('name'));
    case 'policy': return join('Stopped:', s('reason') || s('rule'));
    case 'share': {
      const title = s('title');
      if (s('did') === 'made') return join('You shared', title, `by link, for ${s('days')} day${s('days') === '1' ? '' : 's'}`);
      if (s('did') === 'updated') return join('You updated the shared copy of', title);
      if (s('did') === 'stopped') return join('You turned off the link to', title);
      return join('Got', s('count'), d.count === 1 ? 'note on' : 'notes on', title);
    }
    case 'error': return join('Went wrong:', s('message') || s('code'));
    case 'done': return 'Finished';
    default: return clip(e.type, 40);
  }
}

/** What each action is called in the trail: to do it, and that it was done. */
const ACTIONS: Record<string, [does: string, did: string]> = {
  go: ['open', 'opened'], highlight: ['mark the words', 'marked the words'], ink: ['mark the words', 'marked the words'], fill: ['fill in', 'filled in'], press: ['press', 'pressed'],
  say: ['answer', 'said the answer'], finding: ['keep a finding', 'kept a finding'], view: ['make a view:', 'made a view:'], slate: ['make a custom view', 'made a custom view'],
};

const stepWarn = (e: TrailEntry): boolean => e.type === 'error' || e.type === 'policy' || e.data?.verdict === 'block';
const stepTime = (ms: number): string => (!(ms >= 0) ? '' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** How long a word stays the newest one when nobody else keeps time: a natural reading pace. */
const wordMs = (w: string): number => 70 + 42 * Math.min(w.length, 12) + (/[.!?]["')\]]?$/.test(w) ? 200 : /[,;:]$/.test(w) ? 90 : 0);

/** The pill with the live orb and caption, and the bar it opens into. A view only: it knows nothing about models, policies or the runner. */
export class OpenIdiomBar {
  private readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly marked: boolean;
  private readonly micOn: boolean;
  private readonly subs = new Map<string, Set<(payload: unknown) => void>>();
  private engine: OrbEngine | null = null;
  private dead = false;

  private readonly dock = el('div', 'dock');
  private readonly shell = el('div', 'shell');
  private readonly row = el('div', 'row');
  private readonly base = el('div', 'base');
  private readonly orb = el('button', 'orb');
  private readonly cap = el('p', 'cap');
  private readonly badge = hit('badge', '');
  private readonly stopBtn = hit('stop', 'Stop');
  private readonly more = el('div', 'more');
  private readonly form = el('form', 'ask');
  private readonly box = el('input', 'box');
  private readonly sizeEl = el('span', 'size');
  private readonly chipsEl = el('div', 'chips');
  private readonly modeEl = el('span', 'sr');
  private readonly statusEl = el('span', 'status');
  private readonly meterEl = el('span', 'meter');
  private readonly seenEl = el('span');
  private readonly infoEl = el('div', 'info sf');
  private readonly footEl = el('div', 'foot');
  private readonly footMode = el('span');
  private readonly artEl = el('div', 'art');
  private art: Picture | null = null;
  private readonly hiEl = el('div', 'hi sf');
  private readonly slot = el('div', 'slot');
  private readonly gear = el('button', 'gear sf');
  private readonly panelEl = el('div', 'panel sf');
  private readonly listEl = el('div', 'set');
  private readonly voiceEl = el('div', 'set');
  private readonly voiceGo = this.buildGo('voice', MIC, 'Voice options');
  private readonly voiceMore = hit('vo', icon(DOWN), 'Microphone options');
  private readonly cardEl = el('div', 'card sf');
  private readonly cBy = el('span', 'by');
  private readonly cTitle = el('strong', 'title');
  private readonly cDetail = el('span', 'detail');
  private readonly cNote = el('span', 'note');
  private readonly noBtn = el('button', 'act no');
  private readonly yesBtn = el('button', 'act yes');
  private readonly popEl = el('div', 'pop');
  private readonly cancelBtn = hit('stop end', 'Cancel');
  private readonly aboutEl = el('button', 'about');
  private readonly aboutWords = el('span', 'aw');
  private pointBtn: HTMLButtonElement | null = null;
  private micBtn: HTMLButtonElement | null = null;
  /** The same button beside the words, for when they take the place of the field while hands-free is on. */
  private freeBtn: HTMLButtonElement | null = null;
  private free = false;
  private handsBtn: HTMLButtonElement | null = null;
  private voiceBtn: HTMLButtonElement | null = null;
  private deviceBtn: HTMLButtonElement | null = null;
  private readonly recentBtn = this.buildGo('recent', CLOCK, 'Recent asks');
  private readonly foundBtn = this.buildGo('finds', CHECK, 'Findings');
  private readonly viewsBtn = this.buildGo('views', VIEW, 'Custom views');
  private readonly inks: OrbEngine[] = [];
  private readonly liquid: Liquid;

  private state: OrbState = 'idle';
  private shown = '';
  private card: ApprovalCard | null = null;
  private face: CardFace | null = null;
  /** Whether the ask being sent came from the person's own key or click. Read it while an `ask` event is handled. */
  byHand = false;
  /** The person has just pressed Enter in the ask box, or its send button. */
  private pressed = false;
  private tPressed = 0;
  private answer: ((yes: boolean) => void) | null = null;
  /** Where the person was when the card took the focus. */
  private cameFrom: HTMLElement | null = null;
  private mode = '';
  private readonly chord: Chord | null;
  private line: Line | null = null;
  private heardText = '';
  private heardFinal = false;
  private isOpen = false;
  private pinned = false;
  private hover = false;
  private over = false;
  private tOpen = 0;
  private tClose = 0;
  private holding = false;
  private micDown = false;
  private finds: Finding[] = [];
  private steps: TrailEntry[] = [];
  private stepsAsk = '';
  private recent: { ask: string; said: string }[] = [];
  private pop: Panel | null = null;
  /** The panel was clicked open, so it does not close when the pointer moves off it. */
  private popPinned = false;
  private tPop = 0;
  private tRest = 0;
  private tTip = 0;
  private tHold = 0;
  /** The answer had its time, and the pill is the orb alone again. */
  private resting = true;
  /** Words can be typed into the pill. */
  private field = false;
  private theme = DEFAULT_THEME;
  private readonly dark: MediaQueryList;
  private readonly themesOn: boolean;
  private marksOn = false;
  private sum = '';
  private look: Required<OpenIdiomBarLook> = { style: DEFAULT_MARK, note: true, ink: DEFAULT_INK };
  private views: OpenIdiomBarView[] | null = null;
  private viewOpen = '';
  private viewNaming = '';
  private viewGone: OpenIdiomBarView | null = null;
  private replayNow: OpenIdiomBarReplay | null = null;
  /** What the next ask starts with, such as a request for a custom view. */
  private prefix = '';
  private building = false;
  /** The person is picking something on the page. */
  private pointing = false;
  private pointText = '';
  private about: OpenIdiomBarAbout | null = null;
  /** What the ask on show was about, over the person's own words. */
  private askedOf = '';
  private chips: string[] = [];
  private readonly hint: string;
  private readonly name: string;
  private hi: { ask: string; step: 0 | 1 | 2 | 3 } | null = null;

  constructor(host: HTMLElement, opts: OpenIdiomBarOptions = {}) {
    const f = opts.features ?? {};
    this.host = host;
    this.doc = host.ownerDocument;
    this.win = this.doc.defaultView ?? window;
    this.dark = this.win.matchMedia('(prefers-color-scheme:dark)');
    this.micOn = f.mic !== false;
    loadSans(this.doc);
    const mac = /mac|iphone|ipad/i.test(this.win.navigator?.platform ?? '');
    this.chord = !this.micOn || opts.hotkey === false ? null : readChord(opts.hotkey || undefined, mac) ?? readChord(undefined, mac);
    this.marked = host.hasAttribute('data-openidiom-ui');
    host.setAttribute('data-openidiom-ui', '');
    if (opts.position === 'right') host.setAttribute('data-openidiom-pos', 'right');
    this.root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });

    this.themesOn = f.themes !== false;
    this.name = clip(opts.name, 40) || 'Open Idiom';
    this.hint = clip(opts.placeholder, 120) || (this.micOn && this.chord && !this.touch() ? `Ask, or hold ${this.chord.label} to talk` : `Ask ${this.name}`);
    this.build(f);
    this.root.replaceChildren(el('style', '', CSS), this.dock);
    this.liquid = new Liquid(this.dock, 'pill', this.win, () => this.reduced(), opts.position === 'right');
    this.mountOrb();
    this.setTheme(opts.theme ?? DEFAULT_THEME);
    this.setColorScheme(opts.colorScheme);
    this.setChips(opts.chips ?? []);
    this.setHistory([]);
    this.status('');
    this.setOpen(false);
    this.paintFinds();
    this.paint();
    this.sync();
    this.liquid.reset(this.surfaces());

    this.dark.addEventListener('change', this.onDark);
    this.win.addEventListener('resize', this.onResize);
    this.doc.addEventListener('keydown', this.onKeyDown);
    this.doc.addEventListener('keyup', this.onKeyUp);
    // Capture, so a page that swallows pointerdown cannot keep the bar open.
    this.doc.addEventListener('pointerdown', this.onOutside, true);
    this.win.addEventListener('blur', this.onWinBlur);
  }

  /* ---- what the wiring calls ---- */

  on<K extends keyof OpenIdiomBarEvents>(event: K, fn: (payload: OpenIdiomBarEvents[K]) => void): () => void {
    const set: Set<(payload: unknown) => void> = this.subs.get(event) ?? new Set();
    this.subs.set(event, set);
    const entry = fn as (payload: unknown) => void;
    set.add(entry);
    return () => { set.delete(entry); };
  }

  setState(state: OrbState): void {
    if (this.dead) return;
    if (state !== 'idle' && state !== this.state) this.wake();
    this.state = state;
    this.sync();
  }

  /** A custom view is being made for the ask that is running. */
  setBuilding(on: boolean): void {
    if (this.dead || this.building === on) return;
    this.building = on;
    this.sync();
  }

  setLevel(n: number): void {
    this.withOrb((orb) => orb.setLevel(n));
  }

  /** The person's own words. Dim while they are still talking, full ink once settled. Empty text clears the pill. */
  heard(text: string, final: boolean): void {
    if (this.dead) return;
    this.endLine();
    if (!clip(text, 1)) this.askedOf = '';
    this.heardText = clip(text, 400);
    this.heardFinal = !!final;
    if (this.heardText) {
      this.setLevel(final ? 0.6 : 0.9);
      this.wake();
      // Words that are spoken take the place of the empty field. Words being typed stay where they are.
      if (!this.box.value) this.setField(false);
      if (final && this.hi && this.hi.step < 2) this.hello(2);
    }
    this.paint();
    this.sync();
  }

  say(text: string): OpenIdiomBarLine {
    const words = clip(text, 2000).split(' ').filter(Boolean);
    if (this.dead || !words.length) return { word() {}, done() {} };
    this.endLine();
    this.wake();
    const line: Line = { words, said: 0, done: false, els: [], timer: 0, rolled: false };
    this.line = line;
    const live = (): boolean => this.line === line && !line.done;
    const reveal = (n: number, roll = true): void => {
      const to = Math.min(words.length, Math.floor(n));
      if (!(to > line.said)) return;
      for (let i = line.said; i < to; i++) line.els[i]?.classList.add('on');
      line.said = to;
      if (roll) this.roll(line);
      this.setLevel(0.8);
    };
    const finish = (): void => {
      if (!live()) return;
      this.win.clearTimeout(line.timer);
      // A line shown whole at once keeps its start in view. One already rolling goes on to its end.
      reveal(words.length, line.rolled);
      line.done = true;
      this.sync();
    };
    const pace = (): void => {
      if (!live()) return;
      if (this.reduced()) { finish(); return; }
      reveal(line.said + 1);
      line.timer = this.win.setTimeout(line.said < words.length ? pace : finish, wordMs(words[line.said - 1] ?? ''));
    };
    // Whoever speaks the line has 300 ms to start keeping time. After that the caption reads itself out.
    line.timer = this.win.setTimeout(pace, 300);
    this.paint();
    this.sync();
    return {
      word: (index) => {
        if (!live() || !(index >= 0)) return;
        this.win.clearTimeout(line.timer);
        reveal(index + 1);
        // A voice that goes quiet without saying so must not leave the pill speaking for ever.
        line.timer = this.win.setTimeout(finish, line.said >= words.length ? 1200 : 4000);
      },
      done: finish,
    };
  }

  /** Ends the pacing of the current line and leaves it as far as it got. */
  hush(): void {
    const line = this.line;
    if (this.dead || !line || line.done) return;
    this.win.clearTimeout(line.timer);
    line.done = true;
    this.sync();
  }

  approval(card: ApprovalCard | null): void {
    if (this.dead) return;
    const turned = !!card !== !!this.card;
    this.card = card;
    this.wake();
    // What the pill showed before the card, or under it, is stale once the card comes or goes. A line still being said is not.
    if (turned && this.line?.done) this.line = null;
    if (turned) this.heardText = '';
    const hold = !!card?.clickOnly && artFor(card.title, card.confirmLabel ?? '') === 'remove';
    this.showCard(card && {
      key: card.id,
      by: card.by === 'you' ? 'Please confirm' : `${this.name.charAt(0).toUpperCase()}${this.name.slice(1)} wants to`,
      title: clip(card.title, 200),
      // The rows of a card the app opened itself are one to a line.
      detail: card.kind === 'confirm' ? card.detail : clip(card.detail, 600),
      note: hold ? HOLD_NOTE : clip(card.note, 300),
      yes: clip(card.confirmLabel, 32) || 'Approve',
      no: 'Decline',
      final: card.clickOnly,
      hold,
    });
    this.paint();
    this.sync();
  }

  /** Asks something before anything else happens. True for the yes button. No, Escape and closing the bar are all a no. */
  notice(n: OpenIdiomBarNotice): Promise<boolean> {
    if (this.dead) return Promise.resolve(false);
    this.answer?.(false);
    return new Promise((resolve) => {
      this.answer = (yes) => {
        this.answer = null;
        this.showCard(null);
        this.paint();
        resolve(yes);
      };
      // Lines are kept, so a list of facts reads as one.
      const detail = n.detail.split('\n').map((l) => clip(l, 300)).filter(Boolean).join('\n');
      this.showCard({ key: 'notice', by: clip(n.label, 60), title: clip(n.title, 200), detail, note: clip(n.note, 300), yes: clip(n.yes, 32), no: clip(n.no, 32), final: false, hold: false });
      this.paint();
    });
  }

  /** What is answering, such as "Live model" or "Demo, scripted". It stays in view, in the pill and in the open bar. */
  setMode(text: string | null): void {
    if (this.dead || clip(text, 40) === this.mode) return;
    this.mode = clip(text, 40);
    this.modeEl.textContent = this.mode && `Answering: ${this.mode}`;
    this.footMode.textContent = this.mode;
    this.paintInfo();
    this.paint();
  }

  finding(f: Finding): void {
    if (this.dead || !f) return;
    this.finds = [f, ...this.finds.filter((x) => x.id !== f.id)].slice(0, 30);
    this.paintFinds();
  }

  /** Keeps the last 30 entries of the current ask. An entry from another ask starts the list again, but reading ahead belongs to none and only adds a line. */
  trail(entry: TrailEntry): void {
    if (this.dead || !entry) return;
    // An ask can also come from the app. Its answer should not have to share the page with the first step.
    if (entry.type === 'ask' && this.hi && this.hi.step < 2) this.hello(2);
    if (entry.data?.via !== 'ahead' && entry.ask !== this.stepsAsk) { this.stepsAsk = entry.ask; this.steps = []; }
    this.steps.push(entry);
    if (this.steps.length > 30) this.steps.shift();
    if (this.pop === 'trail') this.paintPop();
  }

  /** Opens the field for a custom view, so all that is left to say is what goes in it. */
  askForView(): void {
    if (this.dead) return;
    this.setPop(null);
    this.open(true);
    this.prefix = NEW_VIEW;
    this.box.placeholder = 'What should it show?';
    this.show();
  }

  /** Something the person should know now. It pours out over the pill, and goes back in by itself. */
  status(text: string): void {
    if (this.dead) return;
    this.win.clearTimeout(this.tTip);
    this.statusEl.textContent = clip(text, 240);
    this.infoEl.hidden = !this.statusEl.textContent;
    if (!this.infoEl.hidden) this.tTip = this.win.setTimeout(() => { this.infoEl.hidden = true; this.flow(); }, TIP_MS + this.statusEl.textContent!.length * 40);
    this.flow();
  }

  /** How the last ask went, in numbers. It is kept under the trail, for whoever looks. */
  summary(text: string): void {
    if (this.dead) return;
    this.sum = clip(text, 300);
    if (this.pop === 'trail') this.paintPop();
  }

  setMeter(text: string | null): void {
    if (this.dead) return;
    this.meterEl.textContent = clip(text, 120);
    this.paintInfo();
  }

  /** What is asked goes to whoever runs the app, and the person should know. */
  setSeen(what: 'words' | 'counts' | null): void {
    if (this.dead) return;
    this.seenEl.textContent = what === 'words' ? 'The people who run this app can see what you ask here.' : what === 'counts' ? 'The people who run this app count how it is used. They do not see what you ask.' : '';
    this.paintInfo();
  }

  /** Newest first, behind the Recent row. A click on one asks it again. */
  setHistory(items: { ask: string; said: string }[]): void {
    if (this.dead) return;
    this.recent = (Array.isArray(items) ? items : []).map((x) => ({ ask: clip(x?.ask, 200), said: clip(x?.said, 200) })).filter((x) => x.ask).slice(0, 12);
    this.recentBtn.hidden = !this.recent.length;
    if (this.pop === 'recent') this.paintPop();
  }

  /** The mark style and the note, as they are now. The person's own choice comes out as a look event. */
  setLook(look: OpenIdiomBarLook): void {
    if (this.dead || !look) return;
    if (look.style && MARK_STYLES.includes(look.style)) this.look.style = look.style;
    if (typeof look.note === 'boolean') this.look.note = look.note;
    if (look.ink && Object.hasOwn(INKS, look.ink)) this.look.ink = look.ink;
    if (this.pop === 'marks') this.paintPop();
  }

  /** The person's saved custom views. Null where the app has none to offer. */
  setViews(views: OpenIdiomBarView[] | null): void {
    if (this.dead) return;
    this.views = views && views.map((v) => ({ id: v.id, title: clip(v.title, 80), ...(v.changed ? { changed: v.changed } : {}) }));
    this.viewsBtn.hidden = !this.views;
    this.viewsBtn.querySelector('small')!.textContent = this.views?.length ? String(this.views.length) : '';
    if (this.viewGone && this.views?.some((v) => v.id === this.viewGone!.id)) this.viewGone = null;
    if (this.pop === 'views' && !this.viewNaming) this.paintPop();
  }

  /** The last ask, for watching again. Null while there is nothing to watch. */
  setReplay(replay: OpenIdiomBarReplay | null): void {
    if (this.dead) return;
    const had = this.replayNow?.steps.length;
    this.replayNow = replay && replay.steps.length ? replay : null;
    if (this.pop === 'replay' && this.replayNow && had === this.replayNow.steps.length) this.paintReplay();
    else if (this.pop === 'trail' || this.pop === 'replay') this.paintPop();
  }

  /** First use, inside the pill: say what this is, try it once, and learn that nothing changes unasked. */
  welcome(ask: string): void {
    const text = clip(ask, 120);
    if (this.dead || !text || this.face || this.isOpen) return;
    this.hi = { ask: text, step: 0 };
    this.hello(0);
  }

  /** The tried ask was answered. */
  welcomeAnswered(): void {
    if (this.dead || this.hi?.step !== 2) return;
    this.win.setTimeout(() => { if (!this.dead && this.hi?.step === 2 && !this.face) this.hello(3); }, this.reduced() ? 0 : 3200);
  }

  setChips(chips: string[]): void {
    if (this.dead) return;
    this.chips = (Array.isArray(chips) ? chips : []).map((c) => clip(c, 80)).filter(Boolean).slice(0, 4);
    this.paintChips();
  }

  /** What the person points at has suggestions of its own. */
  private paintChips(): void {
    const kind = this.about?.kind;
    const list = kind ? [...ABOUT[kind], ...(kind === 'figure' || kind === 'words' || kind === 'several' ? [ANOTHER] : [])] : this.chips;
    this.chipsEl.hidden = !list.length;
    this.chipsEl.replaceChildren(...list.map((c) => {
      const b = el('button', 'chip sf');
      b.type = 'button';
      b.append(el('span', '', c));
      b.addEventListener('click', (e) => (c === ANOTHER ? this.emit('point', 'more') : this.submit(c, e.isTrusted)));
      return b;
    }));
    this.flow();
  }

  /** Light or dark whatever the computer is set to. 'auto' follows the computer. */
  setColorScheme(scheme: ColorScheme | undefined): void {
    if (this.dead) return;
    if (scheme === 'light' || scheme === 'dark') this.host.setAttribute('data-openidiom-scheme', scheme);
    else this.host.removeAttribute('data-openidiom-scheme');
    // The orb is drawn on a canvas, so it is told, where the rest follows the styles.
    this.onDark();
  }

  /** What the bar shows now: the app's own choice, or else the computer's. */
  private isDark(): boolean {
    const set = this.host.getAttribute('data-openidiom-scheme');
    return set ? set === 'dark' : this.dark.matches;
  }

  setTheme(id: string): void {
    if (this.dead) return;
    const key = themeId(id) ?? DEFAULT_THEME;
    applyTheme(this.host, key);
    this.withOrb((orb) => orb.setColors(themeStops(key, this.isDark())));
    this.theme = key;
    for (const d of this.popEl.querySelectorAll<HTMLElement>('.dot[data-theme]')) d.setAttribute('aria-pressed', String(d.dataset.theme === key));
  }

  setToggles(t: OpenIdiomBarToggles): void {
    if (this.dead || !t) return;
    if (t.handsFree != null) {
      this.handsBtn?.setAttribute('aria-pressed', String(!!t.handsFree));
      this.free = !!t.handsFree;
      this.showMic();
    }
    if (t.onDevice != null && this.deviceBtn) {
      this.deviceBtn.hidden = false;
      this.deviceBtn.setAttribute('aria-pressed', String(!!t.onDevice));
    }
    if (t.voice != null) this.voiceBtn?.setAttribute('aria-pressed', String(!!t.voice));
  }

  /** Whether there is anything to point at now. */
  canPoint(on: boolean): void {
    if (this.dead || !this.pointBtn) return;
    this.pointBtn.hidden = !on;
    if (!on && (this.pointing || this.about)) this.dropPoint();
  }

  /** The person is picking something on the page. on: what the keyboard has reached, when it is the keyboard. */
  setPointing(pointing: boolean, on = ''): void {
    if (this.dead) return;
    const was = this.pointing;
    this.pointing = pointing;
    this.pointText = clip(on, 120);
    if (pointing && !was) {
      this.setPop(null);
      this.setAbout(null);
      this.wake();
      this.pinned = true;
      if (!this.isOpen) this.setOpen(true);
      this.field = false;
      this.form.inert = true;
      this.parkFocus();
    }
    this.cancelBtn.hidden = !pointing;
    this.paint();
  }

  /** What was picked. It sits in the pill as a chip, and the next ask is about it. Null takes it out. */
  setAbout(about: OpenIdiomBarAbout | null): void {
    if (this.dead || (!about && !this.about)) return;
    const all = (about?.all ?? []).map((t) => clip(t, 200));
    this.about = about && { kind: about.kind, text: all.length > 1 ? all.join(' and ') : clip(about.text, 200), all };
    this.aboutEl.hidden = !this.about;
    // Two fit side by side. More than that are counted.
    this.aboutWords.replaceChildren(...(all.length === 2 ? [el('span', '', all[0]), ' + ', el('span', '', all[1])] : [all.length > 2 ? `${all.length} things` : this.about?.text ?? '']));
    this.aboutWords.classList.toggle('two', all.length === 2);
    this.aboutEl.setAttribute('aria-label', this.about ? `About: ${this.about.text}. Remove` : '');
    if (this.pointBtn) this.pointBtn.title = this.about ? ANOTHER : 'Point at something';
    this.pointBtn?.setAttribute('aria-label', this.about ? ANOTHER : 'Point at something');
    this.paintChips();
    if (!this.about) { this.setField(this.field); return; }
    this.pinned = true;
    this.wake();
    this.setOpen(true);
    this.setField(true);
    // On a phone the keyboard would cover what was just pointed at, and the suggestions need none.
    if (!this.touch()) this.box.focus({ preventScroll: true });
  }

  private dropPoint(): void {
    if (this.pointing) this.setPointing(false);
    this.setAbout(null);
    this.emit('point', false);
  }

  /** Opens the bar and keeps it open until Esc, a click outside or an ask. */
  open(focus = false): void {
    if (this.dead) return;
    this.pinned = true;
    this.wake();
    this.setOpen(true);
    this.setField(true);
    if (focus) this.box.focus({ preventScroll: true });
  }

  close(): void {
    if (this.dead) return;
    this.pinned = false;
    this.setOpen(false);
  }

  orbBox(): Box {
    const r = this.orb.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  /** Where an open card is, so the page can move what it is about out from under it. */
  cardBox(): Box | null {
    if (this.dead || this.cardEl.hidden) return null;
    const r = this.cardEl.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  destroy(): void {
    if (this.dead) return;
    this.answer?.(false);
    this.dead = true;
    this.dark.removeEventListener('change', this.onDark);
    this.win.removeEventListener('resize', this.onResize);
    for (const t of [this.tPop, this.tRest, this.tTip, this.tHold, this.tPressed]) this.win.clearTimeout(t);
    this.liquid.destroy();
    this.dropInks();
    this.doc.removeEventListener('keydown', this.onKeyDown);
    this.doc.removeEventListener('keyup', this.onKeyUp);
    this.doc.removeEventListener('pointerdown', this.onOutside, true);
    this.win.removeEventListener('blur', this.onWinBlur);
    for (const [type, fn] of this.rootListeners) this.root.removeEventListener(type, fn);
    this.win.clearTimeout(this.tOpen);
    this.win.clearTimeout(this.tClose);
    this.endLine();
    this.dropOrb();
    this.subs.clear();
    this.root.replaceChildren();
    if (!this.marked) this.host.removeAttribute('data-openidiom-ui');
    this.host.removeAttribute('data-openidiom-pos');
    this.host.removeAttribute('data-openidiom-scheme');
    for (const p of ['g1', 'g2', 'g3', 'accent', 'reverse', 'wash', 'mark']) this.host.style.removeProperty(`--openidiom-${p}`);
    if (!this.host.getAttribute('style')) this.host.removeAttribute('style');
  }

  /* ---- building ---- */

  private build(f: OpenIdiomBarFeatures): void {
    const { dock, shell, row, orb, cap, more, box, base, gear, form } = this;

    shell.classList.add('sf');
    this.cardEl.hidden = true;
    this.cardEl.setAttribute('role', 'alertdialog');
    this.cardEl.setAttribute('aria-labelledby', 'by title');
    this.cardEl.setAttribute('aria-describedby', 'detail note');
    this.cBy.id = 'by';
    this.cTitle.id = 'title';
    this.cDetail.id = 'detail';
    this.cNote.id = 'note';
    const acts = el('div', 'acts');
    // Decline comes first, so it is the first stop for the Tab key and the one that gets the focus.
    for (const b of [this.noBtn, this.yesBtn]) {
      b.type = 'button';
      acts.append(b);
    }
    this.noBtn.addEventListener('click', () => this.settle(false));
    this.wireYes();
    this.cardEl.append(this.artEl, this.cBy, this.cTitle, this.cDetail, this.cNote, acts);

    this.hiEl.hidden = true;
    this.hiEl.setAttribute('role', 'group');
    this.hiEl.setAttribute('aria-label', `Getting started with ${this.name}`);

    orb.type = 'button';
    orb.setAttribute('aria-controls', 'more');
    orb.setAttribute('aria-describedby', 'mode');
    this.modeEl.id = 'mode';
    orb.append(el('span', 'fb'));
    for (const type of ['blur', 'keydown']) orb.addEventListener(type, () => { delete orb.dataset.quiet; });
    orb.addEventListener('click', () => { if (this.pointing) this.stopPointing(); else if (this.isOpen && this.pinned) this.close(); else this.open(true); });
    cap.setAttribute('aria-live', 'polite');
    this.badge.hidden = true;
    this.badge.addEventListener('click', () => this.setPop(this.pop === 'finds' ? null : 'finds', true));
    this.stopBtn.hidden = true;
    this.stopBtn.addEventListener('click', () => this.emit('stop', undefined));
    this.cancelBtn.hidden = true;
    this.cancelBtn.setAttribute('data-openidiom-cancel', '');
    this.cancelBtn.addEventListener('click', () => this.stopPointing());
    this.aboutEl.type = 'button';
    this.aboutEl.hidden = true;
    this.aboutEl.append(dotted(), this.aboutWords, icon(CROSS));
    this.aboutEl.addEventListener('click', () => { this.dropPoint(); this.box.focus({ preventScroll: true }); });
    // The whole pill is the way in.
    row.addEventListener('click', (e) => { if (!this.pointing && !(e.target as Element).closest('button,input') && !this.field) this.open(true); });

    form.noValidate = true;
    box.type = 'text';
    box.autocomplete = 'off';
    box.spellcheck = false;
    box.enterKeyHint = 'send';
    box.placeholder = this.hint;
    box.setAttribute('aria-label', `Ask ${this.name}`);
    box.addEventListener('blur', () => this.closeSoon(350));
    box.addEventListener('input', () => this.typed());
    this.sizeEl.setAttribute('aria-hidden', 'true');
    const field = el('span', 'field');
    field.append(this.sizeEl, box);
    form.append(this.aboutEl, field);
    if (f.point === true) {
      this.pointBtn = hit('pt', icon(POINT), 'Point at something');
      this.pointBtn.title = 'Point at something';
      this.pointBtn.addEventListener('click', () => this.emit('point', this.about ? 'more' : true));
      form.append(this.pointBtn);
      this.dock.classList.add('points');
    }
    if (this.micOn) {
      const vox = el('span', 'vox');
      vox.append(this.buildMic(), this.voiceMore);
      form.append(vox);
    }
    const send = hit('send', icon(SEND), 'Send');
    send.type = 'submit';
    form.append(send);
    // A script can send the form with requestSubmit(), and the browser calls that event trusted. The Enter key or
    // the click that led to it is what tells the person apart.
    for (const type of ['keydown', 'click'] as const) {
      form.addEventListener(type, (e) => {
        if (!e.isTrusted || ('key' in e && e.key !== 'Enter')) return;
        this.pressed = true;
        this.win.clearTimeout(this.tPressed);
        this.tPressed = this.win.setTimeout(() => { this.pressed = false; }, 500);
      }, true);
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); const by = this.pressed; this.pressed = false; this.submit(box.value, by); });
    row.append(orb, cap, form, this.badge, this.stopBtn, this.cancelBtn, this.modeEl);
    if (this.micOn && f.handsFree !== false) this.cancelBtn.before(this.freeBtn = this.buildTalk('fr'));
    this.showMic();
    shell.append(row);

    this.chipsEl.setAttribute('role', 'group');
    this.chipsEl.setAttribute('aria-label', 'Suggestions');
    more.id = 'more';
    more.append(this.chipsEl);

    gear.type = 'button';
    gear.append(icon(GEAR));
    gear.setAttribute('aria-label', 'Settings');
    gear.setAttribute('aria-expanded', 'false');
    gear.addEventListener('click', () => this.setPop('list', true));
    // It opens on a hover too, and folds again when the pointer leaves without a click.
    gear.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'touch') return;
      this.win.clearTimeout(this.tPop);
      this.tPop = this.win.setTimeout(() => { if (!this.pop && this.hover) this.setPop('list'); }, 120);
    });
    gear.addEventListener('pointerleave', () => this.win.clearTimeout(this.tPop));
    this.slot.append(gear);

    const list = this.listEl;
    const talk = this.voiceEl;
    if (f.handsFree !== false && this.micOn) talk.append(this.handsBtn = this.buildToggle('Hands-free', MIC, 'handsFree'));
    if (this.micOn) {
      talk.append(this.deviceBtn = this.buildToggle('Listen on device', DEVICE, 'onDevice'));
      this.deviceBtn.title = 'Your voice never leaves this device';
      this.deviceBtn.hidden = true;
    }
    if (f.voice !== false) talk.append(this.voiceBtn = this.buildToggle('Voice replies', VOICE, 'voice'));
    const talks = !!(this.handsBtn || this.voiceBtn);
    if (talks) list.append(this.voiceGo);
    this.voiceMore.hidden = !talks;
    this.voiceMore.setAttribute('aria-expanded', 'false');
    this.voiceMore.setAttribute('aria-controls', 'panel');
    this.voiceMore.addEventListener('click', () => this.setPop(this.pop === 'voice' ? null : 'voice', true));
    this.dock.classList.toggle('has-vo', talks && this.micOn);
    if (f.trail !== false) {
      const b = this.buildGo('trail', STEPS, 'Trail');
      // The event goes out on every press, so an extension can open its side panel instead of this list.
      b.addEventListener('click', () => this.emit('open-trail', undefined));
      list.append(b);
    }
    list.append(this.foundBtn, this.recentBtn);
    this.marksOn = f.marks === true;
    if (this.marksOn || this.themesOn) list.append(el('hr'), this.buildGo('marks', PEN, this.lookName()));
    else list.append(el('hr'));
    this.viewsBtn.hidden = true;
    list.append(this.viewsBtn);
    this.footEl.append(this.footMode, this.meterEl, this.seenEl);
    list.append(this.footEl);
    this.panelEl.hidden = true;
    this.panelEl.id = 'panel';
    gear.setAttribute('aria-controls', 'panel');
    this.panelEl.setAttribute('role', 'group');
    this.panelEl.append(list, this.popEl);
    this.panelEl.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') this.win.clearTimeout(this.tPop); });
    this.panelEl.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch' || this.popPinned) return;
      this.tPop = this.win.setTimeout(() => { if (this.pop === 'list' && !this.popPinned) this.setPop(null); }, 320);
    });

    this.statusEl.setAttribute('role', 'status');
    this.infoEl.hidden = true;
    this.infoEl.append(this.statusEl);

    base.append(shell, this.slot, this.panelEl);
    dock.append(this.infoEl, this.cardEl, this.hiEl, more, base);

    for (const surface of [base, more, this.cardEl]) {
      surface.addEventListener('pointerenter', (e) => this.onEnter(e, surface === base));
      surface.addEventListener('pointerleave', (e) => this.onLeave(e, surface === base));
    }
    for (const [type, fn] of this.rootListeners) this.root.addEventListener(type, fn);
  }

  /**
   * One press approves, except for what cannot be undone: that button is held down until it is full. A press
   * that a screen reader or a switch makes has no length, so it counts as it is. A press that a script on the
   * page makes is not the person's, and the browser marks it as such (isTrusted), so it does nothing.
   */
  private wireYes(): void {
    const b = this.yesBtn;
    b.style.setProperty('--hold', `${HOLD_MS}ms`);
    const down = (e: Event): void => {
      if (!e.isTrusted || !this.face?.hold || b.classList.contains('down')) return;
      b.classList.add('down');
      this.art?.push(true);
      this.win.clearTimeout(this.tHold);
      this.tHold = this.win.setTimeout(() => { b.classList.remove('down'); this.settle(true); }, HOLD_MS);
    };
    const up = (): void => {
      this.win.clearTimeout(this.tHold);
      b.classList.remove('down');
      this.art?.push(false);
    };
    b.addEventListener('pointerdown', (e) => { if (!e.button) down(e); });
    for (const name of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) b.addEventListener(name, up);
    b.addEventListener('keydown', (e) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      if (!this.face?.hold) return;
      e.preventDefault();
      if (!e.repeat) down(e);
    });
    b.addEventListener('keyup', (e) => { if (this.face?.hold && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); up(); } });
    // The keys were kept from clicking above, so a click with no pointer behind it is assistive.
    b.addEventListener('click', (e) => { if (e.isTrusted && (!this.face?.hold || e.detail === 0)) this.settle(true); });
    b.addEventListener('contextmenu', (e) => { if (this.face?.hold) e.preventDefault(); });
  }

  /** On the shadow root, which outlives the bar on its host, so destroy() takes them off again. */
  private readonly rootListeners: [string, (e: Event) => void][] = [
    // Keys typed in the bar are handled here and go no further, or the page's own shortcuts would fire while the person types.
    ['keydown', (e) => { this.onKeyDown(e as KeyboardEvent); e.stopPropagation(); }],
    ['keyup', (e) => { this.onKeyUp(e as KeyboardEvent); e.stopPropagation(); }],
    ['keypress', (e) => e.stopPropagation()],
  ];

  private buildMic(): HTMLButtonElement {
    return this.micBtn = this.buildTalk('mic');
  }

  private buildTalk(cls: string): HTMLButtonElement {
    const b = hit(cls, icon(MIC));
    if (this.chord) b.setAttribute('aria-keyshortcuts', this.chord.aria);
    b.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch { /* the hold still ends on pointerup */ }
      this.setMic(true);
    });
    for (const name of ['pointerup', 'pointercancel', 'blur']) b.addEventListener(name, () => { if (!this.holding) this.setMic(false); });
    b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); this.setMic(true); } });
    b.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.setMic(false); } });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }

  private buildToggle(label: string, face: string, key: keyof OpenIdiomBarToggles): HTMLButtonElement {
    const b = el('button', 'tg');
    b.type = 'button';
    b.append(icon(face), el('span', '', label), el('i', 'sw'));
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      const on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      this.popPinned = true;
      this.emit('toggle', { [key]: on });
    });
    return b;
  }

  private buildGo(to: Panel, face: string, label: string): HTMLButtonElement {
    const b = el('button', `go ${to}`);
    b.type = 'button';
    const next = icon(RIGHT);
    next.classList.add('nx');
    b.append(icon(face), el('span', '', label), el('small'), next);
    b.addEventListener('click', () => this.setPop(to, true));
    return b;
  }

  private picks(name: string, dots: HTMLElement): HTMLElement {
    const row = el('div', 'pick');
    row.append(el('b', '', name), dots);
    return row;
  }

  /** What the marks are drawn with. It has nothing to do with the color of the orb. */
  private buildInks(tiles: HTMLElement): HTMLElement {
    const dots = el('div', 'dots');
    dots.setAttribute('role', 'group');
    dots.setAttribute('aria-label', 'Ink');
    const show = (): void => {
      const now = INKS[this.look.ink];
      tiles.style.setProperty('--ink-s', now.stroke);
      tiles.style.setProperty('--ink-f', now.fill);
      for (const d of dots.querySelectorAll<HTMLElement>('.dot')) d.setAttribute('aria-pressed', String(d.dataset.ink === this.look.ink));
    };
    for (const [id, ink] of Object.entries(INKS) as [InkId, (typeof INKS)[InkId]][]) {
      const nib = el('i', 'nib');
      nib.style.setProperty('--s', ink.stroke);
      nib.style.setProperty('--f', ink.fill);
      const b = hit('dot', nib, `${ink.name} ink`);
      b.title = ink.name;
      b.dataset.ink = id;
      b.addEventListener('click', () => { this.look.ink = id; show(); this.emit('look', { ink: id }); });
      dots.append(b);
    }
    show();
    return this.picks('Ink', dots);
  }

  /** Each color is the orb in that color, not a plain ball. */
  private buildDots(): HTMLElement {
    const dots = el('div', 'dots');
    dots.setAttribute('role', 'group');
    dots.setAttribute('aria-label', 'Color');
    for (const [id, theme] of Object.entries(THEMES)) {
      const face = el('canvas');
      const b = hit('dot', face, `${theme.name} theme`);
      b.title = theme.name;
      b.dataset.theme = id;
      b.setAttribute('aria-pressed', String(id === this.theme));
      try {
        const orb = new OrbEngine(face, { size: 28, colors: themeStops(id, this.isDark()) });
        orb.start();
        this.inks.push(orb);
      } catch {
        face.replaceWith(el('span', 'fb'));
      }
      b.addEventListener('click', () => { this.setTheme(id); this.emit('theme', id); });
      dots.append(b);
    }
    return dots;
  }

  private dropInks(): void {
    for (const orb of this.inks.splice(0)) try { orb.destroy(); } catch { /* it is going away either way */ }
  }

  /** The canvas orb goes over the plain gradient one. If it cannot start, the gradient orb stays and the bar works the same. */
  private mountOrb(): void {
    const canvas = el('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    this.orb.append(canvas);
    try {
      if (!canvas.getContext('2d')) throw new Error('no 2d canvas');
      this.engine = new OrbEngine(canvas, { size: 48 });
      this.engine.start();
      this.dock.classList.add('live');
    } catch {
      this.engine = null;
      canvas.remove();
    }
  }

  private withOrb(fn: (orb: OrbEngine) => void): void {
    if (!this.engine) return;
    try { fn(this.engine); } catch { this.dropOrb(); }
  }

  private dropOrb(): void {
    try { this.engine?.destroy(); } catch { /* it is going away either way */ }
    this.engine = null;
    this.dock.classList.remove('live');
  }

  /* ---- drawing ---- */

  private touch(): boolean {
    return !!this.win.matchMedia?.('(hover: none)').matches;
  }

  private reduced(): boolean {
    return !!this.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }

  /**
   * Two lines, as in the design: what the person asked, small, over what Open Idiom says, large.
   * With nothing said yet the person's words are the large line. While a card is open the small line asks for their say-so.
   */
  private paint(): void {
    const { line, card } = this;
    const heard = (cls: string): HTMLElement => {
      const box = el('span', cls);
      const s = el('span', this.heardFinal ? 'heard final' : 'heard', this.heardText);
      // Half-heard words change many times a second. A screen reader gets the settled phrase only.
      if (!this.heardFinal) s.setAttribute('aria-hidden', 'true');
      box.append(s);
      return box;
    };
    let kicker: HTMLElement | null = null;
    let main: HTMLElement;
    if (this.pointing) {
      kicker = el('span', 'k', 'Point');
      main = el('span', 'm', this.pointText || `${this.touch() ? 'Tap' : 'Click'} what you mean`);
    } else if (line) {
      line.els = line.words.map((w, i) => el('span', i < line.said ? 'w on' : 'w', i < line.words.length - 1 ? `${w} ` : w));
      main = el('span', 'm');
      main.append(...line.els);
      if (card) kicker = el('span', 'k need', NEED);
      else if (this.heardText) kicker = heard('k');
    } else if (card) {
      main = el('span', 'm need', NEED);
      if (this.heardText) kicker = heard('k');
    } else if (this.heardText) {
      main = heard('m');
      if (this.askedOf) kicker = el('span', 'k', this.askedOf);
    } else {
      const [a, b] = this.hi ? (this.hi.step ? HELLO[this.hi.step]! : [this.name, HELLO[0]![1]]) : ['', ''];
      if (a) kicker = el('span', 'k', a);
      main = el('span', 'm', b);
    }
    if (this.mode && !this.pointing && (line || card || this.heardText)) {
      // Read to a screen reader once, from the orb, and not again with every line.
      const tag = el('span', 'mode', this.mode);
      tag.setAttribute('aria-hidden', 'true');
      kicker ??= el('span', 'k');
      const rest = [...kicker.childNodes].map((n) => { const s = el('span'); s.append(n); return s; });
      kicker.replaceChildren(tag, ...rest);
    }
    this.cap.replaceChildren(...(kicker ? [kicker, main] : [main]));
    this.dock.dataset.talk = String(!!(line || card || this.heardText));
    if (line?.rolled) this.roll(line);
    this.show();
  }

  /** What the pill holds now: words to read, the field, or the orb alone. */
  /** Focus rests on the orb when the field goes. It gets a ring from the next key, not from having typed. */
  private parkFocus(): void {
    this.orb.dataset.quiet = '';
    this.orb.focus({ preventScroll: true });
  }

  private show(): void {
    const talk = !!(this.line || this.card || this.heardText);
    const typed = this.field && !!this.box.value;
    const what = this.pointing ? 'cap' : this.field && this.isOpen ? 'field' : (talk && !this.resting) || this.hi ? 'cap' : 'none';
    const free = !this.face && !this.hi && !this.pop;
    const d = this.dock.dataset;
    if (what !== 'field' && this.form.contains(this.root.activeElement)) this.parkFocus();
    // Suggestions belong to the empty field, and go once there are words in its place.
    if (!(what === 'field' && free && !typed)) this.leave(this.more);
    d.show = what;
    d.typed = String(typed);
    d.busy = String(this.busy());
    d.more = String(what === 'field' && free && !typed && !this.chipsEl.hidden);
    d.gear = String(this.isOpen && !this.face && !this.hi && !typed && !this.pointing);
    d.point = String(this.pointing);
    d.about = String(!!this.about);
    this.gear.hidden = !!this.pop;
    this.sizeEl.textContent = this.box.value || this.box.placeholder;
    this.flow();
  }

  /** Every surface on screen, for the liquid between them. */
  private surfaces(): Record<string, HTMLElement> {
    const d = this.dock.dataset;
    const out: Record<string, HTMLElement> = { pill: this.shell };
    if (!this.infoEl.hidden) out.tip = this.infoEl;
    if (!this.cardEl.hidden) out.card = this.cardEl;
    if (!this.hiEl.hidden) out.card = this.hiEl;
    if (d.more === 'true') [...this.chipsEl.children].forEach((c, i) => { out[`chip${i}`] = c as HTMLElement; });
    // The panel is the settings drop itself, grown.
    if (!this.panelEl.hidden) out.gear = this.panelEl;
    else if (d.gear === 'true') out.gear = this.gear;
    return out;
  }

  private flow(): void {
    if (this.dead || !this.liquid) return;
    this.liquid.to(this.surfaces());
  }

  /** On a dark surface the orb takes its lighter color. */
  private onDark = (): void => {
    this.setTheme(this.theme);
    if (this.pop === 'marks') this.paintPop();
  };

  private onResize = (): void => {
    if (this.pop) this.placePanel();
    this.liquid.reset(this.surfaces());
  };

  /** Something new to show: the pill opens up again, and stays that way for a while after it is done. */
  private wake(): void {
    this.win.clearTimeout(this.tRest);
    this.resting = false;
  }

  private restSoon(): void {
    this.win.clearTimeout(this.tRest);
    if (this.resting || this.card || this.busy() || this.shown === 'listening') return;
    this.tRest = this.win.setTimeout(() => {
      if (this.over || this.pop || this.pointing) { this.restSoon(); return; }
      this.resting = true;
      this.show();
    }, REST_MS);
  }

  private setField(on: boolean): void {
    this.field = on;
    this.form.inert = !on;
    if (!on) this.prefix = '';
    if (!this.prefix) this.box.placeholder = this.about ? (this.about.all?.length ? 'Ask about these' : 'Ask about this') : this.hint;
    this.show();
  }

  private typed(): void {
    // Typing is the way out of the settings and of the first steps.
    if (this.box.value && this.pop) this.setPop(null);
    if (this.box.value && this.hi && this.hi.step < 2) this.endHello();
    this.show();
  }

  /* ---- first use ---- */

  private hello(step: 0 | 1 | 2 | 3): void {
    const { hi, hiEl } = this;
    if (!hi) return;
    hi.step = step;
    const had = hiEl.contains(this.root.activeElement);
    const at = el('span', 'at');
    at.setAttribute('role', 'img');
    at.setAttribute('aria-label', `Step ${Math.min(3, step + 1)} of 3`);
    for (let i = 0; i < 3; i++) at.append(el('i', i === (step === 3 ? 2 : step) ? 'on' : ''));
    const press = (label: string, cls: string, run: () => void): HTMLButtonElement => {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', run);
      return b;
    };
    const skip = press('Skip', 'quiet', () => this.endHello());
    const row = el('div', 'row2');
    hiEl.hidden = step === 2;
    if (step === 0) {
      const go = el('span');
      go.append(skip, press('Try it', 'act solid', () => this.hello(1)));
      row.append(at, go);
      hiEl.replaceChildren(el('strong', 'title', 'Ask, and I will show you where'), el('span', 'detail', 'It takes one try to get it.'), row);
    } else if (step === 1) {
      const how = el('div', 'how');
      if (this.chord && !this.touch()) {
        how.append('Hold ');
        for (const k of keysOf(this.chord)) how.append(el('kbd', '', k));
        how.append(' and say this, or tap it');
      } else how.append('Tap this to try it');
      row.append(at, skip);
      hiEl.replaceChildren(how, press(hi.ask, 'try', () => this.submit(hi.ask, false)), row);
    } else if (step === 3) {
      const art = el('div', 'art');
      art.append(picture('wait').el);
      row.append(at, press('Got it', 'act solid', () => this.endHello()));
      hiEl.replaceChildren(art, el('strong', 'title', 'Nothing changes until you say so'), row);
      this.endLine();
      this.heardText = '';
    }
    if (had && !hiEl.hidden) hiEl.querySelector<HTMLElement>('.act.solid,.try')?.focus({ preventScroll: true });
    this.paint();
  }

  private endHello(): void {
    if (!this.hi) return;
    this.leave(this.hiEl);
    this.hi = null;
    this.hiEl.hidden = true;
    this.paint();
    this.emit('welcomed', undefined);
  }

  private roll(line: Line): void {
    const word = line.els[line.said - 1];
    const box = word?.parentElement;
    if (!word || !box) return;
    const lh = parseFloat(this.win.getComputedStyle(box).lineHeight) || 21;
    const row = Math.round((word.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop) / lh);
    if (row < 3 && !line.rolled) return;
    line.rolled = true;
    box.classList.add('roll');
    box.scrollTop = Math.max(0, row - 2) * lh;
  }

  /** The orb and the Stop button follow the state, with two exceptions: an open card always asks, and a line still filling is still speaking. */
  private sync(): void {
    const s: OrbState = this.card ? 'ask'
      : this.pointing ? 'pointing'
        : this.state === 'idle' && this.line && !this.line.done ? 'speaking'
          : this.building && this.state === 'thinking' ? 'building' : this.state;
    if (s !== this.shown) {
      this.shown = s;
      this.dock.dataset.state = s;
      this.withOrb((orb) => orb.setState(s));
    }
    if (!this.busy()) this.leave(this.stopBtn);
    if (this.stopBtn.hidden === this.busy()) {
      this.stopBtn.hidden = !this.busy();
      this.show();
    }
    this.restSoon();
  }

  private busy(): boolean {
    return this.shown === 'thinking' || this.shown === 'building' || this.shown === 'going' || this.shown === 'speaking';
  }

  private endLine(): void {
    if (this.line) this.win.clearTimeout(this.line.timer);
    this.line = null;
  }

  private paintInfo(): void {
    this.meterEl.hidden = !this.meterEl.textContent;
    this.footMode.hidden = !this.mode;
    this.seenEl.hidden = !this.seenEl.textContent;
    this.footEl.hidden = this.meterEl.hidden && this.footMode.hidden && this.seenEl.hidden;
  }

  private paintFinds(): void {
    const n = this.finds.length;
    this.badge.hidden = !n;
    (this.badge.firstElementChild as HTMLElement).textContent = String(n);
    this.badge.setAttribute('aria-label', `${n} finding${n === 1 ? '' : 's'}`);
    this.foundBtn.hidden = !n;
    this.foundBtn.querySelector('small')!.textContent = n ? String(n) : '';
    if (this.pop === 'finds') this.paintPop();
    this.flow();
  }

  private setPop(pop: Panel | null, pinned = false): void {
    if (pop === null && this.pop === null) return;
    const was = this.pop;
    const had = this.panelEl.contains(this.root.activeElement) || this.root.activeElement === this.gear;
    this.win.clearTimeout(this.tPop);
    if (was === 'replay' && pop !== 'replay') this.emit('replay', { do: 'close' });
    this.pop = pop;
    this.popPinned = pop !== null && (pinned || this.popPinned);
    this.viewOpen = this.viewNaming = '';
    this.viewGone = null;
    if (pop === 'replay') this.emit('replay', { do: 'open' });
    // Away from what is about to go, which would drop the focus on the page's root.
    if (pop === null && had) this.leave(this.panelEl);
    this.paintPop();
    this.show();
    if (pop) this.placePanel();
    this.flow();
    if (!had) return;
    if (pop === null) (this.gear.checkVisibility?.() === false ? this.orb : this.gear).focus({ preventScroll: true });
    else this.panelEl.querySelector<HTMLElement>('button:not([hidden])')?.focus({ preventScroll: true });
  }

  /** Beside the pill where there is room for it, else over it. Always whole on the screen. */
  private placePanel(): void {
    const p = this.panelEl;
    p.style.left = p.style.bottom = '';
    const base = this.base.getBoundingClientRect();
    const slot = this.slot.getBoundingClientRect();
    const width = p.offsetWidth;
    const right = this.doc.documentElement.clientWidth - 12;
    if (slot.width && slot.left + width <= right) p.style.left = `${slot.left - base.left}px`;
    else {
      p.style.left = `${Math.max(12, Math.min(right - width, base.left + base.width / 2 - width / 2)) - base.left}px`;
      p.style.bottom = `${base.height + 10}px`;
    }
  }

  private paintPop(): void {
    const { pop, popEl } = this;
    this.panelEl.hidden = !pop;
    this.dock.dataset.pop = String(!!pop);
    this.gear.setAttribute('aria-expanded', String(!!pop));
    this.badge.setAttribute('aria-expanded', String(pop === 'finds'));
    this.voiceMore.setAttribute('aria-expanded', String(pop === 'voice'));
    this.listEl.hidden = pop !== 'list';
    popEl.hidden = !pop || pop === 'list';
    this.dropInks();
    if (!pop) { popEl.replaceChildren(); return; }
    const name = pop === 'marks' ? this.lookName() : PANEL_NAMES[pop];
    this.panelEl.dataset.kind = pop;
    this.panelEl.setAttribute('aria-label', name);
    if (pop === 'list') { popEl.replaceChildren(); return; }
    const had = popEl.contains(this.root.activeElement);
    const head = el('div', 'pop-h');
    const back = hit('ib', icon(LEFT), 'Back');
    back.addEventListener('click', () => this.setPop(pop === 'replay' ? 'trail' : 'list', true));
    head.append(back, el('span', '', name));
    const list = (rows: HTMLElement[], none: string): HTMLElement => {
      if (!rows.length) return el('p', 'none', none);
      const ol = el('ol', 'pop-l');
      ol.setAttribute('role', 'list');
      ol.append(...rows);
      return ol;
    };
    const body: HTMLElement[] = [];
    if (pop === 'finds') body.push(list(this.finds.map((f) => this.findRow(f)), 'Nothing yet.'));
    else if (pop === 'recent') body.push(list(this.recent.map((r) => this.recentRow(r)), 'Nothing yet.'));
    else if (pop === 'voice') body.push(this.voiceEl);
    else if (pop === 'trail') {
      body.push(list(this.steps.map((e) => {
        const li = el('li', stepWarn(e) ? 'step warn' : 'step');
        li.append(el('span', '', stepText(e)), el('span', '', stepTime(e.ms)));
        return li;
      }), 'Ask something first. Each step shows up here.'));
      if (this.steps.length && this.sum) body.push(el('p', 'sum', this.sum));
      if (this.replayNow) {
        const b = el('button', 'wide');
        b.type = 'button';
        b.append(icon(AGAIN), 'Watch it again');
        b.addEventListener('click', () => this.setPop('replay', true));
        body.push(b);
      }
    } else if (pop === 'marks') body.push(...this.marksBody());
    else if (pop === 'views') body.push(...this.viewsBody());
    else body.push(this.replayBody());
    popEl.replaceChildren(head, ...body);
    if (pop === 'replay') this.paintReplay();
    if (had && !popEl.contains(this.root.activeElement)) back.focus({ preventScroll: true });
    this.flow();
  }

  private lookName(): string {
    return !this.marksOn ? 'Color' : this.themesOn ? 'Color and ink' : PANEL_NAMES.marks;
  }

  private marksBody(): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (this.themesOn) out.push(this.picks('Orb', this.buildDots()));
    if (this.marksOn) {
      loadHand(this.doc);
      const tiles = el('div', 'tiles');
      tiles.setAttribute('role', 'radiogroup');
      tiles.setAttribute('aria-label', 'Mark style');
      for (const style of MARK_STYLES) {
        const b = el('button', 'ti');
        b.type = 'button';
        b.dataset.style = style;
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(style === this.look.style));
        b.title = MARK_TITLES[style] ?? MARK_NAMES[style];
        b.setAttribute('aria-label', b.title);
        b.append(markSample(style), MARK_NAMES[style]);
        b.addEventListener('click', () => {
          this.look.style = style;
          for (const t of tiles.querySelectorAll<HTMLElement>('[data-style]')) t.setAttribute('aria-checked', String(t.dataset.style === style));
          this.emit('look', { style });
        });
        tiles.append(b);
      }
      out.push(tiles, this.buildInks(tiles));
      const note = el('button', 'tg notes');
      note.type = 'button';
      note.append(icon(PEN), el('span', '', 'Handwritten notes'), el('i', 'sw'));
      note.setAttribute('aria-pressed', String(this.look.note));
      note.addEventListener('click', () => {
        this.look.note = !this.look.note;
        note.setAttribute('aria-pressed', String(this.look.note));
        this.emit('look', { note: this.look.note });
      });
      out.push(note);
    }
    return out;
  }

  private viewsBody(): HTMLElement[] {
    const views = this.views ?? [];
    const press = (label: string, cls: string, run: () => void): HTMLButtonElement => {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', run);
      return b;
    };
    const rows = views.map((v, i) => {
      const li = el('li');
      const row = el('div', 'vrow');
      if (this.viewNaming === v.id) {
        const name = el('input', 'vname');
        name.value = v.title;
        name.maxLength = 80;
        name.setAttribute('aria-label', 'Name of this view');
        const keep = (): void => {
          if (this.viewNaming !== v.id) return;
          this.viewNaming = this.viewOpen = '';
          const title = clip(name.value, 80);
          const had = this.root.activeElement === name;
          if (title && title !== v.title) this.emit('view', { do: 'rename', id: v.id, title });
          this.paintPop();
          if (had) this.popEl.querySelectorAll<HTMLElement>('.vrow .go')[i]?.focus({ preventScroll: true });
        };
        name.addEventListener('blur', keep);
        name.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          // The key ends here. Left alone, it would go on to press whatever takes the focus next.
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') name.value = v.title;
          keep();
        });
        row.append(name);
        this.win.setTimeout(() => { if (name.isConnected) { name.focus({ preventScroll: true }); name.select(); } });
      } else {
        const go = el('button', 'go');
        go.type = 'button';
        go.append(icon(VIEW), el('span', '', v.title));
        if (v.changed) go.append(el('small', 'chg', `${v.changed} change${v.changed === 1 ? '' : 's'}`));
        go.addEventListener('click', () => { this.emit('view', { do: 'open', id: v.id }); this.setPop(null); this.close(); });
        const dots = hit('ib', icon(DOTS), `Change ${v.title}`);
        dots.setAttribute('aria-expanded', String(this.viewOpen === v.id));
        dots.addEventListener('click', () => { this.viewOpen = this.viewOpen === v.id ? '' : v.id; this.paintPop(); this.popEl.querySelectorAll<HTMLElement>('.vrow .ib')[i]?.focus({ preventScroll: true }); });
        row.append(go, dots);
      }
      li.append(row);
      if (this.viewOpen === v.id && this.viewNaming !== v.id) {
        const acts = el('div', 'vacts');
        const up = press('Move up', '', () => this.emit('view', { do: 'up', id: v.id }));
        up.disabled = i === 0;
        acts.append(
          press('Rename', '', () => { this.viewNaming = v.id; this.paintPop(); }),
          press('Copy', '', () => this.emit('view', { do: 'copy', id: v.id })),
          up,
          press('Remove', '', () => { this.viewGone = v; this.viewOpen = ''; this.emit('view', { do: 'remove', id: v.id }); this.paintPop(); }),
        );
        li.append(acts);
      }
      return li;
    });
    const out: HTMLElement[] = [];
    if (rows.length) {
      const ol = el('ol', 'pop-l');
      ol.setAttribute('role', 'list');
      ol.append(...rows);
      out.push(ol);
    } else if (!this.viewGone) out.push(el('p', 'none', 'Ask for a page of your own, made from what is in the app. Saved ones are kept here.'));
    const gone = this.viewGone;
    if (gone) {
      const line = el('div', 'vgone');
      line.setAttribute('role', 'status');
      line.append(el('span', '', `Removed ${gone.title}`), press('Undo', 'undo', () => { this.viewGone = null; this.emit('view', { do: 'undo', id: gone.id }); this.paintPop(); }));
      out.push(line);
    }
    out.push(press('Ask for a new one', 'wide', () => this.askForView()));
    return out;
  }

  private replayBody(): HTMLElement {
    const r = this.replayNow;
    const body = el('div', 'replay');
    if (!r) { body.append(el('p', 'none', 'Ask something first, then watch it here again.')); return body; }
    const now = el('div', 'now');
    now.setAttribute('aria-live', 'polite');
    now.append(el('b'), el('span'));
    const tl = el('div', 'tl');
    const range = el('input');
    range.type = 'range';
    range.min = '0';
    range.max = String(r.steps.length - 1);
    range.step = '1';
    range.setAttribute('aria-label', 'Place in the replay');
    range.addEventListener('input', () => this.emit('replay', { do: 'seek', at: Number(range.value) }));
    tl.append(range, el('i'), el('i'));
    r.steps.forEach((_, i) => {
      const dot = el('em');
      dot.style.left = `${r.steps.length < 2 ? 0 : (i / (r.steps.length - 1)) * 100}%`;
      tl.append(dot);
    });
    const ctl = el('div', 'ctl');
    const b = (face: string, label: string, act: OpenIdiomBarReplayEvent['do'], cls = 'ib'): HTMLButtonElement => {
      const x = hit(cls, icon(face), label);
      x.addEventListener('click', () => this.emit('replay', { do: act === 'play' && this.replayNow?.playing ? 'pause' : act }));
      return x;
    };
    const speed = el('button', 'speed');
    speed.type = 'button';
    speed.addEventListener('click', () => this.emit('replay', { do: 'speed' }));
    ctl.append(b(PREV, 'Previous step', 'prev'), b(PLAY, 'Play', 'play', 'ib main'), b(NEXT, 'Next step', 'next'), speed);
    body.append(now, tl, ctl);
    return body;
  }

  private paintReplay(): void {
    const r = this.replayNow;
    const body = this.popEl.querySelector('.replay');
    const step = r?.steps[r.at];
    if (!r || !body || !step) return;
    body.querySelector('.now b')!.textContent = step.name;
    body.querySelector('.now span')!.textContent = step.text;
    const tl = body.querySelector<HTMLElement>('.tl')!;
    const range = tl.querySelector('input')!;
    range.value = String(r.at);
    range.setAttribute('aria-valuetext', `${step.name}, ${step.text}`);
    tl.style.setProperty('--at', `${r.steps.length < 2 ? 0 : (r.at / (r.steps.length - 1)) * 100}%`);
    tl.querySelectorAll('em').forEach((d, i) => { d.className = i === r.at ? 'past here' : i < r.at ? 'past' : ''; });
    const play = body.querySelector<HTMLElement>('.main')!;
    play.setAttribute('aria-label', r.playing ? 'Pause' : 'Play');
    play.firstElementChild!.replaceChildren(icon(r.playing ? PAUSE : PLAY));
    const speed = body.querySelector<HTMLElement>('.speed')!;
    speed.textContent = `${r.speed}x`;
    speed.setAttribute('aria-label', `Speed, ${r.speed} times`);
  }

  /* ---- the card and the focus ---- */

  private showCard(face: CardFace | null): void {
    const fresh = face !== null && face.key !== this.face?.key;
    this.face = face;
    this.win.clearTimeout(this.tHold);
    this.yesBtn.classList.remove('down');
    if (!face) {
      const had = this.cardEl.contains(this.root.activeElement);
      this.cardEl.hidden = true;
      const back = this.cameFrom;
      this.cameFrom = null;
      this.show();
      if (had) this.focusBack(back);
      return;
    }
    this.cBy.textContent = face.by;
    this.cTitle.textContent = face.title;
    this.cDetail.textContent = face.detail;
    this.cNote.textContent = face.note;
    this.cDetail.hidden = !face.detail;
    this.cNote.hidden = !face.note;
    if (fresh) {
      this.art = picture(artFor(face.title, face.yes));
      this.artEl.replaceChildren(this.art.el);
    }
    this.noBtn.textContent = face.no;
    const label = el('span', '', face.hold ? `Hold to ${/^[A-Z][a-z]/.test(face.yes) ? face.yes.charAt(0).toLowerCase() + face.yes.slice(1) : face.yes}` : face.yes);
    this.yesBtn.replaceChildren(...(face.hold ? [el('span', 'fill'), label] : [label]));
    this.yesBtn.classList.toggle('hold', face.hold);
    this.cardEl.dataset.final = String(face.final);
    this.noBtn.classList.toggle('solid', face.final);
    this.yesBtn.classList.toggle('solid', !face.final);
    this.cardEl.hidden = false;
    // The card is the one thing to look at. The first steps and the settings make way for it.
    if (this.hi) this.endHello();
    if (this.pop) this.setPop(null);
    this.show();
    if (!fresh) return;
    const at = activeIn(this.doc);
    // Somebody typing keeps their place. The caption, which is a live region, tells them about the card.
    if (at === this.box ? this.box.value !== '' : matches(at, TYPING)) return;
    if (!this.cardEl.contains(at)) this.cameFrom = at;
    // Decline, because Space or Enter pressed without looking must never approve.
    this.noBtn.focus({ preventScroll: true });
  }

  private settle(yes: boolean): void {
    if (this.answer) this.answer(yes);
    else this.emit('decide', yes);
  }

  /** Back to where the person was if that is still there to go to, else the orb. Never to nowhere. */
  private focusBack(to: HTMLElement | null): void {
    to?.focus({ preventScroll: true });
    if (!to || activeIn(this.doc) !== to) this.orb.focus({ preventScroll: true });
  }

  /** Called before something is hidden: what had the focus in it hands it to the orb. */
  private leave(part: Element): void {
    const at = this.root.activeElement;
    if (at && part.contains(at)) this.parkFocus();
  }

  private recentRow(r: { ask: string; said: string }): HTMLElement {
    const li = el('li');
    const b = el('button', 'hrow');
    b.type = 'button';
    b.append(el('span', 'hq', r.ask));
    if (r.said) b.append(el('span', 'ha', r.said));
    b.addEventListener('click', (e) => this.submit(r.ask, e.isTrusted));
    li.append(b);
    return li;
  }

  private findRow(f: Finding): HTMLElement {
    const li = el('li');
    const b = el('button', 'find');
    b.type = 'button';
    const src = el('span', 'src');
    src.append(el('span', '', clip(f.page, 40)));
    if (f.receipt) {
      const mark = el('span', 'rc');
      mark.append(icon(CHECK), 'Receipt');
      src.append(mark);
    }
    b.append(el('span', 'claim', clip(f.claim, 300)), src);
    b.addEventListener('click', () => this.emit('finding-open', f));
    li.append(b);
    return li;
  }

  /* ---- open and close ---- */

  private stopPointing(): void {
    this.setPointing(false);
    this.emit('point', false);
    this.open(!this.touch());
  }

  private setOpen(open: boolean): void {
    // What was pointed at goes with the field it was picked for.
    if (!open && (this.pointing || this.about)) this.dropPoint();
    this.win.clearTimeout(this.tOpen);
    this.win.clearTimeout(this.tClose);
    this.isOpen = open;
    this.dock.dataset.open = String(open);
    // Before the fold goes inert, which would drop the focus on the page's root.
    if (!open) {
      for (const part of [this.more, this.form, this.panelEl, this.slot]) this.leave(part);
      this.setPop(null);
    }
    this.more.inert = !open;
    // Pointing at an answer keeps the answer. The field comes with a click, a key, or when there is nothing to read.
    this.field = open && (this.field || this.resting || !(this.line || this.card || this.heardText));
    this.form.inert = !this.field;
    this.orb.setAttribute('aria-expanded', String(open));
    this.orb.setAttribute('aria-label', open ? `Close ${this.name}` : `Ask ${this.name}`);
    this.show();
  }

  private closeSoon(ms: number): void {
    this.win.clearTimeout(this.tClose);
    this.tClose = this.win.setTimeout(() => {
      if (!this.isOpen || this.pinned || this.hover || this.popPinned) return;
      if (this.root.activeElement === this.box || this.box.value) return;
      this.setOpen(false);
    }, ms);
  }

  private onEnter(e: PointerEvent, onShell: boolean): void {
    if (e.pointerType === 'touch') return;
    this.hover = true;
    this.win.clearTimeout(this.tClose);
    if (!onShell) return;
    this.over = true;
    if (this.isOpen) return;
    // 140 ms, so a pointer that is only passing through does not open it.
    this.win.clearTimeout(this.tOpen);
    this.tOpen = this.win.setTimeout(() => { if (this.over && !this.isOpen) this.setOpen(true); }, 140);
  }

  private onLeave(e: PointerEvent, onShell: boolean): void {
    if (e.pointerType === 'touch') return;
    this.hover = false;
    if (onShell) { this.over = false; this.win.clearTimeout(this.tOpen); }
    this.closeSoon(650);
  }

  private onOutside = (e: Event): void => {
    if (this.host.contains(e.target as Node)) return;
    this.pinned = false;
    this.hover = false;
    this.over = false;
    this.setPop(null);
    if (this.isOpen && !this.box.value) this.setOpen(false);
    this.restSoon();
  };

  private submit(raw: string, byHand: boolean): void {
    const words = clip(raw, 2000);
    if (!words) return;
    const text = this.prefix && raw === this.box.value ? `${this.prefix}${words}` : words;
    this.prefix = '';
    this.box.value = '';
    if (this.hi && this.hi.step < 2) this.hello(2);
    this.setPop(null);
    // The ask takes it along, so it leaves the pill without being called off.
    const of = this.about?.text ?? '';
    this.setAbout(null);
    this.close();
    this.askedOf = of;
    // The person's own words stay in the pill while the answer is on its way.
    this.heard(text, true);
    this.byHand = byHand;
    this.emit('ask', text);
  }

  /* ---- keys and the microphone ---- */

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    const first = e.composedPath()[0];
    const at = first instanceof Element ? first : null;
    const mod = e.ctrlKey || e.metaKey || e.altKey;
    if (e.key === 'Escape') {
      // A dialog of the page's own that took this Escape has not said no to the card.
      if (this.face) { if (!e.defaultPrevented) { e.preventDefault(); this.settle(false); } }
      else if (this.busy()) this.emit('stop', undefined);
      else if (this.pointing) this.stopPointing();
      else if (this.pop) this.setPop(null);
      else if (this.about && this.isOpen) this.dropPoint();
      else if (this.hi) this.endHello();
      else this.close();
    } else if (e.key === '/' && !mod && !e.defaultPrevented && !matches(at, FIELD)) {
      e.preventDefault();
      this.open(true);
    } else if (this.face && !mod && !e.defaultPrevented && /^\p{L}$/u.test(e.key) && (!at || at === this.doc.body || matches(at, '.card button'))) {
      // The card says a typed word counts, and its Decline button has the focus. So a letter goes to the
      // ask box, which has the focus by the time the browser writes it, and Enter then sends the word.
      this.open(true);
    } else if (this.chord && e.code === this.chord.code) {
      const c = this.chord;
      // Repeats while held still have to be swallowed, or the page scrolls or types under the person's voice.
      if (this.holding) e.preventDefault();
      else if (!e.repeat && !e.defaultPrevented && e.altKey === c.alt && e.ctrlKey === c.ctrl && e.metaKey === c.meta && e.shiftKey === c.shift && this.mayTalk(at)) {
        e.preventDefault();
        this.holding = true;
        this.setMic(true);
      }
    }
  };

  /** Never from a field of the page's own. A key with no modifier also stays off everything Space or Enter would press. */
  private mayTalk(at: Element | null): boolean {
    if (!this.chord?.bare) return at === this.box || !matches(at, TYPING);
    return !this.face && !matches(at, TYPING) && (at === this.orb || !matches(at, PRESSED));
  }

  private onKeyUp = (e: KeyboardEvent): void => {
    const c = this.chord;
    if (!c || !this.holding) return;
    // Letting go of the modifier first ends it too.
    const mod = (c.alt && e.key === 'Alt') || (c.ctrl && e.key === 'Control') || (c.meta && e.key === 'Meta') || (c.shift && e.key === 'Shift');
    if (e.code !== c.code && !mod) return;
    e.preventDefault();
    this.holding = false;
    this.setMic(false);
  };

  private onWinBlur = (): void => {
    this.holding = false;
    this.setMic(false);
  };

  /** With hands-free on, the button shows that the microphone is open and says how to shut it. */
  private showMic(): void {
    this.dock.dataset.free = String(this.free);
    for (const b of [this.micBtn, this.freeBtn]) {
      if (!b) continue;
      b.setAttribute('aria-pressed', String(this.micDown || this.free));
      b.setAttribute('aria-label', this.free ? 'Hands-free listening' : 'Hold to talk');
      if (this.free) b.title = 'Hands-free is on. Tap to stop, or hold to talk';
      else if (this.chord) b.title = `Hold to talk (${this.chord.label})`;
      else b.removeAttribute('title');
    }
    this.flow();
  }

  private setMic(down: boolean): void {
    if (this.micDown === down) return;
    this.micDown = down;
    this.showMic();
    this.emit('mic', down);
  }

  private emit<K extends keyof OpenIdiomBarEvents>(event: K, payload: OpenIdiomBarEvents[K]): void {
    for (const fn of [...(this.subs.get(event) ?? [])]) {
      // One listener that throws must not stop the others, or leave the bar half updated.
      try { fn(payload); } catch (err) { this.win.setTimeout(() => { throw err; }); }
    }
  }
}
