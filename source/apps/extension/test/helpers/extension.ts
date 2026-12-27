/**
 * Loads the e2e build of the extension into a persistent Chromium profile and drives it the way a
 * person would: real clicks and key presses on the page and in the pill. The worker's test hook
 * (e2e builds only) stands in for the toolbar click, which Playwright cannot press.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { BrowserContext, ConsoleMessage, Locator, Page, Worker } from 'playwright';
import type { TrailCheck, TrailEntry } from '../../../../packages/sdk/src/types';

export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const SHOTS = path.join(ROOT, '.e2e/extension');

/** Builds the e2e variant into a fresh folder under the system temp folder. */
export function buildE2E(): string {
  return buildInto('openidiom-ext-e2e-', ['--e2e']);
}

/** Builds the variant that ships, with no test hook and no host access, into a fresh temp folder. */
export function buildNormal(): string {
  return buildInto('openidiom-ext-normal-', []);
}

function buildInto(prefix: string, flags: string[]): string {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/build-extension.mjs'), ...flags, '--out', out], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, OPENIDIOM_ALLOWANCE_URL: '' },
  });
  if (r.status !== 0) throw new Error(`build failed:\n${r.stdout}\n${r.stderr}`);
  return out;
}

/** The worker's test hook in e2e builds. See apps/extension/src/background/worker.ts. */
export interface OpenIdiomTestHook {
  invoke(tabId: number, toggle?: boolean): Promise<{ ok: boolean; why?: string }>;
  ask(tabId: number, text: string): Promise<boolean>;
  session(tabId: number): { origin: string; url: string; state: string; pending: unknown; findings: unknown[]; lastSaid: string } | null;
  sessions(): { tabId: number; origin: string; url: string }[];
  entries(): Promise<TrailEntry[]>;
  verify(): Promise<TrailCheck>;
  exportTrail(format: 'jsonl' | 'otlp'): Promise<{ text: string; count: number }>;
  clearTrail(): Promise<void>;
  kept(): Promise<{ findings: { id: string; claim: string; url: string; passage: string }[]; views: { id: string; kind: string; title: string }[] }>;
  clearKept(): Promise<void>;
  refresh(): Promise<void>;
  policy(): { enabled: boolean; off_limits: string[]; redact: string[]; sites: { allow: string[]; block: string[] } };
  policyState(): { source: string; locked: boolean; errors: string[] };
}

declare global {
  // eslint-disable-next-line no-var
  var __openidiomTest: OpenIdiomTestHook;
}

export interface Harness {
  context: BrowserContext;
  id: string;
  /** chrome-extension://<id>/ */
  base: string;
  worker(): Promise<Worker>;
  /** Runs a function in the service worker. It reaches the test hook as globalThis.__openidiomTest. */
  inWorker<A, T>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  tabIdOf(page: Page): Promise<number>;
  invoke(page: Page): Promise<{ ok: boolean; why?: string }>;
  settings(patch: Record<string, unknown>): Promise<void>;
  setKey(provider: 'anthropic' | 'openai' | 'gemini', key: string, host?: string): Promise<void>;
  managed(policy: string | undefined): Promise<void>;
  entries(): Promise<TrailEntry[]>;
  verify(): Promise<TrailCheck>;
  /** Clears storage, the trail and what was kept, and closes every page. */
  reset(): Promise<void>;
  /** Console errors and page errors seen on pages opened through openPage. */
  errors: string[];
  openPage(url: string): Promise<Page>;
  close(): Promise<void>;
}

