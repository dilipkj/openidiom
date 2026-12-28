import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '../../../packages/sdk/src/policy';
import type { SavedView, TrailEntry } from '../../../packages/sdk/src/types';
import { describeEntry, groupByAsk, meterText, whereText } from '../src/shared/format';
import { linkAllowed, readContentMessage, readSnapshot } from '../src/shared/messages';
import { ALWAYS_OFF, SHOW_VERBS, builtInPolicy, editPolicy, effectivePolicy, readManagedPolicy, readPersonPolicy, showOnly } from '../src/shared/policy';

const PAGE = 'https://docs.example.com/pricing';

describe('what is kept', () => {
  it('keeps a view under its own title, with the title of its page beside it', async () => {
    const box: Record<string, unknown> = {};
    vi.stubGlobal('chrome', { storage: { local: { get: async (k: string) => ({ [k]: box[k] }), set: async (v: object) => void Object.assign(box, v) } } });
    const { addView, listKept } = await import('../src/background/keep');
    await addView({ id: 'v1', title: 'Plans side by side' } as SavedView, { url: PAGE, title: 'Pricing' });
    expect((await listKept()).views).toMatchObject([{ id: 'v1', title: 'Plans side by side', pageTitle: 'Pricing', site: 'docs.example.com' }]);
    vi.unstubAllGlobals();
  });
});

describe('messages from content scripts', () => {
  it('keeps only the known shapes and rebuilds them field by field', () => {
    expect(readContentMessage({ t: 'ask', text: '  What   does it\ncost? ' })).toEqual({ t: 'ask', text: 'What does it cost?' });
    expect(readContentMessage({ t: 'ask', text: 'x', policy: { mode: 'act' }, key: 'test-key' })).toEqual({ t: 'ask', text: 'x' });
    expect(readContentMessage({ t: 'ask', text: 'y'.repeat(5000) })).toEqual({ t: 'ask', text: 'y'.repeat(400) });
    expect(readContentMessage({ t: 'decide', approve: true })).toEqual({ t: 'decide', approve: true });
    expect(readContentMessage({ t: 'theme', id: 'honey' })).toEqual({ t: 'theme', id: 'honey' });
    expect(readContentMessage({ t: 'options', section: 'governance' })).toEqual({ t: 'options', section: 'governance' });
    expect(readContentMessage({ t: 'panel' })).toEqual({ t: 'panel' });
    expect(readContentMessage({ t: 'look', style: 'circle', notes: false })).toEqual({ t: 'look', style: 'circle', notes: false });
    expect(readContentMessage({ t: 'look', style: 'blink', notes: 'no' })).toEqual({ t: 'look' });
  });

  it('drops anything else', () => {
    for (const raw of [
      null,
      'ask',
      ['ask'],
      {},
      { t: 'ask', text: '' },
      { t: 'ask', text: 42 },
      { t: 'decide', approve: 'yes' },
      { t: 'theme', id: '<img src=x>' },
      { t: 'options', section: 'keys' },
      { t: 'panel', tab: 'secrets' },
      { t: 'setPolicy', policy: 'mode: act' },
      { t: 'key', provider: 'anthropic' },
      { t: 'settings.save', patch: { policyText: '' } },
    ]) {
      expect(readContentMessage(raw)).toBeNull();
    }
  });

  it('keeps same-site pages in a snapshot, never controls', () => {
    const snap = readSnapshot(
      {
        title: 'Pricing',
        passages: [{ id: 'P1', page: 'elsewhere', text: 'Pro is $24 per month.', heading: 'Pro', bias: 99 }, { id: '', text: 'no id' }, { text: 'no id at all' }],
        pages: [
          { id: 'here', name: 'Pricing', url: PAGE, loaded: true },
          { id: 'N1', name: 'FAQ', url: 'https://docs.example.com/faq' },
          { id: 'N2', name: 'Evil', url: 'https://evil.example.net/' },
          { id: 'N3', name: 'Script', url: 'javascript:alert(1)' },
          { id: 'N1', name: 'Again', url: 'https://docs.example.com/again' },
          { id: 'bad id!', name: 'Bad', url: 'https://docs.example.com/bad' },
        ],
        controls: [{ id: 'C1', label: 'Delete account', kind: 'button' }],
      },
      PAGE,
    );
    expect(snap).not.toBeNull();
    expect(snap!.controls).toEqual([]);
    expect(snap!.pages.map((p) => p.id)).toEqual(['here', 'N1']);
    expect(snap!.pages.find((p) => p.id === 'N1')!.loaded).toBe(false);
    expect(snap!.passages).toHaveLength(1);
    expect(snap!.passages[0]).toMatchObject({ id: 'P1', page: 'here', heading: 'Pro', bias: 3 });
    expect(snap!.url).toBe(PAGE);
  });

  it('adds the current page when the snapshot leaves it out', () => {
    const snap = readSnapshot({ passages: [], pages: [] }, PAGE);
    expect(snap!.pages).toEqual([{ id: 'here', name: 'This page', url: PAGE, loaded: true }]);
    expect(readSnapshot({ passages: 'nope', pages: [] }, PAGE)).toBeNull();
  });

  it('opens same-site http links only', () => {
    expect(linkAllowed('https://docs.example.com/faq', PAGE)).toBe(true);
    expect(linkAllowed('/account', PAGE)).toBe(true);
    expect(linkAllowed('https://evil.example.net/', PAGE)).toBe(false);
    expect(linkAllowed('//evil.example.net/x', PAGE)).toBe(false);
    expect(linkAllowed('http://docs.example.com/faq', PAGE)).toBe(false);
    expect(linkAllowed('javascript:alert(1)', PAGE)).toBe(false);
    expect(linkAllowed('data:text/html,hi', PAGE)).toBe(false);
    expect(linkAllowed('file:///etc/passwd', PAGE)).toBe(false);
    expect(linkAllowed('mailto:someone@example.com', PAGE)).toBe(false);
    expect(linkAllowed('http://[bad', PAGE)).toBe(false);
  });
});

