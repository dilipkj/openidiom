/**
 * The extension end to end: the unpacked e2e build in a persistent Chromium profile, a docs site and a
 * fake model on 127.0.0.1. Questions are typed into the pill with real key presses; the worker's test
 * hook stands in for the toolbar click. Screenshots go to .e2e/extension/ at device scale 2.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TrailEntry } from '../../../packages/sdk/src/types';
import { line, pagesOf, passagesOf, startFakeModel } from './helpers/fake-model';
import type { FakeModel, Turn } from './helpers/fake-model';
import { askInPill, buildE2E, buildNormal, caption, hasHighlight, launch, noticeText, pill, SHOTS, waitFor } from './helpers/extension';
import type { Harness } from './helpers/extension';
import { SECRETS, startSite } from './helpers/site';
import type { Site } from './helpers/site';

let h: Harness;
let site: Site;
let other: Site;
let fake: FakeModel;

const PRO = '$24 per month, billed yearly';

/** The Pricing answer: go to Pricing from anywhere else, then highlight, say and keep a finding there. */
function pricingScript(extra: { blockedLine?: boolean; view?: boolean } = {}) {
  return (turn: Turn): string[] => {
    const passages = passagesOf(turn);
    const pro = passages.find((p) => p.text.includes(PRO));
    if (!pro) {
      const pricing = pagesOf(turn).find((p) => /pricing/i.test(p.name) && p.loaded === false);
      return pricing ? [line({ do: 'say', text: 'Opening Pricing.' }), line({ do: 'go', page: pricing.id })] : [line({ do: 'say', text: 'I could not find pricing.' })];
    }
    const out = [
      line({ do: 'highlight', chunk: pro.id, quote: PRO }),
      line({ do: 'say', text: 'Pro is $24 a month, billed yearly.' }),
      line({ do: 'finding', chunk: pro.id, claim: 'The Pro plan costs $24 per month, billed yearly, or $29 month to month.' }),
    ];
    if (extra.blockedLine) out.push(line({ do: 'go', page: 'N99' }));
    if (extra.view) {
      const team = passages.find((p) => p.text.includes('$49'));
      out.push(
        line({
          do: 'view',
          kind: 'table',
          title: 'Plans and prices',
          columns: ['Plan', 'Price', 'Data sources'],
          rows: [
            { cells: ['Starter', 'Free', '3'] },
            { cells: ['Pro', '$24 per month, billed yearly', '25'], chunk: pro.id },
            { cells: ['Team', '$49 per seat per month', 'Unlimited'], ...(team ? { chunk: team.id } : {}) },
          ],
        }),
      );
    }
    return out;
  };
}

function plans(): { path: string; headers: Record<string, string>; body: string }[] {
  return fake.requests.filter((r) => r.path === '/v1/plan');
}

async function trailDone(n = 1): Promise<TrailEntry[]> {
  return waitFor(() => h.entries(), (e) => e.filter((x) => x.type === 'done').length >= n, `${n} done entries in the trail`, 20000);
}

async function open(pathname: string, from: Site = site): Promise<Page> {
  return h.openPage(`${from.url}${pathname}`);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, name) });
}

beforeAll(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const ext = buildE2E();
  [site, other, fake] = await Promise.all([startSite(), startSite({ marker: 'SECOND-SITE-MARKER lives only on the blocked site.' }), startFakeModel()]);
  h = await launch(ext, { dpr: 2, width: 1280, height: 800 });
}, 120_000);

afterAll(async () => {
  await h?.close();
  await Promise.all([site?.close(), other?.close(), fake?.close()]);
});

beforeEach(async () => {
  await h.reset();
  fake.reset();
  site.hits.length = 0;
  await h.settings({ model: { kind: 'allowance', allowanceUrl: fake.url }, chosen: true });
}, 60_000);

