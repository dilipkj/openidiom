import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/types';
import { VIEW_KINDS } from '../src/types';
import { normalizeView, VIEW_NAMES } from '../src/views';

const SNAP: Snapshot = {
  page: 'deals',
  pages: [{ id: 'deals', name: 'Deals' }],
  passages: [
    { id: 'D1', page: 'deals', text: 'Northwind expansion. $86,500. Stage: Negotiation. Closes January 9, 2027.' },
    { id: 'D2', page: 'deals', text: 'Acme Corp renewal. $48,000. Stage: Proposal. Closes January 15, 2027.' },
    { id: 'D6', page: 'deals', text: 'Next step: send the written quote to Dana Whitfield and book a review call.' },
    { id: 'R4', page: 'deals', text: 'Priya Raman closed $196K from 4 deals. Jordan Lee closed $122K from 2 deals.' },
  ],
  controls: [],
};

function view(action: unknown, snap: Snapshot = SNAP) {
  const r = normalizeView(action, snap);
  if (!r) throw new Error('expected a view');
  return r;
}

describe('normalizeView: the seven kinds', () => {
  it('table: columns and rows, citations checked', () => {
    const r = view({
      do: 'view',
      kind: 'table',
      title: 'Open deals',
      columns: ['Deal', 'Amount', 'Stage'],
      rows: [
        { cells: ['Northwind expansion', '$86,500', 'Negotiation'], chunk: 'D1' },
        { cells: ['Acme Corp renewal', '$48,000', 'Proposal'], chunk: '[d2]' },
      ],
    });
    expect(r).toEqual({
      view: {
        kind: 'table',
        title: 'Open deals',
        columns: ['Deal', 'Amount', 'Stage'],
        rows: [
          { cells: ['Northwind expansion', '$86,500', 'Negotiation'], chunk: 'D1' },
          { cells: ['Acme Corp renewal', '$48,000', 'Proposal'], chunk: 'D2' },
        ],
      },
      dropped: 0,
    });
  });

  it('table: rows as plain lists, and rows read by column name', () => {
    // A plain list has nowhere to name its passage.
    expect(normalizeView({ kind: 'table', rows: [['Acme', '$48,000']] }, SNAP)).toBeNull();
    expect(view({ kind: 'table', columns: ['Deal', 'Amount'], rows: [{ Deal: 'Acme', Amount: '$48,000', chunk: 'D2' }] }).view.rows).toEqual([
      { cells: ['Acme', '$48,000'], chunk: 'D2' },
    ]);
  });

  it('timeline: when and what', () => {
    const r = view({
      kind: 'timeline',
      title: 'Closing dates',
      items: [
        { when: 'January 9', what: 'Northwind expansion closes', chunk: 'D1' },
        { date: 'January 15', text: 'Acme renewal closes', chunk: 'd2' },
        { when: 'Someday' },
      ],
    });
    expect(r.view).toEqual({
      kind: 'timeline',
      title: 'Closing dates',
      items: [
        { when: 'January 9', what: 'Northwind expansion closes', chunk: 'D1' },
        { when: 'January 15', what: 'Acme renewal closes', chunk: 'D2' },
      ],
    });
  });

  it('steps: title and detail, plain strings become titles', () => {
    const r = view({ kind: 'steps', items: [{ title: 'Send the quote', detail: 'To Dana Whitfield', chunk: 'D6' }, { title: 'Step 2: Book a review call', chunk: 'D6' }, 'Made up'] });
    expect(r.view).toEqual({
      kind: 'steps',
      title: 'Steps',
      items: [{ title: 'Send the quote', detail: 'To Dana Whitfield', chunk: 'D6' }, { title: 'Step 2: Book a review call', chunk: 'D6' }],
      leftOut: 1,
    });
  });

  it('checklist: one line each, empty items left out', () => {
    expect(view({ kind: 'checklist', title: 'Before the call', items: [{ text: 'Quote sent', chunk: 'D6' }, 'Review call booked', {}, '', null] }).view).toEqual({
      kind: 'checklist',
      title: 'Before the call',
      items: [{ text: 'Quote sent', chunk: 'D6' }],
      leftOut: 1,
    });
  });

  it('numbers: label, value and note, an item with no value left out', () => {
    expect(view({ kind: 'numbers', items: [{ label: 'Acme renewal', value: '$48,000', note: 'Proposal', chunk: 'D2' }, { label: 'No value' }] }).view).toEqual({
      kind: 'numbers',
      title: 'Key numbers',
      items: [{ label: 'Acme renewal', value: '$48,000', note: 'Proposal', chunk: 'D2' }],
    });
  });

  it('bars: a number for the bar and the text to show', () => {
    expect(
      view({
        kind: 'bars',
        title: 'Closed this quarter',
        items: [
          { label: 'Priya Raman', value: 196000, display: '$196K', chunk: 'R4' },
          { label: 'Jordan Lee', value: '$122K', chunk: 'R4' },
          { label: 'Text only', value: 'a lot' },
          { label: 'Empty', value: '' },
          { label: 'Not finite', value: Infinity },
          { label: 'Minus zero', value: -0 },
        ],
      }).view,
    ).toEqual({
      kind: 'bars',
      title: 'Closed this quarter',
      items: [
        { label: 'Priya Raman', value: 196000, display: '$196K', chunk: 'R4' },
        { label: 'Jordan Lee', value: 122000, display: '$122K', chunk: 'R4' },
      ],
      leftOut: 1,
    });
  });

  it('cards: title and detail', () => {
    expect(view({ kind: 'cards', items: [{ title: 'Acme Corp', detail: 'Stage: Proposal', chunk: 'D2' }] }).view).toEqual({
      kind: 'cards',
      title: 'Cards',
      items: [{ title: 'Acme Corp', detail: 'Stage: Proposal', chunk: 'D2' }],
    });
  });

  it('every kind has a default title', () => {
    for (const kind of VIEW_KINDS) {
      const r = normalizeView({ kind, rows: [{ cells: ['A'], chunk: 'D1' }], items: [{ title: 'A', text: 'A', what: 'A', value: '$86,500', chunk: 'D1' }] }, SNAP);
      expect(r?.view.kind).toBe(kind);
      expect(r?.view.title).toBe(VIEW_NAMES[kind]);
    }
  });

  it('an unknown kind is read as a table when it has rows, else as cards', () => {
    expect(view({ kind: 'pie', rows: [{ cells: ['Acme'], chunk: 'D2' }] }).view.kind).toBe('table');
    expect(view({ kind: 'pie', items: [{ title: 'Acme', chunk: 'D2' }] }).view.kind).toBe('cards');
    expect(view({ kind: ' BARS ', items: [{ label: 'A', value: 48000, chunk: 'D2' }] }).view.kind).toBe('bars');
  });
});

