/**
 * Everything Northbeam shows comes from fixtures/northbeam.json. The state below starts from it, and
 * each passage's text is rebuilt from the state, so a saved change shows up in the page and in what
 * Open Idiom reads in the same words.
 */
import fixture from '../../../fixtures/northbeam.json';

export interface FixtureSection { heading: string; passages: string[] }
export interface FixturePage {
  id: string;
  name: string;
  about: string;
  aliases: string[];
  title: string;
  prefix: string;
  sections: FixtureSection[];
}
export interface FixtureControl {
  id: string;
  page: string;
  kind: 'field' | 'choice' | 'toggle' | 'button';
  label: string;
  about: string;
  intent: string;
  risk: 'runs' | 'asks' | 'clickOnly';
  value?: string;
  options?: string[];
}
export interface Fixture {
  app: string;
  user: string;
  today: string;
  pages: FixturePage[];
  controls: FixtureControl[];
  policy: Record<string, unknown>;
}

export const FIXTURE = fixture as unknown as Fixture;

export interface Para { id: string; page: string; heading: string; text: string }

/** Passage ids are the page prefix plus a running number in document order across the page's sections. */
export function fixtureParas(): Map<string, Para> {
  const out = new Map<string, Para>();
  for (const page of FIXTURE.pages) {
    let n = 0;
    for (const section of page.sections) {
      for (const text of section.passages) {
        const id = `${page.prefix}${++n}`;
        out.set(id, { id, page: page.id, heading: section.heading, text });
      }
    }
  }
  return out;
}

export const PARAS = fixtureParas();

export function para(id: string): Para {
  const p = PARAS.get(id);
  if (!p) throw new Error(`No passage ${id} in the fixture.`);
  return p;
}

export function pageOf(id: string): FixturePage {
  const p = FIXTURE.pages.find((x) => x.id === id);
  if (!p) throw new Error(`No page ${id} in the fixture.`);
  return p;
}

export function controlOf(id: string): FixtureControl {
  const c = FIXTURE.controls.find((x) => x.id === id);
  if (!c) throw new Error(`No control ${id} in the fixture.`);
  return c;
}

/* ---- deals ---- */

export interface Deal {
  /** Passage id of the deal's row: D1 to D4. */
  id: string;
  name: string;
  amount: string;
  stage: string;
  owner: string;
  closeWord: 'Closes' | 'Closed';
  close: string;
}

const DEAL_RE = /^(.+?)\. (\$[\d,]+)\. Stage: (.+?)\. Owner: (.+?)\. (Closes|Closed) (.+)\.$/;

export function parseDeal(id: string, text: string): Deal {
  const m = DEAL_RE.exec(text);
  if (!m) throw new Error(`Deal ${id} does not read like a deal row.`);
  return { id, name: m[1]!, amount: m[2]!, stage: m[3]!, owner: m[4]!, closeWord: m[5] as Deal['closeWord'], close: m[6]! };
}

export function dealText(d: Deal): string {
  return `${d.name}. ${d.amount}. Stage: ${d.stage}. Owner: ${d.owner}. ${d.closeWord} ${d.close}.`;
}

export const ACME = 'D2';
export const INITECH = 'D4';

/* ---- dates, in the fixture's own long form ---- */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function parseDate(text: string): Date | null {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
  if (!m) return null;
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[1]!.toLowerCase());
  if (month < 0) return null;
  const d = new Date(Date.UTC(Number(m[3]), month, Number(m[2])));
  return d.getUTCMonth() === month ? d : null;
}

export function formatDate(d: Date): string {
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function weekday(d: Date): string {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]!;
}

export const TODAY = parseDate(FIXTURE.today) ?? new Date(Date.UTC(2026, 11, 18));

/* ---- app state ---- */

export interface HistoryItem { id: string; text: string }

export interface State {
  page: string;
  deals: Deal[];
  history: HistoryItem[];
  nextHistory: number;
  /** What the Acme form fields hold right now, saved or not. */
  form: { closeDate: string; stage: string; note: string };
  closingSoon: boolean;
  champions: boolean;
  period: string;
}

export function freshState(page = 'home'): State {
  const deals = ['D1', 'D2', 'D3', 'D4'].map((id) => parseDeal(id, para(id).text));
  const acme = deals.find((d) => d.id === ACME)!;
  return {
    page,
    deals,
    history: [],
    // D1 to D9 are the fixture's. History entries carry on from there.
    nextHistory: [...PARAS.keys()].filter((k) => k.startsWith('D')).length + 1,
    form: { closeDate: acme.close, stage: acme.stage, note: '' },
    closingSoon: false,
    champions: false,
    period: controlOf('report-period').value ?? 'This quarter',
  };
}

export function dealById(state: State, id: string): Deal | undefined {
  return state.deals.find((d) => d.id === id);
}

/** Deals that close in the month of "today". */
export function closesThisMonth(d: Deal): boolean {
  const when = parseDate(d.close);
  return !!when && when.getUTCFullYear() === TODAY.getUTCFullYear() && when.getUTCMonth() === TODAY.getUTCMonth();
}

export function isChampion(text: string): boolean {
  return /\bChampion\./.test(text);
}

/** The passages a page holds right now, in the order the page shows them. */
export function pageParas(state: State, pageId: string): Para[] {
  const fromFixture = [...PARAS.values()].filter((p) => p.page === pageId);
  if (pageId === 'deals') {
    const rows: Para[] = state.deals
      .filter((d) => !state.closingSoon || closesThisMonth(d))
      .map((d) => ({ id: d.id, page: 'deals', heading: para(d.id).heading, text: dealText(d) }));
    const rest = fromFixture.filter((p) => !/^D[1-4]$/.test(p.id));
    const acme = rest.filter((p) => p.heading === para('D5').heading);
    const rules = rest.filter((p) => p.heading !== para('D5').heading);
    const history = state.history.map((h) => ({ id: h.id, page: 'deals', heading: 'Deal history', text: h.text }));
    return [...rows, ...acme, ...history, ...rules];
  }
  if (pageId === 'contacts' && state.champions) return fromFixture.filter((p) => isChampion(p.text));
  return fromFixture;
}

/* ---- people ---- */

export const PEOPLE = new Set(
  [...PARAS.values()]
    .filter((p) => p.page === 'contacts')
    .map((p) => p.text.split(',')[0]!)
    .concat(FIXTURE.user, 'Priya Raman'),
);

export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0]![0]!.toUpperCase();
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
}

/** A steady tint per name, so a person keeps one colour across pages. */
const TINTS = ['#E4ECFA:#1F4FA3', '#FFEFD6:#8A4B00', '#E2F3E8:#1E6B3F', '#F4E4EE:#8C2457', '#ECE7FA:#4B3A9A', '#E3F1F4:#165A6B'];
export function tint(name: string): { bg: string; fg: string } {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [bg, fg] = TINTS[h % TINTS.length]!.split(':');
  return { bg: bg!, fg: fg! };
}

export const STAGE_STYLE: Record<string, string> = {
  Discovery: 'discovery',
  Proposal: 'proposal',
  Negotiation: 'negotiation',
  'Closed won': 'won',
};
