/**
 * Shapes the extension keeps in chrome.storage and passes between its pages and the service worker.
 * The engine's own types live in packages/sdk/src/types.ts.
 */
import type { Allowance, Finding, SavedView } from '../../../../packages/sdk/src/types';
import type { InkId, MarkStyle } from '../../../../packages/sdk/src/web/marks';

export type ModelKind = 'allowance' | 'anthropic' | 'openai' | 'gemini' | 'ondevice' | 'none';
export type KeyProvider = 'anthropic' | 'openai' | 'gemini';

export const CLAUDE_MODEL_DEFAULT = 'claude-haiku-5-5';
export const ANTHROPIC_ORIGIN = 'https://api.anthropic.com';
export const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com';

export interface ModelSettings {
  kind: ModelKind;
  anthropicModel: string;
  /** Up to and including the version part, for example https://api.openai.com/v1. */
  openaiBaseURL: string;
  openaiModel: string;
  geminiModel: string;
  /** Advanced: a free allowance server other than the one this build points at. Empty uses the build's. */
  allowanceUrl: string;
}

export interface Settings {
  model: ModelSettings;
  /** The person's policy as YAML or JSON text. Empty means the built-in policy. */
  policyText: string;
  /** Speak replies aloud. */
  speak: boolean;
  /** chrome.tts voice name. Empty lets Chrome choose. */
  voiceName: string;
  rate: number;
  theme: string;
  /** How an answer is marked on the page. */
  markStyle: MarkStyle;
  /** The pen and highlighter the marks are drawn with. */
  ink: InkId;
  /** Margin notes beside the marks. */
  notes: boolean;
  /** Origins (https://example.com) where Open Idiom appears without a click. Each also holds a host permission. */
  alwaysAllow: string[];
  /** The person has picked a model once, so the welcome is done. */
  chosen: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  model: {
    kind: 'none',
    anthropicModel: CLAUDE_MODEL_DEFAULT,
    openaiBaseURL: 'https://api.openai.com/v1',
    openaiModel: '',
    geminiModel: '',
    allowanceUrl: '',
  },
  policyText: '',
  speak: true,
  voiceName: '',
  rate: 1,
  theme: 'cobalt',
  markStyle: 'highlight-circle',
  ink: 'honey',
  notes: true,
  alwaysAllow: [],
  chosen: false,
};

export interface AllowanceState {
  installId: string;
  token?: string;
  /** The server the token belongs to. */
  url?: string;
  remaining?: number;
  limit?: number;
  reset?: string;
}

/** A finding as the extension keeps it: the runner's finding plus where it was made. */
export interface StoredFinding extends Finding {
  url: string;
  title: string;
  site: string;
}

export interface StoredView extends SavedView {
  url: string;
  /** The title of the page it was made from. `title` is the view's own. */
  pageTitle: string;
  site: string;
}

export type PanelTab = 'trail' | 'findings' | 'views';
export const PANEL_TABS: PanelTab[] = ['trail', 'findings', 'views'];

export type OptionsSection = 'model' | 'governance' | 'audit' | 'voice' | 'theme';
export const OPTIONS_SECTIONS: OptionsSection[] = ['model', 'governance', 'audit', 'voice', 'theme'];

/** What a page in the extension may know about the model, never the key itself. */
export interface ModelSummary {
  kind: ModelKind;
  /** Plain name, such as "Claude (your key)". */
  label: string;
  /** Where the page text goes, such as api.anthropic.com. Empty for none and on-device. */
  host: string;
  model: string;
  ready: boolean;
  /** Why it is not ready, in plain words. */
  missing?: string;
}

export interface KeyStatus {
  set: boolean;
  /** The last four characters, so the person can tell keys apart. */
  hint: string;
}

export interface PolicyState {
  source: 'managed' | 'person' | 'built-in';
  locked: boolean;
  /** The text an editor shows. */
  text: string;
  /** Problems with the text in force. A managed policy with errors turns Open Idiom off. */
  errors: string[];
  notes: string[];
  enabled: boolean;
}

export interface SettingsView {
  settings: Settings;
  keys: Record<KeyProvider, KeyStatus>;
  policy: PolicyState;
  model: ModelSummary;
  allowance: {
    /** The URL in use, from the options page or the build. Empty when there is none. */
    url: string;
    fromBuild: string;
    meter: string | null;
    allowance?: Allowance;
  };
  shortcuts: { invoke: string; panel: string };
  version: string;
}

export interface TabStatus {
  tab: { id: number; windowId: number; url: string; title: string; origin: string } | null;
  /** Open Idiom is on this tab now. */
  active: boolean;
  /** Not an http or https page. */
  unsupported: boolean;
  policyOff: boolean;
  siteBlocked: boolean;
  alwaysAllowed: boolean;
  /** The extension may inject here without a click: a host permission is held. */
  canAccess: boolean;
  state: string;
  pending: import('../../../../packages/sdk/src/types').ApprovalCard | null;
  lastSaid: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
  models?: { id: string; name?: string }[];
}
