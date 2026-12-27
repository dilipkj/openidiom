import { describe, expect, it } from 'vitest';
import type { Slate } from '../src/types';
import { viewBlock } from '../src/slates';
import { hashOf, isSecret, lockOf, newSecret, packView, personalIn, readGuestNote, readView } from '../src/shared';

const AT = '2026-12-18T09:00:00.000Z';
const row = (chunk: string, lead: string, cells: string[], more: object = {}) => ({ chunk, page: 'deals', lead, cells: cells.map((text) => ({ text })), ...more });
const slate = (): Slate => ({
  id: 's1', title: 'Deals', ask: 'the deals', made: AT, checked: AT,
  blocks: [{
    id: 'b1', kind: 'table', title: 'Open', columns: ['Deal', 'Amount', 'Contact'], hidden: ['Amount'],
    rows: [row('D1', 'Northwind', ['Northwind', '$86,500', 'jo@example.test']), row('D2', 'Acme', ['Acme', '$48,000', '+1 555 010 0199']), row('D9', 'Secret deal', ['Secret deal', '$1', 'x'], { state: 'hidden' })],
  }],
  notes: [
    { id: 'n1', block: 'b1', about: 'Acme', text: 'My own thought', at: AT, state: 'answered', reply: { text: 'Fine.', chunk: 'D2' } },
    { id: 'gx', from: 'x', by: 'Maya', block: 'b1', about: 'Acme', text: 'Is this right?', at: AT, state: 'answered', reply: { text: 'Yes.', chunk: 'D2', page: 'deals' } },
    { id: 'gy', from: 'y', by: 'Maya', block: 'b1', about: 'Acme', text: 'And this?', at: AT, state: 'draft' },
  ],
}) as unknown as Slate;
const pack = (look: Record<string, string> = { ink: '#14161F' }) => packView(slate(), { app: 'Northbeam', pageName: (id) => id.toUpperCase(), look });

describe('what goes in a copy', () => {
  it('holds what was on screen: no hidden column, no withheld row, no passage id', () => {
    const view = pack();
    const text = JSON.stringify(view);
    expect(view.blocks[0]!.rows.map((r) => r.cells.map((c) => c.text))).toEqual([['Northwind', 'jo@example.test'], ['Acme', '+1 555 010 0199']]);
    for (const secret of ['86,500', 'Secret deal', '"D1"', '"D2"', 'the deals']) expect(text).not.toContain(secret);
    expect(view.pages).toEqual({ deals: 'DEALS' });
  });
  it("carries back only what a guest wrote and got an answer to, never the person's own notes", () => {
    expect(pack().notes).toEqual([{ id: 'x', block: 'b1', about: 'Acme', text: 'Is this right?', at: AT, by: 'Maya', state: 'answered', reply: { text: 'Yes.' } }]);
  });
  it('counts emails and phone numbers so the person can be told', () => {
    expect(personalIn(pack())).toEqual({ emails: 1, phones: 1 });
  });
  it('comes back the same when it is read', () => {
    const view = pack();
    expect(readView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });
  it('drops a look that could fetch something, and refuses what is not a copy', () => {
    expect(pack({ ink: 'red', page: 'url(https://evil.example.test/x)', font: 'a;background:url(x)', 'x y': 'red' }).look).toEqual({ ink: 'red' });
    for (const bad of [null, 'text', { v: 2 }, { v: 1, blocks: [] }, { v: 1, blocks: [{ id: 'b', kind: 'script', columns: [{}] }] }]) expect(readView(bad)).toBeNull();
    const odd = readView({ v: 1, title: 5, blocks: [{ id: 'b1', kind: 'table', columns: [{ name: 'A' }], groups: [{ name: '', rows: [{ cells: [{ text: 'ok' }, { text: 'too many' }], state: 'hidden' }, 7] }], roles: { title: 9 } }] })!;
    expect(odd.blocks[0]!.rows).toEqual([{ key: '', chunk: '', page: '', cells: [{ text: 'ok' }] }, { key: '', chunk: '', page: '', cells: [{ text: '' }] }]);
    expect(odd.blocks[0]!.roles.title).toBe(-1);
  });
});

describe('a note that comes in by link', () => {
  it('is kept under its writer, as something not sent yet, on the row it names', () => {
    const key = viewBlock(slate().blocks[0]!).rows[1]!.key;
    expect(readGuestNote({ id: 'z', block: 'b1', row: key, about: 'Acme', text: 'Why?', by: 'Sam', state: 'answered', reply: { text: '' } }, slate(), AT)).toEqual({ id: 'gz', from: 'z', block: 'b1', row: key, about: 'Acme', text: 'Why?', at: AT, by: 'Sam', state: 'draft' });
  });
  it('cannot pass for the person, name a block that is not there, or be empty', () => {
    expect(readGuestNote({ id: 'z', block: 'b7', row: 'q', text: 'Hi' }, slate(), AT)).toMatchObject({ by: 'Someone', block: '' });
    for (const bad of [null, {}, { id: 'z' }, { text: 'Hi' }, { id: 'z', text: '   ' }]) expect(readGuestNote(bad, slate(), AT)).toBeNull();
  });
});

describe('the lock', () => {
  it('opens with the same secret and with nothing else', async () => {
    const secret = newSecret();
    expect(isSecret(secret)).toBe(true);
    const lock = await lockOf(secret);
    const locked = await lock.seal('view', { a: 'Acme' });
    expect(locked).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await (await lockOf(secret)).open('view', locked)).toEqual({ a: 'Acme' });
    expect(await (await lockOf(newSecret())).open('view', locked)).toBeNull();
    // A note cannot be passed off as the view, and a changed byte shows.
    expect(await lock.open('note', locked)).toBeNull();
    expect(await lock.open('view', `${locked[0] === 'A' ? 'B' : 'A'}${locked.slice(1)}`)).toBeNull();
    expect(await lock.open('view', 'nonsense!')).toBeNull();
    expect(await lock.seal('view', { a: 'Acme' })).not.toBe(locked);
  });
  it('gives the server a pass that is not the secret, and a hash that is not the pass', async () => {
    const secret = newSecret();
    const { pass } = await lockOf(secret);
    expect(pass).toHaveLength(43);
    expect(new Set([secret, pass, await hashOf(pass)]).size).toBe(3);
  });
});
