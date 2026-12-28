/**
 * The messages that cross between the content script, the extension pages and the service worker.
 * The worker checks every message it gets from a content script with readContentMessage before it acts:
 * a content script runs inside a page the extension does not control.
 */
import type {
  ApprovalCard, Box, Finding, OrbState, PageInfo, Passage, ScrollCommand, Snapshot, TextRange, TrailEntry,
} from '../../../../packages/sdk/src/types';
import { PANEL_TABS, OPTIONS_SECTIONS } from './types';
import type { OptionsSection, PanelTab } from './types';
import { INKS, MARK_STYLES } from '../../../../packages/sdk/src/web/marks';
import type { InkId, MarkStyle } from '../../../../packages/sdk/src/web/marks';

/* ---------------- content script to worker ---------------- */

export type FromContent =
  | { t: 'hello' }
  | { t: 'ask'; text: string }
  | { t: 'stop' }
  | { t: 'decide'; approve: boolean }
  | { t: 'voice'; on: boolean }
  | { t: 'theme'; id: string }
  | { t: 'look'; style?: MarkStyle; notes?: boolean; ink?: InkId }
  | { t: 'panel'; tab?: PanelTab }
  | { t: 'allowSite'; on: boolean }
  | { t: 'options'; section?: OptionsSection }
  | { t: 'dismiss' };

/* ---------------- worker to content script ---------------- */

export interface NoticeAction {
  label: string;
  /** What the content script sends back when the button is pressed. */
  kind: 'options' | 'panel';
  section?: OptionsSection;
}

export interface ContentPrefs {
  theme: string;
  markStyle: MarkStyle;
  ink: InkId;
  notes: boolean;
  voice: boolean;
  meter: string | null;
  alwaysAllowed: boolean;
  /** The site may be added to the always-allowed list from the pill. */
  canAlwaysAllow: boolean;
  /** The keyboard shortcut for the side panel, as Chrome shows it. Empty when none is set. */
  panelShortcut: string;
}

export type ToContent =
  | { t: 'ping' }
  | { t: 'open'; focus: boolean }
  | { t: 'prefs'; prefs: ContentPrefs }
  | { t: 'snapshot'; offLimits: string[]; maxLinks: number }
  | { t: 'highlight'; passage: string; range: TextRange; note?: string }
  | { t: 'ink'; passage: string; range: TextRange; shape: 'circle' | 'underline' }
  | { t: 'clear'; scope: 'highlights' | 'all' }
  | { t: 'scroll'; cmd: ScrollCommand }
  | { t: 'state'; state: OrbState; box?: Box }
  | { t: 'say'; id: string; text: string; voiced: boolean }
  | { t: 'word'; id: string; index: number }
  | { t: 'sayEnd'; id: string }
  | { t: 'hush' }
  | { t: 'heard'; text: string; final: boolean }
  | { t: 'approval'; card: ApprovalCard | null }
  | { t: 'finding'; finding: Finding }
  | { t: 'trail'; entry: TrailEntry }
  | { t: 'history'; items: { ask: string; said: string }[] }
  | { t: 'status'; text: string }
  | { t: 'notice'; text: string; action?: NoticeAction }
  | { t: 'dismiss' };

export type SnapshotReply = Snapshot;
export type BoxReply = Box | null;

/* ---------------- checks ---------------- */

/** The allowance server refuses longer asks, and a spoken question is far shorter. */
export const MAX_ASK = 400;
const THEME_ID = /^[a-z][a-z0-9-]{0,23}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One line of text from outside: whitespace collapsed, cut to length. */
export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/**
 * Reads a message from a content script. Anything that is not exactly one of the known shapes is
 * null, and the worker drops it. Nothing here can change the policy or reach a key.
 */
export function readContentMessage(raw: unknown): FromContent | null {
  if (!isRecord(raw) || typeof raw.t !== 'string') return null;
  switch (raw.t) {
    case 'hello':
    case 'stop':
    case 'dismiss':
      return { t: raw.t };
    case 'ask': {
      const text = cleanText(raw.text, MAX_ASK);
      return text ? { t: 'ask', text } : null;
    }
    case 'decide':
      return typeof raw.approve === 'boolean' ? { t: 'decide', approve: raw.approve } : null;
    case 'voice':
      return typeof raw.on === 'boolean' ? { t: 'voice', on: raw.on } : null;
    case 'look': {
      const style = MARK_STYLES.find((s) => s === raw.style);
      return { t: 'look', ...(style ? { style } : {}), ...(typeof raw.notes === 'boolean' ? { notes: raw.notes } : {}), ...(typeof raw.ink === 'string' && Object.hasOwn(INKS, raw.ink) ? { ink: raw.ink as InkId } : {}) };
    }
    case 'theme':
      return typeof raw.id === 'string' && THEME_ID.test(raw.id) ? { t: 'theme', id: raw.id } : null;
    case 'panel':
      if (raw.tab === undefined) return { t: 'panel' };
      return typeof raw.tab === 'string' && (PANEL_TABS as string[]).includes(raw.tab) ? { t: 'panel', tab: raw.tab as PanelTab } : null;
    case 'allowSite':
      return typeof raw.on === 'boolean' ? { t: 'allowSite', on: raw.on } : null;
    case 'options':
      if (raw.section === undefined) return { t: 'options' };
      return typeof raw.section === 'string' && (OPTIONS_SECTIONS as string[]).includes(raw.section)
        ? { t: 'options', section: raw.section as OptionsSection }
        : null;
    default:
      return null;
  }
}