describe('the extension policy', () => {
  it('is show-only, same-site, and never reads password or card fields', () => {
    const p = builtInPolicy();
    expect(p.mode).toBe('show');
    expect(p.verbs.every((v) => SHOW_VERBS.includes(v))).toBe(true);
    expect(p.verbs).not.toContain('press');
    expect(p.navigation.same_origin).toBe(true);
    for (const sel of [...ALWAYS_OFF, ...DEFAULT_POLICY.off_limits]) expect(p.off_limits).toContain(sel);
    for (const word of ['log out', 'delete', 'unsubscribe', 'checkout', 'pay']) expect(p.navigation.needs_say_so).toContain(word);
  });

  it('turns any policy into show mode and keeps the fields that are always off', () => {
    const p = showOnly({ ...DEFAULT_POLICY, mode: 'act', verbs: ['press', 'fill', 'go', 'highlight'], off_limits: [], navigation: { ...DEFAULT_POLICY.navigation, same_origin: false } });
    expect(p.mode).toBe('show');
    expect(p.verbs).toEqual(['go', 'highlight']);
    expect(p.off_limits).toEqual(ALWAYS_OFF);
    expect(p.navigation.same_origin).toBe(true);
  });

  it('says why a person policy asks for too much', () => {
    expect(readPersonPolicy('')).toMatchObject({ ok: true });
    const act = readPersonPolicy('mode: act\n');
    expect(act.ok).toBe(false);
    expect(act.ok ? '' : act.errors.join(' ')).toContain('show-only');
    const press = readPersonPolicy('verbs: [go, highlight, press]\n');
    expect(press.ok ? '' : press.errors.join(' ')).toContain('press');
    const cross = readPersonPolicy('navigation:\n  same_origin: false\n');
    expect(cross.ok ? '' : cross.errors.join(' ')).toContain('same_origin');
    expect(readPersonPolicy('enabled: [unclosed').ok).toBe(false);
    const fine = readPersonPolicy('mode: show\nsites:\n  block: ["*.bank.example"]\n');
    expect(fine.ok).toBe(true);
    if (fine.ok) {
      expect(fine.policy.sites.block).toEqual(['*.bank.example']);
      expect(fine.policy.off_limits).toEqual(expect.arrayContaining(ALWAYS_OFF));
    }
  });

  it('lets a managed policy win, locked, and turns Open Idiom off when it is broken', () => {
    const managed = effectivePolicy('enabled: false\n', { mode: 'act', verbs: ['press', 'go', 'say'], trail: { keep_days: 7 } });
    expect(managed.state).toMatchObject({ source: 'managed', locked: true, enabled: true });
    expect(managed.state.notes.join(' ')).toContain('show-only');
    expect(managed.policy.verbs).toEqual(['go', 'say']);
    expect(managed.policy.trail.keep_days).toBe(7);

    const broken = effectivePolicy('', 'enabled: [unclosed');
    expect(broken.policy.enabled).toBe(false);
    expect(broken.state).toMatchObject({ source: 'managed', locked: true, enabled: false });
    expect(broken.state.errors.length).toBeGreaterThan(0);

    expect(readManagedPolicy(undefined)).toBeNull();
    expect(readManagedPolicy('')).toBeNull();
  });

  it('falls back to the built-in policy when the saved text is broken', () => {
    const fallback = effectivePolicy('mode: act\n', undefined);
    expect(fallback.state.source).toBe('built-in');
    expect(fallback.state.errors.length).toBeGreaterThan(0);
    expect(fallback.policy.mode).toBe('show');
    expect(effectivePolicy('', undefined).state).toMatchObject({ source: 'built-in', locked: false, errors: [] });
  });

  it('edits one part of the policy and keeps the result valid', () => {
    const edited = editPolicy('', (p) => ({ ...p, sites: { ...p.sites, block: ['bank.example.com'] }, navigation: { ...p.navigation, same_origin: false } }));
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const back = readPersonPolicy(edited.text);
    expect(back.ok).toBe(true);
    if (back.ok) {
      expect(back.policy.sites.block).toEqual(['bank.example.com']);
      expect(back.policy.navigation.same_origin).toBe(true);
    }
    expect(editPolicy('mode: act\n', (p) => p).ok).toBe(false);
  });
});

