/** Rows out of what assistants and tools return, each in the shape its own documentation gives. */
import { describe, expect, it } from 'vitest';
import { rowsFrom } from '../src/handoff';

const DEALS = [{ name: 'Acme renewal', closeDate: '2027-01-30', amount: 48000 }, { name: 'Initech', closeDate: '2027-02-12', amount: 9500 }];
const WANT = { columns: ['Name', 'Close date', 'Amount'], rows: [['Acme renewal', '2027-01-30', '48000'], ['Initech', '2027-02-12', '9500']] };

describe('rowsFrom', () => {
  it.each<[string, unknown]>([
    ['a plain list', DEALS],
    ['its JSON text, as CopilotKit gives a render', JSON.stringify(DEALS)],
    ['MCP structured content in an object', { resultType: 'complete', content: [{ type: 'text', text: 'Two deals.' }], structuredContent: { deals: DEALS } }],
    ['MCP structured content that is a list, allowed since the July 2026 version', { resultType: 'complete', content: [], structuredContent: DEALS }],
    ['MCP with only text', { content: [{ type: 'text', text: 'Here they are' }, { type: 'text', text: JSON.stringify({ items: DEALS }) }] }],
    ['AG-UI text parts', [{ type: 'text', text: JSON.stringify(DEALS) }]],
    ['an MCP result inside an AG-UI string', JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(DEALS) }] })],
    ['an AI SDK output', { type: 'json', value: DEALS }],
    ['a LangChain tool message with an artifact', { content: 'Found 2 deals.', tool_call_id: 'c1', artifact: DEALS }],
    ['a LangChain tool message with text', { content: JSON.stringify(DEALS), tool_call_id: 'c1' }],
    ['GraphQL', { data: { deals: { edges: DEALS.map((node) => ({ node })) } } }],
    ['Airtable', { records: DEALS.map((fields, i) => ({ id: `rec${i}`, createdTime: '2026-01-01', fields })) }],
    ['HubSpot', { results: DEALS.map((properties, i) => ({ id: `${i}`, archived: false, properties })) }],
    ['a Google Sheets range', { range: 'A1:C3', values: [['Name', 'Close date', 'Amount'], ...WANT.rows] }],
    ['a Smartsheet sheet', {
      columns: [{ id: 1, title: 'Name' }, { id: 2, title: 'Close date' }, { id: 3, title: 'Amount' }],
      rows: WANT.rows.map((r) => ({ id: 9, cells: r.map((v, i) => ({ columnId: i + 1, value: v })).reverse() })),
    }],
  ])('reads %s', (_, value) => {
    const got = rowsFrom(value)!;
    expect({ columns: got.columns, rows: got.rows }).toEqual(WANT);
  });

  it('finds how many there are in all', () => {
    expect(rowsFrom({ rows: DEALS, total: 312 })?.total).toBe(312);
    expect(rowsFrom({ data: DEALS, pagination: { total_count: 90 } })?.total).toBe(90);
    expect(rowsFrom({ rows: DEALS, total: 1 })?.total).toBeUndefined();
  });

  it('leaves out machine ids and keeps the ones people use', () => {
    expect(rowsFrom([{ id: 7, orderId: 'A-104', accountId: '0015g00000XyZ12AAF', what: 'Chairs' }])).toEqual({ columns: ['Order id', 'What'], rows: [['A-104', 'Chairs']] });
    expect(rowsFrom([{ id: 'T-1' }])).toEqual({ columns: ['Id'], rows: [['T-1']] });
  });

  it('keeps rows that only look like message parts', () => {
    expect(rowsFrom([{ id: 1, type: 'text', text: 'Call Priya' }])?.rows).toEqual([['text', 'Call Priya']]);
  });

  it.each<[string, unknown]>([
    ['words', 'There are two deals.'], ['a number', 4], ['nothing', null], ['one record', { name: 'Acme' }], ['broken JSON', '[{"a":'],
    ['a failed MCP call', { isError: true, content: [{ type: 'text', text: JSON.stringify(DEALS) }] }],
    ['an MCP question', { resultType: 'input_required', inputRequests: { a: { rows: DEALS } } }],
    ['mixed things', [1, { a: 2 }]],
  ])('gives null for %s', (_, value) => expect(rowsFrom(value)).toBeNull());

  it('tells an empty answer from an unreadable one', () => expect(rowsFrom({ results: [] })).toEqual({ columns: [], rows: [] }));

  it('stops at something that holds itself', () => {
    const loop: Record<string, unknown> = {};
    loop.me = loop;
    expect(rowsFrom(loop)).toBeNull();
  });
});
