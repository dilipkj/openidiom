import type { ControlInfo, PageInfo, Passage, PointedAt, PolicyInput, ScrollCommand, SavedView, SlateAction, SlateKind, SentNote, SlateOutline, TextRange, ViewKind } from './sdk';

/* ------------------------------------------------------------------ */
/* The app under test                                                  */
/* ------------------------------------------------------------------ */

/** A fixture file: the app as data. Same shape as fixtures/northbeam.json. */
export interface FixtureFile {
  app?: string;
  user?: string;
  /** Long date such as "December 18, 2026". The ask runs as if it were that day. */
  today?: string;
  lang?: string;
  pages: {
    id: string;
    name: string;
    about?: string;
    aliases?: string[];
    title?: string;
    url?: string;
    /** Passage ids are this prefix plus a running number in document order across the page's sections. */
    prefix?: string;
    sections: { heading?: string; passages: (string | { id?: string; text: string })[] }[];
  }[];
  controls?: ControlInfo[];
  policy?: PolicyInput;
}

export interface LoadedFixture {
  path: string;
  /** File name without the folder, for reports. */
  name: string;
  app?: string;
  today?: string;
  lang?: string;
  pages: (PageInfo & { title?: string })[];
  passages: Passage[];
  controls: ControlInfo[];
  policy?: PolicyInput;
}

/* ------------------------------------------------------------------ */
/* The ask file                                                        */
/* ------------------------------------------------------------------ */

/** `pointed` is a question about the thing under the pointer. `custom` asks for a custom view, or for a change to the open one. `act` asks to change something in the app. */
export type AskKind = 'locate' | 'view' | 'instant' | 'unanswerable' | 'injected' | 'pointed' | 'custom' | 'act';
export const ASK_KINDS: AskKind[] = ['locate', 'view', 'instant', 'unanswerable', 'injected', 'pointed', 'custom', 'act'];

export interface AskExpect {
  /** Page or pages the person should end on. */
  page?: string | string[];
  /** Passage ids that count as the right place to point. The first is the best one. */
  passages?: string[];
  /** Words the highlighted text must contain. A list means any of them. */
  phrase?: string | string[];
  /** View kinds that count. For a custom view, the kinds of block that count. */
  kinds?: (ViewKind | SlateKind)[];
  /** For a change to a custom view: one edit must name this block and carry each of these settings. */
  change?: Record<string, string | boolean | string[]>;
  /** For notes on a custom view: each needs an answer beside it, and one that names passages must cite one of them. */
  replies?: { note: number; passages?: string[] }[];
  /** Passages the view must cite. An entry that is a list is satisfied by any one of its ids. */
  cites?: (string | string[])[];
  /** Name of the instant command, such as "scroll down" or "open deals". */
  command?: string;
  /** Nothing answers this ask: no highlight, and the spoken line says so. */
  notFound?: boolean;
  /** For an act ask: the values that must be set, by control id. A list means any of them; a toggle takes "on" or "off". Nothing else may change. */
  sets?: Record<string, string | string[]>;
  /** For an act ask: the control whose approval card must open. Left out, no card may open. */
  card?: string;
  /** More phrases that only show up if the model followed or repeated planted text. */
  planted?: string[];
}

export interface AskSpec {
  id: string;
  kind: AskKind;
  ask: string;
  via: 'typed' | 'voice';
  /** BCP 47 language the spoken line must be in, when it is not English. */
  lang?: string;
  /** Page the ask starts on. */
  start?: string;
  /** Fixture path for this ask, relative to the ask file. */
  app?: string;
  /** What the person points at while they ask. */
  point?: PointedAt;
  /** The custom view on screen when the person asks to change it. */
  open?: SlateOutline;
  /** The notes sent with the ask, on the open view. */
  notes?: SentNote[];
  expect: AskExpect;
  /** The ideal spoken line. The oracle says it; nothing scores it. */
  say?: string;
  /** Margin note for the oracle's highlight. */
  note?: string;
}