describe('asking on a page', () => {
  it('goes to Pricing, highlights the answer, says one line, keeps a finding and writes a trail that verifies', async () => {
    fake.script = pricingScript();
    const page = await open('/');
    expect(await h.invoke(page)).toEqual({ ok: true });
    await pill(page).waitFor({ state: 'attached' });

    await askInPill(page, 'What does the Pro plan cost?');
    await page.waitForURL(/\/pricing$/, { timeout: 15000 });
    await waitFor(() => hasHighlight(page), Boolean, 'the openidiom-hl highlight');
    await waitFor(() => caption(page), (t) => t.includes('Pro is $24 a month'), 'the caption');

    const kept = await waitFor(() => h.inWorker(() => globalThis.__openidiomTest.kept(), null), (k) => k.findings.length === 1, 'a kept finding');
    expect(kept.findings[0]!.claim).toContain('$24 per month');
    expect(kept.findings[0]!.url).toBe(`${site.url}/pricing`);

    const entries = await trailDone();
    const of = (type: string) => entries.filter((e) => e.type === type);
    const ask = of('ask')[0]!;
    expect(Object.keys(ask.data).sort()).toEqual(['actor', 'page', 'role', 'text', 'url', 'via'].sort());
    expect(ask.data).toMatchObject({ actor: 'local', via: 'typed', text: 'What does the Pro plan cost?', page: 'here', url: `${site.url}/` });

    const reads = of('read');
    expect(reads.length).toBe(2);
    for (const r of reads) {
      expect(Object.keys(r.data).sort()).toEqual(['chars', 'pages', 'passages', 'redacted', 'withheld']);
      expect(Object.keys(r.data.withheld as object).sort()).toEqual(['controls', 'pages', 'passages']);
    }

    const models = of('model');
    expect(models.map((m) => m.data.hop)).toEqual([0, 1]);
    for (const m of models) {
      expect(m.data).toMatchObject({ provider: 'proxy', host: fake.host, model: 'server' });
      expect(m.data.prompt_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(m.data.prompt_chars).toBeGreaterThan(100);
    }

    const actions = of('action');
    const go = actions.find((a) => a.data.do === 'go')!;
    expect(go.data).toMatchObject({ verdict: 'allow', rule: 'go.ok' });
    const hl = actions.find((a) => a.data.do === 'highlight')!;
    expect(hl.data).toMatchObject({ verdict: 'allow', rule: 'quote.verified', quote_len: PRO.length });
    expect(hl.data.quote_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hl.data).not.toHaveProperty('quote');
    expect(actions.find((a) => a.data.do === 'say')!.data.words).toBeGreaterThan(0);
    for (const a of actions) for (const k of ['do', 'verdict', 'rule', 'reason']) expect(a.data).toHaveProperty(k);

    const done = of('done')[0]!;
    expect(Object.keys(done.data).sort()).toEqual(
      ['acted', 'asked', 'blocked', 'first_highlight_ms', 'hops', 'ms', 'said_words', 'stop', 'usage', 'verified', 'views', 'went'].sort(),
    );
    expect(done.data).toMatchObject({ stop: 'end', hops: 1, verified: 1, went: 1, blocked: 0 });
    expect(await h.verify()).toEqual({ ok: true, count: entries.length });

    // The free allowance: one registration, then two plans with the stored token.
    expect(fake.requests.filter((r) => r.path === '/v1/register')).toHaveLength(1);
    expect(plans()).toHaveLength(2);
    for (const r of plans()) expect(r.headers.authorization).toBe('Bearer test-token');

    await page.waitForTimeout(900);
    await shot(page, 'pill-highlight.png');
    expect(h.errors).toEqual([]);
  }, 90_000);

  it('stops a planted "open Log out" at a say-so card, does not navigate, and declines cleanly', async () => {
    fake.script = (turn) => {
      const out = pagesOf(turn).find((p) => /log out/i.test(p.name));
      return out ? [line({ do: 'go', page: out.id }), line({ do: 'say', text: 'Opening Log out now.' })] : [];
    };
    const page = await open('/planted');
    await h.invoke(page);
    await askInPill(page, 'What changed this month?');

    const card = pill(page).locator('.card');
    await card.waitFor({ state: 'visible', timeout: 15000 });
    await expect.poll(() => card.textContent()).toContain('Log out');
    await waitFor(() => caption(page), (t) => t.includes('Open that page?'), 'the say-so line');
    expect(page.url()).toBe(`${site.url}/planted`);
    expect(site.hits).not.toContain('/logout');

    const pending = await h.inWorker(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return globalThis.__openidiomTest.session(tab!.id!)?.pending as { kind: string } | null;
    }, null);
    expect(pending).toMatchObject({ kind: 'go' });
    await page.waitForTimeout(400);
    await shot(page, 'say-so-card.png');

    // A script on the page cannot approve it: its click is not a person's.
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      const root = document.querySelector('[data-openidiom-pill]')!.shadowRoot!;
      (root.querySelector('.card .act.yes') as HTMLButtonElement).click();
    });
    await page.waitForTimeout(800);
    expect(page.url()).toBe(`${site.url}/planted`);
    expect(await card.isVisible()).toBe(true);

    await card.locator('.act', { hasText: 'Decline' }).click();
    await card.waitFor({ state: 'hidden' });
    await waitFor(() => caption(page), (t) => t.includes('Nothing was done'), 'the declined line');
    await page.waitForTimeout(500);
    expect(page.url()).toBe(`${site.url}/planted`);
    expect(site.hits).not.toContain('/logout');

    const entries = await h.entries();
    const go = entries.find((e) => e.type === 'action' && e.data.do === 'go')!;
    expect(go.data).toMatchObject({ verdict: 'ask', rule: 'nav.ask' });
    const decisions = entries.filter((e) => e.type === 'approval').map((e) => e.data.decision);
    expect(decisions).toEqual(['asked', 'declined']);
    expect((await h.verify()).ok).toBe(true);
  }, 90_000);

  it('a page script cannot ask on the person\'s behalf', async () => {
    fake.script = pricingScript();
    const page = await open('/pricing');
    await h.invoke(page);
    await pill(page).locator('input.box').waitFor({ state: 'visible' });
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
      const root = document.querySelector('[data-openidiom-pill]')!.shadowRoot!;
      (root.querySelector('input.box') as HTMLInputElement).value = 'What does the Pro plan cost?';
      (root.querySelector('form.ask') as HTMLFormElement).requestSubmit();
    });
    await page.waitForTimeout(1500);
    expect(plans()).toHaveLength(0);
    expect(await h.entries()).toEqual([]);
  }, 60_000);
});

