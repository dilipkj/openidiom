/**
 * Stand-ins for tests, evals and demos: an app held as data with no DOM, and a provider that streams
 * scripted lines. Both are environment-free, like the rest of the engine.
 */
import type { Allowance, AppAdapter, ApprovalInfo, PlanPrompt, PlanRequest, PlanResult, Provider, RunOutcome, SavedView, ScrollCommand, TextRange } from './types.js';
/** A passage in a fixture: plain text, or an object when it needs its own id or heading. */
export type FixturePassage = string | {
    text: string;
    id?: string;
    heading?: string;
};
export interface FixtureSection {
    heading?: string;
    passages?: FixturePassage[];
}
export interface FixturePage {
    id: string;
    name?: string;
    about?: string;
    url?: string;
    aliases?: string[];
    /** Page title shown on the page. Defaults to the name. */
    title?: string;
    /** Passage id prefix, such as D for Deals. Derived from the id when missing. */
    prefix?: string;
    sections?: FixtureSection[];
    /** A page with no sections may list its passages directly. */
    passages?: FixturePassage[];
}
export interface FixtureControl {
    id: string;
    page: string;
    kind: string;
    label?: string;
    about?: string;
    intent?: string;
    options?: string[];
    risk?: string;
    value?: string;
    /** Fixed reason the control is not available. Save buttons also report "nothing has changed yet" by themselves. */
    notReady?: string;
}
/** The shape of fixtures/northbeam.json. Loosely typed so another app's JSON of the same shape loads too. */
export interface AppFixture {
    app?: string;
    today?: string;
    pages: FixturePage[];
    controls?: FixtureControl[];
}
export interface MemoryAdapterOptions {
    /** all (default): every page's passages are in each snapshot. current: only the page the person is on; the rest are listed with loaded false. */
    loadedPages?: 'all' | 'current';
    /** Page the person starts on. Default the first page. */
    page?: string;
    /** Base of the page URLs. Default https://<first word of the app>.example */
    baseUrl?: string;
    /** Wait this long inside each adapter call, like a real app. Default 0. */
    delayMs?: number;
    /** How many passages of the current page count as on screen. Default 3. */
    inView?: number;
}
export interface AdapterCall {
    fn: string;
    args: unknown[];
}
export interface MemoryMark {
    kind: 'highlight' | 'ink';
    passage: string;
    page: string;
    range: TextRange;
    /** The marked text. */
    text: string;
    note?: string;
    shape?: 'circle' | 'underline';
}
export interface MemoryAdapter extends AppAdapter {
    fill(controlId: string, value: string): Promise<void>;
    setToggle(controlId: string, on: boolean): Promise<void>;
    describe(controlId: string): Promise<ApprovalInfo>;
    run(controlId: string): Promise<RunOutcome>;
    scroll(cmd: ScrollCommand): Promise<boolean>;
    back(): Promise<boolean>;
    showView(view: SavedView): Promise<void>;
    /** Every adapter call in order, for assertions. What the person does by hand is not in it. */
    readonly calls: AdapterCall[];
    /** Highlights and ink on the page now. */
    readonly marks: MemoryMark[];
    /** Views shown through showView, oldest first. */
    readonly shown: SavedView[];
    /** Ids of the controls that ran, in order. */
    readonly ran: string[];
    /** Id of the page the person is on. */
    readonly page: string;
    /** Calls to one adapter method. */
    callsTo(fn: string): AdapterCall[];
    /** Current value of a control: field text, choice, or "on" / "off". */
    value(controlId: string): string | undefined;
    /** Current text of a passage. */
    text(passageId: string): string | undefined;
    /** The person edits a field, picks a choice or flips a switch by hand. */
    setValue(controlId: string, value: string): void;
    /** The person opens a page by hand. */
    visit(pageId: string): void;
    /** Everything back to how it was made. */
    reset(): void;
}
/**
 * An AppAdapter over an app held as data, such as fixtures/northbeam.json. No DOM. It keeps the
 * current page, control values, marks and a log of every call, so a test can drive the runner and
 * then look at exactly what happened.
 *
 * Save buttons (intent change, edit, save or update) work for real: they cover the fields and choices
 * on their page that share their id prefix (acme-save covers acme-close-date, acme-stage, acme-note),
 * say "nothing has changed yet" until one of them differs from the saved value, and on run write the new
 * values into the passage that showed the old ones (D2 for acme-save).
 */
export declare function createMemoryAdapter(fixture: AppFixture, opts?: MemoryAdapterOptions): MemoryAdapter;
/** One line of a script: raw text (prose and broken JSON are fine) or an object that is sent as JSON. */
export type ScriptLine = string | Record<string, unknown>;
export type Script = ScriptLine[] | ((req: PlanRequest, call: number) => ScriptLine[] | Promise<ScriptLine[]>);
export interface ScriptedOptions {
    /** Provider id. Default "scripted". */
    id?: string;
    /** Host checked against Policy.model_hosts. Default "scripted.test". */
    host?: string;
    model?: string;
    /** Characters per piece. Default 7, so most lines arrive split. */
    chunk?: number;
    /** Wait before each piece, in milliseconds. Default 1. */
    delayMs?: number;
    /** How the plan ends. Default "end". */
    stop?: Exclude<PlanResult['stop'], 'aborted'>;
    usage?: {
        input?: number;
        output?: number;
    };
    allowance?: Allowance;
    /** Thrown after `failAfter` lines have streamed, such as a ProviderError. */
    fail?: Error | ((req: PlanRequest, call: number) => Error | null | undefined);
    /** Lines to stream before `fail` is thrown. Default 0. */
    failAfter?: number;
}
export interface ScriptedProvider extends Provider {
    /** Every request, oldest first. */
    readonly requests: PlanRequest[];
    /** Every prompt sent, oldest first. */
    readonly prompts: PlanPrompt[];
}
/**
 * A Provider that streams the given lines in small pieces with a small delay, honours the abort
 * signal and records every request. `script` is a list of lines or a function of the request and the
 * call number (0 for the first plan), so a test can answer a second plan differently.
 */
export declare function scriptedProvider(script: Script, opts?: ScriptedOptions): ScriptedProvider;