describe('normalizeView: citations', () => {
  it('a row or item with no known passage behind it is left out, and counted', () => {
    const t = view({ kind: 'table', rows: [{ cells: ['Ghost deal', '$1'], chunk: 'Z9' }, { cells: ['Acme', '$48,000'], chunk: 'D2' }] });
    expect(t).toEqual({ view: { kind: 'table', title: 'Table', rows: [{ cells: ['Acme', '$48,000'], chunk: 'D2' }], leftOut: 1 }, dropped: 1 });
    const c = view({ kind: 'cards', items: [{ title: 'One', chunk: 'X1' }, { title: 'Two', chunk: 'B2' }, { title: 'Three', chunk: '' }, { title: 'Acme', chunk: 'D2' }] });
    expect(c).toMatchObject({ dropped: 3, view: { leftOut: 3, items: [{ title: 'Acme', chunk: 'D2' }] } });
  });

  it('leaves out a figure that is not in the passage it names', () => {
    const t = view({ kind: 'table', rows: [{ cells: ['Acme', '$84,000', 'January 15'], chunk: 'D2' }] });
    expect(t).toEqual({ view: { kind: 'table', title: 'Table', rows: [{ cells: ['Acme', '', 'January 15'], chunk: 'D2' }] }, dropped: 1 });
    expect(view({ kind: 'cards', items: [{ title: 'Acme', detail: '120 seats', chunk: 'D2' }] })).toEqual({ view: { kind: 'cards', title: 'Cards', items: [{ title: 'Acme', chunk: 'D2' }] }, dropped: 1 });
    expect(normalizeView({ kind: 'numbers', items: [{ label: 'Acme', value: '$50,000', chunk: 'D2' }] }, SNAP)).toBeNull();
    expect(normalizeView({ kind: 'bars', items: [{ label: 'Acme', value: 50000, display: '$48,000', chunk: 'D2' }] }, SNAP)?.view.items).toEqual([{ label: 'Acme', value: 48000, display: '$48,000', chunk: 'D2' }]);
  });

  describe('a line that goes a little past its passage', () => {
    const snap: Snapshot = {
      ...SNAP,
      passages: [...SNAP.passages,
        { id: 'H4', page: 'deals', text: 'Priya Raman logged a call with Acme Corp on December 16.' },
        { id: 'D5', page: 'deals', text: 'A 5% discount applies if Acme signs before January 15.' },
        { id: 'D7', page: 'deals', text: 'Book a review call for the first week of January.' },
      ],
    };
    const item = (when: string, what: string, chunk: string) => {
      const r = normalizeView({ kind: 'timeline', items: [{ when, what, chunk }] }, snap);
      return r && { ...r.view.items![0], dropped: r.dropped };
    };

    it('keeps the day when only the year was filled in', () => {
      expect(item('Dec 16, 2026', 'Call with Acme', 'H4')).toEqual({ when: 'Dec 16', what: 'Call with Acme', chunk: 'H4', dropped: 0 });
      expect(item('First week of January 2027', 'Review call', 'D7')).toEqual({ when: 'First week of January', what: 'Review call', chunk: 'D7', dropped: 0 });
      expect(item('January 15, 2027', 'Discount ends', 'D5')).toMatchObject({ when: 'January 15', dropped: 0 });
    });

    it('never settles a year or a day that the passage gives otherwise', () => {
      expect(item('January 15, 2028', 'Acme closes', 'D2')).toEqual({ what: 'Acme closes', chunk: 'D2', dropped: 1 });
      expect(item('December 17, 2026', 'Call with Acme', 'H4')).toEqual({ what: 'Call with Acme', chunk: 'H4', dropped: 1 });
    });

    it('drops the clause with the stray figure and keeps the line it is in', () => {
      expect(item('Jan 15, 2027', 'Acme renewal closes; 5% discount applies if signed before', 'D2')).toEqual({ when: 'Jan 15, 2027', what: 'Acme renewal closes', chunk: 'D2', dropped: 1 });
      expect(item('Jan 15, 2027', 'Acme renewal closes (5% off before)', 'D2')).toMatchObject({ what: 'Acme renewal closes' });
      expect(item('Jan 15, 2027', '5% off. Acme renewal closes', 'D2')).toBeNull();
    });
  });

  it('cites the passage as the snapshot spells it', () => {
    expect(view({ kind: 'checklist', items: [{ text: 'Quote', chunk: ' [ d6 ] ' }] }).view.items).toEqual([{ text: 'Quote', chunk: 'D6' }]);
  });
});