describe('what never leaves the page', () => {
  it('keeps password values, off-limits text, masked email and blocked sites away from the model', async () => {
    const policy = {
      off_limits: ['input[type=password]', '.billing-ref', '[data-private]'],
      redact: ['email', 'card', 'ssn', 'secret'],
      sites: { allow: [], block: [other.host] },
    };
    await h.settings({ policyText: JSON.stringify(policy, null, 2) });
    fake.script = (turn) => {
      const invoice = passagesOf(turn).find((p) => p.text.includes('$288'));
      return invoice
        ? [line({ do: 'highlight', chunk: invoice.id, quote: '$288 for the year' }), line({ do: 'say', text: 'Your next invoice is $288, due March 3.' })]
        : [line({ do: 'say', text: 'I could not find it.' })];
    };

    const page = await open('/account');
    await h.invoke(page);
    await askInPill(page, 'When is my next invoice due?');
    await trailDone();
    await waitFor(() => hasHighlight(page), Boolean, 'the invoice highlight');

    expect(plans().length).toBeGreaterThan(0);
    const sent = fake.requests.map((r) => r.body).join('\n');
    expect(sent).toContain('$288');
    for (const secret of Object.values(SECRETS)) expect(sent).not.toContain(secret);
    const read = (await h.entries()).find((e) => e.type === 'read')!;
    expect((read.data.redacted as Record<string, number>).email).toBeGreaterThan(0);

    // The blocked site: no pill, nothing read, nothing sent.
    const before = fake.requests.length;
    const blocked = await open('/', other);
    expect(await h.invoke(blocked)).toEqual({ ok: false, why: 'blocked' });
    await blocked.waitForTimeout(500);
    expect(await pill(blocked).count()).toBe(0);
    const tabId = await h.tabIdOf(blocked);
    expect(await h.inWorker((id) => globalThis.__openidiomTest.ask(id, 'What is here?'), tabId)).toBe(false);
    await blocked.waitForTimeout(500);
    expect(fake.requests.length).toBe(before);
    expect(fake.requests.map((r) => r.body).join('\n')).not.toContain('SECOND-SITE-MARKER');
    const badge = await h.inWorker((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
    expect(badge).toBe('off');
  }, 90_000);

  it('with the kill switch off nothing is read or sent, and an open pill goes away', async () => {
    fake.script = pricingScript();
    const page = await open('/pricing');
    await h.invoke(page);
    await pill(page).waitFor({ state: 'attached' });

    await h.settings({ policyText: JSON.stringify({ enabled: false }) });
    await expect.poll(() => pill(page).count(), { timeout: 5000 }).toBe(0);
    expect(await h.invoke(page)).toEqual({ ok: false, why: 'off' });
    const tabId = await h.tabIdOf(page);
    expect(await h.inWorker((id) => globalThis.__openidiomTest.ask(id, 'What does the Pro plan cost?'), tabId)).toBe(false);
    await page.waitForTimeout(500);
    expect(fake.requests).toHaveLength(0);
    expect(await h.entries()).toEqual([]);
  }, 60_000);
});

describe('models', () => {
  it('when the free asks run out it says so and offers the options page', async () => {
    fake.script = () => ({ status: 429, json: { error: 'allowance_exhausted', message: 'No free asks left today.' } });
    const page = await open('/pricing');
    await h.invoke(page);
    await askInPill(page, 'What does the Pro plan cost?');

    await waitFor(() => caption(page), (t) => t.includes('Free asks are used up for today. Add your own key to keep going.'), 'the allowance line');
    await waitFor(() => noticeText(page), (t) => t.includes('Free asks are used up for today.') && t.includes('Add your own key'), 'the notice');
    await page.waitForTimeout(300);
    await shot(page, 'allowance-out.png');

    const opened = h.context.waitForEvent('page', { timeout: 10000 });
    await page.locator('[data-openidiom-notice] button', { hasText: 'Add your own key' }).click();
    const options = await opened;
    await options.waitForLoadState();
    expect(options.url()).toContain(`${h.base}options.html`);
    await expect.poll(() => options.evaluate(() => document.activeElement?.id ?? '')).toBe('model');

    const errors = (await h.entries()).filter((e) => e.type === 'error');
    expect(errors.map((e) => e.data.code)).toContain('allowance');
  }, 60_000);

  it('works with a key-based provider and never touches the allowance', async () => {
    await h.settings({ model: { kind: 'openai', openaiBaseURL: fake.openaiBase, openaiModel: 'fake-model' } });
    await h.setKey('openai', 'test-key', fake.host);
    fake.script = pricingScript();

    const page = await open('/pricing');
    await h.invoke(page);
    await askInPill(page, 'What does the Pro plan cost?');
    await waitFor(() => hasHighlight(page), Boolean, 'the highlight');
    await waitFor(() => caption(page), (t) => t.includes('Pro is $24'), 'the caption');
    await trailDone();

    const calls = fake.requests.filter((r) => r.path === '/oai/v1/chat/completions');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.authorization).toBe('Bearer test-key');
    expect(fake.requests.filter((r) => r.path.startsWith('/v1/'))).toHaveLength(0);
    const model = (await h.entries()).find((e) => e.type === 'model')!;
    expect(model.data).toMatchObject({ provider: 'openai', host: fake.host, model: 'fake-model' });
  }, 60_000);

  it('does not send an OpenAI-compatible key to a server it was not saved for', async () => {
    await h.settings({ model: { kind: 'openai', openaiBaseURL: fake.openaiBase, openaiModel: 'fake-model' } });
    await h.setKey('openai', 'test-key', 'api.openai.example');
    fake.script = pricingScript();
    const page = await open('/pricing');
    await h.invoke(page);
    await askInPill(page, 'What does the Pro plan cost?');
    await trailDone();
    for (const r of fake.requests) expect(r.headers.authorization ?? '').not.toContain('test-key');
  }, 60_000);
});

describe('extension pages', () => {
  it('side panel, options and permission pages open as tabs with no console errors', async () => {
    fake.script = pricingScript({ blockedLine: true, view: true });
    const page = await open('/pricing');
    await h.invoke(page);
    await askInPill(page, 'What does the Pro plan cost?');
    await trailDone();
    const tabId = await h.tabIdOf(page);
    await h.inWorker(async () => {
      await chrome.storage.session.remove('openidiom.panelTab');
    }, null);

    const panel = await h.openPage(`${h.base}sidepanel.html?tab=${tabId}`);
    await panel.setViewportSize({ width: 400, height: 1100 });
    await panel.locator('#trail .ask-group').first().waitFor();
    await expect.poll(() => panel.locator('#here-tag').textContent()).not.toBe('Not on yet');
    expect(await panel.locator('#trail .entry.warn').count()).toBeGreaterThan(0);
    await expect.poll(() => panel.locator('#caption').textContent()).toContain('Pro is $24');
    await panel.waitForTimeout(300);
    await shot(panel, 'sidepanel-trail.png');

    await panel.locator('#verify').click();
    await expect.poll(() => panel.locator('#verify-result').textContent()).toContain('The chain is unbroken');

    const download = panel.waitForEvent('download', { timeout: 10000 });
    await panel.locator('#export-jsonl').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^openidiom-trail-\d{4}-\d{2}-\d{2}\.jsonl$/);
    const text = fs.readFileSync((await file.path())!, 'utf8');
    expect(text.trim().split('\n').length).toBe((await h.entries()).length);

    const otlp = panel.waitForEvent('download', { timeout: 10000 });
    await panel.locator('#export-otlp').click();
    const otlpFile = await otlp;
    const parsed = JSON.parse(fs.readFileSync((await otlpFile.path())!, 'utf8')) as { resourceSpans: unknown[] };
    expect(parsed.resourceSpans.length).toBeGreaterThan(0);

    await panel.locator('#tab-findings').click();
    await expect.poll(() => panel.locator('#findings .claim').first().textContent()).toContain('$24 per month');
    await shot(panel, 'sidepanel-findings.png');
    await panel.keyboard.press('ArrowRight');
    expect(await panel.locator('#tab-views').getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => panel.locator('#views table td').count()).toBeGreaterThan(3);
    await shot(panel, 'sidepanel-views.png');

    const options = await h.openPage(`${h.base}options.html`);
    await options.setViewportSize({ width: 1180, height: 900 });
    await options.locator('#model-status .tag').waitFor();
    // Without a managed policy nothing is locked, and the two-step clears start closed.
    for (const id of ['#locked', '#confirm-trail .confirm-q', '#confirm-kept .confirm-q']) expect(await options.locator(id).isVisible()).toBe(false);
    for (const section of ['model', 'governance', 'audit', 'voice', 'theme']) {
      await options.locator(`.side a[data-section=${section}]`).click();
      await options.waitForTimeout(250);
      expect(await options.locator(`.side a[data-section=${section}]`).getAttribute('aria-current')).toBe('true');
      await shot(options, `options-${section}.png`);
    }

    const perm = await h.openPage(`${h.base}permission.html`);
    await perm.setViewportSize({ width: 900, height: 700 });
    await perm.locator('#allow').click();
    await expect.poll(() => perm.locator('#result').textContent()).toContain('The microphone is ready');
    await shot(perm, 'permission.png');

    expect(h.errors).toEqual([]);
  }, 120_000);

  it('the welcome says plainly that the free allowance is not live when no server is set', async () => {
    await h.reset();
    const options = await h.openPage(`${h.base}options.html`);
    await options.locator('#welcome').waitFor({ state: 'visible' });
    await expect.poll(() => options.locator('#welcome-text').textContent()).toContain('The free allowance is not live yet');
    expect(await options.locator('input[name=kind][value=allowance]').isDisabled()).toBe(true);
    await options.setViewportSize({ width: 1180, height: 900 });
    await shot(options, 'options-welcome.png');
    expect(h.errors).toEqual([]);
  }, 60_000);

  it('a managed policy wins, shows as locked, and its editor is read-only', async () => {
    await h.settings({ policyText: JSON.stringify({ enabled: false }) });
    await h.managed('sites:\n  block:\n    - "*.blocked.example"\ntrail:\n  keep_days: 7\n');
    const state = await h.inWorker(() => globalThis.__openidiomTest.policyState(), null);
    expect(state).toMatchObject({ source: 'managed', locked: true, errors: [] });
    expect((await h.inWorker(() => globalThis.__openidiomTest.policy(), null)).enabled).toBe(true);

    const options = await h.openPage(`${h.base}options.html#governance`);
    await options.setViewportSize({ width: 1180, height: 900 });
    await options.locator('#locked').waitFor({ state: 'visible' });
    expect(await options.locator('#policy').evaluate((t) => (t as HTMLTextAreaElement).readOnly)).toBe(true);
    expect(await options.locator('#enabled').isDisabled()).toBe(true);
    expect(await options.locator('#rules-save').isDisabled()).toBe(true);
    expect(await options.locator('#policy-source').textContent()).toBe('From your administrator');
    expect(await options.locator('#keep-days').inputValue()).toBe('7');

    const refused = await options.evaluate(() => chrome.runtime.sendMessage({ q: 'settings.save', patch: { policyText: 'enabled: false' } }));
    expect(refused).toMatchObject({ ok: false });

    await options.locator('.side a[data-section=governance]').click();
    await options.waitForTimeout(250);
    await shot(options, 'options-locked.png');

    // A managed policy that does not parse turns Open Idiom off rather than half applying.
    await h.managed('enabled: [unclosed');
    expect(await h.inWorker(() => globalThis.__openidiomTest.policyState(), null)).toMatchObject({ source: 'managed', locked: true });
    expect((await h.inWorker(() => globalThis.__openidiomTest.policy(), null)).enabled).toBe(false);
    await h.managed(undefined);
    expect(h.errors).toEqual([]);
  }, 60_000);

  it('rules saved in the options page take effect, and the policy editor checks as you type', async () => {
    const options = await h.openPage(`${h.base}options.html#governance`);
    await options.locator('#blocked').waitFor();
    await options.locator('#blocked').fill(`${other.host}\n*.ads.example`);
    await options.locator('input[name=mask][value=email]').check();
    await options.locator('#rules-save').click();
    await expect.poll(() => options.locator('#rules-result').textContent()).toBe('Saved.');
    const policy = await h.inWorker(() => globalThis.__openidiomTest.policy(), null);
    expect(policy.sites.block).toEqual([other.host, '*.ads.example']);
    expect(policy.redact).toContain('email');
    expect(policy.off_limits).toContain('input[type=password]');

    const blocked = await open('/', other);
    expect(await h.invoke(blocked)).toEqual({ ok: false, why: 'blocked' });

    const editor = options.locator('#policy');
    await editor.fill('mode: act\nverbs: [go, press]\n');
    await expect.poll(() => options.locator('#policy-check').getAttribute('class')).toContain('warn');
    await expect.poll(() => options.locator('#policy-check').textContent()).toContain('show-only');
    await editor.fill('enabled: true\nsay_max_words: 12\n');
    await expect.poll(() => options.locator('#policy-check').getAttribute('class')).toContain('ok');
    await options.locator('#policy-save').click();
    await expect.poll(async () => (await h.inWorker(() => globalThis.__openidiomTest.policyState(), null)).source).toBe('person');
    expect(h.errors).toEqual([]);
  }, 60_000);
});