export async function launch(ext: string, opts: { dpr?: number; width?: number; height?: number } = {}): Promise<Harness> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'openidiom-profile-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: opts.width ?? 1280, height: opts.height ?? 800 },
    deviceScaleFactor: opts.dpr ?? 1,
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-first-run',
      // Nothing in these tests may reach outside this computer, Chrome's own background calls included.
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-default-browser-check',
    ],
  });
  const first = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }));
  const id = new URL(first.url()).host;
  const base = `chrome-extension://${id}/`;
  const errors: string[] = [];

  async function worker(): Promise<Worker> {
    const live = context.serviceWorkers().find((w) => w.url().startsWith(base));
    if (live) return live;
    // A worker that went to sleep wakes for any extension page.
    const wake = await context.newPage();
    const waiting = context.waitForEvent('serviceworker', { timeout: 15000 });
    await wake.goto(`${base}permission.html`);
    const w = await waiting.catch(() => context.serviceWorkers().find((x) => x.url().startsWith(base)));
    await wake.close();
    if (!w) throw new Error('The service worker did not start.');
    return w;
  }

  async function inWorker<A, T>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T> {
    const w = await worker();
    return (w.evaluate as (f: (a: A) => T | Promise<T>, a: A) => Promise<T>).call(w, fn, arg);
  }

  async function tabIdOf(page: Page): Promise<number> {
    await page.bringToFront();
    const url = page.url();
    const w = await worker();
    const id = await w.evaluate(async (u) => {
      const active = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const hit = active.find((t) => t.url === u) ?? (await chrome.tabs.query({})).find((t) => t.url === u);
      return hit?.id ?? -1;
    }, url);
    if (id < 0) throw new Error(`No tab for ${url}`);
    return id;
  }

  const harness: Harness = {
    context,
    id,
    base,
    worker,
    inWorker,
    tabIdOf,
    async invoke(page) {
      const tabId = await tabIdOf(page);
      return inWorker((t) => globalThis.__openidiomTest.invoke(t), tabId);
    },
    async settings(patch) {
      const w = await worker();
      await w.evaluate(async (p: Record<string, unknown>) => {
        const key = 'openidiom.settings';
        const got = ((await chrome.storage.local.get(key))[key] ?? {}) as Record<string, unknown>;
        const model = { ...((got.model as object) ?? {}), ...((p.model as object) ?? {}) };
        await chrome.storage.local.set({ [key]: { ...got, ...p, model } });
        await globalThis.__openidiomTest.refresh();
      }, patch);
    },
    async setKey(provider, key, host) {
      const w = await worker();
      await w.evaluate(
        async ([p, k, h]) => {
          const got = ((await chrome.storage.local.get('openidiom.keys'))['openidiom.keys'] ?? {}) as Record<string, string>;
          const next: Record<string, string> = { ...got, [p]: k };
          if (p === 'openai') next.openaiHost = h ?? '';
          await chrome.storage.local.set({ 'openidiom.keys': next });
        },
        [provider, key, host] as const,
      );
    },
    async managed(policy) {
      const w = await worker();
      await w.evaluate(async (p) => {
        if (p === undefined) await chrome.storage.local.remove('openidiom.e2eManaged');
        else await chrome.storage.local.set({ 'openidiom.e2eManaged': p });
        await globalThis.__openidiomTest.refresh();
      }, policy);
    },
    entries: () => inWorker(() => globalThis.__openidiomTest.entries(), null),
    verify: () => inWorker(() => globalThis.__openidiomTest.verify(), null),
    async reset() {
      const keep = await context.newPage();
      for (const p of context.pages()) if (p !== keep) await p.close().catch(() => undefined);
      const w = await worker();
      await w.evaluate(async () => {
        // Chrome's first managed storage read must have answered before storage is cleared, or it may never answer.
        await globalThis.__openidiomTest.refresh();
        await chrome.storage.local.clear();
        await chrome.storage.session.clear();
        await globalThis.__openidiomTest.clearTrail();
        await globalThis.__openidiomTest.refresh();
      });
      errors.length = 0;
    },
    errors,
    async openPage(url) {
      const page = await context.newPage();
      page.on('console', (m: ConsoleMessage) => {
        if (m.type() === 'error') errors.push(`${page.url()}: ${m.text()}`);
      });
      page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
      await page.goto(url);
      return page;
    },
    async close() {
      await context.close();
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
  return harness;
}

/* ------------------------------------------------------------------ */
/* The pill, seen from the page                                        */
/* ------------------------------------------------------------------ */

export function pill(page: Page): Locator {
  return page.locator('div[data-openidiom-pill]');
}

/** Text of the pill's caption. */
export function caption(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('[data-openidiom-pill]')?.shadowRoot?.querySelector('.cap')?.textContent ?? '');
}

/** Types a question into the open pill and sends it with Enter, as a person would. */
export async function askInPill(page: Page, text: string): Promise<void> {
  const box = pill(page).locator('input.box');
  await box.waitFor({ state: 'visible', timeout: 10000 });
  await box.click();
  await box.fill('');
  await page.keyboard.type(text, { delay: 5 });
  await page.keyboard.press('Enter');
}

export function hasHighlight(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const reg = (CSS as unknown as { highlights?: Map<string, { size: number }> }).highlights;
    const h = reg?.get('openidiom-hl');
    return !!h && h.size > 0;
  });
}

export function noticeText(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector('[data-openidiom-notice]')?.shadowRoot?.textContent ?? '');
}

export async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, what: string, timeout = 15000): Promise<T> {
  const until = Date.now() + timeout;
  let last: T = await fn();
  while (!ok(last)) {
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}. Last value: ${JSON.stringify(last)?.slice(0, 600)}`);
    await new Promise((r) => setTimeout(r, 100));
    last = await fn();
  }
  return last;
}
