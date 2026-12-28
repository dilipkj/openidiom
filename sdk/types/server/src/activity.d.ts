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
export type AskOutcome = 'answered' | 'changed' | 'declined' | 'blocked' | 'unanswered' | 'waiting' | 'opened' | 'handed' | 'error' | 'unfinished';
export interface ActivityAsk {
    at: string;
    /** Null when the policy does not keep the words (`trail.ask_text: false`). */
    text: string | null;
    page: string;
    outcome: AskOutcome;
    /** What was approved, declined or left waiting, by control id. */
    about: string;
    /** The rule that said no, by name. */
    rule: string;
    ms: number | null;
}
/** Paths of the activity page, wherever a proxy mounts it. */
export declare const ACTIVITY_PATH: RegExp;
export declare const MIN_PASSWORD = 12;
export declare function activityMemory(): ActivityStore;
/** Every ask in these rows, newest first. */
export declare function activityAsks(rows: ActivityRow[]): ActivityAsk[];
export declare function createActivity(opts: ActivityOptions): Activity;
