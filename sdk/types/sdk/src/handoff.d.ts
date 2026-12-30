/** Most rows kept from one result. Past this, the tool should be asked a narrower question. */
export declare const DATA_CAPS: {
    readonly rows: 200;
    readonly columns: 12;
    readonly cell: 160;
    readonly told: 20;
    readonly sources: 4;
    readonly ageMs: number;
};
/** Where given rows live among the pages, for the policy: "tool:hubspot-open-deals". Nobody can go there without custom views. */
export declare const TOOL_PAGE = "tool:";
export declare const isToolPage: (page: string) => boolean;
/** Rows handed over, with where they came from. */
export interface SharedData {
    /** Who gave the rows, as a person knows it: "HubSpot", "Deals sheet". */
    source: string;
    /** What the rows are: "Open deals". Default: the source. */
    title?: string;
    /** What the tool returned, in any shape rowsFrom reads. */
    data: unknown;
    /** How many rows there are in all, when `data` does not say and this is only some of them. */
    total?: number;
    /** Where a person can see the rows at their source. An https address, opened in a new tab. */
    url?: string;
    /**
     * 'page' (the default): the rows are marked where the app already shows them, in its own list, table or cards.
     * 'view': a table of their own, for when the person asked for one. Needs custom views.
     * False: they can be asked about, and nothing is shown yet.
     */
    show?: 'page' | 'view' | false;
    /** The id of the tool call. The same one a second time changes nothing, so this can be called while a chat draws itself. */
    id?: string;
    /** Gets the rows again when the person presses Refresh. Only for a call that changes nothing. */
    again?(): unknown;
}
export interface SharedResult {
    /** At least one row is marked on the page, or the rows are drawn as a view. */
    shown: boolean;
    /** Rows marked in the app's own page. */
    marked: number;
    /** Rows kept. 0 when there were none to read, or the policy keeps them out. */
    rows: number;
    /** For the assistant's model: what the person sees, and enough of the rows to answer from. */
    text: string;
}
export interface DataRows {
    columns: string[];
    rows: string[][];
    /** How many rows there are in all, when the tool said so. */
    total?: number;
}
/**
 * The rows in what a tool returned, or null when it holds none. Takes a list of objects, a list of lists
 * with the headings first, `{ columns, rows }`, a wrapper such as `{ items: [...] }`, and the JSON text of any of
 * these. Assistants put that in an envelope, and each of these is opened: an MCP tool result, an AG-UI or
 * CopilotKit result (text, or a list of text parts), an AI SDK output, a LangChain tool message with its artifact.
 */
export declare function rowsFrom(value: unknown, depth?: number): DataRows | null;
/** A row as one passage, each value beside the name of its column, so a value can be found and checked. */
export declare const rowText: (columns: string[], row: string[]) => string;
