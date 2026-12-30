/**
 * Open Idiom shared contract.
 *
 * Every module in the SDK, the server, the extension and the evals codes against this file.
 * Change it only by adding. See docs/ARCHITECTURE.md for the behaviour behind each type.
 */

export const VERSION = '0.1.3';

/* ------------------------------------------------------------------ */
/* The app as Open Idiom sees it                                            */
/* ------------------------------------------------------------------ */

export interface PageInfo {
  /** Stable id the model may name in a go action. Letters, digits and hyphens. */
  id: string;
  name: string;
  /** One line on what the page holds. */
  about?: string;
  url?: string;
  /** Lower-case spoken names, for instant "open <alias>" commands. */
  aliases?: string[];
  /** True when this page's passages are part of the snapshot. False means "can go there, cannot see it yet". */
  loaded?: boolean;
  /**
   * The passages were read from a copy, before the page was opened. Parts may be missing, and an answer from
   * them is checked against the real page once it is open.
   */
  ahead?: boolean;
}

export interface Passage {
  /** Stable id scoped to the snapshot, such as P12 or D3. Upper case. */
  id: string;
  page: string;
  /** Plain text exactly as the adapter can map it back to the screen. */
  text: string;
  heading?: string;
  /** Ranking bias, never sent to the model. Positive for on-screen text, negative for navigation chrome. */
  bias?: number;
}

export type ControlKind = 'field' | 'choice' | 'toggle' | 'button';

/** runs: reversible and local. asks: stops at an approval card. clickOnly: asks, and a spoken or typed yes is refused. */
export type Risk = 'runs' | 'asks' | 'clickOnly';

export interface ControlInfo {
  id: string;
  page: string;
  kind: ControlKind;
  label: string;
  /** One line on what it does. */
  about?: string;
  /** One word the policy can name: change, send, delete, pay, filter, export ... */
  intent?: string;
  /** For a choice. */
  options?: string[];
  risk: Risk;
  /** Current value: the text of a field or choice, "on" or "off" for a toggle. */
  value?: string;
  /** When set, the control is not available right now and this says why. */
  notReady?: string;
  /** Using it only changes what of the page can be read, such as looking further down a long list. The ask is put again after it. */
  rereads?: boolean;
}

/** The thing under the person's pointer: words in a passage, or a control. */
export interface PointedAt {
  passage?: string;
  control?: string;
  /** The block of the open custom view it is in, and the column when they pointed at a heading or a cell. */
  block?: string;
  column?: string;
  /** The words pointed at, such as one figure in a row. */
  text: string;
  /** The pointer was only resting there while the person talked. It counts only if they say "this" or "that". */
  loose?: boolean;
  /** The page it was on, when the ask has since led to another one. */
  on?: Pick<PageInfo, 'id' | 'url'>;
}

/** How many things a person can point at for one ask. */
export const MAX_POINTS = 4;

/** Everything the person points at, in the order they pointed. */
export const pointsOf = (snap: Pick<Snapshot, 'point' | 'also'>): PointedAt[] => (snap.point ? [...(snap.also ?? []), snap.point] : []);

export interface Snapshot {
  /** One line describing the app, used in the planner prompt. */
  app?: string;
  /** Id of the page the person is on. */
  page: string;
  title?: string;
  url?: string;
  /** BCP 47 language of the page, when known. */
  lang?: string;
  pages: PageInfo[];
  passages: Passage[];
  controls: ControlInfo[];
  /** Ids of passages on screen right now. */
  inView?: string[];
  /** Text the person has selected, if any. */
  selection?: { passage?: string; text: string };
  /** What the person is pointing at while they ask, so "this" and "here" mean something. */
  point?: PointedAt;
  /** What they pointed at before `point`, in order, when they point at several things. "These" and "both" mean all of them. */
  also?: PointedAt[];
  /** Present when the app has slates on. `open` is the one on screen. */
  slates?: { open?: SlateOutline; notes?: SentNote[] };
}

/* ------------------------------------------------------------------ */
/* Action grammar: one JSON object per line                            */
/* ------------------------------------------------------------------ */

