/**
 * The orchestrator. One ask at a time: read the app through the adapter, filter it through the policy,
 * stream a plan, check every line at the gate, carry the allowed ones out strictly in order, and write
 * it all to the trail. Environment-free: no DOM, no Node, so it runs in a page, a service worker, a
 * Worker or Node. Nothing throws out of ask(); it always resolves with an AskResult.
 */
import { ProviderError, pointsOf } from './types';
import type {
  Action,
  Allowance,
  ApprovalCard,
  ApprovalInfo,
  ApprovalOutcome,
  AskResult,
  AskStop,
  Box,
  ConfirmRequest,
  ConfirmResult,
  ControlInfo,
  Decision,
  Finding,
  Lines,
  OrbState,
  PageInfo,
  Passage,
  PlanInput,
  PointedAt,
  PlanResult,
  PointerMiss,
  Policy,
  PolicyInput,
  Provider,
  RunCounters,
  RunOutcome,
  SavedView,
  OpenIdiom,
  OpenIdiomEvents,
  OpenIdiomOptions,
  ScrollCommand,
  Snapshot,
  SnapshotRequest,
  Trail,
  TrailType,
  Turn,
} from './types';
import { DEFAULT_POLICY, canRead, controlVerdict, filterSnapshot, hostAllowed, offLimitsPage, parsePolicy, resolvePolicy, siteAllowed } from './policy';
import { checkAction, countFill, countMark, type WithheldControl } from './gate';
import { MAX_CONTROLS, buildPrompt, createLineFeeder, offlinePlan } from './planner';
import { matchInstant } from './instant';
import { isToolPage } from './handoff';
import { SLATE_MAX_TOKENS } from './slates';
import type { InstantCommand } from './instant';
import { createTrail } from './trail';
import { createStop, hasTimers, trailNeeds } from './host';
import { clip, countWords, idKey, passageKey, sha256Hex } from './text';

/** What the app says itself. Short and plain; override any of them with OpenIdiomOptions.lines. */
export const DEFAULT_LINES: Lines = {
  off: 'Open Idiom is switched off by policy.',
  siteBlocked: 'Open Idiom is not allowed on this site.',
  nothingToRead: 'There is nothing here I am allowed to read.',
  hostBlocked: 'That model host is not allowed by policy.',
  noModel: 'No model is connected, so I cannot answer that.',
  allowanceOut: 'Free asks are used up for today. Add your own key to keep going.',
  refused: 'The model declined to answer that.',
  failed: 'That did not work.',
  notFound: 'I could not find that here.',
  declined: 'Okay. Nothing was done.',
  approveAsk: 'Ready. Approve?',
  clickOnlyNote: 'A word is not enough for this one. Click or tap {button}.',
  byCodeNote: 'Only you can approve this. Click or tap {button}.',
  approveNote: 'Click {button}, or say or type "approve".',
  approveNoteHold: 'Click {button}, type "approve", or hold to talk and say it.',
  approveNoteTyped: 'Click {button}, or type "approve".',
  spokenHeld: 'Hold to talk and say yes, or click.',
  spokenOff: 'A spoken yes is switched off here. Click, or type "approve".',
  offLimits: '{page} is off limits here.',
  keptEdit: 'Your own edit is still in the form.',
  notRestored: 'Declined, but I could not put the form back. Check it before you save.',
  changedNote: 'This changed since you were asked. Check it again.',
  notReady: 'That is not available right now.',
  notMine: 'I can\u2019t press that for you. It is yours to press.',
  unconfirmed: 'I left out an answer, because I could not find its number on the page.',
  offline: 'This is the offline matcher. Here is the closest passage.',
  goAsk: 'Open that page?',
  help: 'Ask me anything about these pages. You can also say "open" and a page name, "scroll down", "go back", "show me again", "say that again" or "clear".',
};

/** The short reason spoken after lines.failed. */
const REASONS: Record<string, string> = {
  auth: 'The model key was not accepted.',
  not_configured: 'No model is set up on this server yet.',
  rate_limit: 'The model is busy. Try again soon.',
  bad_request: 'The model could not take that request.',
  network: 'The connection dropped.',
  server: 'The model provider returned an error.',
  unavailable: 'The model is not available right now.',
  adapter: 'The app did not respond.',
  internal: 'Something went wrong.',
};

