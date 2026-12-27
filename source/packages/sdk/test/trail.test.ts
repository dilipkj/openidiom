import { describe, expect, it } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import { createOpenIdiom } from '../src/runner';
import { createMemoryAdapter, scriptedProvider } from '../src/testing';
import type { AppFixture } from '../src/testing';
import { sha256Hex, stableStringify } from '../src/text';
import { createTrail, fromJSONL, localStorageStore, memoryStore, toJSONL, verifyEntries } from '../src/trail';
import type { Policy, OpenIdiomEvents, TrailEntry, TrailStore } from '../src/types';

const app = northbeam as unknown as AppFixture & { policy: Partial<Policy> };
const ZERO = '0'.repeat(64);
const DAY = 86_400_000;

async function sample(): Promise<TrailEntry[]> {
  const trail = createTrail({ now: () => new Date('2026-12-18T10:00:00.000Z') });
  await trail.append('a-1', 'ask', { actor: 'local', role: null, via: 'typed', text: 'When does the Acme renewal close?', page: 'home', url: 'https://northbeam.example/home' });
  await trail.append('a-1', 'read', { pages: ['home', 'deals'], passages: 15, chars: 1500, withheld: { pages: 1, passages: 2, controls: 2 }, redacted: {} }, 3);
  await trail.append('a-1', 'model', { provider: 'scripted', host: 'scripted.test', model: 'scripted', hop: 0, prompt_chars: 4000, prompt_hash: 'ab'.repeat(32) }, 5);
  await trail.append('a-1', 'action', { do: 'highlight', verdict: 'allow', rule: 'quote.verified', reason: 'Quote verified in D2.', target: 'D2', quote_hash: 'cd'.repeat(32), quote_len: 23 }, 140);
  await trail.append('a-1', 'done', { stop: 'end', ms: 300, first_highlight_ms: 140, hops: 0, verified: 1, blocked: 0, went: 1, acted: 0, asked: 0, views: 0, said_words: 7, usage: null }, 300);
  return trail.entries();
}