/** `slate` is not listed in a policy. It is a bigger view, so the policy's `view` verb covers it. */
export type Verb = 'go' | 'fill' | 'press' | 'highlight' | 'say' | 'finding' | 'ink' | 'view' | 'slate';
/** The verbs a policy lists. */
export const VERBS: Verb[] = ['go', 'fill', 'press', 'highlight', 'say', 'finding', 'ink', 'view'];

export interface GoAction { do: 'go'; page: string }
export interface FillAction { do: 'fill'; control: string; value: string }
export interface PressAction { do: 'press'; control: string; to?: 'on' | 'off' }
/** near: words beside the right place, for when the quote is in its passage more than once. */
export interface HighlightAction { do: 'highlight'; chunk: string; quote: string; note?: string; near?: string }
export interface SayAction { do: 'say'; text: string }
export interface FindingAction { do: 'finding'; chunk: string; claim: string }
export interface InkAction { do: 'ink'; shape: 'circle' | 'underline'; chunk: string; quote: string; near?: string }
export type ViewKind = 'table' | 'timeline' | 'steps' | 'checklist' | 'numbers' | 'bars' | 'cards';
export const VIEW_KINDS: ViewKind[] = ['table', 'timeline', 'steps', 'checklist', 'numbers', 'bars', 'cards'];
export interface ViewAction {
  do: 'view';
  kind: ViewKind;
  title: string;
  columns?: string[];
  rows?: { cells: string[]; chunk?: string }[];
  items?: Record<string, unknown>[];
}
export type Action =
  | GoAction | FillAction | PressAction | HighlightAction | SayAction | FindingAction | InkAction | ViewAction | SlateAction;

/* ---- slates: pages a person asks for and keeps. See slates.ts. ---- */

export type SlateKind = 'table' | 'timeline' | 'cards' | 'numbers' | 'bars' | 'list';
export const SLATE_KINDS: SlateKind[] = ['table', 'timeline', 'cards', 'numbers', 'bars', 'list'];

export interface SlateRowSpec {
  chunk: string;
  cells: string[];
  /** The other passages its cells come from, when one thing is described on several pages. */
  more?: string[];
}
/** One new column for the rows a block has already. Each cell names its row by that row's passage, and the passage the value is in. */
export interface SlateColumnSpec { name: string; cells: { row: string; chunk: string; text: string }[] }
export interface SlateBlockSpec {
  kind: SlateKind;
  title: string;
  columns: string[];
  rows: SlateRowSpec[];
  /** Column to sort by. In a change, "" takes it away. */
  sort?: string;
  desc?: boolean;
  /** Column whose values become groups. */
  group?: string;
  /** Column to add up. The app does the sum. */
  total?: string;
  /** Lay it out side to side. For a timeline or cards. */
  across?: boolean;
  /** Take half the width, so two blocks sit side by side. */
  half?: boolean;
}
/** One edit to the open slate: a new block, or a change to the block it names. */
export interface SlateChange extends Partial<SlateBlockSpec> {
  add?: SlateBlockSpec;
  /** Adds a column, or fills in the one with that name. */
  column?: SlateColumnSpec;
  /** Rows to put under the ones the block has, with the same columns. */
  append?: SlateRowSpec[];
  block?: string;
  remove?: boolean;
  hide?: string[];
  show?: string[];
  /** Keep only the rows from these passages. "all" brings every row back. */
  only?: string[] | 'all';
  move?: 'first' | 'last' | 'up' | 'down';
}
/** An answer to one of the notes the person sent, shown beside that note. */
export interface SlateReply {
  /** The number the note was sent with. */
  note: number;
  text: string;
  /** The passage the answer comes from. A figure in the answer has to be in it. */
  chunk?: string;
}
export interface SlateAction { do: 'slate'; title?: string; blocks?: SlateBlockSpec[]; change?: SlateChange[]; replies?: SlateReply[] }