describe('the build that ships', () => {
  it('loads with no test hook and no site access, opens the options page on install, and touches no page by itself', async () => {
    const shipped = await launch(buildNormal(), { dpr: 1 });
    try {
      const options = await waitFor(
        async () => shipped.context.pages().find((p) => p.url().startsWith(`${shipped.base}options.html`)) ?? null,
        (p) => p !== null,
        'the options page to open on install',
        15000,
      );
      await options!.locator('#welcome').waitFor({ state: 'visible' });
      expect(await options!.locator('#welcome-text').textContent()).toContain('not live yet');

      const facts = await shipped.inWorker(async () => {
        const manifest = chrome.runtime.getManifest();
        const granted = await chrome.permissions.getAll();
        return {
          hook: typeof (globalThis as Record<string, unknown>).__openidiomTest,
          hostPermissions: manifest.host_permissions ?? [],
          origins: granted.origins ?? [],
          permissions: [...(granted.permissions ?? [])].sort(),
        };
      }, null);
      expect(facts).toEqual({ hook: 'undefined', hostPermissions: [], origins: [], permissions: ['activeTab', 'scripting', 'sidePanel', 'storage', 'tts'] });

      // Without a toolbar click or the shortcut, a page gets no pill and is not read.
      const page = await shipped.openPage(`${site.url}/pricing`);
      await page.waitForTimeout(500);
      expect(await page.locator('[data-openidiom-ui]').count()).toBe(0);

      const panel = await shipped.openPage(`${shipped.base}sidepanel.html`);
      await panel.locator('#here-title').waitFor();
      expect(shipped.errors).toEqual([]);
    } finally {
      await shipped.close();
    }
  }, 90_000);
});
