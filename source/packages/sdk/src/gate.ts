import { isToolPage } from './handoff';
import type {
  Action,
  ControlInfo,
  Decision,
  FillAction,
  FindingAction,
  GoAction,
  HighlightAction,
  InkAction,
  PageInfo,
  Passage,
  Policy,
  PressAction,
  RunCounters,
  SayAction,
  Snapshot,
  TextRange,
  Verb,
  ViewAction,
} from './types';
import { VERBS, VIEW_KINDS, pointsOf } from './types';
import { clampWords, cleanSay, clip, countWords, globMatch, idKey, locateQuote, passageKey } from './text';
import { controlVerdict, navVerdict } from './policy';
import { normalizeView, VIEW_NAMES } from './views';
import { checkSlate } from './slates';
import { unbackedNumbers } from './numbers';

/** A control the policy kept from the model, and the rule that kept it. */
export interface WithheldControl {
  id: string;
  intent?: string;
  rule: string;
}

/**
 * What the gate reads. `snapshot` is the filtered snapshot: exactly what the model saw. `withheld` lists the
 * controls the policy kept out of it, so a line that names one is refused under the policy's own rule and
 * the trail says why, instead of reading as a made-up id.
 */
export interface GateContext {
  snapshot: Snapshot;
  policy: Policy;
  counters: RunCounters;
  withheld?: ReadonlyArray<WithheldControl>;
  /** What the person asked. A number they gave may be said back to them. */
  ask?: string;
}