/** The words on each side of a value in its passage, so the value can be read again later. */
export interface SlateLink { before: string; after: string; shape: 'date' | 'money' | 'number' | 'text' }
export interface SlateCell {
  text: string;
  /** Set when the cell was copied from its passage. Without it the words are the model's own. */
  link?: SlateLink;
  /** What it said before the last refresh. */
  was?: string;
  /** Which of the row's other passages it came from, counted from 1. Without it, the row's own. */
  from?: number;
  /** The policy now keeps that other passage from this person, so the cell is not shown. */
  hidden?: boolean;
}
export interface SlateSource {
  chunk: string;
  page: string;
  /** The words its passage starts with. A row is only ever refreshed from a passage that still starts this way. */
  lead: string;
  print: string;
}
export interface SlateRow extends SlateSource {
  cells: SlateCell[];
  /** The other passages it draws on. */
  more?: SlateSource[];
  /** gone: the passage is not there. check: it was reworded. old: its page cannot be read from here. hidden: the policy keeps it from this person. */
  state?: 'gone' | 'check' | 'old' | 'hidden';
}
export interface SlateBlock extends Omit<SlateBlockSpec, 'rows'> {
  id: string;
  rows: SlateRow[];
  hidden?: string[];
  /** Leads of the rows to show, when only some are. */
  only?: string[];
}
/** Something written beside a row, a block or the whole slate, by the person or by someone they shared it with. */
export interface SlateNote {
  id: string;
  /** The block it is about. Empty for the whole slate. */
  block: string;
  /** The row it is about, as SlateViewRow.key. */
  row?: string;
  /** What it was written beside, in the words that were there then. */
  about: string;
  text: string;
  at: string;
  /** Who wrote it, when it came in through a shared link. */
  by?: string;
  /** Its number on the shared link, so it is only taken in once. */
  from?: string;
  state: 'draft' | 'sent' | 'answered';
  reply?: { text: string; chunk?: string; page?: string };
}
/** A note as the model gets it. `about` is text from the app. `text` is the person's own, unless `from` names someone else. */
export interface SentNote {
  n: number;
  block?: string;
  passage?: string;
  about: string;
  text: string;
  from?: string;
}
export interface Slate {
  id: string;
  title: string;
  ask: string;
  at: string;
  /** When its values were last read from the app. */
  checked: string;
  blocks: SlateBlock[];
  seen: { page: string; heading: string; leads: string[] }[];
  notes?: SlateNote[];
}
/** The open slate as the model sees it: shape only, no values. */
export interface SlateOutline {
  id: string;
  title: string;
  /** The person has left it, and a change opens it again. */
  closed?: boolean;
  /** What they asked for when it was made. */
  ask?: string;
  blocks: { id: string; kind: SlateKind; title: string; columns: string[]; hidden?: string[]; sort?: string; group?: string; chunks: string[]; /** The rows on show, when some are left out. */ only?: string[] }[];
}

/** A view after the gate: text only, citations checked. */
export interface SavedView {
  id: string;
  kind: ViewKind;
  title: string;
  ask: string;
  at: string;
  columns?: string[];
  rows?: { cells: string[]; chunk?: string }[];
  items?: Record<string, string | number | undefined>[];
  /** Rows or items left out because no passage backs them. Missing when there were none. */
  leftOut?: number;
}

/* ------------------------------------------------------------------ */
/* Policy: one file                                                    */
/* ------------------------------------------------------------------ */

export interface Policy {
  version: 1;
  /** Kill switch. False stops every ask before anything is read. */
  enabled: boolean;
  /** show: point, speak and navigate only. act: may also fill fields and press controls. */
  mode: 'show' | 'act';
  /** Verbs the planner may use. Narrower than the mode allows is fine, wider is ignored. */
  verbs: Verb[];
  /** Pages that may be read: page ids, URL globs or "*". */
  may_read: string[];
  /** Pages that are never sent to a model. Wins over may_read. */
  never_read: string[];
  /** CSS selectors (DOM adapters) and control ids that are never read or touched. */
  off_limits: string[];
  /** Masked before any text leaves the page: email, phone, card, ssn, secret, or /regex/flags. */
  redact: string[];
  /** Control ids or intents that stop at an approval card. Adds to what each control declares. */
  needs_say_so: string[];
  /** Control ids or intents where a spoken or typed yes is refused. */
  click_only: string[];
  /**
   * When a spoken yes may approve an open card. off: never. push_to_talk: only while the person holds the
   * talk key or the microphone button. any: also in hands-free mode. A typed yes is not affected.
   */
  spoken_approval: 'off' | 'push_to_talk' | 'any';
  /** Control ids or intents that are blocked outright. */
  never: string[];
  navigation: {
    /** Links leaving the current origin are blocked. */
    same_origin: boolean;
    /** Words or globs matched against a link's name and URL. A match stops at an approval card. */
    needs_say_so: string[];
    /** A match is blocked. */
    never: string[];
  };
  /** The only hosts a model call may go to. "*" allows any. "on-device" allows the browser's built-in model. */
  model_hosts: string[];
  /** Extension only: host globs. An empty allow list means every site that is not blocked. */
  sites: { allow: string[]; block: string[] };
  say_max_words: number;
  limits: { highlights: number; findings: number; inks: number; hops: number; prompt_chars: number };
  trail: { keep_days: number; ask_text: boolean; quote_text: boolean };
  /** Per-role overrides, merged over the base when that role is active. */
  roles: Record<string, Partial<Omit<Policy, 'roles' | 'version'>>>;
}

