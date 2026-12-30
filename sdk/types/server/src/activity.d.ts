/** One entry of a trail, cut down to what the page shows. No names, no addresses, no page text. */
export interface ActivityRow {
    /** ISO time the server got it. */
    at: string;
    /** A random id for one visit to the page. It does not say who. */
    visit: string;
    ask: string;
    seq: number;
    type: string;
    data: Record<string, string | number | boolean>;
}
export interface ActivityStore {
    load(): Promise<ActivityRow[]>;
    append(rows: ActivityRow[]): Promise<void>;
    replace(all: ActivityRow[]): Promise<void>;
}
export interface ActivityOptions {
    /** Opens /admin. At least 12 characters. */
    password: string;
    store?: ActivityStore;
    /** Days an entry is kept. Default 7. */
    days?: number;
    /** Entries held at once. The oldest go first. Default 20,000, which is about 3,000 asks. */
    most?: number;
    now?: () => Date;
}
/** Worked out by the handler, the way it does for /v1/plan. */
export interface ActivityCall {
    caller(): Promise<unknown | Response>;
    ip: string;
    /** What the server runs with, for the page's settings. */
    settings: Record<string, unknown>;
}
export interface Activity {
    handle(req: Request, path: string, call: ActivityCall): Promise<Response>;
}
/** shown and unshown are about rows the app's own assistant handed to the page. The others are about an ask. */
export type AskOutcome = 'shown' | 'unshown' | 'answered' | 'changed' | 'declined' | 'blocked' | 'unanswered' | 'waiting' | 'opened' | 'handed' | 'error' | 'unfinished';
export interface ActivityAsk {
    at: string;
    /** Null when the policy does not keep the words (`trail.ask_text: false`), and when nobody asked. */
    text: string | null;
    page: string;
    outcome: AskOutcome;
    /** What was approved, declined or left waiting, by control id. */
    about: string;
    /** The rule that said no, by name. */
    rule: string;
    ms: number | null;
    /** Rows the app's own assistant handed to the page: where they came from, how many there are and how many were marked. */
    rows?: {
        source: string;
        of: number;
        marked: number;
    };
    /** The answer was written on the page before and brought over a page load, so no model was asked again. */
    kept?: true;
}
/** Visits, and how many ways of working each one joined up. A visit is one opening of the page, and says nothing about who. */
export interface ActivityVisits {
    opened: number;
    /** Someone asked at least once. Asks made by the app's own code are not counted. */
    asked: number;
    /** Asked, and also pointed at something, got a view, or said yes or no to a change. */
    joined: number;
    pointed: number;
    spoke: number;
    views: number;
    /** A card asked them to approve something. */
    cards: number;
    /** They said yes or no to one, and did not only walk away. */
    decided: number;
}
/** Paths of the activity page, wherever a proxy mounts it. */
export declare const ACTIVITY_PATH: RegExp;
export declare const MIN_PASSWORD = 12;
export declare function activityMemory(): ActivityStore;
/** What the visits in these rows add up to. */
export declare function activityVisits(rows: ActivityRow[]): ActivityVisits;
/** Every ask in these rows, newest first. */
export declare function activityAsks(rows: ActivityRow[]): ActivityAsk[];
/** How many times a page was read in the background before anyone opened it. */
export declare function activityAhead(rows: ActivityRow[]): number;
export declare function createActivity(opts: ActivityOptions): Activity;