/** A store that keeps lines in a plain object, like localStorage. */
function textStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe('trail', () => {
  it('chains every entry to the one before and verifies', async () => {
    const entries = await sample();
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(entries[0].prev).toBe(ZERO);
    for (let i = 1; i < entries.length; i++) expect(entries[i].prev).toBe(entries[i - 1].hash);
    for (const entry of entries) {
      const { hash, ...rest } = entry;
      expect(hash).toBe(await sha256Hex(entry.prev + '\n' + stableStringify(rest)));
      expect(entry.v).toBe(1);
      expect(entry.ts).toBe('2026-12-18T10:00:00.000Z');
    }
    expect(await verifyEntries(entries)).toEqual({ ok: true, count: 5 });
  });

  it('catches an edit to any field of any entry, at that entry', async () => {
    const entries = await sample();
    const edits: Record<string, (e: TrailEntry) => void> = {
      v: (e) => ((e as { v: number }).v = 2),
      seq: (e) => (e.seq += 10),
      ts: (e) => (e.ts = '2026-12-19T10:00:00.000Z'),
      ask: (e) => (e.ask = 'a-2'),
      type: (e) => (e.type = e.type === 'error' ? 'done' : 'error'),
      ms: (e) => (e.ms += 1),
      data: (e) => (e.data = { ...e.data, extra: 1 }),
      'data value': (e) => (e.data = { ...e.data, [Object.keys(e.data)[0]]: 'changed' }),
      prev: (e) => (e.prev = '1'.repeat(64)),
      hash: (e) => (e.hash = e.hash.startsWith('f') ? 'e'.repeat(64) : 'f'.repeat(64)),
      'added key': (e) => ((e as unknown as Record<string, unknown>).note = 'added later'),
    };
    for (let i = 0; i < entries.length; i++) {
      for (const [field, edit] of Object.entries(edits)) {
        const copy = JSON.parse(JSON.stringify(entries)) as TrailEntry[];
        edit(copy[i]);
        expect(await verifyEntries(copy), `${field} of entry ${i}`).toEqual({ ok: false, count: 5, brokenAt: i });
      }
    }
  });

  it('catches a removed entry in the middle', async () => {
    const entries = await sample();
    const gap = [...entries.slice(0, 2), ...entries.slice(3)];
    expect(await verifyEntries(gap)).toEqual({ ok: false, count: 4, brokenAt: 2 });
    // Dropping entries from the front is what a prune does, so the first survivor's prev is taken as the anchor.
    expect((await verifyEntries(entries.slice(1))).ok).toBe(true);
    const reordered = [entries[0], entries[2], entries[1], entries[3], entries[4]];
    expect((await verifyEntries(reordered)).brokenAt).toBe(1);
  });

  it('prunes old entries and keeps the rest verifiable, and the chain goes on', async () => {
    let at = Date.parse('2026-10-01T09:00:00.000Z');
    const store = memoryStore();
    const trail = createTrail({ store, now: () => new Date(at) });
    for (let i = 0; i < 3; i++) await trail.append('old', 'instant', { name: `old ${i}` });
    at += 40 * DAY;
    for (let i = 0; i < 3; i++) await trail.append('new', 'instant', { name: `new ${i}` });

    expect(await trail.prune(30)).toBe(3);
    const left = await trail.entries();
    expect(left.map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(await trail.verify()).toEqual({ ok: true, count: 3 });

    const next = await trail.append('new', 'instant', { name: 'after prune' });
    expect(next.seq).toBe(7);
    expect(next.prev).toBe(left[2].hash);
    expect(await trail.verify()).toEqual({ ok: true, count: 4 });
    expect(await trail.prune(30)).toBe(0);
    expect(await trail.prune(Number.NaN)).toBe(0);
  });

  it('keeps seq and prev in order under concurrent appends', async () => {
    const trail = createTrail();
    const made = await Promise.all(Array.from({ length: 25 }, (_, i) => trail.append(`a-${i % 3}`, 'action', { i })));
    expect(made.map((e) => e.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    const entries = await trail.entries();
    expect(entries.map((e) => e.data.i)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    for (let i = 1; i < entries.length; i++) expect(entries[i].prev).toBe(entries[i - 1].hash);
    expect(await trail.verify()).toEqual({ ok: true, count: 25 });
    expect(await trail.entries({ ask: 'a-1' })).toHaveLength(8);
  });

  it('extends one chain when two trails share a store that knows its tail', async () => {
    const storage = textStorage();
    const one = createTrail({ store: localStorageStore('openidiom-trail', storage) });
    const two = createTrail({ store: localStorageStore('openidiom-trail', storage) });
    await one.append('a', 'instant', { name: 'one' });
    await two.append('b', 'instant', { name: 'two' });
    await one.append('a', 'instant', { name: 'three' });
    const entries = await one.entries();
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await verifyEntries(entries)).toEqual({ ok: true, count: 3 });
  });

  it('round-trips through JSON Lines', async () => {
    const entries = await sample();
    const text = toJSONL(entries);
    expect(text.split('\n')).toHaveLength(6);
    expect(text.endsWith('\n')).toBe(true);
    const back = fromJSONL(text);
    expect(back).toEqual(entries);
    expect(await verifyEntries(back)).toEqual({ ok: true, count: 5 });

    const noisy = 'not json\n\n' + text + '{"half":\n';
    expect(fromJSONL(noisy)).toEqual(entries);
    const lines = text.trimEnd().split('\n');
    lines.splice(1, 1);
    expect((await verifyEntries(fromJSONL(lines.join('\n')))).brokenAt).toBe(1);
  });

  it('tells listeners about each entry, clears, and starts again from zero', async () => {
    const trail = createTrail();
    const seen: number[] = [];
    const off = trail.on((e) => seen.push(e.seq));
    await trail.append('a', 'instant', { name: 'one' });
    off();
    await trail.append('a', 'instant', { name: 'two' });
    expect(seen).toEqual([1]);
    await trail.clear();
    expect(await trail.entries()).toEqual([]);
    const first = await trail.append('b', 'instant', { name: 'again' });
    expect(first.seq).toBe(1);
    expect(first.prev).toBe(ZERO);
    expect(await trail.verify()).toEqual({ ok: true, count: 1 });
  });

  it('survives a clock that gives an invalid date', async () => {
    const trail = createTrail({ now: () => new Date(Number.NaN) });
    const entry = await trail.append('a', 'instant', { name: 'one' });
    expect(Number.isNaN(Date.parse(entry.ts))).toBe(false);
    expect(await trail.verify()).toEqual({ ok: true, count: 1 });
  });

  it('a failing store does not break an ask', async () => {
    const failing: TrailStore = {
      load: async () => [],
      append: async () => {
        throw new Error('disk full');
      },
      replace: async () => undefined,
    };
    const adapter = createMemoryAdapter(app, { page: 'deals' });
    const provider = scriptedProvider([
      { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' },
      { do: 'say', text: 'The Acme renewal closes January 15, 2027.' },
    ]);
    const openidiom = createOpenIdiom({ adapter, provider, policy: app.policy, trail: createTrail({ store: failing }) });
    const errors: OpenIdiomEvents['error'][] = [];
    openidiom.on('error', (e) => errors.push(e));

    const result = await openidiom.ask('When does the Acme renewal close?');
    expect(result.stop).toBe('end');
    expect(result.pointed).toEqual(['D2']);
    expect(result.said).toEqual(['The Acme renewal closes January 15, 2027.']);
    expect(errors).toEqual([{ message: 'The trail could not be written.', code: 'trail' }]);

    // The next ask is not stuck behind the broken store either.
    const again = await openidiom.ask('When does the Acme renewal close?');
    expect(again.stop).toBe('end');
  });
});