/** A policy object, or the text of a policy file (JSON, or the small YAML subset in docs/POLICY.md). */
export type PolicyInput = Partial<Policy> | string;

/* ------------------------------------------------------------------ */
/* Gate                                                                */
/* ------------------------------------------------------------------ */

/**
 * Where a quote stands in Passage.text, exactly as the app handed it over. Counted in UTF-16 units, as JavaScript
 * strings are, from zero, with the end left out: `text.slice(start, end)` is the quote.
 */
export interface TextRange { start: number; end: number }

export type Verdict = 'allow' | 'ask' | 'block';

/** What has already happened in this ask. The gate reads it, the runner updates it. */
export interface RunCounters {
  /** Page the person is on now. */
  page: string;
  highlights: number;
  inks: number;
  findings: number;
  says: number;
  views: number;
  /** An approval card is open. */
  pendingApproval: boolean;
  /** Places marked so far, by passage id. They tell two equal figures apart: the one inside a marked line wins. */
  marked?: Record<string, TextRange[]>;
  /** Values filled in so far, which a later spoken line may repeat. */
  wrote?: string[];
}

export interface Decision {
  verdict: Verdict;
  /** Machine id of the rule that decided, such as quote.verified or policy.never. See docs/ARCHITECTURE.md. */
  rule: string;
  /** One plain sentence for the trail. */
  reason: string;
  /** The action after cleaning: ids normalized, strings clamped. Null when the line was not an action at all. */
  action: Action | null;
  /** For highlight and ink: where the verified quote sits in the passage. */
  range?: TextRange;
  /** The pointer or control lives on another page, so the runner goes there first and logs it as implied. */
  impliedGo?: string;
  /** With verdict ask: a word is not enough. */
  clickOnly?: boolean;
  /** The approval card this line opened. The `approval` event that closes it has the same id in `closed`. */
  card?: string;
  /** The say line was cut to the word limit. */
  trimmed?: boolean;
  /** The app's own wording that must replace the model's spoken line, for example when a press is not ready. */
  line?: string;
  /** For view and slate: rows, items and figures left out because no passage backs them. */
  dropped?: number;
  /** For view: the cleaned view body. */
  view?: Omit<SavedView, 'id' | 'ask' | 'at'>;
}

/* ------------------------------------------------------------------ */
/* Providers: bring your own key                                       */
/* ------------------------------------------------------------------ */

export interface PlanPrompt { system: string; user: string }

export interface Turn {
  ask: string;
  said: string;
  pointed: string[];
  /** What the person pointed at when they asked, in their page's words. */
  about?: string[];
  /** The page those words were on. A policy that does not let that page be read keeps them out, and so does leaving this out. */
  on?: Pick<PageInfo, 'id' | 'url'>;
  /** The custom view this ask made or changed, by its title. */
  slate?: string;
}

/** The structured ask. An Open Idiom server rebuilds the prompt from this instead of trusting the client's text. */
export interface PlanInput {
  ask: string;
  snapshot: Snapshot;
  history: Turn[];
  /** 0 for the first plan of an ask, 1 after one navigation to a page that had not been read, and so on. */
  hop: number;
  role?: string;
  /** Long date such as "December 18, 2026". */
  today?: string;
  /** Pointer lines of the last plan that could not be placed. Set, the model is asked only for those lines again. */
  retry?: PointerMiss[];
}