const MAX_SAY_CHARS = 600;
const MAX_NOTE = 60;
const MAX_CLAIM = 260;
const MAX_VALUE = 200;
const MAX_QUOTE_STORED = 600;
const MAX_NEAR = 200;
/** Quotes are a few words. Anything this long is not one, and is refused before it is normalized. */
const MAX_QUOTE_READ = 5000;
/** Say lines per plan. */
const MAX_SAYS = 2;

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Own properties only, so nothing comes from a polluted prototype. */
function own(obj: unknown, key: string): unknown {
  return isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** Model text inside a reason: one short line with no quote marks. */
function label(value: unknown, max = 40): string {
  const s = String(value ?? '').slice(0, 400).replace(/\s+/g, ' ').replace(/["\u201c\u201d]/g, "'").trim();
  return s.length > max ? s.slice(0, max - 1) + '\u2026' : s;
}

function decide(verdict: Decision['verdict'], rule: string, reason: string, action: Action | null, extra: Partial<Decision> = {}): Decision {
  return { verdict, rule, reason, action, ...extra };
}

const block = (rule: string, reason: string, action: Action | null, extra?: Partial<Decision>) => decide('block', rule, reason, action, extra);
const allow = (rule: string, reason: string, action: Action | null, extra?: Partial<Decision>) => decide('allow', rule, reason, action, extra);

function count(counters: unknown, key: keyof RunCounters): number {
  const v = own(counters, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function limit(policy: Policy, key: keyof Policy['limits']): number {
  const v = own(own(policy, 'limits'), key);
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function textOf(value: unknown, max: number): string {
  if (typeof value === 'string') return value.slice(0, max);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

/* ------------------------------------------------------------------ */
/* Lookups                                                             */
/* ------------------------------------------------------------------ */

function findPage(snapshot: Snapshot, id: string): PageInfo | null {
  if (!id) return null;
  for (const p of list<PageInfo>(own(snapshot, 'pages'))) {
    if (isRecord(p) && typeof p.id === 'string' && idKey(p.id) === id) return p;
  }
  return null;
}

function findControl(snapshot: Snapshot, id: string): ControlInfo | null {
  if (!id) return null;
  for (const c of list<ControlInfo>(own(snapshot, 'controls'))) {
    if (isRecord(c) && typeof c.id === 'string' && idKey(c.id) === id) return c;
  }
  return null;
}

function findPassage(snapshot: Snapshot, key: string): Passage | null {
  if (!key) return null;
  for (const p of list<Passage>(own(snapshot, 'passages'))) {
    if (isRecord(p) && typeof p.id === 'string' && typeof p.text === 'string' && passageKey(p.id) === key) return p;
  }
  return null;
}

/** The page the person is on: the counters say, else the snapshot. */
function currentPage(ctx: GateContext): string {
  const fromCounters = own(ctx.counters, 'page');
  if (typeof fromCounters === 'string' && fromCounters.trim()) return idKey(fromCounters);
  return idKey(own(ctx.snapshot, 'page'));
}

/**
 * The page a pointer or control lives on, spelled as the snapshot spells it, when that is not where the
 * person is. The runner goes there without a card, so a page the navigation rules block, or would ask
 * about, stops the action instead: an implied move must never get round an approval.
 */
function implied(ctx: GateContext, pageId: unknown): { go?: string; stop?: string } {
  if (typeof pageId !== 'string' || !pageId.trim()) return {};
  const key = idKey(pageId);
  // Rows from the app's own tools are marked on the page the person is on.
  if (key === currentPage(ctx) || isToolPage(key)) return {};
  const page = findPage(ctx.snapshot, key) ?? { id: pageId, name: pageId };
  const url = own(ctx.snapshot, 'url');
  const nav = navVerdict(ctx.policy, page, typeof url === 'string' ? url : undefined);
  if (nav.verdict === 'block') return { stop: nav.reason };
  if (nav.verdict === 'ask') return { stop: `It is on '${label(page.id)}', which needs your say-so to open. Open that page first.` };
  return { go: page.id };
}

/* ------------------------------------------------------------------ */
/* Cleaning                                                            */
/* ------------------------------------------------------------------ */

const ON = new Set(['on', 'true', 'yes']);
const OFF = new Set(['off', 'false', 'no']);

function wantedState(to: unknown): boolean | null {
  if (to === true) return true;
  if (to === false) return false;
  if (typeof to !== 'string') return null;
  const t = to.trim().toLowerCase();
  return ON.has(t) ? true : OFF.has(t) ? false : null;
}

function isOn(value: unknown): boolean {
  if (value === true) return true;
  return typeof value === 'string' && ON.has(value.trim().toLowerCase());
}

/** Markdown out, whitespace collapsed, cut to max characters. Model text that is shown, not spoken. */
function shownText(value: unknown, max: number): string {
  return clip(cleanSay(textOf(value, max * 4)), max);
}

function quoteText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

/** The action with ids normalized and strings clamped, before anything is looked up. */
function cleaned(verb: Verb, raw: Raw): Action {
  switch (verb) {
    case 'go':
      return { do: 'go', page: idKey(own(raw, 'page')) };
    case 'fill':
      return { do: 'fill', control: idKey(own(raw, 'control')), value: clip(own(raw, 'value'), MAX_VALUE) };
    case 'press': {
      const want = wantedState(own(raw, 'to'));
      const press: PressAction = { do: 'press', control: idKey(own(raw, 'control')) };
      if (want !== null) press.to = want ? 'on' : 'off';
      return press;
    }
    case 'highlight': {
      const h: HighlightAction = { do: 'highlight', chunk: passageKey(own(raw, 'chunk')), quote: clip(quoteText(own(raw, 'quote')), MAX_QUOTE_STORED) };
      const note = shownText(own(raw, 'note'), MAX_NOTE);
      if (note) h.note = note;
      const near = clip(quoteText(own(raw, 'near')), MAX_NEAR);
      if (near) h.near = near;
      return h;
    }
    case 'ink': {
      const ink: InkAction = {
        do: 'ink',
        shape: textOf(own(raw, 'shape'), 20).trim().toLowerCase() === 'circle' ? 'circle' : 'underline',
        chunk: passageKey(own(raw, 'chunk')),
        quote: clip(quoteText(own(raw, 'quote')), MAX_QUOTE_STORED),
      };
      const near = clip(quoteText(own(raw, 'near')), MAX_NEAR);
      if (near) ink.near = near;
      return ink;
    }
    case 'finding':
      return { do: 'finding', chunk: passageKey(own(raw, 'chunk')), claim: shownText(own(raw, 'claim'), MAX_CLAIM) };
    case 'say':
      return { do: 'say', text: clip(cleanSay(textOf(own(raw, 'text'), MAX_SAY_CHARS * 4)), MAX_SAY_CHARS) };
    case 'view': {
      const k = textOf(own(raw, 'kind'), 20).trim().toLowerCase();
      const kind = (VIEW_KINDS as string[]).includes(k) ? (k as ViewAction['kind']) : Array.isArray(own(raw, 'rows')) ? 'table' : 'cards';
      return { do: 'view', kind, title: clip(own(raw, 'title'), 120) || VIEW_NAMES[kind] };
    }
    case 'slate':
      return { do: 'slate', title: clip(own(raw, 'title'), 80) };
  }
}

/* ------------------------------------------------------------------ */
/* Verbs                                                               */
/* ------------------------------------------------------------------ */

function checkGo(action: GoAction, ctx: GateContext): Decision {
  const page = findPage(ctx.snapshot, action.page);
  if (!page) return block('id.page', action.page ? `There is no page '${label(action.page)}'.` : 'The go line names no page.', action);
  const go: GoAction = { do: 'go', page: page.id };
  const url = own(ctx.snapshot, 'url');
  const nav = navVerdict(ctx.policy, page, typeof url === 'string' ? url : undefined);
  if (nav.verdict === 'block') return block('nav.blocked', nav.reason, go);
  if (nav.verdict === 'ask') return decide('ask', 'nav.ask', nav.reason, go);
  if (idKey(page.id) === currentPage(ctx)) return allow('go.already', `Already on '${label(page.id)}'.`, go);
  return allow('go.ok', `Going to '${label(page.id)}'.`, go);
}

const KIND_NAMES: Record<string, string> = { field: 'text field', choice: 'choice', toggle: 'switch', button: 'button' };

function notReadyLine(value: unknown): string | null | undefined {
  if (value === true) return null;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const line = clip(cleanSay(value.slice(0, 1200)), 300);
  if (!line) return null;
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

const WITHHELD_REASONS: Record<string, string> = {
  'policy.never': 'The policy never allows that here.',
  'policy.off_limits': 'That control is off limits.',
  'policy.read': 'That control is on a page that may not be read.',
  'policy.verb': 'The policy does not allow using controls here.',
};

/**
 * A control id the model saw no trace of. When it names a control the policy withheld, or matches the
 * policy's never or off_limits patterns, the policy rule is the reason; otherwise the id is unknown.
 */
function withheldRule(ctx: GateContext, named: string): string | null {
  for (const w of list<WithheldControl>(own(ctx, 'withheld'))) {
    if (!isRecord(w) || typeof w.rule !== 'string') continue;
    if ((typeof w.id === 'string' && idKey(w.id) === named) || (typeof w.intent === 'string' && idKey(w.intent) === named)) return w.rule;
  }
  const patterns = (key: 'never' | 'off_limits') => list<unknown>(own(ctx.policy, key)).filter((p): p is string => typeof p === 'string' && !!p.trim());
  const hits = (key: 'never' | 'off_limits') => patterns(key).some((p) => globMatch(p.trim(), named) || idKey(p) === named);
  if (hits('never')) return 'policy.never';
  if (hits('off_limits')) return 'policy.off_limits';
  return null;
}

function checkControl(pre: FillAction | PressAction, raw: Raw, ctx: GateContext): Decision {
  const control = findControl(ctx.snapshot, pre.control);
  if (!control) {
    const rule = pre.control ? withheldRule(ctx, pre.control) : null;
    if (rule) return block(rule, WITHHELD_REASONS[rule] ?? 'The policy withholds that control.', pre);
    return block('id.control', pre.control ? `There is no control '${label(pre.control)}'.` : 'The line names no control.', pre);
  }
  const id = control.id;
  const kind = control.kind;
  const name = KIND_NAMES[kind] ?? 'control';

  let action: FillAction | PressAction;
  let toggleWanted: boolean | null = null;
  if (pre.do === 'fill') {
    action = { do: 'fill', control: id, value: pre.value };
    if (kind !== 'field' && kind !== 'choice') return block('control.kind', `'${label(id)}' is a ${name}, so it cannot be filled.`, action);
    if (kind === 'choice') {
      const want = pre.value.toLowerCase();
      const option = list<unknown>(control.options).find((o): o is string => typeof o === 'string' && !!want && clip(o, MAX_VALUE).toLowerCase() === want);
      if (option === undefined) return block('control.option', `That value is not one of the options of '${label(id)}'.`, action);
      action = { do: 'fill', control: id, value: option };
    }
  } else {
    action = { do: 'press', control: id };
    if (kind !== 'button' && kind !== 'toggle') return block('control.kind', `'${label(id)}' is a ${name}, so it cannot be pressed.`, action);
    if (kind === 'toggle') {
      toggleWanted = wantedState(own(raw, 'to')) ?? !isOn(control.value);
      action.to = toggleWanted ? 'on' : 'off';
    }
  }

  const verdict = controlVerdict(ctx.policy, control);
  if (verdict.verdict === 'block') return block('policy.never', `The policy never allows '${label(id)}'.`, action);

  const notReady = notReadyLine(control.notReady);
  if (notReady !== undefined) {
    const extra: Partial<Decision> = notReady ? { line: notReady } : {};
    return block('control.not_ready', `'${label(id)}' is not available right now.`, action, extra);
  }

  const move = implied(ctx, control.page);
  if (move.stop) return block('nav.blocked', move.stop, action);
  const go: Partial<Decision> = move.go ? { impliedGo: move.go } : {};
  if (action.do === 'press' && verdict.verdict === 'ask') {
    if (own(ctx.counters, 'pendingApproval') === true) {
      return block('approval.busy', 'An approval card is already open, and only one can be open at a time.', action);
    }
    const how = verdict.clickOnly ? ' A click is needed: a spoken or typed yes is not enough.' : '';
    return decide('ask', 'approval.ask', `'${label(id)}' needs your say-so.${how}`, action, { ...go, clickOnly: verdict.clickOnly });
  }
  if (toggleWanted !== null && toggleWanted === isOn(control.value)) {
    return allow('toggle.already', `'${label(id)}' is already ${toggleWanted ? 'on' : 'off'}.`, action);
  }
  if (action.do === 'fill') return allow('fill.ok', `Filling '${label(id)}'.`, action, go);
  const what = toggleWanted === null ? `Pressing '${label(id)}'.` : `Turning '${label(id)}' ${toggleWanted ? 'on' : 'off'}.`;
  return allow('press.ok', what, action, go);
}

/** What the person points at or has selected, when it is in this passage. */
function wordsHere(at: Snapshot['point'] | Snapshot['selection'], id: string): string | undefined {
  return isRecord(at) && passageKey(at.passage) === passageKey(id) && typeof at.text === 'string' ? at.text : undefined;
}

/** Remembers a filled value, so the spoken line after it may say it. */
export function countFill(counters: RunCounters, decision: Decision): void {
  if (decision.action?.do === 'fill') (counters.wrote ??= []).push(String(decision.action.value));
}

/** Remembers a placed pointer line, so a later one with the same words lands beside it. */
export function countMark(counters: RunCounters, decision: Decision): void {
  const action = decision.action;
  if (!decision.range || (action?.do !== 'highlight' && action?.do !== 'ink')) return;
  const marked = (counters.marked ??= {});
  (marked[action.chunk] ??= []).push(decision.range);
}

function checkPointer(pre: HighlightAction | InkAction | FindingAction, raw: Raw, ctx: GateContext): Decision {
  const passage = findPassage(ctx.snapshot, pre.chunk);
  if (!passage) {
    return block('id.passage', pre.chunk ? `There is no passage '${label(pre.chunk, 24)}'.` : 'The line names no passage.', pre);
  }
  const id = passage.id;

  if (pre.do === 'finding') {
    const finding: FindingAction = { do: 'finding', chunk: id, claim: pre.claim };
    const max = limit(ctx.policy, 'findings');
    if (count(ctx.counters, 'findings') >= max) return block('limit.findings', `The limit of ${max} findings is reached.`, finding);
    if (!finding.claim) return block('finding.empty', 'The finding has no claim.', finding);
    return allow('finding.ok', `Finding cites ${label(id, 24)}.`, finding);
  }

  const action: HighlightAction | InkAction = { ...pre, chunk: id };
  const quote = quoteText(own(raw, 'quote'));
  if (quote.length > MAX_QUOTE_READ) return block('quote.not_found', `The quote is not in ${label(id, 24)}.`, action);
  const found = locateQuote(passage.text, quote, {
    near: [action.near, ...pointsOf(ctx.snapshot).map((p) => (p.loose ? undefined : wordsHere(p, id))), wordsHere(ctx.snapshot.selection, id)],
    marked: list<TextRange>(own(own(ctx.counters, 'marked'), id)),
  });
  if (!found.range) {
    return found.miss === 'ambiguous'
      ? block('quote.ambiguous', `Those words are in ${label(id, 24)} ${found.count} times, and the line does not say which.`, action)
      : block('quote.not_found', `The quote is not in ${label(id, 24)}.`, action);
  }
  const range = found.range;

  const which = pre.do === 'highlight' ? 'highlights' : 'inks';
  const max = limit(ctx.policy, which);
  if (count(ctx.counters, which) >= max) return block(`limit.${which}`, `The limit of ${max} ${which} is reached.`, action);

  // The verified words, as the passage spells them.
  action.quote = passage.text.slice(range.start, range.end);
  const move = implied(ctx, passage.page);
  if (move.stop) return block('nav.blocked', move.stop, action);
  const how = found.loose ? ', apart from its punctuation' : '';
  return allow('quote.verified', `Quote verified in ${label(id, 24)}${how}.`, action, move.go ? { range, impliedGo: move.go } : { range });
}

function maxWords(policy: Policy): number {
  const v = own(policy, 'say_max_words');
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : 24;
}

function checkSay(raw: Raw, ctx: GateContext): Decision {
  if (count(ctx.counters, 'says') >= MAX_SAYS) {
    return block('limit.say', `The limit of ${MAX_SAYS} say lines in a plan is reached.`, cleaned('say', raw));
  }
  let text = cleanSay(textOf(own(raw, 'text'), MAX_SAY_CHARS * 4));
  let cut = false;
  if (text.length > MAX_SAY_CHARS) {
    // Cut at the last whole word, leaving room for the full stop that ends a cut line.
    const head = text.slice(0, MAX_SAY_CHARS);
    const space = head.lastIndexOf(' ');
    text = (space > 0 ? head.slice(0, space) : head.slice(0, MAX_SAY_CHARS - 1)).replace(/[\ud800-\udbff]$/, '').trimEnd();
    cut = true;
  }
  const max = maxWords(ctx.policy);
  let { text: said, trimmed } = clampWords(text, max);
  if (cut && !trimmed && said) {
    said = said.replace(/[\s,;:\u2026([{'"-]+$/, '');
    if (said && !/[.!?]$/.test(said)) said += '.';
    trimmed = true;
  }
  const action: SayAction = { do: 'say', text: said };
  if (!said) return block('say.empty', 'Nothing was left to say after cleaning.', action);
  const made = unbackedNumbers(said, ctx.snapshot, ctx.ask, ctx.counters.wrote);
  if (made.length) return block('say.figure', `${made.slice(0, 3).join(', ')} is not in the text the model was given.`, action);
  const words = countWords(said);
  const n = `${words} word${words === 1 ? '' : 's'}`;
  return allow('say.ok', trimmed ? `Say line cut to ${n}.` : `Say line of ${n}.`, action, { trimmed });
}

function checkView(raw: Raw, ctx: GateContext): Decision {
  const result = normalizeView(raw, ctx.snapshot);
  if (!result) return block('view.empty', 'The view has nothing to show that a passage backs.', cleaned('view', raw));
  const view = result.view;
  const action: ViewAction = JSON.parse(JSON.stringify({ do: 'view', ...view, leftOut: undefined })) as ViewAction;
  const size = view.rows ? `${view.rows.length} rows` : `${view.items?.length ?? 0} items`;
  const { leftOut = 0 } = view;
  const figures = result.dropped - leftOut;
  const lost =
    (leftOut ? ` ${leftOut} with no source left out.` : '') +
    (figures ? ` ${figures} cell${figures === 1 ? '' : 's'} cut or left empty: the figure is not in its passage.` : '');
  return allow('view.ok', `View built: ${view.kind}, ${size}.${lost}`, action, { view, dropped: result.dropped });
}

function checkSlateLine(raw: Raw, ctx: GateContext): Decision {
  if (!ctx.snapshot.slates) return block('slate.off', 'Slates are not switched on in this app.', cleaned('slate', raw));
  const result = checkSlate(raw, ctx.snapshot);
  if (!result) return block('slate.empty', 'The slate line has nothing the app can show or change.', cleaned('slate', raw));
  const { action, rows, figures } = result;
  const lost =
    (rows ? ` ${rows} row${rows === 1 ? '' : 's'} with no source left out.` : '') +
    (figures ? ` ${figures} cell${figures === 1 ? '' : 's'} or answer${figures === 1 ? '' : 's'} left out: the figure is not in its passage.` : '');
  const dropped = rows + figures;
  const answers = action.replies?.length ?? 0;
  const answered = answers ? ` ${answers} note${answers === 1 ? '' : 's'} answered.` : '';
  if (!action.blocks) return allow('slate.changed', `Slate changed: ${action.change?.length ?? 0} edits.${answered}${lost}`, action, { dropped });
  const size = action.blocks.reduce((n, b) => n + b.rows.length, 0);
  return allow('slate.ok', `Slate built: ${action.blocks.length} block${action.blocks.length === 1 ? '' : 's'}, ${size} rows.${lost}`, action, { dropped });
}

/* ------------------------------------------------------------------ */
/* The gate                                                            */
/* ------------------------------------------------------------------ */

function check(raw: unknown, ctx: GateContext): Decision {
  if (!isRecord(raw)) return block('action.unknown', 'The line is not an action.', null);
  const doValue = own(raw, 'do');
  const verb = typeof doValue === 'string' ? doValue.slice(0, 40).trim().toLowerCase() : '';
  if (verb !== 'slate' && !(VERBS as string[]).includes(verb)) {
    return block('action.unknown', verb ? `'${label(verb, 24)}' is not a known action.` : 'The line has no do.', null);
  }
  const v = verb as Verb;
  const pre = cleaned(v, raw);
  const policy = isRecord(ctx) ? ctx.policy : undefined;

  if (!isRecord(policy) || policy.enabled !== true) return block('policy.off', 'Switched off by policy.', pre);
  if (!list<unknown>(policy.verbs).includes(v === 'slate' ? 'view' : v)) return block('policy.verb', `The policy does not allow ${v}.`, pre);
  if ((v === 'fill' || v === 'press') && policy.mode !== 'act') return block('policy.verb', `Show mode does not allow ${v}.`, pre);

  // Notes can be written by someone else who has the link, so an ask that carries them changes the view and nothing more.
  if (ctx.snapshot?.slates?.notes?.length && !['slate', 'say', 'finding'].includes(v)) return block('slate.notes', `A note can only change this view, so ${v} is not allowed.`, pre);

  switch (pre.do) {
    case 'go':
      return checkGo(pre, ctx);
    case 'fill':
    case 'press':
      return checkControl(pre, raw, ctx);
    case 'highlight':
    case 'ink':
    case 'finding':
      return checkPointer(pre, raw, ctx);
    case 'say':
      return checkSay(raw, ctx);
    case 'view':
      return checkView(raw, ctx);
    case 'slate':
      return checkSlateLine(raw, ctx);
  }
}

/**
 * Checks one action line before anything runs. Pure: it never touches an adapter, never changes its
 * inputs and never throws. Whatever it cannot read is blocked.
 */
export function checkAction(raw: unknown, ctx: GateContext): Decision {
  try {
    return check(raw, ctx);
  } catch {
    return block('action.unknown', 'The gate could not read this line.', null);
  }
}
