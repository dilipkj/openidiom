export interface ShareNote {
    n: number;
    /** ISO time it arrived. */
    at: string;
    /** Locked, as base64url. */
    body: string;
}
export interface ShareRecord {
    v: 1;
    id: string;
    /** sha256 of the pass and of the owner's word, as base64url. The words themselves are never stored. */
    pass: string;
    owner: string;
    /** The locked copy, as base64url. */
    body: string;
    at: string;
    /** ISO time it stops working. */
    until: string;
    notes: ShareNote[];
    /** The number the next note gets. */
    next: number;
}
/** Where shared copies are kept. `shareFiles` keeps one file for each; a store on shared storage does the same four things. */
export interface ShareStore {
    get(id: string): Promise<ShareRecord | null>;
    put(record: ShareRecord): Promise<void>;
    remove(id: string): Promise<void>;
    /** Every copy, by id and the time it ends. Read once at the start and now and then after it. */
    list(): Promise<{
        id: string;
        until: string;
    }[]>;
}
export interface SharesOptions {
    store?: ShareStore;
    /** The page a link opens, as one HTML file. The built server carries its own. */
    page?: string;
    /** How long a link may work, in days. The last one is the longest. Default 1, 7 and 30. */
    days?: number[];
    /** How many copies the server holds at once. Default 2000. */
    most?: number;
    /** How many new links one network, or one install, may make a day. Default 20. */
    perDay?: number;
    now?: () => Date;
}
/** Who is calling, worked out by the handler the way it does for /v1/plan. */
export interface ShareCall {
    caller(): Promise<{
        install: string | null;
    } | Response>;
    ip: string;
}
export interface Shares {
    /** Answers a path of its own, or null when it is somebody else's. */
    handle(req: Request, path: string, call: ShareCall): Promise<Response | null>;
}
export declare const SHARE_CAPS: {
    view: number;
    note: number;
    notes: number;
};
export declare const SHARE_ID: RegExp;
/** Paths that a person holding a link uses. The page asks from the server's own address. */
export declare const GUEST_PATH: RegExp;
/** The server build puts the page here. */
declare global {
    var __OPENIDIOM_VIEW_PAGE__: string | undefined;
}
export declare function shareMemory(): ShareStore;
/** One file for each copy, readable by this user only. Written beside the old one and renamed over it, so a crash leaves a whole file. Node only. */
export declare function shareFiles(dir: string): Promise<ShareStore>;
export declare function createShares(opts?: SharesOptions): Shares;