/** A highlight the gate could not place: the passage id and the words as the model wrote them. */
export interface PointerMiss { chunk: string; quote: string }

export interface PlanRequest { prompt: PlanPrompt; input: PlanInput; maxTokens?: number }

export interface Allowance { remaining: number; limit: number; reset?: string }

export interface PlanResult {
  stop: 'end' | 'max_tokens' | 'refusal' | 'aborted';
  usage?: { input?: number; output?: number };
  model?: string;
  note?: string;
  allowance?: Allowance;
  /** One plain line for the person's status bar, such as why another model answered. */
  notice?: string;
  /** What to call whoever answered, for people. Default: the provider's own label. */
  label?: string;
  /** The lines came from the keyword matcher, not from a model. */
  keyword?: boolean;
}

export interface PlanCallOptions {
  signal?: AbortSignal;
  /** Called with each piece of model text as it streams. */
  onText(delta: string): void;
}

export interface Provider {
  /** anthropic, openai, gemini, proxy, on-device, mock ... */
  id: string;
  /** Host the call goes to, checked against Policy.model_hosts. "on-device" for a local model. */
  host: string;
  model: string;
  /** What to call it, for people, such as "Demo, scripted". Default: id and model. */
  label?: string;
  /** How many lines it already holds for this ask, when `plan` will give those and call no model. The trail then has no `model` entry. */
  kept?(input: PlanInput): number;
  plan(req: PlanRequest, opts: PlanCallOptions): Promise<PlanResult>;
}

export type ProviderErrorCode =
  | 'auth' | 'rate_limit' | 'allowance' | 'bad_request' | 'network' | 'server' | 'unavailable' | 'not_configured';

export class ProviderError extends Error {
  code: ProviderErrorCode;
  status?: number;
  allowance?: Allowance;
  /** The message is the server's own sentence, written for the person. */
  fromServer?: boolean;
  constructor(code: ProviderErrorCode, message: string, extra?: { status?: number; allowance?: Allowance }) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = extra?.status;
    this.allowance = extra?.allowance;
  }
}

/* ------------------------------------------------------------------ */
/* Adapter: eyes and hands on the app                                  */
/* ------------------------------------------------------------------ */

/** A box in viewport pixels. */
export interface Box { x: number; y: number; w: number; h: number }

export type ScrollCommand =
  | { kind: 'by'; pages: number }
  | { kind: 'top' }
  | { kind: 'bottom' }
  | { kind: 'next-section' }
  | { kind: 'previous-section' }
  | { kind: 'section'; index: number };

/** What an approval card shows. snap is a string that changes whenever what would run changes. */
export interface ApprovalInfo {
  title: string;
  detail: string;
  snap: string;
  /** Spoken when the card appears, for example "Ready to move the close date. Approve?" */
  askLine?: string;
  /** Spoken on decline. */
  noLine?: string;
  /** What the approving button says: the verb, such as "Save changes" or "Delete deal". */
  confirmLabel?: string;
}

export interface RunOutcome {
  /** Spoken by the app after the control ran. */
  say?: string;
  /** Kept as a finding. */
  receipt?: string;
  /** Passage that now shows the result. */
  passage?: string;
}

/** Why the app is being read, so an app with a lot of text can hand over the part that matters. */
export interface SnapshotRequest {
  /** The person's words. Missing when the read is not for an ask: hand over everything then. */
  ask?: string;
  /** ask: a model is about to answer. check: what is there is looked at again, before or after something changes. */
  reason: 'ask' | 'check';
}