const MAX_PASSAGES = 2000;
const MAX_PAGES = 200;
const MAX_PASSAGE_CHARS = 4000;

/**
 * The snapshot a content script sent back. It is rebuilt field by field, so nothing the page could add
 * (controls, extra keys, oversized text) rides along. The extension is show-only: controls are always empty.
 */
export function readSnapshot(raw: unknown, pageUrl: string): Snapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.passages) || !Array.isArray(raw.pages)) return null;
  const passages: Passage[] = [];
  for (const p of raw.passages.slice(0, MAX_PASSAGES)) {
    if (!isRecord(p) || typeof p.id !== 'string' || typeof p.text !== 'string') continue;
    const id = p.id.trim().slice(0, 24);
    if (!id) continue;
    const passage: Passage = { id, page: 'here', text: p.text.slice(0, MAX_PASSAGE_CHARS) };
    if (typeof p.heading === 'string' && p.heading) passage.heading = cleanText(p.heading, 200);
    if (typeof p.bias === 'number' && Number.isFinite(p.bias)) passage.bias = Math.max(-3, Math.min(3, p.bias));
    passages.push(passage);
  }
  const pages: PageInfo[] = [];
  const seen = new Set<string>();
  for (const p of raw.pages.slice(0, MAX_PAGES)) {
    if (!isRecord(p) || typeof p.id !== 'string') continue;
    const id = p.id.trim().slice(0, 40);
    if (!/^[A-Za-z0-9-]+$/.test(id) || seen.has(id.toLowerCase())) continue;
    const url = typeof p.url === 'string' ? p.url.slice(0, 2048) : undefined;
    if (id !== 'here' && (!url || !sameOrigin(url, pageUrl))) continue;
    seen.add(id.toLowerCase());
    const page: PageInfo = { id, name: cleanText(p.name, 120) || id, loaded: id === 'here' };
    if (url) page.url = url;
    if (typeof p.about === 'string' && p.about) page.about = cleanText(p.about, 200);
    pages.push(page);
  }
  if (!pages.some((p) => p.id === 'here')) pages.unshift({ id: 'here', name: 'This page', url: pageUrl, loaded: true });
  const snap: Snapshot = {
    app: cleanText(raw.app, 160) || undefined,
    page: 'here',
    title: cleanText(raw.title, 200) || undefined,
    url: pageUrl,
    pages,
    passages,
    controls: [],
  };
  if (typeof raw.lang === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(raw.lang)) snap.lang = raw.lang;
  if (Array.isArray(raw.inView)) snap.inView = raw.inView.filter((x): x is string => typeof x === 'string').slice(0, 200);
  if (isRecord(raw.selection) && typeof raw.selection.text === 'string' && raw.selection.text.trim()) {
    snap.selection = { text: raw.selection.text.slice(0, 2000) };
    if (typeof raw.selection.passage === 'string') snap.selection.passage = raw.selection.passage.slice(0, 24);
  }
  if (!snap.app) delete snap.app;
  if (!snap.title) delete snap.title;
  return snap;
}

export function readBox(raw: unknown): Box | undefined {
  if (!isRecord(raw)) return undefined;
  const { x, y, w, h } = raw;
  if ([x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n))) return { x: x as number, y: y as number, w: w as number, h: h as number };
  return undefined;
}

/* ---------------- URLs ---------------- */

export function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
}

export function isWebUrl(url: string | undefined): url is string {
  return !!url && originOf(url) !== '';
}

export function sameOrigin(a: string, b: string): boolean {
  const oa = originOf(a);
  return oa !== '' && oa === originOf(b);
}

/** The match pattern that covers one origin, for chrome.permissions. */
export function originPattern(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/*`;
}

/**
 * A link Open Idiom may open by itself: same origin, http or https, not a download. Links that look like
 * log out or pay still stop at a say-so card; that is the policy's navigation rule, checked by the gate.
 */
export function linkAllowed(target: string, from: string): boolean {
  let u: URL;
  try {
    u = new URL(target, from);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return sameOrigin(u.href, from);
}
