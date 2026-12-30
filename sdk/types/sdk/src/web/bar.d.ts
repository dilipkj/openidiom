import type { ApprovalCard, Box, Finding, OrbState, TrailEntry } from '../types.js';
import type { InkId, MarkStyle } from './marks.js';
export interface OpenIdiomBarFeatures {
    mic?: boolean;
    handsFree?: boolean;
    voice?: boolean;
    themes?: boolean;
    trail?: boolean;
    marks?: boolean;
    point?: boolean;
}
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
export interface OpenIdiomBarNotice {
    label: string;
    title: string;
    detail: string;
    note?: string;
    yes: string;
    no: string;
}
export interface OpenIdiomBarToggles {
    handsFree?: boolean;
    voice?: boolean;
    /** Turn speech into words on this device only. The switch is there once it has been given a value. */
    onDevice?: boolean;
}
/** How marks look on the page, as this person likes them. */
export interface OpenIdiomBarLook {
    style?: MarkStyle;
    note?: boolean;
    ink?: InkId;
}
/** One saved custom view, as the settings list shows it. */
export interface OpenIdiomBarView {
    id: string;
    title: string;
    changed?: number;
}
export interface OpenIdiomBarViewEvent {
    do: 'open' | 'rename' | 'copy' | 'remove' | 'undo' | 'up' | 'down';
    id: string;
    title?: string;
}
/** What the person pointed at, as the pill shows it. */
export interface OpenIdiomBarAbout {
    text: string;
    /** several: more than one thing on the page. The last three are parts of the open custom view. */
    kind: 'figure' | 'words' | 'control' | 'several' | 'column' | 'row' | 'block';
    /** Each thing, when there is more than one. */
    all?: string[];
}
/** The last ask, step by step, for watching it again. */
export interface OpenIdiomBarReplay {
    steps: {
        name: string;
        text: string;
    }[];
    at: number;
    playing: boolean;
    speed: number;
}
export interface OpenIdiomBarReplayEvent {
    do: 'open' | 'play' | 'pause' | 'prev' | 'next' | 'seek' | 'speed' | 'close';
    at?: number;
}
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
export interface OpenIdiomBarLine {
    word(index: number): void;
    done(): void;
}
/** The pill with the live orb and caption, and the bar it opens into. A view only: it knows nothing about models, policies or the runner. */
export declare class OpenIdiomBar {
    private readonly host;
    private readonly root;
    private readonly doc;
    private readonly win;
    private readonly marked;
    private readonly micOn;
    private readonly subs;
    private engine;
    private dead;
    private readonly dock;
    private readonly shell;
    private readonly row;
    private readonly base;
    private readonly orb;
    private readonly cap;
    private readonly badge;
    private readonly stopBtn;
    private readonly more;
    private readonly form;
    private readonly box;
    private readonly sizeEl;
    private readonly chipsEl;
    private readonly modeEl;
    private readonly statusEl;
    private readonly meterEl;
    private readonly seenEl;
    private readonly infoEl;
    private readonly footEl;
    private readonly footMode;
    private readonly artEl;
    private art;
    private readonly hiEl;
    private readonly slot;
    private readonly gear;
    private readonly panelEl;
    private readonly listEl;
    private readonly voiceEl;
    private readonly voiceGo;
    private readonly voiceMore;
    private readonly cardEl;
    private readonly cBy;
    private readonly cTitle;
    private readonly cDetail;
    private readonly cNote;
    private readonly noBtn;
    private readonly yesBtn;
    private readonly popEl;
    private readonly cancelBtn;
    private readonly aboutEl;
    private readonly aboutWords;
    private pointBtn;
    private micBtn;
    /** The same button beside the words, for when they take the place of the field while hands-free is on. */
    private freeBtn;
    private free;
    private handsBtn;
    private voiceBtn;
    private deviceBtn;
    private readonly recentBtn;
    private readonly foundBtn;
    private readonly viewsBtn;
    private readonly inks;
    private readonly liquid;
    private state;
    private shown;
    private card;
    private face;
    /** Whether the ask being sent came from the person's own key or click. Read it while an `ask` event is handled. */
    byHand: boolean;
    /** The person has just pressed Enter in the ask box, or its send button. */
    private pressed;
    private tPressed;
    private answer;
    /** Where the person was when the card took the focus. */
    private cameFrom;
    private mode;
    private readonly chord;
    private line;
    private heardText;
    private heardFinal;
    private isOpen;
    private pinned;
    private hover;
    private over;
    private tOpen;
    private tClose;
    private holding;
    private micDown;
    private finds;
    private steps;
    private stepsAsk;
    private recent;
    private pop;
    /** The panel was clicked open, so it does not close when the pointer moves off it. */
    private popPinned;
    private tPop;
    private tRest;
    private tTip;
    private tHold;
    /** The answer had its time, and the pill is the orb alone again. */
    private resting;
    /** Words can be typed into the pill. */
    private field;
    private theme;
    private readonly dark;
    private readonly themesOn;
    private marksOn;
    private sum;
    private look;
    private views;
    private viewOpen;
    private viewNaming;
    private viewGone;
    private replayNow;
    /** What the next ask starts with, such as a request for a custom view. */
    private prefix;
    private building;
    /** The person is picking something on the page. */
    private pointing;
    private pointText;
    private about;
    /** What the ask on show was about, over the person's own words. */
    private askedOf;
    private chips;
    private readonly hint;
    private readonly name;
    private hi;
    constructor(host: HTMLElement, opts?: OpenIdiomBarOptions);
    on<K extends keyof OpenIdiomBarEvents>(event: K, fn: (payload: OpenIdiomBarEvents[K]) => void): () => void;
    setState(state: OrbState): void;
    /** A custom view is being made for the ask that is running. */
    setBuilding(on: boolean): void;
    setLevel(n: number): void;
    /** The person's own words. Dim while they are still talking, full ink once settled. Empty text clears the pill. */
    heard(text: string, final: boolean): void;
    say(text: string): OpenIdiomBarLine;
    /** Ends the pacing of the current line and leaves it as far as it got. */
    hush(): void;
    approval(card: ApprovalCard | null): void;
    /** Asks something before anything else happens. True for the yes button. No, Escape and closing the bar are all a no. */
    notice(n: OpenIdiomBarNotice): Promise<boolean>;
    /** What is answering, such as "Live model" or "Demo, scripted". It stays in view, in the pill and in the open bar. */
    setMode(text: string | null): void;
    finding(f: Finding): void;
    /** Keeps the last 30 entries of the current ask. An entry from another ask starts the list again, but reading ahead belongs to none and only adds a line. */
    trail(entry: TrailEntry): void;
    /** Opens the field for a custom view, so all that is left to say is what goes in it. */
    askForView(): void;
    /** Something the person should know now. It pours out over the pill, and goes back in by itself. */
    status(text: string): void;
    /** How the last ask went, in numbers. It is kept under the trail, for whoever looks. */
    summary(text: string): void;
    setMeter(text: string | null): void;
    /** What is asked goes to whoever runs the app, and the person should know. */
    setSeen(what: 'words' | 'counts' | null): void;
    /** Newest first, behind the Recent row. A click on one asks it again. */
    setHistory(items: {
        ask: string;
        said: string;
    }[]): void;
    /** The mark style and the note, as they are now. The person's own choice comes out as a look event. */
    setLook(look: OpenIdiomBarLook): void;
    /** The person's saved custom views. Null where the app has none to offer. */
    setViews(views: OpenIdiomBarView[] | null): void;
    /** The last ask, for watching again. Null while there is nothing to watch. */
    setReplay(replay: OpenIdiomBarReplay | null): void;
    /** First use, inside the pill: say what this is, try it once, and learn that nothing changes unasked. */
    welcome(ask: string): void;
    /** The tried ask was answered. */
    welcomeAnswered(): void;
    setChips(chips: string[]): void;
    /** What the person points at has suggestions of its own. */
    private paintChips;
    /** Light or dark whatever the computer is set to. 'auto' follows the computer. */
    setColorScheme(scheme: ColorScheme | undefined): void;
    /** What the bar shows now: the app's own choice, or else the computer's. */
    private isDark;
    setTheme(id: string): void;
    setToggles(t: OpenIdiomBarToggles): void;
    /** Whether there is anything to point at now. */
    canPoint(on: boolean): void;
    /** The person is picking something on the page. on: what the keyboard has reached, when it is the keyboard. */
    setPointing(pointing: boolean, on?: string): void;
    /** What was picked. It sits in the pill as a chip, and the next ask is about it. Null takes it out. */
    setAbout(about: OpenIdiomBarAbout | null): void;
    private dropPoint;
    /** Opens the bar and keeps it open until Esc, a click outside or an ask. */
    open(focus?: boolean): void;
    close(): void;
    orbBox(): Box;
    /** Where an open card is, so the page can move what it is about out from under it. */
    cardBox(): Box | null;
    destroy(): void;
    private build;
    /**
     * One press approves, except for what cannot be undone: that button is held down until it is full. A press
     * that a screen reader or a switch makes has no length, so it counts as it is. A press that a script on the
     * page makes is not the person's, and the browser marks it as such (isTrusted), so it does nothing.
     */
    private wireYes;
    /** On the shadow root, which outlives the bar on its host, so destroy() takes them off again. */
    private readonly rootListeners;
    private buildMic;
    private buildTalk;
    private buildToggle;
    private buildGo;
    private picks;
    /** What the marks are drawn with. It has nothing to do with the color of the orb. */
    private buildInks;
    /** Each color is the orb in that color, not a plain ball. */
    private buildDots;
    private dropInks;
    /** The canvas orb goes over the plain gradient one. If it cannot start, the gradient orb stays and the bar works the same. */
    private mountOrb;
    private withOrb;
    private dropOrb;
    private touch;
    private reduced;
    /**
     * Two lines, as in the design: what the person asked, small, over what Open Idiom says, large.
     * With nothing said yet the person's words are the large line. While a card is open the small line asks for their say-so.
     */
    private paint;
    /** What the pill holds now: words to read, the field, or the orb alone. */
    /** Focus rests on the orb when the field goes. It gets a ring from the next key, not from having typed. */
    private parkFocus;
    private show;
    /** Every surface on screen, for the liquid between them. */
    private surfaces;
    private flow;
    /** On a dark surface the orb takes its lighter color. */
    private onDark;
    private onResize;
    /** Something new to show: the pill opens up again, and stays that way for a while after it is done. */
    private wake;
    private restSoon;
    private setField;
    private typed;
    private hello;
    private endHello;
    private roll;
    /** The orb and the Stop button follow the state, with two exceptions: an open card always asks, and a line still filling is still speaking. */
    private sync;
    private busy;
    private endLine;
    private paintInfo;
    private paintFinds;
    private setPop;
    /** Beside the pill where there is room for it, else over it. Always whole on the screen. */
    private placePanel;
    private paintPop;
    private lookName;
    private marksBody;
    private viewsBody;
    private replayBody;
    private paintReplay;
    private showCard;
    private settle;
    /** Back to where the person was if that is still there to go to, else the orb. Never to nowhere. */
    private focusBack;
    /** Called before something is hidden: what had the focus in it hands it to the orb. */
    private leave;
    private recentRow;
    private findRow;
    private stopPointing;
    private setOpen;
    private closeSoon;
    private onEnter;
    private onLeave;
    private onOutside;
    private submit;
    private onKeyDown;
    /** Never from a field of the page's own. A key with no modifier also stays off everything Space or Enter would press. */
    private mayTalk;
    private onKeyUp;
    private onWinBlur;
    /** With hands-free on, the button shows that the microphone is open and says how to shut it. */
    private showMic;
    private setMic;
    private emit;
}