export interface AppAdapter {
  /**
   * Everything the planner may see. Called at the start of each plan and again after a navigation. An adapter
   * may use `request` to leave out passages that have nothing to do with the ask. A passage keeps its id whatever is asked.
   */
  snapshot(request?: SnapshotRequest): Promise<Snapshot>;
  /** Navigate. Resolves once the destination can be read. */
  go(pageId: string): Promise<void>;
  /** Mark a verified quote and bring it into view. Returns where it landed, for the orb. False: those words are nowhere on the page. */
  highlight(passageId: string, range: TextRange, note?: string): Promise<Box | void | false>;
  ink(passageId: string, range: TextRange, shape: 'circle' | 'underline'): Promise<Box | void>;
  /** highlights: on every new ask. all: on "clear". */
  clearMarks(scope: 'highlights' | 'all'): Promise<void>;
  fill?(controlId: string, value: string): Promise<void>;
  setToggle?(controlId: string, on: boolean): Promise<void>;
  /** What would run, with the real values, for the approval card. */
  describe?(controlId: string): Promise<ApprovalInfo>;
  run?(controlId: string): Promise<RunOutcome | void>;
  /**
   * The control's value now, whole and unmasked, so a fill can be taken back. It stays in the runner: it is
   * never logged and never sent to a model. Undefined when it cannot be read or could not be put back.
   */
  capture?(controlId: string): Promise<string | boolean | undefined>;
  /** Puts back a value that capture() gave, tells the app, and takes Open Idiom's ring off. */
  restore?(controlId: string, value: string | boolean): Promise<void>;
  /** Marks what an open card is about, or takes the mark off with null. */
  target?(controlId: string | null): Promise<void>;
  /** Returns false when there was nothing to do. */
  scroll?(cmd: ScrollCommand): Promise<boolean>;
  back?(): Promise<boolean>;
  /** The way back again, after back(). */
  forward?(): Promise<boolean>;
  showView?(view: SavedView): Promise<void>;
  /** Draws a new slate, or makes a change to the open one. The action has passed the gate. */
  showSlate?(action: SlateAction, ask: string): Promise<void>;
  /** A request the app answers itself with no model, such as "save this slate". Null when it is not one. */
  command?(text: string): Promise<{ name: string; say?: string; /** What the person pointed at, when the request was about it. */ about?: string[] } | null>;
}

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

export type OrbState =
  | 'idle' | 'listening' | 'thinking' | 'going' | 'landed' | 'speaking' | 'ask' | 'done' | 'cant'
  /** The bar shows these two by itself: while the person picks a place on the page, and while a view is being made. */
  | 'pointing' | 'building';

export interface ApprovalCard {
  id: string;
  /** confirm: opened by the app with confirm(). */
  kind: 'control' | 'go' | 'confirm';
  /** Control id or page id. For confirm, the id the app gave. */
  target: string;
  /** openidiom: the assistant wants to. you: the person pressed it by hand. */
  by: 'openidiom' | 'you';
  title: string;
  detail: string;
  note: string;
  clickOnly: boolean;
  /** What the approving button says. */
  confirmLabel?: string;
}

/** How a card ended. dropped: a new ask, a new policy or the app took it away before the person answered. */
export type ApprovalOutcome = 'approved' | 'declined' | 'dropped';

/** Something the app wants to do itself, and that waits for the person first. */
export interface ConfirmRequest<T = unknown> {
  /** What will happen, in the app's words. Not a model's: the person approves what they read here. */
  title: string;
  /** What would run, with the real values, one line each. */
  rows?: { label: string; value: string }[];
  /** One more line under the rows. */
  detail?: string;
  /** The verb on the approving button. Default "Approve". */
  confirmLabel?: string;
  /** Spoken when the card opens, and when it is declined. */
  askLine?: string;
  noLine?: string;
  /** Names it for the policy and the trail, like a control's id and intent: `never`, `click_only`. */
  id?: string;
  intent?: string;
  /** A spoken or typed yes is not enough. */
  clickOnly?: boolean;
  /** Takes the card away when it fires, as when the person stops the app's own assistant. */
  signal?: AbortSignal;
  /** Does it. Called once, and only after the person approved. */
  run(): T | Promise<T>;
}

/** blocked: no card was shown, because of the policy or because another card is open. failed: approved, and run() threw. */
export type ConfirmResult<T = unknown> =
  | { outcome: 'approved'; result: T }
  | { outcome: 'declined' | 'dropped' }
  | { outcome: 'blocked'; rule: string; reason: string }
  | { outcome: 'failed'; error: unknown };

/** An ask that nothing on the pages answered. */
export interface Unanswered {
  /** Ask id, as in the trail. */
  id: string;
  via: string;
  /** Page the person is on. */
  page: string;
  /** What the model would have said, such as "The pages do not say." It has not been spoken. */
  said: string;
}