/** "Opening deals.": a few words and no number. A longer line, or one with a number, is an answer. */
function soundsLikeOpening(said: string[]): boolean {
  const text = said.join(' ');
  return !/\d/.test(text) && countWords(text) <= 12;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Matches the server cap, so an ask that runs here is never refused there. */
const MAX_ASK = 400;
const MAX_HISTORY = 20;
const REVERT_WAIT_MS = 2000;
/** The model already said that it can't, in its own words. */
const NO = /\b(?:not|cannot|unable|won.?t|can.?t|\w+n['\u2019]t)\b/i;
/** The rules that keep a press or a fill from a control the person can still use. */
const PRESS_RULES = new Set(['id.control', 'policy.never', 'policy.off_limits', 'policy.verb']);
const MISS_RULES = new Set(['quote.not_found', 'quote.ambiguous', 'id.passage']);
/** Three short pointer lines. */
const RETRY_MAX_TOKENS = 400;
const MAX_FINDINGS = 200;
const MAX_VIEWS = 100;
const MAX_CARD_ROWS = 12;

/** Whoever trail entries are written for: an ask, or a press or perform from outside an ask. */
interface Owner {
  id: string;
  /** Clock reading when it began. */
  t0: number;
  /** The ask text, kept on findings and views. */
  ask: string;
}

/** One plan: the snapshot the model saw, and a go to a page that was not loaded yet. */
interface PlanCtx {
  hop: number;
  filtered: Snapshot;
  hopTo: string | null;
  /** This plan went to a page whose text the model already had, or named the page on screen. It should have pointed at the answer there. */
  wentRead?: boolean;
  /**
   * This plan opened a page it had only read ahead. What the page really holds now: passage text to id.
   * Its lines count only while they match.
   */
  arrived?: { page: string; now: Map<string, string>; same: boolean; shown?: boolean };
  /** The page had changed since it was read ahead, so the rest of this answer is dropped and the ask is put again. */
  stale?: boolean;
  /** This plan only puts right the pointer lines that could not be placed, so only pointer lines count. */
  retry?: boolean;
  /** Controls the policy kept from the model, so the gate can name the rule when a line points at one. */
  withheld?: WithheldControl[];
}

/** One control Open Idiom filled or switched, kept until the card is decided so the change can be taken back. */
interface Fill {
  id: string;
  before: string | boolean | undefined;
  /** What the app held right after, which may not be what was typed. */
  after: string | boolean | undefined;
  /** Settles once the fill is through and `after` is known. */
  done: Promise<void>;
}
type Fills = Map<string, Fill>;
/** What came of taking fills back. */
interface Reverted { restored: number; kept: number; failed: number }

interface Pending {
  card: ApprovalCard;
  /** What the card shows, as the adapter's snap. */
  snap: string;
  owner: Owner;
  noLine?: string;
  busy: boolean;
  /** Set when the card is for a switch: the state it goes to once approved. */
  toggleTo?: boolean;
  /** What the ask filled in on the way to this card. Declining puts it back. */
  fills: Fills;
  /** Set for confirm(): what the app does once approved, and who waits for the answer. */
  confirm?: { control: ControlInfo; run(): unknown; settle(result: ConfirmResult): void };
}

interface Run extends Owner {
  /** typed or voice for the person; webmcp and the like for an outside agent. */
  via: string;
  /** ask: a real ask. side: perform() and personPress(), which leave no done entry. */
  kind: 'ask' | 'side';
  /** Said with hands-free on, so nobody held a key to say it. */
  handsFree: boolean;
  /** The words came from code, so they cannot approve. */
  byCode: boolean;
  fills: Fills;
  policy: Policy;
  ctl: AbortController;
  /** Stopped or finished: late lines and late adapter replies do nothing. */
  dead: boolean;
  finished: boolean;
  silent: boolean;
  counters: RunCounters;
  said: string[];
  saidWords: number;
  /** A line the app must say in place of the model's next say line. card: the approval it asks for. */
  forced: { text: string; card: string | null } | null;
  /** The model's line, kept back while nothing has been shown yet. */
  held: string;
  /** A never_read page the ask mentions without asking for it. */
  mentions: PageInfo | null;
  handedOff: boolean;
  /** Why a line of the model was not carried out, in words for the person. */
  refusal: string;
  /** The app has spoken for this ask, so later model say lines are dropped. */
  appSpoke: boolean;
  /** An approval ask line is in place; a not-ready reason does not replace it. */
  askLine: boolean;
  pointed: string[];
  /** What the person pointed at when they asked. */
  about: string[];
  pages: string[];
  verified: number;
  blocked: number;
  went: number;
  acted: number;
  asked: number;
  views: number;
  /** The title of the custom view this ask made or changed. */
  slate?: string;
  /** The page the last of them is on, and the ones on that same page. Later asks are told of these only. */
  on?: Turn['on'];
  aboutOn: string[];
  /** The ask this one carries on with, after a full page load ended the page it was asked on. */
  resumes?: string;
  firstHighlightMs: number | null;
  hops: number;
  engine: string;
  label?: string;
  keyword?: boolean;
  notice?: string;
  instant?: string;
  usage: { input: number; output: number } | null;
  allowance?: Allowance;
  decisions: Decision[];
  /** Pointer lines that could not be placed in the current plan. */
  misses: PointerMiss[];
  writes: Promise<void>[];
  trailWarned: boolean;
  resolve: (result: AskResult) => void;
}

function clock(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
}

let idCount = 0;
function makeId(prefix: string): string {
  idCount = (idCount + 1) % 1_000_000_000;
  return `${prefix}${Date.now().toString(36)}${idCount.toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function message(err: unknown): string {
  if (err instanceof Error) return clip(err.message, 240) || err.name;
  return clip(typeof err === 'string' ? err : '', 240) || 'Unknown error.';
}

function isProviderError(err: unknown): err is ProviderError {
  return err instanceof ProviderError || (isRecord(err) && err.name === 'ProviderError' && typeof err.code === 'string');
}

function sentence(s: unknown): string {
  const t = clip(s, 300);
  if (!t) return '';
  const first = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

function longDate(d: Date): string {
  const at = Number.isNaN(d.getTime()) ? new Date() : d;
  return `${MONTHS[at.getMonth()]} ${at.getDate()}, ${at.getFullYear()}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function mergeLines(over: Partial<Lines> | undefined, name: string): Lines {
  const out: Lines = { ...DEFAULT_LINES };
  const start = name.charAt(0).toUpperCase() + name.slice(1);
  for (const key of ['off', 'siteBlocked'] as const) out[key] = out[key].split('Open Idiom').join(start);
  if (!isRecord(over)) return out;
  for (const key of Object.keys(DEFAULT_LINES) as (keyof Lines)[]) {
    const value = over[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

function parse(input: PolicyInput): { ok: true; policy: Policy } | { ok: false; errors: string[] } {
  try {
    const parsed = parsePolicy(input);
    if (parsed.ok) return parsed;
    return { ok: false, errors: parsed.errors.length ? parsed.errors : ['The policy did not parse.'] };
  } catch (err) {
    return { ok: false, errors: [message(err)] };
  }
}

function resolve(base: Policy, role: string | undefined): Policy {
  try {
    return resolvePolicy(base, role);
  } catch {
    return base;
  }
}

function readable(policy: Policy, page: PageInfo): boolean {
  try {
    return canRead(policy, page);
  } catch {
    return false;
  }
}

function findPage(snap: Snapshot, id: string): PageInfo | undefined {
  const key = idKey(id);
  return (snap.pages ?? []).find((p) => idKey(p.id) === key);
}

function findControl(snap: Snapshot, id: string): ControlInfo | undefined {
  const key = idKey(id);
  return (snap.controls ?? []).find((c) => idKey(c.id) === key);
}

function findPassage(snap: Snapshot, id: string): Passage | undefined {
  const key = passageKey(id);
  return (snap.passages ?? []).find((p) => passageKey(p.id) === key);
}

/** The id an action names, for the trail. */
function targetOf(action: Action): string | undefined {
  switch (action.do) {
    case 'go':
      return action.page;
    case 'fill':
    case 'press':
      return action.control;
    case 'highlight':
    case 'ink':
    case 'finding':
      return action.chunk;
    case 'view':
      return action.kind;
    case 'slate':
      return action.blocks ? 'new' : 'open';
    default:
      return undefined;
  }
}

const VERBS_ON_BUTTONS: [RegExp, string][] = [
  [/delete|remove/, 'Delete'], [/pay|buy|checkout/, 'Pay'], [/send|email/, 'Send'], [/share/, 'Share'],
  [/submit/, 'Submit'], [/export/, 'Export'], [/change|save/, 'Save'],
];

/** The words on the approving button: the app's own, else the control's short label, else a verb for its intent. */
function confirmLabelFor(info: ApprovalInfo, control: ControlInfo | undefined, toggleTo?: boolean): string {
  const own = clip(info.confirmLabel, 32);
  if (own) return own;
  if (toggleTo !== undefined) return toggleTo ? 'Switch on' : 'Switch off';
  const label = clip(control?.label, 60);
  if (label && label.length <= 24) return label;
  const intent = String(control?.intent ?? '').toLowerCase();
  return VERBS_ON_BUTTONS.find(([re]) => re.test(intent))?.[1] ?? 'Yes, do it';
}

/** The card's lines. A list too long to show says so: nobody should approve what they cannot see. */
function cardLines(request: Pick<ConfirmRequest, 'rows' | 'detail'>): string {
  const rows = Array.isArray(request.rows) ? request.rows : [];
  const cut = (value: unknown, max: number): string => {
    const all = clip(value, 5000);
    return all.length > max ? `${clip(all, max - 1)}\u2026` : all;
  };
  const shown = rows.slice(0, MAX_CARD_ROWS).map((r) => `${cut(r?.label, 60)}: ${cut(r?.value, 200)}`);
  if (rows.length > shown.length) shown.push(`And ${rows.length - shown.length} more, not shown here`);
  return [...shown, cut(request.detail, 300)].filter(Boolean).join('\n');
}

const withButton = (line: string, label: string): string => line.split('{button}').join(label);

/** True when the line is something the person said, not an outside agent. */
function personVia(via: string): boolean {
  return via === 'typed' || via === 'voice';
}

/**
 * Makes the runner. The adapter is its eyes and hands, the provider its model (or null for the
 * offline matcher), the policy its rules, the trail its record.
 */
export function createOpenIdiom(opts: OpenIdiomOptions): OpenIdiom {
  if (!opts || typeof opts !== 'object' || !opts.adapter) throw new TypeError('createOpenIdiom needs an adapter.');
  const adapter = opts.adapter;
  const name = clip(opts.name, 40) || 'Open Idiom';
  const actor = clip(opts.actor, 120) || 'local';
  const now = typeof opts.now === 'function' ? opts.now : () => new Date();
  const lines = mergeLines(opts.lines, name);
  const offlineFallback = opts.offlineFallback !== false;
  const retryOn = opts.retry !== false;
  const maxTokens = typeof opts.maxTokens === 'number' && Number.isFinite(opts.maxTokens) && opts.maxTokens > 0 ? Math.floor(opts.maxTokens) : undefined;
  const trail: Trail = opts.trail ?? createTrail({ now });

  // A policy that does not parse is never half applied. At creation there is no last good one, so Open Idiom stays off.
  let base: Policy = DEFAULT_POLICY;
  let invalid: string[] = [];
  if (opts.policy !== undefined && opts.policy !== null) {
    const parsed = parse(opts.policy);
    if (parsed.ok) base = parsed.policy;
    else {
      invalid = parsed.errors;
      base = { ...DEFAULT_POLICY, enabled: false };
    }
  }
  let role: string | undefined = typeof opts.role === 'string' && opts.role.trim() ? opts.role.trim() : undefined;
  let policy: Policy = resolve(base, role);

  let current: Run | null = null;
  let pending: Pending | null = null;
  /** Fills an outside agent made one action at a time, until a card it opens is decided or a person asks. */
  const sideFills: Fills = new Map();
  /** Fills being put back. Whatever reads the app next waits for it. */
  let reverting: Promise<unknown> = Promise.resolve();
  /** Said once: more controls than one prompt holds. */
  let warnedControls = false;
  let lastScroll: Extract<ScrollCommand, { kind: 'by' }> | null = null;
  const history: Turn[] = [];
  /** What the last answer marked, for "show me again". */
  let lastShown: Array<{ ask: string; page: string; text: string; quote: string; note?: string }> = [];
  const findings: Finding[] = [];
  const views: SavedView[] = [];

  /* ---------------------------------------------------------------- */
  /* Events                                                            */
  /* ---------------------------------------------------------------- */

  const listeners = new Map<keyof OpenIdiomEvents, Set<(payload: never) => void>>();

  function emit<K extends keyof OpenIdiomEvents>(event: K, payload: OpenIdiomEvents[K]): void {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        (fn as (p: OpenIdiomEvents[K]) => void)(payload);
      } catch {
        // A listener's fault must not break an ask.
      }
    }
  }

  function on<K extends keyof OpenIdiomEvents>(event: K, fn: (payload: OpenIdiomEvents[K]) => void): () => void {
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    const entry = fn as unknown as (payload: never) => void;
    set.add(entry);
    return () => {
      set?.delete(entry);
    };
  }

  try {
    trail.on((entry) => emit('trail', entry));
  } catch {
    // A trail without listeners still records.
  }

  const state = (s: OrbState, extra: { ask?: string; box?: Box; label?: string } = {}): void => emit('state', { state: s, ...extra });
  const live = (run: Run): boolean => !run.dead;

  /* ---------------------------------------------------------------- */
  /* Trail                                                             */
  /* ---------------------------------------------------------------- */

  // Writes go through one chain in call order, so an action never waits for a hash or a slow store.
  let chain: Promise<void> = Promise.resolve();

  function write(owner: Owner, type: TrailType, data: Record<string, unknown> | Promise<Record<string, unknown>>, run?: Run): Promise<void> {
    const ms = Math.max(0, clock() - owner.t0);
    const done = chain.then(async () => {
      try {
        await trail.append(owner.id, type, await data, ms);
      } catch {
        // A failing store must not break an ask. Say so once per ask.
        if (run && !run.trailWarned) {
          run.trailWarned = true;
          emit('error', { message: trailNeeds() ? `The trail could not be written. It needs ${trailNeeds()}, which this host does not have.` : 'The trail could not be written.', code: 'trail' });
        }
      }
    });
    chain = done;
    if (run) run.writes.push(done);
    return done;
  }

  function log(run: Run, type: TrailType, data: Record<string, unknown> | Promise<Record<string, unknown>>): void {
    if (run.finished || run.silent) return;
    void write(run, type, data, run);
  }

  async function actionData(run: Run, decision: Decision, raw: unknown, via?: string): Promise<Record<string, unknown>> {
    const action = decision.action;
    const data: Record<string, unknown> = {
      do: action ? action.do : isRecord(raw) && typeof raw.do === 'string' ? clip(raw.do, 32) : '',
      verdict: decision.verdict,
      rule: decision.rule,
      reason: clip(decision.reason, 240),
    };
    const target = action ? targetOf(action) : undefined;
    if (target) data.target = target;
    if (action && (action.do === 'highlight' || action.do === 'ink') && typeof action.quote === 'string' && action.quote) {
      data.quote_hash = await sha256Hex(action.quote);
      data.quote_len = action.quote.length;
      if (run.policy.trail.quote_text) data.quote = action.quote;
    }
    if (action && action.do === 'say' && typeof action.text === 'string') data.words = countWords(action.text);
    if (via) data.via = via;
    return data;
  }

  function record(run: Run, decision: Decision, raw: unknown, via?: string): void {
    emit('action', { ask: run.id, ms: Math.round(clock() - run.t0), decision });
    log(run, 'action', actionData(run, decision, raw, via));
  }

  /* ---------------------------------------------------------------- */
  /* Speaking                                                          */
  /* ---------------------------------------------------------------- */

  function speak(run: Run | null, owner: Owner, text: string, source: 'model' | 'app'): void {
    const line = clip(text, 600);
    if (!line || (run && run.dead)) return;
    emit('say', { id: makeId('s-'), ask: owner.id, text: line, source });
    if (run) {
      run.said.push(line);
      run.saidWords += countWords(line);
    }
    state('speaking', { ask: owner.id });
  }

  /** The app's own wording replaces the model's: at once when the model already spoke, else at its next say line. */
  function force(run: Run, text: string, card: string | null): void {
    if (!text || run.dead) return;
    if (run.said.length) {
      emit('hush', {});
      run.said = [];
      run.saidWords = 0;
      run.forced = null;
      speak(run, run, text, 'app');
      run.appSpoke = true;
    } else {
      run.forced = { text, card };
    }
  }

  /** A forced line for a card the person already decided on is not said. */
  function forcedStillTrue(f: { card: string | null }): boolean {
    return !f.card || (pending !== null && pending.card.id === f.card);
  }

  function flushForced(run: Run): void {
    const f = run.forced;
    run.forced = null;
    if (!f || !forcedStillTrue(f)) return;
    speak(run, run, f.text, 'app');
    run.appSpoke = true;
  }

  /* ---------------------------------------------------------------- */
  /* Approval cards                                                    */
  /* ---------------------------------------------------------------- */

  function openCard(owner: Owner, kind: ApprovalCard['kind'], target: string, by: ApprovalCard['by'], info: ApprovalInfo, clickOnly: boolean, confirmLabel: string, fills: Fills, detail = clip(info.detail, 600)): ApprovalCard {
    const card: ApprovalCard = {
      id: makeId('c-'),
      kind,
      target,
      by,
      title: clip(info.title, 200) || target,
      detail,
      note: withButton(clickOnly ? lines.clickOnlyNote : approveNote(), confirmLabel),
      clickOnly,
      confirmLabel,
    };
    pending = { card, snap: String(info.snap ?? ''), owner, noLine: clip(info.noLine, 300) || undefined, busy: false, fills };
    emit('approval', { card });
    if (kind === 'control') markTarget(target);
    // Every owner is a run, so the ask waits for this entry as for its others.
    void write(owner, 'approval', { kind, target, decision: 'asked' }, owner as Run);
    state('ask', { ask: owner.id, label: card.title });
    return card;
  }

  /** The line under a card a word can approve, as the policy has it. */
  function approveNote(): string {
    // An app that wrote its own line gets it, whatever the policy says about speech.
    if (lines.approveNote !== DEFAULT_LINES.approveNote || policy.spoken_approval === 'any') return lines.approveNote;
    return policy.spoken_approval === 'off' ? lines.approveNoteTyped : lines.approveNoteHold;
  }

  function markTarget(target: string | null): void {
    if (typeof adapter.target !== 'function') return;
    // A mark that cannot be drawn must not hold up the card.
    void Promise.resolve().then(() => adapter.target!(target)).catch(() => undefined);
  }

  function closeCard(outcome: ApprovalOutcome): void {
    const p = pending;
    if (!p) return;
    if (p.card.kind === 'control') markTarget(null);
    pending = null;
    emit('approval', { card: null, closed: { id: p.card.id, target: p.card.target, outcome } });
    // An approved one settles once it has run.
    if (outcome !== 'approved') p.confirm?.settle({ outcome });
  }

  async function valueNow(controlId: string): Promise<string | boolean | undefined> {
    // Without restore() there is nothing to keep a value for.
    if (typeof adapter.capture !== 'function' || typeof adapter.restore !== 'function') return undefined;
    try {
      return await adapter.capture(controlId);
    } catch {
      return undefined;
    }
  }

  /** Changes a control and remembers what it held, so the change can be taken back with the card. */
  async function changeControl(fills: Fills, controlId: string, change: () => Promise<void>): Promise<void> {
    const key = idKey(controlId);
    const known = fills.get(key);
    let settle: () => void = () => undefined;
    const fill: Fill = { id: controlId, before: known?.before, after: undefined, done: new Promise<void>((r) => { settle = r; }) };
    fills.set(key, fill);
    try {
      const held = await valueNow(controlId);
      // The person changed it since Open Idiom filled it: theirs is the value to go back to.
      if (!known || held !== known.after) fill.before = held;
      fill.after = held;
      await change();
      fill.after = await valueNow(controlId);
    } finally {
      settle();
    }
  }

  /** Puts back what an ask filled in. A field the person has edited since keeps their edit. */
  function revert(owner: Owner, fills: Fills, writes?: Promise<void>[]): Promise<Reverted> {
    const list = [...fills.values()].reverse();
    fills.clear();
    const work = reverting.then(async () => {
      const out: Reverted = { restored: 0, kept: 0, failed: 0 };
      for (const f of list) {
        // An app that never finishes a fill must not hold up the next ask for good. With no timers there is no telling, so the fill is waited for.
        await (hasTimers() ? Promise.race([f.done, new Promise<void>((r) => setTimeout(r, REVERT_WAIT_MS))]) : f.done);
        const held = await valueNow(f.id);
        let result: keyof Reverted;
        if (f.before === undefined || held === undefined) result = 'failed';
        else if (held === f.before) {
          // Nothing to put back, or the person already did. The ring still has to go.
          await adapter.restore!(f.id, f.before).catch(() => undefined);
          if (f.after === f.before) continue;
          result = 'restored';
        } else if (held !== f.after) result = 'kept';
        else {
          await adapter.restore!(f.id, f.before).catch(() => undefined);
          result = (await valueNow(f.id)) === f.before ? 'restored' : 'failed';
        }
        out[result]++;
        // What the values were stays out of the trail.
        const done = write(owner, 'reverted', { control: f.id, result });
        writes?.push(done);
      }
      return out;
    });
    reverting = work.catch(() => undefined);
    return work;
  }

  /** Stale approvals are how wrong things get sent: a new ask, a new card or the kill switch drops the open one. */
  function dropCard(run?: Run): void {
    const p = pending;
    if (!p) return;
    closeCard('dropped');
    void write(p.owner, 'approval', { kind: p.card.kind, target: p.card.target, decision: 'dropped' }, run);
    void revert(p.owner, p.fills, run?.writes);
  }

  function updateCard(p: Pending, info: ApprovalInfo, how?: 'click' | 'word', run?: Run): Promise<void> {
    p.snap = String(info.snap ?? '');
    p.card = { ...p.card, title: clip(info.title, 200) || p.card.title, detail: clip(info.detail, 600), note: lines.changedNote };
    emit('approval', { card: p.card });
    const data: Record<string, unknown> = { kind: p.card.kind, target: p.card.target, decision: 'changed' };
    if (how) data.how = how;
    return write(p.owner, 'approval', data, run);
  }

  /** A fill or a switch while a card is open: read what would run again, and say so on the card when it changed. */
  async function refreshCard(run?: Run): Promise<void> {
    const p = pending;
    if (!p || p.card.kind !== 'control' || typeof adapter.describe !== 'function') return;
    let info: ApprovalInfo;
    try {
      info = await adapter.describe(p.card.target);
    } catch {
      return;
    }
    if (pending !== p || !info || String(info.snap ?? '') === p.snap) return;
    void updateCard(p, info, undefined, run);
  }

  async function describeFor(control: ControlInfo | undefined, id: string): Promise<ApprovalInfo> {
    if (typeof adapter.describe === 'function') return adapter.describe(id);
    return { title: control?.label ?? id, detail: control?.about ?? '', snap: JSON.stringify(control ?? { id }) };
  }

  /* ---------------------------------------------------------------- */
  /* Keeping                                                           */
  /* ---------------------------------------------------------------- */

  function addFinding(owner: Owner, passage: string, page: string, claim: string, receipt: boolean): void {
    const text = clip(claim, 260);
    if (!text) return;
    const finding: Finding = { id: makeId('f-'), ask: clip(owner.ask, 200), passage, page, claim: text, at: isoNow() };
    if (receipt) finding.receipt = true;
    findings.push(finding);
    if (findings.length > MAX_FINDINGS) findings.splice(0, findings.length - MAX_FINDINGS);
    emit('finding', finding);
  }

  function remember(turn: Turn): void {
    history.push(turn);
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
  }

  function isoNow(): string {
    const d = now();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : new Date().toISOString();
  }

  /* ---------------------------------------------------------------- */
  /* Runs                                                              */
  /* ---------------------------------------------------------------- */

  function newRun(ask: string, via: string, kind: Run['kind'], pol: Policy, handsFree = false, byCode = false): Run {
    return {
      id: makeId(kind === 'ask' ? 'a-' : 'x-'),
      t0: clock(),
      ask,
      via,
      kind,
      handsFree,
      byCode,
      // Actions from outside come one at a time, so they share one list until a card is decided.
      fills: kind === 'ask' ? new Map() : sideFills,
      policy: pol,
      ctl: createStop(),
      dead: false,
      finished: false,
      silent: false,
      counters: { page: '', highlights: 0, inks: 0, findings: 0, says: 0, views: 0, pendingApproval: false },
      said: [],
      saidWords: 0,
      forced: null,
      held: '',
      mentions: null,
      handedOff: false,
      refusal: '',
      appSpoke: false,
      askLine: false,
      pointed: [],
      about: [],
      aboutOn: [],
      pages: [],
      verified: 0,
      blocked: 0,
      went: 0,
      acted: 0,
      asked: 0,
      views: 0,
      firstHighlightMs: null,
      hops: 0,
      engine: 'none',
      usage: null,
      decisions: [],
      misses: [],
      writes: [],
      trailWarned: false,
      resolve: () => undefined,
    };
  }

  function resultOf(run: Run, stop: AskStop): AskResult {
    const result: AskResult = {
      id: run.id,
      ask: run.ask,
      via: run.via as AskResult['via'],
      said: [...run.said],
      pointed: [...run.pointed],
      pages: [...run.pages],
      verified: run.verified,
      blocked: run.blocked,
      went: run.went,
      acted: run.acted,
      asked: run.asked,
      views: run.views,
      firstHighlightMs: run.firstHighlightMs,
      ms: Math.max(0, Math.round(clock() - run.t0)),
      hops: run.hops,
      engine: run.engine,
      stop,
      decisions: [...run.decisions],
    };
    if (run.about.length) result.about = [...run.about];
    if (run.instant) result.instant = run.instant;
    if (run.label) result.label = run.label;
    if (run.keyword) result.keyword = true;
    if (run.handedOff) result.handedOff = true;
    if (run.notice) result.notice = run.notice;
    if (run.usage) result.usage = { ...run.usage };
    if (run.allowance) result.allowance = { ...run.allowance };
    return result;
  }

  /** The last word on a run: write done, emit done, then resolve once every trail write has settled. */
  function finish(run: Run, stop: AskStop): void {
    if (run.finished) return;
    run.finished = true;
    run.dead = true;
    if (current === run) current = null;
    const result = resultOf(run, stop);
    if (run.kind === 'ask' && !run.silent) {
      void write(
        run,
        'done',
        {
          stop,
          ms: result.ms,
          first_highlight_ms: run.firstHighlightMs,
          hops: run.hops,
          verified: run.verified,
          blocked: run.blocked,
          went: run.went,
          acted: run.acted,
          asked: run.asked,
          views: run.views,
          // How many things the person pointed at as they asked. Not which ones.
          ...(run.about.length ? { pointed: run.about.length } : {}),
          said_words: run.saidWords,
          ...(run.keyword ? { keyword: true } : {}),
          ...(run.handedOff ? { handed_off: true } : {}),
          usage: run.usage ? { ...run.usage } : null,
        },
        run,
      );
      emit('done', result);
    }
    void Promise.all(run.writes).then(() => run.resolve(result));
  }

  /** Stop a run where it is: abort the stream, hush, and finish it as stopped. */
  function halt(run: Run, loud: boolean): void {
    if (run.finished) return;
    run.dead = true;
    try {
      run.ctl.abort();
    } catch {
      // Already aborted.
    }
    emit('hush', {});
    // Stopped before a card was up: nobody is going to approve what was filled in. With one up, the card decides.
    if (run.kind === 'ask' && run.fills.size && pending?.fills !== run.fills) void revert(run, run.fills, run.writes);
    finish(run, 'stopped');
    if (loud) state(pending ? 'ask' : 'idle');
  }

  function shownSomething(run: Run): boolean {
    return run.verified + run.views + run.went + run.acted + run.asked > 0;
  }

  /** Nothing marked, made or changed. Being taken to a page is an answer only when the ask ended there. */
  function unanswered(run: Run): boolean {
    return run.verified + run.views + run.acted + run.asked === 0 && (run.went === 0 || run.hops > 0);
  }

  /** The kept line is said once something has been shown. One about a view that is now there would come too late. */
  function releaseHeld(run: Run): void {
    if (!run.held || run.dead || unanswered(run) || run.views) return;
    const text = run.held;
    run.held = '';
    if (!run.forced && !run.appSpoke) speak(run, run, text, 'model');
  }

  /** Nothing answered: the app may take the ask, and only then is anything said about it. */
  async function endUnanswered(run: Run, stop: AskStop, ask: string): Promise<void> {
    if (opts.onUnanswered) {
      try {
        run.handedOff = (await opts.onUnanswered(ask, { id: run.id, via: run.via, page: run.counters.page, said: run.held })) === true;
      } catch (err) {
        adapterError(run, 'onUnanswered', err);
      }
      if (run.dead) return;
    }
    if (!run.handedOff) {
      if (run.mentions) speak(run, run, `${lines.notFound} ${offLimitsLine(run.mentions)}`, 'app');
      else if (run.refusal) speak(run, run, run.refusal, 'app');
      else if (run.held) speak(run, run, run.held, 'model');
      else speak(run, run, lines.notFound, 'app');
    }
    conclude(run, stop);
  }

  const offLimitsLine = (page: PageInfo): string => lines.offLimits.split('{page}').join(clip(page.name, 80) || page.id);

  /** The normal end of an ask: the forced line, "not found" when nothing happened, the last states, history. */
  function complete(run: Run, stop: AskStop, failed = false): void {
    if (run.dead || run.finished) return;
    flushForced(run);
    // "Done." after a press that was refused is not true, and neither is "not found".
    if (!failed && run.refusal && !opts.onUnanswered && !run.appSpoke && !NO.test([...run.said, run.held].join(' ')) && !run.acted && !run.asked && !run.views && !run.verified && (stop === 'end' || stop === 'max_tokens')) {
      run.held = '';
      force(run, run.refusal, null);
      flushForced(run);
    }
    if (!failed && !run.instant && !run.appSpoke && unanswered(run) && (stop === 'end' || stop === 'max_tokens' || stop === 'offline') && (opts.onUnanswered || run.mentions)) {
      void endUnanswered(run, stop, run.ask);
      return;
    }
    if (run.held && !run.said.length) speak(run, run, run.held, 'model');
    if (!run.instant && !run.said.length && !shownSomething(run)) speak(run, run, lines.notFound, 'app');
    conclude(run, stop, failed);
  }

  function conclude(run: Run, stop: AskStop, failed = false): void {
    const cant = failed || stop === 'policy' || stop === 'error' || stop === 'refusal' || (!run.instant && !run.handedOff && !shownSomething(run));
    if (pending) state('ask', { ask: run.id, label: pending.card.title });
    else {
      state(cant ? 'cant' : 'done', { ask: run.id });
      state('idle', { ask: run.id });
    }
    // An ask the policy answered would carry the name of a withheld page into later prompts.
    if (run.kind === 'ask' && !run.instant && stop !== 'policy' && (run.said.length || run.slate)) remember({ ask: run.ask, said: run.said.join(' '), pointed: [...run.pointed], ...(run.aboutOn.length && run.on ? { about: [...run.aboutOn], on: run.on } : {}), ...(run.slate ? { slate: run.slate } : {}) });
    finish(run, stop);
  }

  function failRun(run: Run, code: string, err: unknown, stop: AskStop = 'error'): void {
    if (run.dead) return;
    const text = message(err);
    // The app's own server said why. Its words are the answer, once, and not beside a guess at the reason.
    const own = code === 'rate_limit' && isProviderError(err) && err.fromServer === true;
    log(run, 'error', { code, message: text });
    emit('error', { message: text, code, ...(own ? { said: true } : {}) });
    if (own) speak(run, run, sentence(clip(text, 240)), 'app');
    else if (code === 'allowance') speak(run, run, lines.allowanceOut, 'app');
    else speak(run, run, `${lines.failed} ${REASONS[code] ?? REASONS.internal}`, 'app');
    complete(run, stop, true);
  }

  /** An adapter call that failed inside a run: logged, and the run goes on. */
  function adapterError(run: Run, what: string, err: unknown): void {
    log(run, 'error', { code: 'adapter', message: clip(`${what}: ${message(err)}`, 240) });
  }

  /**
   * A fill or a switch changes the controls the plan goes on to use: a save that had nothing to save
   * may be ready now. Read them again, keeping only the ones the model was shown.
   */
  async function refreshControls(run: Run, plan: PlanCtx): Promise<void> {
    let fresh: ControlInfo[];
    try {
      fresh = filterSnapshot(run.policy, await adapter.snapshot(why(run, 'check'))).snapshot.controls ?? [];
    } catch {
      return;
    }
    if (run.dead) return;
    const shown = new Set((plan.filtered.controls ?? []).map((c) => idKey(c.id)));
    plan.filtered = { ...plan.filtered, controls: fresh.filter((c) => shown.has(idKey(c.id))) };
  }

  /* ---------------------------------------------------------------- */
  /* Carrying out                                                      */
  /* ---------------------------------------------------------------- */

  async function navigate(run: Run, page: string, plan: PlanCtx | null): Promise<boolean> {
    if (run.dead) return false;
    const info = plan ? findPage(plan.filtered, page) : undefined;
    state('going', { ask: run.id, label: clip(info?.name ?? page, 80) });
    try {
      await adapter.go(page);
    } catch (err) {
      adapterError(run, `go ${page}`, err);
      return false;
    }
    if (run.dead) return false;
    run.went++;
    run.counters.page = page;
    run.pages.push(page);
    if (plan && info?.ahead && info.loaded !== false) await meet(run, plan, info.id);
    return !run.dead;
  }

  /** Reads a page that was only read ahead, now that it is open, to hold the answer against. */
  async function meet(run: Run, plan: PlanCtx, page: string): Promise<void> {
    const snap = await readApp(run);
    const f = snap && !run.dead ? filter(run, snap) : null;
    if (!f) return;
    const now = new Map<string, string>();
    for (const p of f.snapshot.passages) if (idKey(p.page) === idKey(page) && !now.has(p.text)) now.set(p.text, p.id);
    const before = plan.filtered.passages.filter((p) => idKey(p.page) === idKey(page));
    plan.arrived = { page, now, same: before.every((p) => now.has(p.text)) };
  }

  /**
   * Whether a line about the page just opened still holds. chunk: the passage it points at. Without one, some
   * passage has to have been pointed at already, or the whole page has to be as it was.
   */
  function holds(run: Run, plan: PlanCtx, decision: Decision, chunk?: string): boolean {
    const a = plan.arrived;
    if (!a) return true;
    const passage = chunk ? findPassage(plan.filtered, chunk) : undefined;
    if (chunk ? !passage || idKey(passage.page) !== idKey(a.page) || a.now.has(passage.text) : a.same || a.shown) return true;
    decision.verdict = 'block';
    decision.rule = 'page.changed';
    decision.reason = 'The page has changed since it was read ahead, so it is read again.';
    run.blocked++;
    plan.stale = true;
    plan.hopTo = a.page;
    return false;
  }

  /** A pointer or a control on another page: go there first, and log the move as implied. */
  async function impliedGo(run: Run, page: string, plan: PlanCtx, via?: string): Promise<boolean> {
    if (idKey(page) === idKey(run.counters.page)) return true;
    const decision: Decision = {
      verdict: 'allow',
      rule: 'go.ok',
      reason: 'Implied: what comes next is on that page.',
      action: { do: 'go', page },
      impliedGo: page,
    };
    emit('action', { ask: run.id, ms: Math.round(clock() - run.t0), decision });
    const data: Record<string, unknown> = { do: 'go', verdict: 'allow', rule: 'go.ok', reason: decision.reason, target: page, implied: true };
    if (via) data.via = via;
    log(run, 'action', data);
    return navigate(run, page, plan);
  }

  function serverBlocked(run: Run, raw: Record<string, unknown>): Decision {
    const rule = clip(raw.rule, 60) || 'unknown';
    const decision: Decision = {
      verdict: 'block',
      rule: `server.${rule}`,
      reason: clip(raw.reason, 240) || 'The server blocked this line.',
      action: null,
    };
    run.decisions.push(decision);
    run.blocked++;
    emit('action', { ask: run.id, ms: Math.round(clock() - run.t0), decision });
    log(run, 'action', { do: '_blocked', verdict: 'block', rule: decision.rule, reason: decision.reason });
    const line = clip(raw.line, 300);
    if (!run.askLine) {
      if (line) force(run, sentence(line), null);
      else if (rule === 'control.not_ready') force(run, lines.notReady, null);
      else noteRefusal(run, rule, raw.verb);
    }
    return decision;
  }

  /**
   * A press the rules do not allow, or an answer with a number nobody can find, never ends in silence. The
   * reason is said at the end, and only when nothing else answered the ask.
   */
  function noteRefusal(run: Run, rule: string, verb: unknown): void {
    if (rule === 'say.figure') run.refusal ||= lines.unconfirmed;
    else if ((verb === 'press' || verb === 'fill') && PRESS_RULES.has(rule)) run.refusal = lines.notMine;
  }

  /** Keeps a highlight that pointed at nothing, or at more than one thing, so the model can be told. */
  function noteMiss(run: Run, rule: unknown, chunk: unknown, quote: unknown): void {
    if (typeof rule !== 'string' || !MISS_RULES.has(rule) || run.misses.length >= 3) return;
    const words = clip(quote, 300);
    if (words) run.misses.push({ chunk: clip(chunk, 24), quote: words });
  }

  /**
   * One line, through the gate and then out. Lines of a plan arrive here one at a time, in order.
   * fromPlan: the line came from a model stream, so server markers and the hop rule apply.
   */
  async function handleLine(run: Run, plan: PlanCtx, raw: unknown, fromPlan: boolean, via?: string): Promise<Decision | null> {
    if (run.dead || plan.stale) return null;
    if (fromPlan && isRecord(raw)) {
      if (raw.do === '_end') return null;
      if (raw.do === '_blocked') {
        noteMiss(run, raw.rule, raw.chunk, raw.quote);
        return serverBlocked(run, raw);
      }
      if (plan.retry && raw.do !== 'highlight' && raw.do !== 'ink') return null;
      // After a go to a page that was not loaded, only the say line of this stream still counts.
      if (plan.hopTo && raw.do !== 'say') return null;
    } else if (fromPlan && plan.hopTo) return null;

    run.counters.pendingApproval = pending !== null;
    let decision: Decision;
    try {
      decision = checkAction(raw, { snapshot: plan.filtered, policy: run.policy, counters: run.counters, withheld: plan.withheld, ask: run.ask });
    } catch (err) {
      decision = { verdict: 'block', rule: 'action.unknown', reason: clip(`The line could not be checked: ${message(err)}`, 240), action: null };
    }
    run.decisions.push(decision);

    if (decision.verdict === 'block') {
      run.blocked++;
      record(run, decision, raw, via);
      if (fromPlan && decision.action?.do === 'highlight') noteMiss(run, decision.rule, decision.action.chunk, decision.action.quote);
      if (!run.askLine) {
        if (decision.line) force(run, sentence(decision.line), null);
        else if (decision.rule === 'control.not_ready') force(run, lines.notReady, null);
        else noteRefusal(run, decision.rule, isRecord(raw) ? raw.do : '');
      }
      return decision;
    }
    if (!decision.action) {
      record(run, decision, raw, via);
      return decision;
    }
    countFill(run.counters, decision);
    try {
      await carryOut(run, plan, decision, raw, via);
      releaseHeld(run);
    } catch (err) {
      adapterError(run, decision.action.do, err);
    }
    return decision;
  }

  async function carryOut(run: Run, plan: PlanCtx, decision: Decision, raw: unknown, via?: string): Promise<void> {
    const action = decision.action as Action;
    switch (action.do) {
      case 'go': {
        record(run, decision, raw, via);
        if (run.dead) return;
        if (decision.verdict === 'ask') {
          const target = findPage(plan.filtered, action.page);
          const card = openCard(
            run,
            'go',
            target?.id ?? action.page,
            'openidiom',
            { title: `Open ${clip(target?.name ?? action.page, 120)}`, detail: clip(target?.url ?? target?.about ?? '', 300), snap: `go:${target?.id ?? action.page}` },
            decision.clickOnly === true,
            'Open page',
            run.fills,
          );
          run.asked++;
          decision.card = card.id;
          force(run, lines.goAsk, card.id);
          run.askLine = true;
          return;
        }
        if (decision.rule === 'go.already' || idKey(action.page) === idKey(run.counters.page)) {
          // "Opening results", said on that very page, answers nothing either. Once is enough to ask again.
          if (plan.hop === 0) plan.wentRead = true;
          return;
        }
        if (!(await navigate(run, action.page, plan))) return;
        const target = findPage(plan.filtered, action.page);
        if (target && target.loaded === false && readable(run.policy, target)) plan.hopTo = target.id;
        else plan.wentRead = true;
        return;
      }

      case 'highlight':
      case 'ink': {
        if (decision.impliedGo && !(await impliedGo(run, decision.impliedGo, plan, via))) {
          record(run, decision, raw, via);
          return;
        }
        const good = holds(run, plan, decision, action.chunk);
        record(run, decision, raw, via);
        if (run.dead || !good) return;
        const range = decision.range ?? { start: 0, end: 0 };
        // On the open page the same passage may have another id than in the copy that was read ahead.
        const meant = findPassage(plan.filtered, action.chunk);
        const there = meant && plan.arrived && idKey(meant.page) === idKey(plan.arrived.page) ? plan.arrived : undefined;
        const chunk = (meant && there?.now.get(meant.text)) || action.chunk;
        if (there) there.shown = true;
        if (action.do === 'highlight') {
          let box: Box | void | false;
          try {
            box = await adapter.highlight(chunk, range, action.note);
          } catch (err) {
            adapterError(run, `highlight ${action.chunk}`, err);
            return;
          }
          if (run.dead) return;
          if (box === false) {
            decision.verdict = 'block';
            decision.rule = 'row.not_here';
            decision.reason = 'That row is not on the page the person sees. Say the answer, or open the page that has it.';
            log(run, 'error', { code: 'adapter', message: `highlight ${action.chunk}: not on the page` });
            return;
          }
          run.verified++;
          run.counters.highlights++;
          countMark(run.counters, decision);
          run.pointed.push(chunk);
          if (!run.instant && meant && !isToolPage(meant.page)) {
            const mark = { ask: run.id, page: meant.page, text: meant.text, quote: meant.text.slice(range.start, range.end), ...(action.note ? { note: action.note } : {}) };
            lastShown = [...lastShown.filter((m) => m.ask === run.id), mark];
          }
          if (run.firstHighlightMs === null) {
            run.firstHighlightMs = Math.max(0, Math.round(clock() - run.t0));
            state('landed', box ? { ask: run.id, box } : { ask: run.id });
          }
        } else {
          try {
            await adapter.ink(chunk, range, action.shape === 'circle' ? 'circle' : 'underline');
          } catch (err) {
            adapterError(run, `ink ${action.chunk}`, err);
            return;
          }
          if (run.dead) return;
          run.verified++;
          run.counters.inks++;
          countMark(run.counters, decision);
        }
        return;
      }

      case 'say': {
        // "Opening deals." states nothing that could have changed.
        const good = soundsLikeOpening([action.text]) || holds(run, plan, decision);
        record(run, decision, raw, via);
        if (run.dead || !good) return;
        run.counters.says++;
        const f = run.forced;
        if (f) {
          run.forced = null;
          if (forcedStillTrue(f)) {
            speak(run, run, f.text, 'app');
            run.appSpoke = true;
          }
          // The model never gets to say "done" about something only the person can approve.
          return;
        }
        if (run.appSpoke) return;
        if ((opts.onUnanswered || run.mentions) && unanswered(run)) {
          run.held ||= action.text;
          return;
        }
        speak(run, run, action.text, 'model');
        return;
      }

      case 'finding': {
        const good = holds(run, plan, decision, action.chunk);
        record(run, decision, raw, via);
        if (run.dead || !good) return;
        const passage = findPassage(plan.filtered, action.chunk);
        addFinding(run, passage?.id ?? action.chunk, passage?.page ?? run.counters.page, action.claim, false);
        run.counters.findings++;
        return;
      }

      case 'view': {
        const good = holds(run, plan, decision);
        record(run, decision, raw, via);
        if (run.dead || !good || !decision.view) return;
        const view: SavedView = { ...decision.view, id: makeId('v-'), ask: clip(run.ask, 200), at: isoNow() };
        views.push(view);
        if (views.length > MAX_VIEWS) views.splice(0, views.length - MAX_VIEWS);
        run.views++;
        run.counters.views++;
        emit('view', view);
        if (typeof adapter.showView === 'function') {
          try {
            await adapter.showView(view);
          } catch (err) {
            adapterError(run, 'show view', err);
          }
        }
        return;
      }

      case 'slate': {
        const good = holds(run, plan, decision);
        record(run, decision, raw, via);
        if (run.dead || !good || typeof adapter.showSlate !== 'function') return;
        try {
          await adapter.showSlate(action, clip(run.ask, 200));
        } catch (err) {
          adapterError(run, 'show slate', err);
          return;
        }
        run.slate = action.title || plan.filtered.slates?.open?.title;
        run.views++;
        run.counters.views++;
        return;
      }

      case 'fill': {
        if (decision.impliedGo && !(await impliedGo(run, decision.impliedGo, plan, via))) {
          record(run, decision, raw, via);
          return;
        }
        record(run, decision, raw, via);
        if (run.dead) return;
        if (typeof adapter.fill !== 'function') {
          adapterError(run, `fill ${action.control}`, new Error('This app cannot fill fields.'));
          return;
        }
        if (findControl(plan.filtered, action.control)?.rereads) {
          // Nothing of the person's was changed, so this is a step on the way like opening a page, and no answer yet.
          state('going', { ask: run.id, label: clip(action.value, 80) });
          try {
            await adapter.fill(action.control, action.value);
          } catch (err) {
            adapterError(run, `fill ${action.control}`, err);
            return;
          }
          if (run.dead) return;
          run.went++;
          plan.hopTo = run.counters.page;
          return;
        }
        try {
          await changeControl(run.fills, action.control, () => adapter.fill!(action.control, action.value));
        } catch (err) {
          adapterError(run, `fill ${action.control}`, err);
          return;
        }
        if (run.dead) return;
        run.acted++;
        await refreshControls(run, plan);
        await refreshCard(run);
        return;
      }

      case 'press': {
        const control = findControl(plan.filtered, action.control);
        if (decision.impliedGo && !(await impliedGo(run, decision.impliedGo, plan, via))) {
          record(run, decision, raw, via);
          return;
        }
        record(run, decision, raw, via);
        if (run.dead) return;

        // A switch the gate lets through is set at once, in plain view, like a field. One that
        // needs a say-so gets the same card as a button, and is only set once the person approves.
        let toggleTo: boolean | undefined;
        if (control?.kind === 'toggle') {
          if (decision.rule === 'toggle.already') return;
          const on = action.to === 'on' ? true : action.to === 'off' ? false : control.value !== 'on';
          if (typeof adapter.setToggle !== 'function') {
            adapterError(run, `switch ${action.control}`, new Error('This app cannot set switches.'));
            return;
          }
          toggleTo = on;
        }
        if (control?.kind === 'toggle' && decision.verdict !== 'ask') {
          const on = toggleTo === true;
          try {
            await changeControl(run.fills, action.control, () => adapter.setToggle!(action.control, on));
          } catch (err) {
            adapterError(run, `switch ${action.control}`, err);
            return;
          }
          if (run.dead) return;
          run.acted++;
          await refreshControls(run, plan);
          await refreshCard(run);
          return;
        }

        if (decision.verdict === 'ask') {
          if (toggleTo === undefined && typeof adapter.run !== 'function') {
            adapterError(run, `press ${action.control}`, new Error('This app cannot run controls.'));
            if (!run.askLine) force(run, lines.notReady, null);
            return;
          }
          let info: ApprovalInfo;
          try {
            info = await describeFor(control, action.control);
          } catch (err) {
            adapterError(run, `describe ${action.control}`, err);
            if (!run.askLine) force(run, lines.notReady, null);
            return;
          }
          if (run.dead) return;
          if (pending) dropCard(run);
          const card = openCard(run, 'control', control?.id ?? action.control, 'openidiom', info, decision.clickOnly === true, confirmLabelFor(info, control, toggleTo), run.fills);
          if (pending && toggleTo !== undefined) pending.toggleTo = toggleTo;
          run.asked++;
          decision.card = card.id;
          force(run, clip(info.askLine, 300) || lines.approveAsk, card.id);
          run.askLine = true;
          return;
        }

        // A button that runs at once.
        if (typeof adapter.run !== 'function') {
          adapterError(run, `press ${action.control}`, new Error('This app cannot run controls.'));
          return;
        }
        let outcome: RunOutcome | void;
        try {
          outcome = await adapter.run(action.control);
        } catch (err) {
          adapterError(run, `press ${action.control}`, err);
          return;
        }
        run.acted++;
        // The control ran, so the trail says so even when the ask was stopped meanwhile.
        void write(run, 'ran', { control: control?.id ?? action.control }, run);
        if (outcome && outcome.receipt) {
          const passage = outcome.passage ? findPassage(plan.filtered, outcome.passage) : undefined;
          addFinding(run, passage?.id ?? clip(outcome.passage, 24), passage?.page ?? run.counters.page, outcome.receipt, true);
        }
        if (run.dead) return;
        await refreshControls(run, plan);
        await refreshCard(run);
        return;
      }

      default:
        record(run, decision, raw, via);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Asking                                                            */
  /* ---------------------------------------------------------------- */

  /** What the adapter is told about a read. A press or a call from outside an ask has no words to go by. */
  const why = (owner: Owner, reason: SnapshotRequest['reason']): SnapshotRequest => (owner.ask ? { ask: owner.ask, reason } : { reason });

  async function readApp(run: Run): Promise<Snapshot | null> {
    try {
      const snap = await adapter.snapshot(why(run, 'ask'));
      if (!isRecord(snap)) throw new Error('The adapter gave no snapshot.');
      return snap as unknown as Snapshot;
    } catch (err) {
      if (!run.dead) failRun(run, 'adapter', err);
      return null;
    }
  }

  function filter(run: Run, snap: Snapshot): ReturnType<typeof filterSnapshot> | null {
    try {
      return filterSnapshot(run.policy, snap);
    } catch (err) {
      failRun(run, 'internal', err);
      return null;
    }
  }

  function siteOk(pol: Policy, url: unknown): boolean {
    if (!pol.sites || (!pol.sites.allow?.length && !pol.sites.block?.length)) return true;
    if (typeof url !== 'string' || !url) return true;
    try {
      return siteAllowed(pol, url);
    } catch {
      return false;
    }
  }

  function hostOk(pol: Policy, host: string): boolean {
    try {
      return hostAllowed(pol, host);
    } catch {
      return false;
    }
  }

  function withoutBlind(snap: Snapshot): Snapshot {
    return { ...snap, pages: (snap.pages ?? []).filter((p) => p.loaded !== false || idKey(p.id) === idKey(snap.page)) };
  }

  /** Nothing the model may read, no control it may use, and no page it could still open to read. */
  function nothingReadable(pol: Policy, filtered: Snapshot, hop: number): boolean {
    if ((filtered.passages ?? []).length) return false;
    if (pol.mode === 'act' && (filtered.controls ?? []).length) return false;
    if (!pol.verbs.includes('go') || hop >= pol.limits.hops) return true;
    return !(filtered.pages ?? []).some((p) => p.loaded === false && p.id !== filtered.page && readable(pol, p));
  }

  async function pickProvider(): Promise<Provider | null> {
    const given = opts.provider;
    try {
      const value = typeof given === 'function' ? await given() : given;
      return isRecord(value) && typeof value.plan === 'function' ? (value as unknown as Provider) : null;
    } catch {
      return null;
    }
  }

  function readData(filtered: Snapshot, f: ReturnType<typeof filterSnapshot>): Record<string, unknown> {
    const passages = filtered.passages ?? [];
    const ahead = (filtered.pages ?? []).filter((p) => p.ahead && passages.some((q) => q.page === p.id)).map((p) => p.id);
    return {
      pages: [...new Set(passages.map((p) => p.page))],
      ...(ahead.length ? { ahead } : {}),
      passages: passages.length,
      chars: passages.reduce((sum, p) => sum + String(p.text ?? '').length, 0),
      withheld: { pages: f.withheld?.pages ?? 0, passages: f.withheld?.passages ?? 0, controls: f.withheld?.controls ?? 0 },
      redacted: { ...(f.redacted ?? {}) },
    };
  }

  async function askData(run: Run, snap: Snapshot): Promise<Record<string, unknown>> {
    const data: Record<string, unknown> = { actor, role: role ?? null, via: run.via };
    if (run.policy.trail.ask_text) data.text = run.ask;
    else data.text_hash = await sha256Hex(run.ask);
    // An ask the app's own code made is not a person asking, so whoever counts can leave it out.
    if (run.byCode) data.by_code = true;
    if (run.resumes) data.resumes = run.resumes;
    data.page = typeof snap.page === 'string' ? snap.page : null;
    data.url = typeof snap.url === 'string' ? snap.url : null;
    return data;
  }

  async function main(run: Run): Promise<void> {
    const pol = run.policy;
    if (!pol.enabled) {
      const reason = invalid.length ? clip(`The policy did not parse, so everything is off. ${invalid.join(' ')}`, 240) : 'Switched off by policy.';
      log(run, 'policy', { rule: 'policy.off', reason });
      speak(run, run, lines.off, 'app');
      return complete(run, 'policy');
    }

    // Commands that need no page at all, matched before anything is read.
    const quick = matchInstant(run.ask, { pages: [], pending: pending !== null });
    // "help" can be the name of a page, "show me again" needs the page, and with nothing said yet there is nothing to repeat.
    const later = quick?.kind === 'help' || quick?.kind === 'reshow' || (quick?.kind === 'again' && !lastScroll) || (quick?.kind === 'repeat' && !history.at(-1)?.said);
    if (quick && !later) return instant(run, quick, null);

    if (!pending && personVia(run.via) && typeof adapter.command === 'function') {
      const own = await adapter.command(run.ask).catch(() => null);
      if (run.dead) return;
      if (own) {
        run.instant = own.name;
        run.engine = 'instant';
        run.about = (own.about ?? []).map((t) => clip(t, 200));
        log(run, 'instant', { name: own.name });
        emit('hush', {});
        if (own.say) speak(run, run, own.say, 'app');
        return complete(run, 'instant');
      }
    }

    await reverting;
    if (run.dead) return;
    const snap = await readApp(run);
    if (!snap || run.dead) return;
    if (!siteOk(pol, snap.url)) {
      log(run, 'policy', { rule: 'policy.site', reason: 'This site is not allowed by policy.' });
      speak(run, run, lines.siteBlocked, 'app');
      return complete(run, 'policy');
    }
    const open = matchInstant(run.ask, { pages: Array.isArray(snap.pages) ? snap.pages : [], pending: pending !== null });
    const named = offLimitsPage(pol, snap, run.ask);
    if (open && !named && (open.kind === 'open' || open.kind === 'help' || (open.kind === 'reshow' && lastShown.length))) return instant(run, open, snap);

    const hadCard = pending !== null;
    dropCard(run);
    if (run.kind === 'ask') sideFills.clear();
    emit('hush', {});
    try {
      await adapter.clearMarks('all');
    } catch {
      // Nothing to clear.
    }
    if (run.dead) return;
    state('thinking', { ask: run.id });
    run.pages.push(String(snap.page ?? ''));
    log(run, 'ask', askData(run, snap));
    if (named) {
      // The policy is the answer, so no model is asked and nothing of the page is looked for.
      const page = clip(named.name, 80) || named.id;
      log(run, 'policy', { rule: 'policy.never_read', page: named.id, reason: clip(`${page} is never read, so it was withheld.`, 240) });
      speak(run, run, offLimitsLine(named), 'app');
      return complete(run, 'policy');
    }
    // The form may have been put back since it was read.
    await reverting;
    if (run.dead) return;
    const fresh = hadCard ? await readApp(run) : snap;
    if (!fresh || run.dead) return;
    run.mentions = offLimitsPage(pol, fresh, run.ask, true);
    await plans(run, fresh);
  }

  async function plans(run: Run, first: Snapshot): Promise<void> {
    const pol = run.policy;
    let snap = first;
    let provider: Provider | null = null;
    let retry: PointerMiss[] | null = null;
    /** What the person pointed at when they asked. On the page an ask leads to, it is no longer there to read. */
    let meant: PointedAt[] = [];
    for (let hop = 0, plans = 0; ; plans++) {
      if (plans > 0) {
        // While a highlight is put right the answer is already being spoken, so the orb stays as it is.
        if (!retry) state('thinking', { ask: run.id });
        const next = await readApp(run);
        if (!next || run.dead) return;
        snap = next;
      }
      const f = filter(run, snap);
      if (!f) return;
      const filtered = f.snapshot;
      // No plan comes after this one, so there would be nobody left to read what a look down a list brings in.
      if (hop >= pol.limits.hops) filtered.controls = (filtered.controls ?? []).filter((c) => !c.rereads);
      if (plans === 0) {
        // Each keeps the page it is on, which is not always the open one: a row in a custom view can come from another.
        const pageOf = (m: PointedAt): Turn['on'] => {
          const at = (m.passage && findPassage(filtered, m.passage)?.page) || filtered.page;
          const url = findPage(filtered, at)?.url ?? (at === filtered.page ? filtered.url : undefined);
          return at ? { id: at, ...(url ? { url } : {}) } : undefined;
        };
        meant = pointsOf(filtered).map((m) => ({ ...m, on: pageOf(m) }));
        // A pointer that only rested there counts once the words need it.
        const deictic = /\b(?:this|that|these|those|both|here)\b/i.test(run.ask);
        const plural = /\b(?:these|those|both)\b|\bthis\b.*\bthis\b/i.test(run.ask);
        const all = meant.filter((m) => !m.loose || deictic);
        const about = all[0]?.loose && !plural ? all.slice(-1) : all;
        run.about = about.map((m) => clip(m.text, 200));
        // An earlier ask is held against one page, so what was on another is not told again.
        run.on = about.at(-1)?.on;
        run.aboutOn = about.filter((m) => m.on?.id === run.on?.id).map((m) => clip(m.text, 200));
      } else if (meant.length && !filtered.point) {
        const also = meant.map((m) => ({ text: m.text, ...(m.loose ? { loose: true } : {}), ...(m.on ? { on: m.on } : {}) }));
        filtered.point = also.pop();
        if (also.length) filtered.also = also;
      }
      log(run, 'read', readData(filtered, f));
      run.counters.page = String(filtered.page ?? snap.page ?? '');
      run.counters.says = 0;
      run.misses = [];
      if (nothingReadable(pol, filtered, hop)) {
        log(run, 'policy', { rule: 'policy.read', reason: 'Nothing on this page may be read.' });
        speak(run, run, lines.nothingToRead, 'app');
        return complete(run, 'policy');
      }

      if (plans === 0) {
        provider = await pickProvider();
        if (run.dead) return;
        if (!provider) {
          if (offlineFallback) return offline(run, filtered);
          speak(run, run, lines.noModel, 'app');
          return complete(run, 'error', true);
        }
        const host = String(provider.host ?? '');
        if (!hostOk(pol, host)) {
          log(run, 'policy', { rule: 'policy.host', reason: clip(`Model host ${host || 'unknown'} is not allowed.`, 240) });
          speak(run, run, lines.hostBlocked, 'app');
          return complete(run, 'policy');
        }
        run.engine = `${provider.id} ${provider.model}`.trim();
        run.label = clip(provider.label, 60) || undefined;
      }
      if (!provider) return;

      const input: PlanInput = { ask: run.ask, snapshot: filtered, history: history.slice(-5).map((t) => ({ ...t, pointed: [...t.pointed] })), hop, today: longDate(now()) };
      if (role) input.role = role;
      if (retry) input.retry = retry;
      let built: ReturnType<typeof buildPrompt>;
      try {
        built = buildPrompt(input, { policy: pol, name });
      } catch (err) {
        return failRun(run, 'internal', err);
      }
      const promptText = `${built.prompt.system}\n${built.prompt.user}`;
      // An answer brought along from the page before is no model call, so the trail does not say there was one.
      const kept = provider.kept?.(input) ?? 0;
      if (kept) log(run, 'read', { via: 'kept', pages: [String(filtered.page ?? '')], lines: kept });
      else log(
        run,
        'model',
        sha256Hex(promptText).then((hash) => ({
          provider: String(provider?.id ?? ''),
          host: String(provider?.host ?? ''),
          model: String(provider?.model ?? ''),
          hop,
          ...(input.retry ? { retry: true } : {}),
          prompt_chars: promptText.length,
          prompt_hash: hash,
          ...(built.sent.controlsLeftOut ? { controls_left_out: built.sent.controlsLeftOut } : {}),
        })),
      );
      if (built.sent.controlsLeftOut && !warnedControls) {
        warnedControls = true;
        console.warn(`${name}: ${built.sent.controlsLeftOut} controls did not fit in the request, which holds ${MAX_CONTROLS}. The ones closest to each ask are sent. Offer fewer at a time, for example only those of the page on screen.`);
      }

      // On the last hop the prompt leaves pages it cannot read out of the map, so the gate does too.
      const plan: PlanCtx = { hop, filtered: hop < pol.limits.hops ? filtered : withoutBlind(filtered), hopTo: null, withheld: f.withheldControls, retry: retry !== null };
      // Lines are queued and carried out one at a time, in order; reading the stream never waits on them.
      let queue: Promise<unknown> = Promise.resolve();
      const feeder = createLineFeeder((obj) => {
        if (run.dead) return;
        queue = queue.then(() => handleLine(run, plan, obj, true)).catch((err) => adapterError(run, 'line', err));
      });
      let result: PlanResult | null = null;
      let failure: unknown = null;
      try {
        const cap = retry ? Math.min(maxTokens ?? RETRY_MAX_TOKENS, RETRY_MAX_TOKENS) : (maxTokens ?? (filtered.slates ? SLATE_MAX_TOKENS : undefined));
        const request = cap ? { prompt: built.prompt, input, maxTokens: cap } : { prompt: built.prompt, input };
        result = await provider.plan(request, {
          signal: run.ctl.signal,
          onText: (delta) => {
            if (!run.dead) feeder.push(typeof delta === 'string' ? delta : '');
          },
        });
      } catch (err) {
        failure = err;
      }
      if (run.dead) return;
      feeder.end();
      await queue;
      if (run.dead) return;

      if (result && isRecord(result)) {
        if (result.usage) {
          run.usage = {
            input: (run.usage?.input ?? 0) + (Number(result.usage.input) || 0),
            output: (run.usage?.output ?? 0) + (Number(result.usage.output) || 0),
          };
        }
        if (result.allowance) run.allowance = { ...result.allowance };
        if (typeof result.model === 'string' && result.model) run.engine = `${provider.id} ${result.model}`;
        if (result.label) run.label = clip(result.label, 60);
        if (result.notice) run.notice = clip(result.notice, 160);
        if (result.keyword) run.keyword = true;
      }
      // The answer was given before the retry, so a retry that fails leaves it standing.
      if (retry) {
        if (failure) log(run, 'error', { code: 'retry', message: clip(message(failure), 240) });
        return complete(run, 'end');
      }
      if (failure || !result) {
        if (isProviderError(failure)) {
          if (failure.allowance) run.allowance = { ...failure.allowance };
          return failRun(run, failure.code, failure);
        }
        return failRun(run, 'internal', failure ?? new Error('The provider gave no result.'));
      }
      if (result.stop === 'refusal') {
        // Not an error: the done entry says refusal.
        emit('hush', {});
        try {
          await adapter.clearMarks('highlights');
        } catch {
          // Nothing to clear.
        }
        if (run.dead) return;
        run.said = [];
        run.saidWords = 0;
        run.forced = null;
        run.held = '';
        // The marks are gone, so nothing counts as pointed at.
        run.pointed = [];
        speak(run, run, lines.refused, 'app');
        return complete(run, 'refusal', true);
      }
      if (result.stop === 'aborted') return complete(run, 'aborted');
      if (plan.hopTo && hop < pol.limits.hops + (plan.stale ? 1 : 0) && (result.stop === 'end' || result.stop === 'max_tokens')) {
        run.hops++;
        hop++;
        continue;
      }
      // The model only said it was opening a page it could already read, so nothing is answered yet. Ask again from there.
      const unanswered =
        plan.wentRead && soundsLikeOpening([...run.said, run.held]) && !run.refusal && !result.keyword && !pending && !run.misses.length && !run.counters.highlights && !run.counters.findings && !run.counters.inks && !run.views && !run.acted && !run.askLine;
      if (unanswered && hop < pol.limits.hops && result.stop === 'end') {
        run.hops++;
        hop++;
        continue;
      }
      if (retryOn && result.stop === 'end' && run.misses.length && !result.keyword && !pending && !run.counters.highlights && !run.views && !run.acted) {
        retry = run.misses;
        continue;
      }
      return complete(run, result.stop === 'max_tokens' ? 'max_tokens' : 'end');
    }
  }

  async function offline(run: Run, filtered: Snapshot): Promise<void> {
    run.engine = 'offline matcher';
    run.label = 'Keyword matcher';
    run.keyword = true;
    const plan: PlanCtx = { hop: 0, filtered, hopTo: null };
    let actions: Action[];
    try {
      actions = offlinePlan(filtered, run.ask, { say: lines.offline });
    } catch (err) {
      return failRun(run, 'internal', err);
    }
    for (const action of actions) {
      if (run.dead) return;
      await handleLine(run, plan, action, false);
    }
    if (run.dead) return;
    complete(run, 'offline');
  }

  /** Whether a yes said aloud may approve now. When it may not, the card stays open and the person hears how to. */
  function spokenYes(run: Run): boolean {
    const mode = policy.spoken_approval;
    // A click-only card says so itself.
    if (!pending || pending.card.clickOnly || mode === 'any' || (mode === 'push_to_talk' && !run.handsFree)) return true;
    const p = pending;
    void write(p.owner, 'approval', { kind: p.card.kind, target: p.card.target, decision: 'held', how: 'word', rule: 'policy.spoken_approval' }, run);
    speak(run, run, mode === 'off' ? lines.spokenOff : lines.spokenHeld, 'app');
    return false;
  }

  async function instant(run: Run, cmd: InstantCommand, snap: Snapshot | null): Promise<void> {
    run.instant = cmd.name;
    run.engine = 'instant';
    log(run, 'instant', { name: cmd.name });
    let ok = true;
    switch (cmd.kind) {
      case 'decide':
        // Only the person's own word approves. A line from an outside agent is not one.
        ok = false;
        if (!personVia(run.via)) break;
        if (cmd.approve && !run.byCode && run.via === 'voice' && !spokenYes(run)) break;
        ok = await decideNow(cmd.approve, 'word', run, run.byCode);
        break;
      case 'stop':
        // The ask that was running stopped when this one came in.
        emit('hush', {});
        break;
      case 'clear':
        try {
          await adapter.clearMarks('all');
        } catch (err) {
          adapterError(run, 'clear', err);
          ok = false;
        }
        break;
      case 'back':
        try {
          ok = typeof adapter.back === 'function' ? (await adapter.back()) !== false : false;
        } catch (err) {
          adapterError(run, 'back', err);
          ok = false;
        }
        break;
      case 'forward':
        try {
          ok = typeof adapter.forward === 'function' ? (await adapter.forward()) !== false : false;
        } catch (err) {
          adapterError(run, 'forward', err);
          ok = false;
        }
        break;
      case 'repeat':
        emit('hush', {});
        speak(run, run, history.at(-1)?.said ?? '', 'app');
        break;
      case 'help':
        emit('hush', {});
        speak(run, run, lines.help, 'app');
        break;
      case 'reshow':
        ok = !!snap && (await reshow(run, snap));
        break;
      case 'scroll':
      case 'again': {
        let command: ScrollCommand;
        if (cmd.kind === 'again') {
          const last = lastScroll ?? { kind: 'by', pages: 1 };
          command = cmd.half ? { kind: 'by', pages: last.pages / 2 } : last;
        } else command = cmd.cmd;
        try {
          ok = typeof adapter.scroll === 'function' ? (await adapter.scroll(command)) !== false : false;
        } catch (err) {
          adapterError(run, 'scroll', err);
          ok = false;
        }
        if (cmd.kind === 'scroll' && command.kind === 'by') lastScroll = command;
        break;
      }
      case 'open': {
        if (!snap) {
          ok = false;
          break;
        }
        const f = filter(run, snap);
        if (!f) return;
        run.pages.push(String(snap.page ?? ''));
        run.counters.page = String(f.snapshot.page ?? snap.page ?? '');
        const decision = await handleLine(run, { hop: 0, filtered: f.snapshot, hopTo: null }, { do: 'go', page: cmd.page }, false);
        ok = decision !== null && decision.verdict !== 'block';
        if (decision && decision.verdict === 'block' && !run.forced && !run.dead) {
          speak(run, run, decision.rule === 'id.page' ? lines.notFound : lines.notReady, 'app');
        }
        break;
      }
    }
    if (run.dead) return;
    complete(run, 'instant', !ok);
  }

  /** Marks once more what the last answer marked. Each goes through the gate again, so words that are gone are not marked. */
  async function reshow(run: Run, first: Snapshot): Promise<boolean> {
    const f = filter(run, first);
    if (!f) return false;
    run.pages.push(String(first.page ?? ''));
    run.counters.page = String(f.snapshot.page ?? first.page ?? '');
    let snap: Snapshot = f.snapshot;
    const page = lastShown[0]!.page;
    if (idKey(page) !== idKey(run.counters.page)) {
      const went = await handleLine(run, { hop: 0, filtered: snap, hopTo: null }, { do: 'go', page }, false);
      if (run.dead || went?.verdict !== 'allow') return false;
      const next = await readApp(run);
      const g = next && filter(run, next);
      if (!g) return false;
      snap = g.snapshot;
    }
    try {
      await adapter.clearMarks('highlights');
    } catch {
      // Nothing to clear.
    }
    let shown = 0;
    for (const m of lastShown) {
      // The same words may have another id by now, and they have to stand in the same passage.
      const at = snap.passages.find((p) => idKey(p.page) === idKey(m.page) && p.text === m.text);
      if (!at) continue;
      const d = await handleLine(run, { hop: 0, filtered: snap, hopTo: null }, { do: 'highlight', chunk: at.id, quote: m.quote, ...(m.note ? { note: m.note } : {}) }, false);
      if (run.dead) return false;
      if (d && d.verdict !== 'block') shown++;
    }
    if (!shown) speak(run, run, lines.notFound, 'app');
    return shown > 0;
  }

  /* ---------------------------------------------------------------- */
  /* The person's say-so                                               */
  /* ---------------------------------------------------------------- */

  /**
   * Decide the open card. run: the instant ask the person's word came in, so what is said lands in its
   * result. Returns true when the decision took effect: declined, or approved and run. Resolves once
   * the trail holds the decision.
   */
  async function decideNow(approve: boolean, how: 'click' | 'word', run: Run | null, byCode = false): Promise<boolean> {
    const writes: Promise<void>[] = [];
    try {
      return await decideCard(approve, how, run, byCode, writes);
    } finally {
      await Promise.all(writes);
    }
  }

  async function decideCard(approve: boolean, how: 'click' | 'word', run: Run | null, byCode: boolean, writes: Promise<void>[]): Promise<boolean> {
    const p = pending;
    if (!p || p.busy) return false;
    const owner = p.owner;
    const kind = p.card.kind;
    const target = p.card.target;
    const sideRun = run ?? undefined;
    const note = (type: TrailType, data: Record<string, unknown>): void => {
      writes.push(write(owner, type, data, sideRun));
    };
    const say = (text: string): void => speak(run, run ?? owner, text, 'app');
    const rest = (s: OrbState): void => {
      if (run) return;
      state(s, { ask: owner.id });
      if (s !== 'ask') state('idle', { ask: owner.id });
    };
    const drop = (line: string): false => {
      closeCard('dropped');
      note('approval', { kind, target, decision: 'dropped', how });
      void revert(owner, p.fills, writes);
      say(line);
      rest('cant');
      return false;
    };

    if (!approve) {
      closeCard('declined');
      note('approval', { kind, target, decision: 'declined', how });
      emit('hush', {});
      const back = await revert(owner, p.fills, writes);
      if (run?.dead) return true;
      const no = p.noLine || lines.declined;
      say(back.failed ? lines.notRestored : back.kept ? `${no} ${lines.keptEdit}` : no);
      rest('done');
      return true;
    }
    if (byCode) {
      // The card stays open for the person. Said aloud only when it came as an ask, which waits for an answer.
      note('approval', { kind, target, decision: 'held', how, rule: 'approval.by_code' });
      if (run) say(withButton(lines.byCodeNote, p.card.confirmLabel ?? 'Approve'));
      rest('ask');
      return false;
    }
    if (how === 'word' && p.card.clickOnly) {
      const held = withButton(lines.clickOnlyNote, p.card.confirmLabel ?? 'Approve');
      p.card = { ...p.card, note: held };
      emit('approval', { card: p.card });
      note('approval', { kind, target, decision: 'held', how });
      say(held);
      rest('ask');
      return false;
    }

    p.busy = true;
    try {
      if (p.confirm) {
        const { control, run: work, settle } = p.confirm;
        if (!policy.enabled) return drop(lines.off);
        const verdict = policy.mode === 'act' ? controlVerdict(policy, control) : null;
        // The policy may have changed while the card was open.
        if (!verdict || verdict.verdict === 'block' || (verdict.clickOnly && how === 'word')) return drop(lines.notReady);
        closeCard('approved');
        note('approval', { kind, target, decision: 'approved', how });
        let result: unknown;
        try {
          result = await work();
        } catch (error) {
          note('error', { code: 'app', message: clip(`confirm ${target}: ${message(error)}`, 240) });
          settle({ outcome: 'failed', error });
          say(lines.failed);
          rest('cant');
          return false;
        }
        note('ran', { control: target });
        settle({ outcome: 'approved', result });
        if (run) run.acted++;
        emit('hush', {});
        remember({ ask: `(The person approved: ${p.card.title})`, said: '', pointed: [] });
        rest('done');
        return true;
      }
      if (kind === 'go') {
        closeCard('approved');
        p.fills.clear();
        note('approval', { kind, target, decision: 'approved', how });
        state('going', { ask: owner.id });
        try {
          await adapter.go(target);
        } catch (err) {
          note('error', { code: 'adapter', message: clip(`go ${target}: ${message(err)}`, 240) });
          say(`${lines.failed} ${REASONS.adapter}`);
          rest('cant');
          return false;
        }
        if (run) {
          run.went++;
          run.pages.push(target);
        }
        rest('done');
        return true;
      }

      // Look again with fresh eyes: the policy, whether it is ready, and what exactly would run.
      const pol = policy;
      if (!pol.enabled) return drop(lines.off);
      let control: ControlInfo | undefined;
      try {
        control = findControl(filterSnapshot(pol, await adapter.snapshot(why(owner, 'check'))).snapshot, target);
      } catch {
        control = undefined;
      }
      if (pending !== p) return false;
      let verdict: Decision['verdict'] = 'block';
      try {
        if (control) verdict = controlVerdict(pol, control).verdict;
      } catch {
        verdict = 'block';
      }
      if (!control || verdict === 'block') return drop(lines.notReady);
      if (control.notReady) return drop(sentence(control.notReady) || lines.notReady);

      let info: ApprovalInfo | null = null;
      try {
        info = await describeFor(control, target);
      } catch {
        info = null;
      }
      if (pending !== p) return false;
      if (!info) return drop(`${lines.failed} ${REASONS.adapter}`);
      if (String(info.snap ?? '') !== p.snap) {
        // What would run is not what the person was shown. Show it again and ask again.
        writes.push(updateCard(p, info, how, sideRun));
        say(lines.changedNote);
        rest('ask');
        return false;
      }
      const toggleTo = control.kind === 'toggle' ? p.toggleTo : undefined;
      if (toggleTo !== undefined ? typeof adapter.setToggle !== 'function' : typeof adapter.run !== 'function') return drop(lines.notReady);

      closeCard('approved');
      // Approved, so what was filled in is the person's now.
      p.fills.clear();
      note('approval', { kind, target, decision: 'approved', how });
      let outcome: RunOutcome | void = undefined;
      try {
        if (toggleTo !== undefined) await adapter.setToggle!(target, toggleTo);
        else outcome = await adapter.run!(target);
      } catch (err) {
        note('error', { code: 'adapter', message: clip(`run ${target}: ${message(err)}`, 240) });
        say(`${lines.failed} ${REASONS.adapter}`);
        rest('cant');
        return false;
      }
      note('ran', { control: target });
      if (run) run.acted++;
      emit('hush', {});
      const said = outcome && typeof outcome.say === 'string' ? clip(outcome.say, 300) : '';
      if (said) say(said);
      const passage = outcome && typeof outcome.passage === 'string' ? clip(outcome.passage, 24) : '';
      if (outcome && outcome.receipt) addFinding(owner, passage, control.page, outcome.receipt, true);
      remember({ ask: `(The person approved: ${p.card.title})`, said, pointed: passage ? [passage] : [] });
      rest('done');
      return true;
    } finally {
      p.busy = false;
    }
  }

  async function personPress(controlId: string): Promise<void> {
    const pol = policy;
    if (!pol.enabled || typeof controlId !== 'string' || !controlId) return;
    // Not an ask, so findings and views it leaves name no question.
    const run = newRun('', 'person', 'side', pol);
    try {
      await pressByHand(run, controlId);
    } catch (err) {
      adapterError(run, `press ${controlId}`, err);
    } finally {
      finish(run, 'end');
    }
    await Promise.all(run.writes);
  }

  async function pressByHand(run: Run, controlId: string): Promise<void> {
    const pol = run.policy;
    const filtered = filterSnapshot(pol, await adapter.snapshot(why(run, 'check'))).snapshot;
    const control = findControl(filtered, controlId);
    if (!control) return;
    run.counters.page = String(filtered.page ?? '');
    // The person's own press replaces any open card, so the gate sees none.
    const decision = checkAction({ do: 'press', control: control.id }, { snapshot: filtered, policy: pol, counters: { ...run.counters, pendingApproval: false } });
    run.decisions.push(decision);
    record(run, decision, { do: 'press', control: control.id }, 'person');
    if (decision.verdict === 'block') {
      if (decision.line || decision.rule === 'control.not_ready') speak(null, run, sentence(decision.line) || sentence(control.notReady) || lines.notReady, 'app');
      return;
    }
    if (decision.verdict === 'ask') {
      if (pending && idKey(pending.card.target) === idKey(control.id)) return;
      if (pending) dropCard(run);
      await reverting;
      const info = await describeFor(control, control.id);
      if (pending) dropCard(run);
      // A card the person opened by hand has nothing of Open Idiom's to take back.
      openCard(run, 'control', control.id, 'you', info, decision.clickOnly === true, confirmLabelFor(info, control), new Map());
      return;
    }
    // Something that runs at once.
    if (control.kind === 'toggle') {
      if (decision.rule !== 'toggle.already' && typeof adapter.setToggle === 'function') await adapter.setToggle(control.id, control.value !== 'on');
      return;
    }
    if (typeof adapter.run !== 'function') return;
    const outcome = await adapter.run(control.id);
    log(run, 'ran', { control: control.id });
    if (outcome && typeof outcome.say === 'string' && outcome.say) speak(null, run, outcome.say, 'app');
    if (outcome && outcome.receipt) addFinding(run, clip(outcome.passage, 24), control.page, outcome.receipt, true);
  }

  async function confirm<T>(request: ConfirmRequest<T>): Promise<ConfirmResult<T>> {
    const blocked = (rule: string, reason: string): ConfirmResult<T> => ({ outcome: 'blocked', rule, reason });
    const title = clip(request?.title, 200);
    if (!title || typeof request.run !== 'function') return blocked('confirm.empty', 'confirm() needs a title and a run function.');
    const pol = policy;
    const target = clip(request.id, 60) || 'confirm';
    const control: ControlInfo = { id: target, page: '', kind: 'button', label: title, about: '', risk: request.clickOnly === true ? 'clickOnly' : 'asks' };
    if (request.intent) control.intent = clip(request.intent, 60);
    const run = newRun('', 'app', 'side', pol);
    // Nothing the app does itself is taken back with fields that were filled on the page.
    run.fills = new Map();
    const refuse = async (rule: string, reason: string): Promise<ConfirmResult<T>> => {
      log(run, 'action', { do: 'confirm', verdict: 'block', rule, reason, target });
      finish(run, 'end');
      await Promise.all(run.writes);
      return blocked(rule, reason);
    };
    if (!pol.enabled) return refuse('policy.off', 'Switched off by policy.');
    if (pol.mode !== 'act') return refuse('policy.verb', 'Show mode does not allow changes.');
    const verdict = controlVerdict(pol, control);
    if (verdict.verdict === 'block') return refuse(verdict.rule, `The policy never allows '${target}'.`);
    if (pending) return refuse('approval.busy', 'An approval card is already open, and only one can be open at a time.');
    if (request.signal?.aborted) {
      finish(run, 'end');
      return { outcome: 'dropped' };
    }
    const detail = cardLines(request);
    return new Promise((resolve) => {
      const card = openCard(run, 'confirm', target, 'openidiom', { title, detail, snap: '', noLine: request.noLine }, verdict.clickOnly, clip(request.confirmLabel, 32) || 'Approve', run.fills, detail);
      const away = (): void => {
        if (pending?.card.id !== card.id || pending.busy) return;
        dropCard();
        state('idle');
      };
      pending!.confirm = {
        control,
        run: () => request.run(),
        settle: (result) => {
          request.signal?.removeEventListener('abort', away);
          resolve(result as ConfirmResult<T>);
        },
      };
      request.signal?.addEventListener('abort', away, { once: true });
      speak(null, run, clip(request.askLine, 300) || lines.approveAsk, 'app');
      state('ask', { ask: run.id, label: card.title });
      finish(run, 'end');
    });
  }

  async function perform(action: Action, o?: { via?: string }): Promise<Decision> {
    const via = clip(o?.via, 40) || 'api';
    const pol = policy;
    const verb = isRecord(action) && typeof action.do === 'string' ? clip(action.do, 32) : 'action';
    const run = newRun('', via, 'side', pol);
    const empty: Snapshot = { page: '', pages: [], passages: [], controls: [] };
    let decision: Decision | null = null;
    try {
      if (!pol.enabled) {
        // Nothing is read while Open Idiom is off. The gate still gives its own answer.
        decision = await handleLine(run, { hop: 0, filtered: empty, hopTo: null }, action, false, via);
      } else {
        const snap = await adapter.snapshot(why(run, 'check'));
        const f = filterSnapshot(pol, snap);
        const filtered = f.snapshot;
        run.counters.page = String(filtered.page ?? '');
        decision = await handleLine(run, { hop: 0, filtered, hopTo: null, withheld: f.withheldControls }, action, false, via);
        flushForced(run);
      }
    } catch (err) {
      adapterError(run, `perform ${verb}`, err);
    } finally {
      finish(run, 'end');
    }
    await Promise.all(run.writes);
    return decision ?? { verdict: 'block', rule: 'action.unknown', reason: 'The action could not be carried out.', action: null };
  }

  /* ---------------------------------------------------------------- */
  /* Policy                                                            */
  /* ---------------------------------------------------------------- */

  function applyPolicy(): void {
    policy = resolve(base, role);
    if (!policy.enabled) {
      if (current) halt(current, false);
      dropCard();
      state('idle');
    }
  }

  /* ---------------------------------------------------------------- */
  /* The handle                                                        */
  /* ---------------------------------------------------------------- */

  const openidiom: OpenIdiom = {
    ask(text, o) {
      const askText = clip(typeof text === 'string' ? text : '', MAX_ASK);
      const given = isRecord(o) && typeof o.via === 'string' ? clip(o.via, 24) : '';
      const via = given || 'typed';
      const run = newRun(askText, via, 'ask', policy, isRecord(o) && o.handsFree === true, isRecord(o) && o.byCode === true);
      if (isRecord(o) && typeof o.resumes === 'string') run.resumes = clip(o.resumes, 80);
      const result = new Promise<AskResult>((done) => {
        run.resolve = done;
      });
      if (!askText) {
        run.silent = true;
        finish(run, 'end');
        return result;
      }
      if (current) halt(current, false);
      current = run;
      main(run).catch((err) => {
        if (!live(run)) return;
        failRun(run, 'internal', err);
      });
      return result;
    },
    perform,
    confirm,
    personPress,
    decide(approve, how, o) {
      return decideNow(approve === true, how === 'word' ? 'word' : 'click', null, isRecord(o) && o.byCode === true).catch(() => false);
    },
    stop() {
      if (current) halt(current, true);
      else emit('hush', {});
    },
    on,
    setPolicy(input) {
      const parsed = parse(input);
      if (!parsed.ok) return { ok: false, errors: parsed.errors };
      base = parsed.policy;
      invalid = [];
      applyPolicy();
      return { ok: true, errors: [] };
    },
    setRole(next) {
      role = typeof next === 'string' && next.trim() ? next.trim() : undefined;
      applyPolicy();
    },
    get policy() {
      return policy;
    },
    get pending() {
      return pending ? { ...pending.card } : null;
    },
    get history() {
      return history.map((t) => ({ ...t, pointed: [...t.pointed] }));
    },
    get findings() {
      return [...findings];
    },
    get views() {
      return [...views];
    },
    get trail() {
      return trail;
    },
    get busy() {
      return current !== null;
    },
  };
  return openidiom;
}