describe('normalizeView: empty views', () => {
  it('gives null when nothing is left to show', () => {
    const empty: unknown[] = [
      null,
      undefined,
      'a table',
      [],
      {},
      { kind: 'table' },
      { kind: 'table', rows: [] },
      { kind: 'table', rows: [['', ' '], [], null] },
      { kind: 'cards', items: [] },
      { kind: 'numbers', items: [{ label: 'No value' }] },
      { kind: 'bars', items: [{ label: 'No number', value: 'n/a' }] },
      Object.create({ kind: 'table', rows: [['Inherited']] }),
    ];
    for (const action of empty) expect(normalizeView(action, SNAP)).toBeNull();
  });

  it('survives a snapshot with no passages', () => {
    const one = { kind: 'checklist', items: [{ text: 'One', chunk: 'D1' }] };
    expect(normalizeView(one, { page: 'x', pages: [], passages: [], controls: [] })).toBeNull();
    expect(normalizeView(one, null as unknown as Snapshot)).toBeNull();
  });
});

describe('normalizeView: caps', () => {
  it('keeps 40 rows, 8 columns and 200 characters a cell', () => {
    const columns = Array.from({ length: 9 }, (_, i) => `Column ${i + 1}`);
    const rows = Array.from({ length: 41 }, (_, i) => ({ chunk: 'D1', cells: Array.from({ length: 9 }, (_, j) => (i === 0 && j === 0 ? 'x'.repeat(250) : 'cell')) }));
    const r = view({ kind: 'table', title: 't'.repeat(150), columns, rows });
    expect(r.view.columns).toHaveLength(8);
    expect(r.view.rows).toHaveLength(40);
    for (const row of r.view.rows ?? []) expect(row.cells).toHaveLength(8);
    expect(r.view.rows?.[0].cells[0]).toBe('x'.repeat(200));
    expect(r.view.title).toHaveLength(120);
  });

  it('keeps 40 items and 200 characters a field', () => {
    const items = Array.from({ length: 41 }, (_, i) => ({ title: `${i + 1}. Item`, detail: 'd'.repeat(250), chunk: 'D1' }));
    const r = view({ kind: 'cards', items });
    expect(r.view.items).toHaveLength(40);
    expect(r.view.items?.[0].detail).toBe('d'.repeat(200));
  });

  it('keeps text only: objects and lists in a cell become empty, markup stays plain text', () => {
    const r = view({ kind: 'table', rows: [{ chunk: 'D2', cells: ['<b>bold</b>', { html: '<i>x</i>' }, ['nested'], true, 15] }] });
    expect(r.view.rows?.[0].cells).toEqual(['<b>bold</b>', '', '', 'true', '15']);
    const json = JSON.parse(JSON.stringify(r.view));
    expect(json).toEqual(r.view);
  });
});