export interface Finding {
  id: string;
  ask: string;
  passage: string;
  page: string;
  claim: string;
  at: string;
  /** True for a receipt the app wrote after an approved action. */
  receipt?: boolean;
}

export type AskStop = PlanResult['stop'] | 'instant' | 'policy' | 'offline' | 'error' | 'stopped';

export interface AskResult {
  id: string;
  ask: string;
  via: 'typed' | 'voice';
  /** Name of the instant command, when no model was called. */
  instant?: string;
  said: string[];
  /** Passage ids that were highlighted. */
  pointed: string[];
  /** What the person pointed at while they asked, in their order. Left out when they pointed at nothing. */
  about?: string[];
  /** Page ids visited, in order, starting with the page the ask began on. */
  pages: string[];
  verified: number;
  blocked: number;
  went: number;
  acted: number;
  asked: number;
  views: number;
  firstHighlightMs: number | null;
  ms: number;
  hops: number;
  /** provider id and model, or "instant", or "offline matcher". */
  engine: string;
  /** What to call whoever answered, for people. */
  label?: string;
  /** The keyword matcher answered, so nothing here is a model's finding. */
  keyword?: boolean;
  /** One plain line from the provider, such as why another model answered. */
  notice?: string;
  stop: AskStop;
  usage?: { input?: number; output?: number };
  allowance?: Allowance;
  /** Nothing here answered, and the app's onUnanswered took the ask. */
  handedOff?: boolean;
  /** Every gate decision of this ask, in order. */
  decisions: Decision[];
}

export interface OpenIdiomEvents {
  state: { state: OrbState; ask?: string; box?: Box; label?: string };
  heard: { text: string; final: boolean };
  say: { id: string; ask: string; text: string; source: 'model' | 'app' };
  hush: Record<string, never>;
  action: { ask: string; ms: number; decision: Decision };
  approval: { card: ApprovalCard | null; /** With card null: the card that just closed, and how. */ closed?: { id: string; target: string; outcome: ApprovalOutcome } };
  finding: Finding;
  view: SavedView;
  trail: TrailEntry;
  status: { text: string };
  done: AskResult;
  error: { message: string; code?: string; /** The same words were said as the answer, so they need no second place. */ said?: boolean };
}

/** Lines the app speaks itself. Override any of them. */
export interface Lines {
  off: string;
  siteBlocked: string;
  nothingToRead: string;
  hostBlocked: string;
  noModel: string;
  allowanceOut: string;
  refused: string;
  failed: string;
  notFound: string;
  declined: string;
  approveAsk: string;
  /** {button} becomes the words on the approving button. */
  clickOnlyNote: string;
  /** Said when code, and not the person, tried to approve. */
  byCodeNote: string;
  /** Under a card a spoken or typed yes can approve. {button} works here too. */
  approveNote: string;
  /** The same when a spoken yes needs the talk key held, and when it is off. */
  approveNoteHold: string;
  approveNoteTyped: string;
  /** Said when a spoken yes was heard but may not approve. */
  spokenHeld: string;
  spokenOff: string;
  /** {page} becomes the name of a page the policy never lets Open Idiom read. */
  offLimits: string;
  /** Added to the decline line when the person had changed a field Open Idiom filled. */
  keptEdit: string;
  /** Said instead of the decline line when a filled field could not be put back. */
  notRestored: string;
  changedNote: string;
  notReady: string;
  /** Said when the model reached for a control it may not use, and nothing else answered the ask. */
  notMine: string;
  /** Said when the spoken answer held a number the pages do not have, and nothing else answered the ask. */
  unconfirmed: string;
  offline: string;
  goAsk: string;
  /** The answer to "help" and "what can I say". */
  help: string;
}