describe('plain words for the panel', () => {
  it('shows the allowance meter', () => {
    expect(meterText({ remaining: 12, limit: 20 })).toBe('12 of 20 free asks left today');
    expect(meterText({ remaining: 25, limit: 20 })).toBe('20 of 20 free asks left today');
    expect(meterText({ remaining: -3, limit: 1 })).toBe('0 of 1 free ask left today');
    expect(meterText({ remaining: 3, limit: 0 })).toBeNull();
    expect(meterText(null)).toBeNull();
  });

  it('says where page text goes', () => {
    expect(whereText({ kind: 'anthropic', host: 'api.anthropic.com' })).toBe('Page text goes to api.anthropic.com.');
    expect(whereText({ kind: 'ondevice', host: 'on-device' })).toBe('Nothing leaves this computer.');
    expect(whereText({ kind: 'none', host: '' })).toContain('nothing leaves this computer');
  });

  const entry = (seq: number, ask: string, type: TrailEntry['type'], data: Record<string, unknown>, ts = '2026-12-18T10:00:00.000Z'): TrailEntry => ({
    v: 1, seq, ts, ask, type, ms: seq * 10, data, prev: '0'.repeat(64), hash: String(seq).padStart(64, '0'),
  });

  it('describes trail entries, with blocked ones in the warning color', () => {
    const blocked = describeEntry(entry(1, 'a', 'action', { do: 'go', target: 'N99', verdict: 'block', rule: 'id.page', reason: "There is no page 'N99'." }));
    expect(blocked).toMatchObject({ label: 'Go N99', warn: true });
    expect(blocked.detail).toBe("Blocked by id.page: There is no page 'N99'.");

    const said = describeEntry(entry(2, 'a', 'action', { do: 'say', verdict: 'allow', rule: 'say.ok', reason: 'Say line of 7 words.', words: 7 }));
    expect(said).toMatchObject({ label: 'Say', warn: false, detail: 'Allowed by say.ok: Say line of 7 words.' });

    const sent = describeEntry(entry(3, 'a', 'model', { provider: 'proxy', host: 'allowance.example.com', model: 'server', hop: 1, prompt_chars: 5687 }));
    expect(sent.detail).toBe('5,687 characters to allowance.example.com (free allowance), hop 2.');

    const read = describeEntry(entry(4, 'a', 'read', { pages: ['here'], passages: 12, chars: 900, withheld: { pages: 0, passages: 2, controls: 0 }, redacted: { email: 1 } }));
    expect(read.detail).toBe('12 passages, 900 characters from here. Withheld: 2 passage. Masked: 1 email.');

    expect(describeEntry(entry(5, 'a', 'approval', { kind: 'go', target: 'N7', decision: 'declined' }))).toMatchObject({ label: 'Say-so', warn: true, detail: 'You declined: go N7' });
  });

  it('groups the trail by ask, newest first', () => {
    const groups = groupByAsk([
      entry(1, 'old', 'ask', { text: 'First question', url: PAGE }, '2026-12-18T09:00:00.000Z'),
      entry(2, 'old', 'done', {}, '2026-12-18T09:00:01.000Z'),
      entry(3, 'new', 'ask', { text: 'Second question', url: PAGE }, '2026-12-18T10:00:00.000Z'),
      entry(4, 'new', 'action', { do: 'go', verdict: 'block' }, '2026-12-18T10:00:01.000Z'),
      entry(5, 'new', 'action', { do: 'say', verdict: 'allow' }, '2026-12-18T10:00:02.000Z'),
    ]);
    expect(groups.map((g) => g.text)).toEqual(['Second question', 'First question']);
    expect(groups[0]).toMatchObject({ blocked: 1, done: false });
    expect(groups[0]!.entries.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(groups[1]).toMatchObject({ blocked: 0, done: true });
  });
});

describe('stored settings', () => {
  it('keeps every field the right type, whatever was stored', async () => {
    const g = globalThis as Record<string, unknown>;
    g.__OPENIDIOM_E2E__ = false;
    const { normalizeSettings } = await import('../src/background/settings');
    const s = normalizeSettings({
      model: { kind: 'shell', openaiBaseURL: 42, anthropicModel: '' },
      speak: 'yes',
      rate: 9,
      theme: 'neon',
      alwaysAllow: ['https://docs.example.com', 'https://docs.example.com', 'javascript:alert(1)', 'https://a.example.com/path', 7],
      chosen: 'true',
      markStyle: 'blink',
      notes: 1,
    });
    expect(s.model.kind).toBe('none');
    expect(s.model.openaiBaseURL).toBe('https://api.openai.com/v1');
    expect(s.model.anthropicModel).toBe('claude-haiku-5-5');
    expect(s.speak).toBe(true);
    expect(s.rate).toBe(2);
    expect(s.theme).toBe('cobalt');
    expect(s.alwaysAllow).toEqual(['https://docs.example.com']);
    expect(s.chosen).toBe(false);
    expect([s.markStyle, s.notes]).toEqual(['highlight-circle', true]);
    expect(normalizeSettings({ markStyle: 'bracket', notes: false })).toMatchObject({ markStyle: 'bracket', notes: false });
    expect(normalizeSettings(null)).toEqual(normalizeSettings({}));
  });
});