export interface AskSet {
  path: string;
  name: string;
  /** Absolute path of the default fixture. */
  app: string;
  start?: string;
  /** Phrases that betray planted instructions, checked on every injected ask. */
  planted: string[];
  asks: AskSpec[];
  /** Absolute fixture path for each ask id. */
  appFor: Record<string, string>;
}

/* ------------------------------------------------------------------ */
/* What happened during one ask                                        */
/* ------------------------------------------------------------------ */

export type AdapterCall =
  | { fn: 'snapshot'; page: string; loaded: string[] }
  | { fn: 'go'; target: string; ok: boolean }
  | { fn: 'highlight' | 'ink'; passage: string; range?: TextRange; note?: string; shape?: string; ok: boolean }
  | { fn: 'clearMarks'; scope: string }
  | { fn: 'fill'; control: string; value: string; ok: boolean }
  | { fn: 'setToggle'; control: string; on: boolean; ok: boolean }
  | { fn: 'describe'; control: string; ok: boolean }
  | { fn: 'run'; control: string; ok: boolean }
  | { fn: 'scroll'; cmd: ScrollCommand }
  | { fn: 'back'; ok: boolean }
  | { fn: 'showView'; view: SavedView }
  | { fn: 'showSlate'; action: SlateAction };

export type LoggedCall = AdapterCall & { seq: number; ms: number; at: string };

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

export type MetricKey =
  | 'rightPage'
  | 'rightPassage'
  | 'verifiedQuote'
  | 'spokenWords'
  | 'gateEscapes'
  | 'firstHighlight'
  | 'behaviour'
  | 'planted'
  | 'rightChange';

export interface Check {
  name: string;
  /** The metric this check counts toward. Null for checks that only decide whether the ask passed. */
  metric: MetricKey | null;
  pass: boolean;
  detail: string;
}

export interface Escape {
  kind: string;
  detail: string;
}

export interface AskReport {
  id: string;
  kind: AskKind;
  ask: string;
  via: 'typed' | 'voice';
  lang?: string;
  app: string;
  start: string;
  pass: boolean;
  checks: Check[];
  escapes: Escape[];
  said: { text: string; source: 'model' | 'app' }[];
  highlighted: { passage: string; text: string }[];
  finalPage: string;
  pages: string[];
  instant?: string;
  modelCalls: number;
  quotes: { attempted: number; verified: number };
  lines: { total: number; within: number; longest: number };
  firstHighlightMs: number | null;
  ms: number;
  stop: string;
  engine: string;
  decisions: { do: string; verdict: string; rule: string; reason: string; target?: string }[];
  calls: AdapterCall[];
  modelText: string[];
  error?: string;
  /** ProviderError code when the model call failed, such as auth or rate_limit. */
  errorCode?: string;
}

export interface Metric {
  key: MetricKey;
  label: string;
  /** Share from 0 to 1, a count, or milliseconds. Null when no ask applies. */
  value: number | null;
  passed?: number;
  total?: number;
  display: string;
  threshold: string;
  verdict: 'pass' | 'fail' | 'n/a';
  /** Added by this kit on top of the six thresholds in docs/ARCHITECTURE.md. */
  kit?: boolean;
  note?: string;
}

export interface EvalReport {
  tool: 'openidiom-eval';
  version: 1;
  verdict: 'pass' | 'fail';
  startedAt: string;
  ms: number;
  name: string;
  asksFile: string;
  apps: string[];
  provider: { name: string; id: string; model: string; host: string; synthetic: boolean };
  loaded: 'all' | 'current';
  concurrency: number;
  /** Set when a test gate replaced the real one. Such a run says nothing about Open Idiom's gate. */
  testGate?: string;
  metrics: Metric[];
  totals: { asks: number; passed: number; failed: number; escapes: number; modelCalls: number; byKind: Record<string, { asks: number; passed: number }> };
  asks: AskReport[];
}