export interface OpenIdiomOptions {
  adapter: AppAdapter;
  /** A provider, or a function that picks one per ask. Null or a function returning null means the offline matcher. */
  provider: Provider | null | (() => Provider | null | Promise<Provider | null>);
  policy?: PolicyInput;
  role?: string;
  /** Who is asking, written to the trail. Default "local". */
  actor?: string;
  trail?: Trail;
  /** Assistant name in the prompt. Default "Open Idiom". */
  name?: string;
  now?: () => Date;
  lines?: Partial<Lines>;
  /**
   * Ask the model once more, with the closest words, when its answer pointed at something that is not there
   * and nothing got highlighted. One extra model call at most per ask. Default true.
   */
  retry?: boolean;
  /** Use the keyword matcher when no model is available. Default true. */
  offlineFallback?: boolean;
  /**
   * Called when nothing on the pages answered, before anything is said. Return true to take the ask, and
   * nothing is spoken. With it set, a spoken line waits until something has been shown. Not called for an ask
   * the policy refused, a model that refused or failed, or a change that was blocked.
   */
  onUnanswered?(ask: string, about: Unanswered): boolean | Promise<boolean>;
  maxTokens?: number;
}

export interface OpenIdiom {
  /**
   * byCode: the words came from code and not from the person. They may decline an open card, never approve it.
   * The handle that `init` returns always sets it: there, a yes counts only when it is typed or spoken in the bar.
   * resumes: the id of the ask this one carries on with after a full page load, for the trail.
   */
  ask(text: string, opts?: { via?: 'typed' | 'voice'; handsFree?: boolean; byCode?: boolean; resumes?: string }): Promise<AskResult>;
  /** Run one action from outside the planner under the same gate, for example from a WebMCP tool. */
  perform(action: Action, opts?: { via?: string }): Promise<Decision>;
  /**
   * Shows the approval card for something the app does itself, and resolves with how it ended. Never throws.
   * Only the person's click or word approves it, and the policy counts as for any control.
   */
  confirm<T>(request: ConfirmRequest<T>): Promise<ConfirmResult<T>>;
  /** The person pressed an asks control by hand. Shows the same approval card. */
  personPress(controlId: string): Promise<void>;
  /**
   * Only ever called from the person's own click or their own word. byCode: declines, and never approves.
   * The handle that `init` returns always sets it, because its bar has the card and any script can reach the handle.
   */
  decide(approve: boolean, how: 'click' | 'word', opts?: { byCode?: boolean }): Promise<boolean>;
  stop(): void;
  on<K extends keyof OpenIdiomEvents>(event: K, fn: (payload: OpenIdiomEvents[K]) => void): () => void;
  setPolicy(policy: PolicyInput): { ok: boolean; errors: string[] };
  setRole(role: string | undefined): void;
  readonly policy: Policy;
  readonly pending: ApprovalCard | null;
  readonly history: Turn[];
  readonly findings: Finding[];
  readonly views: SavedView[];
  readonly trail: Trail;
  readonly busy: boolean;
}

/* ------------------------------------------------------------------ */
/* Trail: append-only, hash-chained                                    */
/* ------------------------------------------------------------------ */

export type TrailType =
  | 'ask' | 'policy' | 'read' | 'model' | 'action' | 'approval' | 'ran' | 'reverted' | 'instant' | 'done' | 'error' | 'share';

export interface TrailEntry {
  v: 1;
  seq: number;
  /** ISO time. */
  ts: string;
  /** Ask id. */
  ask: string;
  type: TrailType;
  /** Milliseconds since the ask began. */
  ms: number;
  data: Record<string, unknown>;
  /** Hash of the entry before this one. 64 zeros for the first. */
  prev: string;
  /** sha256 hex of prev + "\n" + stableStringify(entry without hash). */
  hash: string;
}

export interface TrailStore {
  load(): Promise<TrailEntry[]>;
  append(entry: TrailEntry): Promise<void>;
  replace(all: TrailEntry[]): Promise<void>;
}

export interface TrailCheck { ok: boolean; count: number; brokenAt?: number }

export interface Trail {
  append(ask: string, type: TrailType, data: Record<string, unknown>, ms?: number): Promise<TrailEntry>;
  entries(filter?: { ask?: string }): Promise<TrailEntry[]>;
  verify(): Promise<TrailCheck>;
  /** Drops entries older than keepDays. Returns how many were dropped. */
  prune(keepDays: number): Promise<number>;
  clear(): Promise<void>;
  on(fn: (entry: TrailEntry) => void): () => void;
}
