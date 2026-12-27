/** Findings and saved views, kept in chrome.storage.local with the page each one came from. */
import type { Finding, SavedView } from '../../../../packages/sdk/src/types';
import type { StoredFinding, StoredView } from '../shared/types';

const FINDINGS = 'openidiom.findings';
const VIEWS = 'openidiom.views';
const MAX_FINDINGS = 300;
const MAX_VIEWS = 60;

let queue: Promise<unknown> = Promise.resolve();

/** Read, change and write one list at a time, so two findings arriving together are both kept. */
function serial<T>(op: () => Promise<T>): Promise<T> {
  const run = queue.then(op);
  queue = run.catch(() => undefined);
  return run;
}

async function read<T>(key: string): Promise<T[]> {
  const got = await chrome.storage.local.get(key);
  return Array.isArray(got[key]) ? (got[key] as T[]) : [];
}

export interface PageRef {
  url: string;
  title: string;
}

function siteOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export function addFinding(f: Finding, page: PageRef): Promise<StoredFinding> {
  return serial(async () => {
    const stored: StoredFinding = { ...f, url: page.url, title: page.title, site: siteOf(page.url) };
    const all = await read<StoredFinding>(FINDINGS);
    const next = [stored, ...all.filter((x) => x.id !== f.id)].slice(0, MAX_FINDINGS);
    await chrome.storage.local.set({ [FINDINGS]: next });
    return stored;
  });
}

export function addView(v: SavedView, page: PageRef): Promise<StoredView> {
  return serial(async () => {
    const stored: StoredView = { ...v, url: page.url, pageTitle: page.title, site: siteOf(page.url) };
    const all = await read<StoredView>(VIEWS);
    const next = [stored, ...all.filter((x) => x.id !== v.id)].slice(0, MAX_VIEWS);
    await chrome.storage.local.set({ [VIEWS]: next });
    return stored;
  });
}

export function listKept(): Promise<{ findings: StoredFinding[]; views: StoredView[] }> {
  return serial(async () => ({ findings: await read<StoredFinding>(FINDINGS), views: await read<StoredView>(VIEWS) }));
}

export function removeKept(kind: 'finding' | 'view', id: string): Promise<boolean> {
  return serial(async () => {
    const key = kind === 'finding' ? FINDINGS : VIEWS;
    const all = await read<{ id: string }>(key);
    const next = all.filter((x) => x.id !== id);
    await chrome.storage.local.set({ [key]: next });
    return next.length !== all.length;
  });
}

export function clearKept(): Promise<void> {
  return serial(async () => {
    await chrome.storage.local.set({ [FINDINGS]: [], [VIEWS]: [] });
  });
}
