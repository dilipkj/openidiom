import type { ControlInfo, PageInfo, Policy, PolicyInput, Snapshot, Verdict } from './types.js';
/** Frozen, so one caller cannot change the defaults for everyone else in the process. Spread or clone it to change it. */
export declare const DEFAULT_POLICY: Policy;
/**
 * Reads a policy from an object, JSON text or the YAML subset, checks every key and merges it over the
 * defaults. Unknown keys and wrong types are errors, and a policy with any error is returned as errors
 * only, so it can never be half applied.
 */
export declare function parsePolicy(input: PolicyInput): {
    ok: true;
    policy: Policy;
} | {
    ok: false;
    errors: string[];
};
/** The YAML subset, every key in a fixed order, so the same policy always gives the same text. */
export declare function stringifyPolicy(policy: Policy): string;
/**
 * Merges roles[role] over the base (lists replace, maps merge one level) and returns a policy with no roles.
 * An unknown or missing role gives the base. A base or role that does not pass the same checks as
 * parsePolicy gives a policy that is turned off, never a looser one.
 */
export declare function resolvePolicy(policy: Policy, role?: string): Policy;
/**
 * The page an app names after the #, as a path: "/billing" for "#/billing", "#!/billing" and "#billing". Rules that
 * keep something out look at it too. A rule that lets something in does not, because a link to any page can end in "#/deals".
 */
export declare function hashPath(url: unknown): string;
/** Not in never_read, and in may_read. Patterns are tried against the page id, the full URL and the URL path, and never_read against the page after the # as well. */
export declare function canRead(policy: Policy, page: {
    id: string;
    url?: string;
}): boolean;
/**
 * Masks what the policy names before any text leaves the page. Every masked character becomes a bullet,
 * so the text keeps its length and passage offsets stay valid.
 */
export declare function redactText(policy: Policy, text: string): {
    text: string;
    counts: Record<string, number>;
};
/**
 * The first page that is never read and that the ask is for: "open billing", "what's in billing", "the billing
 * page". Null when there is none. Page names are often everyday words ("which deal is missing its status
 * reports?"), so a name in passing does not count, unless `mentioned` asks for those: a name or an id anywhere.
 */
export declare function offLimitsPage(policy: Policy, snap: Snapshot, ask: string, mentioned?: boolean): PageInfo | null;
/** The pages this policy keeps from every model. The person can still open them. */
export declare function neverReadPages(policy: Policy, snap: Snapshot): PageInfo[];
/**
 * What the model may see. Passages of pages the policy does not let it read are dropped (the page stays
 * in the map with loaded: false so it can still be opened; a never_read page leaves the map). Controls
 * named in off_limits or never, controls on pages that cannot be read, and every control when the policy
 * cannot fill or press are dropped. Passage text and control values are masked.
 */
export declare function filterSnapshot(policy: Policy, snap: Snapshot): {
    snapshot: Snapshot;
    withheld: {
        pages: number;
        passages: number;
        controls: number;
    };
    /** The controls kept from the model, with the rule that kept each, for the gate. Never sent to a model. */
    withheldControls: Array<{
        id: string;
        intent?: string;
        rule: string;
    }>;
    redacted: Record<string, number>;
};
/**
 * Candidates are the control id and its intent. never blocks, click_only asks with clickOnly,
 * needs_say_so asks, and otherwise the control's own risk decides. The stricter of the policy and the
 * control wins, so a policy can tighten what a control declares and never loosen it.
 */
export declare function controlVerdict(policy: Policy, control: ControlInfo): {
    verdict: Verdict;
    clickOnly: boolean;
    rule: string;
};
/**
 * Whether a navigation may happen. Leaving the current origin is blocked while same_origin is on,
 * navigation.never blocks and navigation.needs_say_so asks. A javascript: link is never opened, whatever
 * the policy says. A page with no URL passes the origin check, and so does every page when the current
 * URL is not known.
 */
export declare function navVerdict(policy: Policy, target: PageInfo, fromUrl?: string): {
    verdict: Verdict;
    rule: string;
    reason: string;
};
/** Whether a model call may go to this host. "*" allows any host, "on-device" the browser's built-in model. */
export declare function hostAllowed(policy: Policy, host: string): boolean;
/**
 * Extension only: whether Open Idiom may run on this page. Host globs only, never the rest of the URL, so a
 * query string cannot satisfy an allow pattern. block wins, and an empty allow list allows every site
 * that is not blocked. Pages that are not http or https are never allowed.
 */
export declare function siteAllowed(policy: Policy, url: string): boolean;
