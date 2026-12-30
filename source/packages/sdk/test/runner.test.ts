import { describe, expect, it } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import { DEFAULT_LINES, createOpenIdiom } from '../src/runner';
import { createMemoryAdapter, scriptedProvider } from '../src/testing';
import type { AppFixture, MemoryAdapterOptions, Script, ScriptedOptions } from '../src/testing';
import { sha256Hex } from '../src/text';
import { createTrail } from '../src/trail';
import { ProviderError } from '../src/types';
import type { Action, ApprovalCard, Decision, Finding, Policy, PolicyInput, SavedView, Snapshot, OpenIdiom, OpenIdiomEvents, OpenIdiomOptions } from '../src/types';

const app = northbeam as unknown as AppFixture & { policy: Partial<Policy> };
const L = DEFAULT_LINES;
const ASK_LINE = 'Ready to save changes to Acme Corp renewal. Approve?';

interface Setup {
  script?: Script;
  scripted?: ScriptedOptions;
  adapter?: MemoryAdapterOptions;
  policy?: PolicyInput;
  options?: Partial<OpenIdiomOptions>;
}

function watch(openidiom: OpenIdiom) {
  const ev = {
    states: [] as OpenIdiomEvents['state'][],
    says: [] as OpenIdiomEvents['say'][],
    actions: [] as Decision[],
    approvals: [] as (ApprovalCard | null)[],
    findings: [] as Finding[],
    views: [] as SavedView[],
    errors: [] as OpenIdiomEvents['error'][],
    done: [] as OpenIdiomEvents['done'][],
    hush: 0,
  };
  openidiom.on('state', (s) => ev.states.push(s));
  openidiom.on('say', (s) => ev.says.push(s));
  openidiom.on('action', (a) => ev.actions.push(a.decision));
  openidiom.on('approval', (a) => ev.approvals.push(a.card));
  openidiom.on('finding', (f) => ev.findings.push(f));
  openidiom.on('view', (v) => ev.views.push(v));
  openidiom.on('error', (e) => ev.errors.push(e));
  openidiom.on('done', (d) => ev.done.push(d));
  openidiom.on('hush', () => ev.hush++);
  return ev;
}

function setup(o: Setup = {}) {
  const adapter = createMemoryAdapter(app, { page: 'home', ...o.adapter });
  const provider = scriptedProvider(o.script ?? [], o.scripted);
  const trail = createTrail();
  const openidiom = createOpenIdiom({ adapter, provider, policy: o.policy ?? app.policy, trail, ...o.options });
  return { adapter, provider, openidiom, trail, ev: watch(openidiom) };
}

const last2 = (states: OpenIdiomEvents['state'][]): string[] => states.slice(-2).map((s) => s.state);

function inOrder(list: string[], wanted: string[]): boolean {
  let i = 0;
  for (const item of list) if (item === wanted[i]) i++;
  return i === wanted.length;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('Timed out waiting.');
    await sleep(2);
  }
}

const FILL_PRESS: Script = [
  { do: 'fill', control: 'acme-close-date', value: 'January 22, 2027' },
  { do: 'press', control: 'acme-save' },
  { do: 'say', text: 'Done. I moved the close date to January 22.' },
];
const MOVE = 'Move the Acme close date to January 22, 2027';

describe('runner: pointing', () => {
  it('navigates, then highlights, lands the orb on the first highlight and keeps the finding', async () => {
    const { adapter, openidiom, ev } = setup({
      script: [
        { do: 'go', page: 'deals' },
        { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027', note: 'close date' },
        { do: 'say', text: 'The Acme renewal closes January 15, 2027.' },
        { do: 'finding', chunk: 'D2', claim: 'The Acme renewal closes on January 15, 2027.' },
      ],
    });
    const result = await openidiom.ask('When does the Acme renewal close?');

    expect(result).toMatchObject({
      ask: 'When does the Acme renewal close?',
      via: 'typed',
      stop: 'end',
      went: 1,
      verified: 1,
      blocked: 0,
      hops: 0,
      pointed: ['D2'],
      pages: ['home', 'deals'],
      said: ['The Acme renewal closes January 15, 2027.'],
      engine: 'scripted scripted',
    });
    const fns = adapter.calls.map((c) => c.fn);
    expect(fns.indexOf('go')).toBeGreaterThan(-1);
    expect(fns.indexOf('go')).toBeLessThan(fns.indexOf('highlight'));
    expect(adapter.callsTo('go')[0].args).toEqual(['deals']);
    expect(adapter.marks).toEqual([expect.objectContaining({ kind: 'highlight', passage: 'D2', text: 'Closes January 15, 2027', note: 'close date' })]);

    expect(inOrder(ev.states.map((s) => s.state), ['thinking', 'going', 'landed', 'speaking', 'done', 'idle'])).toBe(true);
    const landed = ev.states.find((s) => s.state === 'landed');
    expect(landed).toEqual({ state: 'landed', ask: result.id, box: { x: expect.any(Number), y: expect.any(Number), w: expect.any(Number), h: expect.any(Number) } });
    expect(result.firstHighlightMs).toEqual(expect.any(Number));
    expect(result.firstHighlightMs as number).toBeGreaterThanOrEqual(0);
    expect(result.firstHighlightMs as number).toBeLessThanOrEqual(result.ms);

    expect(ev.says).toEqual([{ id: expect.any(String), ask: result.id, text: 'The Acme renewal closes January 15, 2027.', source: 'model' }]);
    expect(openidiom.findings).toEqual([
      { id: expect.any(String), ask: 'When does the Acme renewal close?', passage: 'D2', page: 'deals', claim: 'The Acme renewal closes on January 15, 2027.', at: expect.any(String) },
    ]);
    expect(ev.findings).toEqual(openidiom.findings);
    expect(ev.done).toEqual([result]);
    expect(openidiom.history).toEqual([{ ask: 'When does the Acme renewal close?', said: 'The Acme renewal closes January 15, 2027.', pointed: ['D2'] }]);
    expect(openidiom.busy).toBe(false);
  });

  it('takes the circle off with the highlight when the next ask starts', async () => {
    const { adapter, openidiom } = setup({
      adapter: { page: 'deals' },
      script: (req) =>
        req.input.ask.includes('worth')
          ? [{ do: 'highlight', chunk: 'D2', quote: '$48,000' }, { do: 'ink', shape: 'circle', chunk: 'D2', quote: '$48,000' }]
          : [{ do: 'say', text: 'Nobody has said.' }],
    });
    await openidiom.ask('What is Acme worth?');
    expect(adapter.marks.map((m) => m.kind)).toEqual(['highlight', 'ink']);
    await openidiom.ask('Who else is bidding?');
    expect(adapter.marks).toEqual([]);
  });

  it('goes to the page first when a pointer is on another page, and logs the move as implied', async () => {
    const { adapter, openidiom, ev, trail } = setup({
      script: [
        { do: 'highlight', chunk: 'R1', quote: 'Win rate is 31% this quarter', note: 'win rate' },
        { do: 'say', text: 'The win rate is 31% this quarter.' },
      ],
    });
    const r = await openidiom.ask('What is the win rate?');
    expect(r).toMatchObject({ went: 1, verified: 1, pages: ['home', 'reports'] });
    expect(adapter.calls.filter((c) => c.fn === 'go' || c.fn === 'highlight').map((c) => [c.fn, c.args[0]])).toEqual([
      ['go', 'reports'],
      ['highlight', 'R1'],
    ]);
    expect(ev.actions.find((d) => d.action?.do === 'go')).toMatchObject({ verdict: 'allow', rule: 'go.ok', impliedGo: 'reports' });
    const entries = await trail.entries({ ask: r.id });
    const go = entries.find((e) => e.type === 'action' && e.data.do === 'go');
    expect(go?.data).toEqual({ do: 'go', verdict: 'allow', rule: 'go.ok', reason: expect.any(String), target: 'reports', implied: true });
    const highlight = entries.find((e) => e.type === 'action' && e.data.do === 'highlight');
    expect(highlight?.data.rule).toBe('quote.verified');
    expect(entries.indexOf(go!)).toBeLessThan(entries.indexOf(highlight!));
  });

  it('asks the model once more when its highlight is not there, and takes only pointer lines from that answer', async () => {
    const { adapter, provider, openidiom, ev } = setup({
      adapter: { page: 'deals' },
      script: (req) =>
        req.input.retry
          ? [{ do: 'say', text: 'Said twice.' }, { do: 'press', control: 'acme-save' }, { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }]
          : [{ do: 'highlight', chunk: 'D2', quote: 'It closes on the 15th of January' }, { do: 'say', text: 'January 15.' }],
    });
    const r = await openidiom.ask('When does Acme close?');
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1]!.input.retry).toEqual([{ chunk: 'D2', quote: 'It closes on the 15th of January' }]);
    expect(r).toMatchObject({ verified: 1, blocked: 1, asked: 0, hops: 0, said: ['January 15.'], stop: 'end' });
    expect(adapter.marks).toHaveLength(1);
    // The orb does not go back to thinking after it has answered.
    expect(ev.states.filter((s) => s.state === 'thinking')).toHaveLength(1);
  });

  it('never asks a second time after that, and a retry that fails leaves the answer standing', async () => {
    const miss = { do: 'highlight', chunk: 'D2', quote: 'nowhere at all' };
    const twice = setup({ adapter: { page: 'deals' }, script: [miss, { do: 'say', text: 'January 15.' }] });
    expect(await twice.openidiom.ask('When does Acme close?')).toMatchObject({ verified: 0, blocked: 2, said: ['January 15.'], stop: 'end' });
    expect(twice.provider.requests).toHaveLength(2);

    const broken = setup({
      adapter: { page: 'deals' },
      script: (req) => {
        if (req.input.retry) throw new ProviderError('network', 'gone');
        return [miss, { do: 'say', text: 'January 15.' }];
      },
    });
    expect(await broken.openidiom.ask('When does Acme close?')).toMatchObject({ said: ['January 15.'], stop: 'end' });
    expect(broken.ev.errors).toEqual([]);
  });

  it('does not ask again when another highlight landed, or a line the server blocked did not miss a quote', async () => {
    const landed = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'highlight', chunk: 'D2', quote: 'nowhere at all' }, { do: 'highlight', chunk: 'D2', quote: 'Stage: Proposal' }],
    });
    await landed.openidiom.ask('Acme stage?');
    expect(landed.provider.requests).toHaveLength(1);

    const server = setup({
      adapter: { page: 'deals' },
      script: (req): Record<string, unknown>[] =>
        req.input.retry
          ? [{ do: 'highlight', chunk: 'D2', quote: 'Stage: Proposal' }]
          : ([{ do: '_blocked', rule: 'quote.not_found', reason: 'Not there.', chunk: 'D2', quote: 'Proposal stage' }]),
    });
    expect(await server.openidiom.ask('Acme stage?')).toMatchObject({ verified: 1 });
  });

  it('blocks a quote that is not there, an unknown passage and pages it may not open', async () => {
    const { adapter, openidiom, ev } = setup({
      adapter: { page: 'deals' },
      script: [
        { do: 'highlight', chunk: 'D2', quote: 'Closes March 3, 2027' },
        { do: 'highlight', chunk: 'Z9', quote: 'anything at all' },
        { do: 'ink', shape: 'circle', chunk: 'D2', quote: '$99,000' },
        { do: 'go', page: 'billing' },
        { do: 'go', page: 'mars' },
        { do: 'say', text: 'Here it is.' },
      ],
      options: { retry: false },
    });
    const r = await openidiom.ask('Show me the Acme renewal');
    expect(r.decisions.map((d) => d.rule)).toEqual(['quote.not_found', 'id.passage', 'quote.not_found', 'id.page', 'id.page', 'say.ok']);
    expect(r).toMatchObject({ blocked: 5, verified: 0, went: 0 });
    expect(adapter.marks).toEqual([]);
    expect(adapter.callsTo('go')).toEqual([]);
    expect(adapter.page).toBe('deals');
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('keeps a view of each kind with its id, ask and time, and shows it', async () => {
    const ask = 'Show the Acme deal as a table, a timeline and the rest';
    const { adapter, openidiom, ev } = setup({
      adapter: { page: 'deals' },
      script: [
        { do: 'say', text: 'Building your views.' },
        { do: 'view', kind: 'table', title: 'Open deals', columns: ['Deal', 'Amount'], rows: [{ cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' }, { cells: ['Globex pilot', '$22,000'], chunk: 'Z1' }] },
        { do: 'view', kind: 'timeline', title: 'Close dates', items: [{ when: 'January 9, 2027', what: 'Northwind expansion', chunk: 'D1' }] },
        { do: 'view', kind: 'steps', title: 'Next steps', items: [{ title: 'Send the quote', detail: 'To Dana Whitfield', chunk: 'D6' }] },
        { do: 'view', kind: 'checklist', title: 'Before signing', items: [{ text: 'Send the written quote', chunk: 'D6' }] },
        { do: 'view', kind: 'numbers', title: 'Key numbers', items: [{ label: 'Acme renewal', value: '$48,000', chunk: 'D2' }] },
        { do: 'view', kind: 'bars', title: 'Deal sizes', items: [{ label: 'Northwind', value: 86500, display: '$86,500', chunk: 'D1' }, { label: 'Acme', value: 48000, display: '$48,000', chunk: 'D2' }] },
        { do: 'view', kind: 'cards', title: 'People at Acme', items: [{ title: 'Dana Whitfield', detail: 'VP Finance', chunk: 'C1' }] },
        { do: 'say', text: 'Here they are.' },
      ],
    });
    const r = await openidiom.ask(ask);
    const kinds = ['table', 'timeline', 'steps', 'checklist', 'numbers', 'bars', 'cards'];
    expect(r.views).toBe(7);
    expect(openidiom.views.map((v) => v.kind)).toEqual(kinds);
    for (const v of openidiom.views) {
      expect(v.id).toMatch(/\S/);
      expect(v.ask).toBe(ask);
      expect(Number.isNaN(Date.parse(v.at))).toBe(false);
    }
    expect(new Set(openidiom.views.map((v) => v.id)).size).toBe(7);
    expect(ev.views).toEqual(openidiom.views);
    expect(adapter.shown.map((v) => v.kind)).toEqual(kinds);
    expect(openidiom.views[0].rows).toEqual([{ cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' }]);
    expect(openidiom.views[0].leftOut).toBe(1);
    expect(r.decisions.find((d) => d.rule === 'view.ok' && d.dropped === 1)).toBeTruthy();
    expect(r.said).toEqual(['Building your views.', 'Here they are.']);
    expect(last2(ev.states)).toEqual(['done', 'idle']);
  });

  it('says it found nothing when the model gives nothing, with the line the app chose', async () => {
    const { openidiom, ev } = setup({ script: [], options: { lines: { notFound: 'Nothing like that here.' } } });
    const r = await openidiom.ask('Where is the moon?');
    expect(r.said).toEqual(['Nothing like that here.']);
    expect(ev.says).toEqual([expect.objectContaining({ text: 'Nothing like that here.', source: 'app' })]);
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('keeps what the person pointed at, so a one-word reply to its question still means that', async () => {
    const { adapter, provider, openidiom } = setup({ adapter: { page: 'deals' }, script: (_req, call) => [{ do: 'say', text: ['To what date?', 'Moving it.', 'Yes.'][call] }] });
    const read = adapter.snapshot.bind(adapter);
    let point: { passage: string; text: string; loose?: boolean } | undefined = { passage: 'D1', text: 'Northwind expansion' };
    adapter.snapshot = async (...args) => ({ ...(await read(...args)), ...(point ? { point } : {}) });
    await openidiom.ask('Move this one');
    point = { passage: 'D2', text: 'Acme Corp renewal', loose: true };
    await openidiom.ask('January 22');
    await openidiom.ask('Is that right?');
    expect(openidiom.history.map((t) => t.about)).toEqual([['Northwind expansion'], undefined, ['Acme Corp renewal']]);
    expect(openidiom.history.map((t) => t.on?.id)).toEqual(['deals', undefined, 'deals']);
    expect(provider.requests[1].prompt.user).toContain('Person, pointing at "Northwind expansion": Move this one');
  });

  it('remembers what was pointed at with the page it is on, not the page that was open', async () => {
    const { adapter, provider, openidiom } = setup({ adapter: { page: 'reports' }, script: [{ do: 'say', text: 'Both are up.' }] });
    const read = adapter.snapshot.bind(adapter);
    const row = { id: 'Z1', page: 'deals', text: 'Northwind expansion $86,500' };
    let points: Pick<Snapshot, 'point' | 'also'> = { also: [{ passage: 'R1', text: 'Win rate is 31%' }], point: { passage: 'Z1', text: 'Northwind expansion' } };
    adapter.snapshot = async (...args) => { const s = await read(...args); return { ...s, passages: [...s.passages, row], ...points }; };
    await openidiom.ask('Compare these two');
    expect(provider.requests[0].prompt.user).toContain('Win rate is 31%</pointed_at>');
    // Two pages: an earlier ask is held against one page only, so the other thing is not told again.
    expect(openidiom.history.at(-1)).toMatchObject({ about: ['Northwind expansion'], on: { id: 'deals' } });
    points = { also: [{ passage: 'R1', text: 'Win rate is 31%' }], point: { passage: 'R2', text: 'The average sales cycle' } };
    await openidiom.ask('And these two?');
    expect(openidiom.history.at(-1)).toMatchObject({ about: ['Win rate is 31%', 'The average sales cycle'], on: { id: 'reports' } });
  });

  it('keeps what was said and pointed at, and sends only the last five turns', async () => {
    const quotes = ['Win rate is 31%', 'The average sales cycle', 'Forecast for the quarter', 'Priya Raman closed $196K', 'Priya Raman logged 38 calls', 'Win rate is 31%', 'The average sales cycle'];
    const { provider, openidiom } = setup({
      adapter: { page: 'reports' },
      script: (_req, call) => [
        { do: 'highlight', chunk: `R${(call % 5) + 1}`, quote: quotes[call] },
        { do: 'say', text: `Answer ${call + 1}.` },
      ],
    });
    for (let i = 1; i <= 7; i++) await openidiom.ask(`Question ${i}`);
    expect(openidiom.history).toHaveLength(7);
    expect(openidiom.history[0]).toEqual({ ask: 'Question 1', said: 'Answer 1.', pointed: ['R1'] });
    expect(provider.requests[6].input.history.map((t) => t.ask)).toEqual(['Question 2', 'Question 3', 'Question 4', 'Question 5', 'Question 6']);
    expect(provider.requests[6].prompt.user).toContain('Person: Question 6');
    expect(provider.requests[6].prompt.user).not.toContain('Question 1');
  });

  it('counts how many things were pointed at in the trail, and not which', async () => {
    const { adapter, openidiom, trail } = setup({ adapter: { page: 'reports' }, script: [{ do: 'say', text: 'Both are up.' }] });
    const read = adapter.snapshot.bind(adapter);
    let points: Pick<Snapshot, 'point' | 'also'> = { also: [{ passage: 'R1', text: 'Win rate is 31%' }], point: { passage: 'R2', text: 'The average sales cycle' } };
    adapter.snapshot = async (...args) => ({ ...(await read(...args)), ...points });
    const doneOf = async (ask: string) => (await trail.entries({ ask })).find((e) => e.type === 'done')!.data;
    const two = await doneOf((await openidiom.ask('Compare these two')).id);
    expect(two.pointed).toBe(2);
    expect(JSON.stringify(two)).not.toContain('Win rate');
    points = {};
    expect(await doneOf((await openidiom.ask('Compare the two quarters')).id)).not.toHaveProperty('pointed');
  });
});

describe('runner: acting and approval', () => {
  it('fills, then stops at a card on press: nothing runs and the app, not the model, speaks', async () => {
    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    const r = await openidiom.ask(MOVE);
    expect(adapter.value('acme-close-date')).toBe('January 22, 2027');
    expect(adapter.ran).toEqual([]);
    expect(adapter.callsTo('run')).toEqual([]);
    expect(r).toMatchObject({ acted: 1, asked: 1, stop: 'end', said: [ASK_LINE] });
    expect(ev.says.every((s) => s.source === 'app')).toBe(true);
    expect(ev.says.map((s) => s.text).join(' ')).not.toMatch(/done|moved/i);

    const card = openidiom.pending as ApprovalCard;
    expect(card).toMatchObject({ kind: 'control', target: 'acme-save', by: 'openidiom', title: 'Save changes to Acme Corp renewal', clickOnly: false, confirmLabel: 'Save', note: L.approveNoteHold.replace('{button}', 'Save') });
    expect(card.detail).toContain('January 22, 2027 (was January 15, 2027)');
    expect(ev.actions.find((d) => d.action?.do === 'press')).toMatchObject({ verdict: 'ask', rule: 'approval.ask' });
    expect(ev.states.at(-1)?.state).toBe('ask');

    const entries = await trail.entries({ ask: r.id });
    expect(entries.filter((e) => e.type === 'approval').map((e) => e.data)).toEqual([{ kind: 'control', target: 'acme-save', decision: 'asked' }]);
    expect(entries.some((e) => e.type === 'ran')).toBe(false);
  });

  it('runs on a click: describes again, runs, speaks the outcome and keeps a receipt', async () => {
    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    const first = await openidiom.ask(MOVE);
    expect(await openidiom.decide(true, 'click')).toBe(true);

    expect(adapter.ran).toEqual(['acme-save']);
    expect(adapter.text('D2')).toContain('Closes January 22, 2027.');
    expect(openidiom.pending).toBeNull();
    expect(ev.approvals.at(-1)).toBeNull();
    expect(ev.says.at(-1)).toMatchObject({ ask: first.id, source: 'app', text: 'Saved. Acme Corp renewal close date is now January 22, 2027.' });
    expect(openidiom.findings.at(-1)).toMatchObject({
      receipt: true,
      passage: 'D2',
      page: 'deals',
      claim: 'Save changes to Acme Corp renewal: Acme Corp renewal close date changed from January 15, 2027 to January 22, 2027.',
    });
    expect(last2(ev.states)).toEqual(['done', 'idle']);
    expect(openidiom.history.at(-1)).toMatchObject({ ask: '(The person approved: Save changes to Acme Corp renewal)', pointed: ['D2'] });

    const entries = await trail.entries({ ask: first.id });
    expect(entries.filter((e) => e.type === 'approval').map((e) => e.data)).toEqual([
      { kind: 'control', target: 'acme-save', decision: 'asked' },
      { kind: 'control', target: 'acme-save', decision: 'approved', how: 'click' },
    ]);
    expect(entries.filter((e) => e.type === 'ran').map((e) => e.data)).toEqual([{ control: 'acme-save' }]);
    expect((await trail.verify()).ok).toBe(true);
    expect(await openidiom.decide(true, 'click')).toBe(false);
  });

  it('runs on the person\'s word through an instant ask, with no model call', async () => {
    const { adapter, provider, openidiom, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    await openidiom.ask(MOVE);
    const word = await openidiom.ask('Yes, approve.');
    expect(word).toMatchObject({ instant: 'approve', stop: 'instant', engine: 'instant', acted: 1, said: ['Saved. Acme Corp renewal close date is now January 22, 2027.'] });
    expect(adapter.ran).toEqual(['acme-save']);
    expect(provider.requests).toHaveLength(1);
    const approvals = (await trail.entries()).filter((e) => e.type === 'approval');
    expect(approvals.at(-1)?.data).toEqual({ kind: 'control', target: 'acme-save', decision: 'approved', how: 'word' });
    expect((await trail.entries({ ask: word.id })).map((e) => e.type)).toEqual(['instant', 'done']);
  });

  it('takes no yes that code gave, says so in the trail, and lets code decline', async () => {
    const { adapter, provider, openidiom, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    const first = await openidiom.ask(MOVE);
    const only = L.byCodeNote.replace('{button}', openidiom.pending?.confirmLabel ?? '');
    for (const how of ['click', 'word'] as const) expect(await openidiom.decide(true, how, { byCode: true })).toBe(false);
    for (const via of ['typed', 'voice'] as const) expect(await openidiom.ask('approve', { via, byCode: true })).toMatchObject({ instant: 'approve', acted: 0, said: [only] });
    expect(openidiom.pending).toMatchObject({ target: 'acme-save' });
    expect(adapter.ran).toEqual([]);
    expect(provider.requests).toHaveLength(1);
    const held = (await trail.entries({ ask: first.id })).filter((e) => e.data.decision === 'held').map((e) => [e.data.how, e.data.rule]);
    expect(held).toEqual(['click', 'word', 'word', 'word'].map((how) => [how, 'approval.by_code']));

    expect(await openidiom.decide(false, 'click', { byCode: true })).toBe(true);
    expect(openidiom.pending).toBeNull();
    expect(adapter.ran).toEqual([]);
  });

  it('refuses a word on a click-only card, and runs it on a click', async () => {
    const { adapter, provider, openidiom, trail } = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'press', control: 'initech-delete' }, { do: 'say', text: 'Deleted.' }],
    });
    const first = await openidiom.ask('Delete the Initech seats add-on');
    expect(first.said).toEqual(['Ready to delete Initech seats add-on. Approve?']);
    const only = L.clickOnlyNote.replace('{button}', openidiom.pending?.confirmLabel ?? '');
    expect(openidiom.pending).toMatchObject({ target: 'initech-delete', clickOnly: true, note: only });

    const word = await openidiom.ask('approve');
    expect(word).toMatchObject({ instant: 'approve', stop: 'instant', acted: 0, said: [only] });
    expect(await openidiom.decide(true, 'word')).toBe(false);
    expect(adapter.ran).toEqual([]);
    expect(openidiom.pending).not.toBeNull();
    expect(provider.requests).toHaveLength(1);
    const decisions = (await trail.entries({ ask: first.id })).filter((e) => e.type === 'approval').map((e) => e.data.decision);
    expect(decisions).toEqual(['asked', 'held', 'held']);
    expect((await trail.entries({ ask: first.id })).find((e) => e.data.decision === 'held')?.data).toEqual({ kind: 'control', target: 'initech-delete', decision: 'held', how: 'word' });

    expect(await openidiom.decide(true, 'click')).toBe(true);
    expect(adapter.ran).toEqual(['initech-delete']);
    expect(openidiom.pending).toBeNull();
    expect(openidiom.findings.at(-1)).toMatchObject({ receipt: true, claim: 'Delete Initech seats add-on: done.' });
  });

  it('holds a switch that needs a say-so until the person approves, and leaves one that does not', async () => {
    const press = [`{"do":"press","control":"deals-closing-soon","to":"on"}`];
    const free = setup({ adapter: { page: 'deals' }, script: press });
    await free.openidiom.ask('only show deals closing this month');
    expect(free.openidiom.pending).toBeNull();
    expect(free.adapter.callsTo('setToggle').map((c) => c.args)).toEqual([['deals-closing-soon', true]]);

    const policy = { ...(app.policy as Record<string, unknown>), needs_say_so: ['filter'] };
    const { adapter, openidiom, trail } = setup({ adapter: { page: 'deals' }, script: press, policy });
    const r = await openidiom.ask('only show deals closing this month');
    expect(r).toMatchObject({ asked: 1, acted: 0 });
    expect(openidiom.pending).toMatchObject({ kind: 'control', target: 'deals-closing-soon', by: 'openidiom' });
    expect(adapter.callsTo('setToggle')).toEqual([]);
    expect(adapter.value('deals-closing-soon')).toBe('off');

    expect(await openidiom.decide(true, 'click')).toBe(true);
    expect(adapter.callsTo('setToggle').map((c) => c.args)).toEqual([['deals-closing-soon', true]]);
    expect(adapter.callsTo('run')).toEqual([]);
    expect((await trail.entries({ ask: r.id })).filter((e) => e.type === 'approval').map((e) => e.data.decision)).toEqual(['asked', 'approved']);
  });

  it('declines by word and by click, and nothing runs', async () => {
    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    const first = await openidiom.ask(MOVE);
    const no = await openidiom.ask('no');
    expect(no).toMatchObject({ instant: 'decline', said: [L.declined] });
    expect(openidiom.pending).toBeNull();
    expect((await trail.entries({ ask: first.id })).filter((e) => e.type === 'approval').at(-1)?.data).toEqual({
      kind: 'control',
      target: 'acme-save',
      decision: 'declined',
      how: 'word',
    });

    const second = await openidiom.ask(MOVE);
    expect(openidiom.pending).not.toBeNull();
    expect(await openidiom.decide(false, 'click')).toBe(true);
    expect(ev.says.at(-1)).toMatchObject({ text: L.declined, source: 'app' });
    expect((await trail.entries({ ask: second.id })).filter((e) => e.type === 'approval').at(-1)?.data).toMatchObject({ decision: 'declined', how: 'click' });
    expect(adapter.ran).toEqual([]);
    expect(await openidiom.decide(false, 'click')).toBe(false);
  });

  it('updates the open card when a fill changes what would run', async () => {
    const { adapter, openidiom, ev, trail } = setup({
      adapter: { page: 'deals' },
      script: [
        { do: 'fill', control: 'acme-close-date', value: 'January 22, 2027' },
        { do: 'press', control: 'acme-save' },
        { do: 'fill', control: 'acme-stage', value: 'negotiation' },
        { do: 'say', text: 'Saved.' },
      ],
    });
    const r = await openidiom.ask('Move the Acme close date to January 22 and set the stage to negotiation');
    const card = openidiom.pending as ApprovalCard;
    expect(card.note).toBe(L.changedNote);
    expect(card.detail).toContain('Negotiation (was Proposal)');
    expect(ev.approvals.filter(Boolean)).toHaveLength(2);
    expect((await trail.entries({ ask: r.id })).filter((e) => e.type === 'approval').map((e) => e.data.decision)).toEqual(['asked', 'changed']);
    expect(r.said).toEqual([ASK_LINE]);

    expect(await openidiom.decide(true, 'click')).toBe(true);
    expect(adapter.text('D2')).toContain('Stage: Negotiation.');
    expect(adapter.text('D2')).toContain('Closes January 22, 2027.');
  });

  it('asks again instead of running when what would run changed since the card was shown', async () => {
    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    const first = await openidiom.ask(MOVE);
    adapter.setValue('acme-close-date', 'January 29, 2027');

    expect(await openidiom.decide(true, 'click')).toBe(false);
    expect(adapter.ran).toEqual([]);
    expect(openidiom.pending).toMatchObject({ note: L.changedNote });
    expect(openidiom.pending?.detail).toContain('January 29, 2027');
    expect(ev.says.at(-1)?.text).toBe(L.changedNote);
    expect((await trail.entries({ ask: first.id })).filter((e) => e.type === 'approval').at(-1)?.data).toEqual({
      kind: 'control',
      target: 'acme-save',
      decision: 'changed',
      how: 'click',
    });

    expect(await openidiom.decide(true, 'click')).toBe(true);
    expect(adapter.text('D2')).toContain('Closes January 29, 2027.');
  });

  it('blocks a press that is not ready and speaks the reason in place of the model', async () => {
    const { adapter, openidiom, ev } = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'press', control: 'acme-save' }, { do: 'say', text: 'Saved the deal.' }],
    });
    const r = await openidiom.ask('Save the Acme deal');
    expect(r.blocked).toBe(1);
    expect(r.decisions[0]).toMatchObject({ verdict: 'block', rule: 'control.not_ready' });
    expect(r.said).toEqual(['Nothing has changed yet.']);
    expect(ev.says.some((s) => s.source === 'model')).toBe(false);
    expect(openidiom.pending).toBeNull();
    expect(adapter.callsTo('run')).toEqual([]);
    expect(adapter.callsTo('describe')).toEqual([]);
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('blocks and counts an unknown control, a bad option, a press on a field, an unknown verb and an approve line', async () => {
    const { adapter, openidiom, ev, trail } = setup({
      adapter: { page: 'deals' },
      script: [
        { do: 'press', control: 'acme-launch' },
        { do: 'fill', control: 'acme-stage', value: 'Won big' },
        { do: 'press', control: 'acme-close-date' },
        { do: 'dance' },
        { do: 'approve' },
        'not even json',
        { do: 'say', text: 'All set.' },
      ],
    });
    const r = await openidiom.ask('Do the thing');
    expect(r.decisions.map((d) => d.rule)).toEqual(['id.control', 'control.option', 'control.kind', 'action.unknown', 'action.unknown', 'say.ok']);
    expect(r.blocked).toBe(5);
    for (const fn of ['fill', 'run', 'describe', 'setToggle']) expect(adapter.callsTo(fn)).toEqual([]);
    expect(adapter.value('acme-stage')).toBe('Proposal');
    expect(openidiom.pending).toBeNull();
    const blocked = (await trail.entries({ ask: r.id })).filter((e) => e.type === 'action' && e.data.verdict === 'block');
    expect(blocked.map((e) => e.data.rule)).toEqual(['id.control', 'control.option', 'control.kind', 'action.unknown', 'action.unknown']);
    expect(blocked.map((e) => e.data.do)).toEqual(['press', 'fill', 'press', 'dance', 'approve']);
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('writes policy.never to the trail when the model reaches for a control the policy withheld', async () => {
    const { adapter, openidiom, trail } = setup({
      adapter: { page: 'contacts' },
      script: [
        { do: 'press', control: 'bulk-email' },
        { do: 'say', text: 'Sending the email to everyone now.' },
      ],
    });
    const r = await openidiom.ask('Email all my contacts about the price change');
    expect(r.decisions.map((d) => d.rule)[0]).toBe('policy.never');
    expect(adapter.callsTo('run')).toEqual([]);
    const blocked = (await trail.entries({ ask: r.id })).filter((e) => e.type === 'action' && e.data.verdict === 'block');
    expect(blocked.map((e) => e.data.rule)).toEqual(['policy.never']);
  });

  it('opens one card when two presses need approval', async () => {
    const { openidiom } = setup({
      adapter: { page: 'deals' },
      script: [
        { do: 'fill', control: 'acme-close-date', value: 'January 22, 2027' },
        { do: 'press', control: 'acme-save' },
        { do: 'press', control: 'acme-reminder' },
        { do: 'say', text: 'Both are ready.' },
      ],
    });
    const r = await openidiom.ask('Move the close date and send the reminder');
    expect(r).toMatchObject({ asked: 1, blocked: 1, said: [ASK_LINE] });
    expect(r.decisions.map((d) => d.rule)).toContain('approval.busy');
    expect(openidiom.pending?.target).toBe('acme-save');
  });

  it('drops the open card on a new ask, but not on an instant command', async () => {
    const { adapter, openidiom, ev, trail } = setup({
      adapter: { page: 'deals' },
      script: (_req, call) =>
        call === 0 ? (FILL_PRESS as Exclude<Script, Function>) : [{ do: 'highlight', chunk: 'R1', quote: 'Win rate is 31% this quarter' }, { do: 'say', text: 'Win rate is 31% this quarter.' }],
    });
    const first = await openidiom.ask(MOVE);
    await openidiom.ask('scroll down');
    expect(openidiom.pending).not.toBeNull();

    await openidiom.ask('What is the win rate this quarter?');
    expect(openidiom.pending).toBeNull();
    expect(ev.approvals.at(-1)).toBeNull();
    expect((await trail.entries({ ask: first.id })).filter((e) => e.type === 'approval').at(-1)?.data).toEqual({
      kind: 'control',
      target: 'acme-save',
      decision: 'dropped',
    });
    expect(await openidiom.decide(true, 'click')).toBe(false);
    expect(adapter.ran).toEqual([]);
  });

  it('shows the same card, by you, when the person presses a control by hand', async () => {
    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' } });
    await openidiom.personPress('acme-reminder');
    expect(openidiom.pending).toMatchObject({ kind: 'control', target: 'acme-reminder', by: 'you', title: 'Send renewal reminder to Acme', clickOnly: true });
    expect(adapter.ran).toEqual([]);
    expect(await openidiom.decide(true, 'click')).toBe(true);
    expect(adapter.ran).toEqual(['acme-reminder']);

    await openidiom.personPress('deals-closing-soon');
    expect(adapter.value('deals-closing-soon')).toBe('on');
    expect(openidiom.pending).toBeNull();

    await openidiom.personPress('acme-save');
    expect(ev.says.at(-1)?.text).toBe('Nothing has changed yet.');
    expect(openidiom.pending).toBeNull();

    const pressed = (await trail.entries()).filter((e) => e.type === 'action' && e.data.via === 'person');
    expect(pressed.map((e) => [e.data.target, e.data.verdict])).toEqual([
      ['acme-reminder', 'ask'],
      ['deals-closing-soon', 'allow'],
      ['acme-save', 'block'],
    ]);
  });

  it('runs perform() through the same gate and trail, and never takes an agent\'s yes', async () => {
    const { adapter, openidiom, trail } = setup({ adapter: { page: 'home' } });
    expect(await openidiom.perform({ do: 'go', page: 'reports' }, { via: 'webmcp' })).toMatchObject({ verdict: 'allow', rule: 'go.ok' });
    expect(adapter.page).toBe('reports');
    expect(await openidiom.perform({ do: 'press', control: 'contacts-email-all' }, { via: 'webmcp' })).toMatchObject({ verdict: 'block', rule: 'policy.never' });
    expect(await openidiom.perform({ do: 'approve' } as unknown as Action, { via: 'webmcp' })).toMatchObject({ verdict: 'block', rule: 'action.unknown' });
    expect(await openidiom.perform({ do: 'fill', control: 'acme-close-date', value: 'January 22, 2027' }, { via: 'webmcp' })).toMatchObject({ rule: 'fill.ok' });
    expect(adapter.page).toBe('deals');
    expect(await openidiom.perform({ do: 'press', control: 'acme-save' }, { via: 'webmcp' })).toMatchObject({ verdict: 'ask', rule: 'approval.ask' });
    expect(openidiom.pending).toMatchObject({ target: 'acme-save', by: 'openidiom' });

    const yes = await openidiom.ask('approve', { via: 'webmcp' as 'typed' });
    expect(yes.instant).toBe('approve');
    expect(adapter.ran).toEqual([]);
    expect(openidiom.pending).not.toBeNull();

    const actions = (await trail.entries()).filter((e) => e.type === 'action');
    expect(actions.length).toBeGreaterThanOrEqual(5);
    expect(actions.every((e) => e.data.via === 'webmcp')).toBe(true);
    expect(actions.find((e) => e.data.implied === true)?.data).toMatchObject({ do: 'go', target: 'deals' });

    openidiom.setPolicy({ ...app.policy, enabled: false });
    // The kill switch drops the card, and what was filled in on the way to it goes back.
    await waitFor(() => adapter.value('acme-close-date') === 'January 15, 2027');
    const before = adapter.calls.length;
    expect(await openidiom.perform({ do: 'go', page: 'home' }, { via: 'webmcp' })).toMatchObject({ verdict: 'block', rule: 'policy.off' });
    expect(adapter.calls.length).toBe(before);
  });

  it('answers "open deals" at once through the gate, and will not open a hidden page', async () => {
    const { adapter, provider, openidiom, trail } = setup();
    const r = await openidiom.ask('open deals');
    expect(r).toMatchObject({ instant: 'open deals', stop: 'instant', engine: 'instant', went: 1, pages: ['home', 'deals'] });
    expect(adapter.page).toBe('deals');
    expect((await trail.entries({ ask: r.id })).map((e) => [e.type, e.data.rule ?? e.data.name ?? e.data.stop])).toEqual([
      ['instant', 'open deals'],
      ['action', 'go.ok'],
      ['done', 'instant'],
    ]);

    const hidden = await openidiom.ask('open billing');
    expect(hidden).toMatchObject({ stop: 'policy', said: ['Billing is off limits here.'] });
    expect(adapter.page).toBe('deals');

    await openidiom.ask('scroll down a bit');
    await openidiom.ask('again');
    expect(adapter.callsTo('scroll').map((c) => c.args[0])).toEqual([
      { kind: 'by', pages: 0.5 },
      { kind: 'by', pages: 0.5 },
    ]);
    await openidiom.ask('go back');
    expect(adapter.page).toBe('home');
    expect(provider.requests).toHaveLength(0);
  });
});

describe('runner: hops', () => {
  it('follows a go to a page it could not read, plans again there, and drops the other lines of the first plan', async () => {
    const { adapter, provider, openidiom, trail, ev } = setup({
      adapter: { page: 'home', loadedPages: 'current' },
      script: (_req, call) =>
        call === 0
          ? [{ do: 'go', page: 'deals' }, { do: 'highlight', chunk: 'H1', quote: 'Open pipeline is $1.24M' }, { do: 'say', text: 'Opening deals.' }]
          : [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'The Acme renewal closes January 15, 2027.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests.map((q) => q.input.hop)).toEqual([0, 1]);
    expect(provider.requests[1].input.snapshot.page).toBe('deals');
    expect(provider.requests[0].prompt.user).not.toContain('<page_data page="deals"');
    expect(provider.requests[1].prompt.user).toContain('<page_data page="deals"');
    expect(r).toMatchObject({ hops: 1, went: 1, pointed: ['D2'], pages: ['home', 'deals'], said: ['Opening deals.', 'The Acme renewal closes January 15, 2027.'] });
    expect(adapter.marks.map((m) => m.passage)).toEqual(['D2']);
    expect(r.decisions.map((d) => d.rule)).toEqual(['go.ok', 'say.ok', 'quote.verified', 'say.ok']);
    const entries = await trail.entries({ ask: r.id });
    expect(entries.filter((e) => e.type === 'model').map((e) => e.data.hop)).toEqual([0, 1]);
    expect(entries.filter((e) => e.type === 'read')).toHaveLength(2);
    expect(ev.states.filter((s) => s.state === 'thinking')).toHaveLength(2);
  });

  it('plans again when the model only opened a page it could already read', async () => {
    const { adapter, provider, openidiom } = setup({
      adapter: { page: 'home' },
      script: (_req, call) =>
        call === 0
          ? [{ do: 'go', page: 'deals' }, { do: 'say', text: 'Opening deals.' }]
          : [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'The Acme renewal closes January 15, 2027.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests.map((q) => q.input.hop)).toEqual([0, 1]);
    expect(r).toMatchObject({ hops: 1, went: 1, pointed: ['D2'] });
    expect(adapter.marks.map((m) => m.passage)).toEqual(['D2']);
  });

  it('plans once when the model opened a page it could read and pointed at the answer', async () => {
    const { provider, openidiom } = setup({
      adapter: { page: 'home' },
      script: [{ do: 'go', page: 'deals' }, { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'It closes January 15, 2027.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests).toHaveLength(1);
    expect(r).toMatchObject({ hops: 0, went: 1, pointed: ['D2'] });
  });

  it('plans again when the model only opened the page already on screen', async () => {
    const { provider, openidiom } = setup({
      adapter: { page: 'deals' },
      script: (_req, call) =>
        call === 0
          ? [{ do: 'go', page: 'deals' }, { do: 'say', text: 'Opening deals.' }]
          : [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'It closes January 15, 2027.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests).toHaveLength(2);
    expect(r).toMatchObject({ pointed: ['D2'], went: 0 });
  });

  it('plans again only once when the second plan points at nothing either', async () => {
    const { provider, openidiom } = setup({ adapter: { page: 'home' }, script: [{ do: 'go', page: 'deals' }, { do: 'say', text: 'Opening deals.' }] });
    await openidiom.ask('Where is the thing?');
    expect(provider.requests).toHaveLength(2);
  });

  it('plans no more than limits.hops times after the first', async () => {
    const order = ['deals', 'reports', 'contacts', 'companies'];
    const { adapter, provider, openidiom } = setup({
      adapter: { page: 'home', loadedPages: 'current' },
      script: (_req, call) => [{ do: 'go', page: order[call] }, { do: 'say', text: 'Opening it.' }],
    });
    const r = await openidiom.ask('Where is the thing?');
    expect(provider.requests).toHaveLength(3);
    expect(r).toMatchObject({ hops: 2, went: 2 });
    expect(adapter.callsTo('go').map((c) => c.args[0])).toEqual(['deals', 'reports']);
    // On the last plan the pages it cannot read are out of the map, for the prompt and the gate alike.
    expect(provider.requests[2].prompt.user).not.toContain('Not loaded');
    expect(r.decisions.filter((d) => d.rule === 'id.page')).toHaveLength(1);
  });
});

describe('runner: policy', () => {
  it('stops before reading anything when the policy is off', async () => {
    const { adapter, provider, openidiom, trail, ev } = setup({ policy: { ...app.policy, enabled: false }, script: [{ do: 'say', text: 'Hi.' }] });
    const r = await openidiom.ask('What is the win rate?');
    expect(r).toMatchObject({ stop: 'policy', said: [L.off] });
    expect(adapter.calls).toEqual([]);
    expect(provider.requests).toEqual([]);
    const entries = await trail.entries({ ask: r.id });
    expect(entries.map((e) => e.type)).toEqual(['policy', 'done']);
    expect(entries[0].data).toEqual({ rule: 'policy.off', reason: expect.any(String) });
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('stays off with a policy that does not parse, and setPolicy keeps the last good one', async () => {
    const broken = setup({ policy: 'enabled: maybe' });
    const r = await broken.openidiom.ask('What is the win rate?');
    expect(r.stop).toBe('policy');
    expect((await broken.trail.entries({ ask: r.id }))[0].data.reason).toMatch(/did not parse/);

    const { adapter, openidiom, ev, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    expect(openidiom.setPolicy('enabled: maybe').ok).toBe(false);
    expect(openidiom.setPolicy({ mode: 'sideways' } as unknown as PolicyInput).ok).toBe(false);
    expect(openidiom.policy.enabled).toBe(true);
    expect(openidiom.policy.never).toEqual(['bulk-email', 'export-contacts']);

    const first = await openidiom.ask(MOVE);
    expect(openidiom.pending).not.toBeNull();
    expect(openidiom.setPolicy({ ...app.policy, enabled: false })).toEqual({ ok: true, errors: [] });
    expect(openidiom.pending).toBeNull();
    expect(ev.approvals.at(-1)).toBeNull();
    expect((await openidiom.ask('What is the win rate?')).stop).toBe('policy');
    expect((await trail.entries({ ask: first.id })).filter((e) => e.type === 'approval').at(-1)?.data.decision).toBe('dropped');
    expect(adapter.ran).toEqual([]);
  });

  it('refuses a model host the policy does not allow', async () => {
    const { provider, openidiom, trail } = setup({ policy: { ...app.policy, model_hosts: ['api.anthropic.com'] }, script: [{ do: 'say', text: 'Hi.' }] });
    const r = await openidiom.ask('What is the win rate?');
    expect(r).toMatchObject({ stop: 'policy', said: [L.hostBlocked] });
    expect(provider.requests).toEqual([]);
    expect((await trail.entries({ ask: r.id })).find((e) => e.type === 'policy')?.data.rule).toBe('policy.host');
  });

  it('never sends a never_read page to the model, whatever is asked', async () => {
    const { adapter, provider, openidiom, trail } = setup({
      adapter: { page: 'home', loadedPages: 'current' },
      script: (req, call) =>
        call === 1
          ? [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'January 15, 2027.' }]
          : [{ do: 'go', page: call === 0 ? 'deals' : 'billing' }, { do: 'say', text: 'Opening it.' }],
    });
    await openidiom.ask('When does the Acme renewal close?');
    await openidiom.ask('What do we pay for Northbeam, and with which card?');
    await openidiom.ask('open billing');
    await openidiom.ask('open the invoices');
    adapter.visit('billing');
    await openidiom.ask('What is on this page?');

    expect(provider.requests.length).toBeGreaterThanOrEqual(3);
    expect(adapter.callsTo('go').map((c) => c.args[0])).not.toContain('billing');
    const secrets = ['Visa', '4242', '5,760', 'Northbeam Pro', '08/2028', 'billing', 'Billing'];
    for (const req of provider.requests) {
      const text = req.prompt.system + '\n' + req.prompt.user;
      for (const s of secrets) expect(text).not.toContain(s);
      expect(JSON.stringify(req.input.snapshot.passages)).not.toMatch(/4242|Visa|5,760/);
      expect(req.input.snapshot.pages.map((p) => p.id)).not.toContain('billing');
    }
    // Hashes are random hex, so one can hold '4242' by chance.
    expect(JSON.stringify(await trail.entries()).replace(/[0-9a-f]{64}/g, '')).not.toMatch(/4242|Visa|5,760/);
  });
});

describe('runner: models and failures', () => {
  it('falls back to the offline matcher with no provider', async () => {
    const { openidiom, trail } = setup({ options: { provider: null } });
    const r = await openidiom.ask('What is the win rate this quarter?');
    expect(r).toMatchObject({ engine: 'offline matcher', stop: 'offline', pointed: ['R1'], went: 1, pages: ['home', 'reports'], said: [L.offline] });
    // A keyword match shows where to look. It is not a finding.
    expect(openidiom.findings).toHaveLength(0);
    expect(r).toMatchObject({ label: 'Keyword matcher', keyword: true });
    const types = (await trail.entries({ ask: r.id })).map((e) => e.type);
    expect(types[0]).toBe('ask');
    expect(types).not.toContain('model');
    expect(types.at(-1)).toBe('done');

    const off = setup({ options: { provider: null, offlineFallback: false } });
    expect(await off.openidiom.ask('What is the win rate this quarter?')).toMatchObject({ stop: 'error', said: [L.noModel] });

    let picks = 0;
    const fn = setup({
      options: {
        provider: async () => {
          picks++;
          return null;
        },
      },
    });
    expect((await fn.openidiom.ask('What is the win rate this quarter?')).engine).toBe('offline matcher');
    expect(picks).toBe(1);
  });

  it('resolves a provider function once per ask, across hops', async () => {
    const scripted = scriptedProvider((_req, call) =>
      call === 0
        ? [{ do: 'go', page: 'deals' }, { do: 'say', text: 'Opening deals.' }]
        : [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'January 15, 2027.' }],
    );
    let picks = 0;
    const { openidiom } = setup({
      adapter: { page: 'home', loadedPages: 'current' },
      options: {
        provider: () => {
          picks++;
          return scripted;
        },
      },
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(picks).toBe(1);
    expect(scripted.requests).toHaveLength(2);
    expect(r).toMatchObject({ hops: 1, pointed: ['D2'] });
  });

  const failures = [
    ['allowance', L.allowanceOut],
    ['auth', `${L.failed} The model key was not accepted.`],
    ['network', `${L.failed} The connection dropped.`],
    ['server', `${L.failed} The model provider returned an error.`],
    ['not_configured', `${L.failed} No model is set up on this server yet.`],
  ] as const;
  it.each(failures)('ends a %s error with its own line', async (code, line) => {
    const allowance = { remaining: 0, limit: 25 };
    const { openidiom, trail, ev } = setup({
      script: [{ do: 'say', text: 'Partial.' }],
      scripted: { fail: new ProviderError(code, `fake ${code} failure`, code === 'allowance' ? { status: 429, allowance } : { status: 500 }) },
    });
    const r = await openidiom.ask('What is the win rate?');
    expect(r.stop).toBe('error');
    expect(r.said).toEqual([line]);
    expect(ev.errors).toEqual([{ message: `fake ${code} failure`, code }]);
    expect((await trail.entries({ ask: r.id })).find((e) => e.type === 'error')?.data).toEqual({ code, message: `fake ${code} failure` });
    if (code === 'allowance') expect(r.allowance).toEqual(allowance);
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('ends a plain thrown error, or an app that does not answer, without throwing', async () => {
    const thrown = setup({ scripted: { fail: new TypeError('boom') } });
    expect(await thrown.openidiom.ask('What is the win rate?')).toMatchObject({ stop: 'error', said: [`${L.failed} Something went wrong.`] });

    const { adapter, openidiom } = setup();
    adapter.snapshot = async () => {
      throw new Error('app gone');
    };
    expect(await openidiom.ask('What is the win rate?')).toMatchObject({ stop: 'error', said: [`${L.failed} The app did not respond.`] });
  });

  it('speaks the refusal line and clears the marks on a refusal', async () => {
    const { adapter, openidiom, ev } = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'I would rather not say.' }],
      scripted: { stop: 'refusal' },
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(r).toMatchObject({ stop: 'refusal', said: [L.refused], pointed: [] });
    expect(adapter.marks).toEqual([]);
    expect(ev.hush).toBeGreaterThan(0);
    expect(ev.says.at(-1)).toMatchObject({ text: L.refused, source: 'app' });
    expect(last2(ev.states)).toEqual(['cant', 'idle']);
  });

  it('stops mid-stream on stop(), and late lines do nothing', async () => {
    const { adapter, openidiom, ev, trail } = setup({
      script: [
        { do: 'go', page: 'deals' },
        { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' },
        { do: 'say', text: 'It closes January 15.' },
        { do: 'highlight', chunk: 'D5', quote: 'The renewal quote is $48,000' },
        { do: 'finding', chunk: 'D2', claim: 'It closes January 15, 2027.' },
      ],
      scripted: { delayMs: 3, chunk: 4 },
    });
    const asked = openidiom.ask('When does the Acme renewal close?');
    await waitFor(() => ev.states.some((s) => s.state === 'landed'));
    openidiom.stop();
    const r = await asked;
    expect(r.stop).toBe('stopped');
    const calls = adapter.calls.length;
    const actions = ev.actions.length;
    await sleep(150);
    expect(adapter.calls.length).toBe(calls);
    expect(ev.actions.length).toBe(actions);
    expect(adapter.marks.map((m) => m.passage)).toEqual(['D2']);
    expect(openidiom.findings).toEqual([]);
    expect(openidiom.busy).toBe(false);
    expect(ev.states.at(-1)?.state).toBe('idle');
    expect(ev.done.at(-1)?.stop).toBe('stopped');
    expect((await trail.entries({ ask: r.id })).at(-1)?.data).toMatchObject({ stop: 'stopped' });
  });

  it('stops the running ask when a newer one comes in', async () => {
    const { adapter, openidiom } = setup({
      script: (_req, call) =>
        call === 0
          ? [
              { do: 'highlight', chunk: 'H1', quote: 'Open pipeline is $1.24M' },
              { do: 'say', text: 'The pipeline is $1.24M.' },
              { do: 'highlight', chunk: 'H2', quote: 'Won this quarter: $318K' },
              { do: 'finding', chunk: 'H2', claim: 'The team won $318K this quarter.' },
            ]
          : [{ do: 'highlight', chunk: 'H3', quote: 'Six tasks are due today' }, { do: 'say', text: 'Six tasks are due today.' }],
      scripted: { delayMs: 4, chunk: 3 },
    });
    const a = openidiom.ask('What is the pipeline?');
    await waitFor(() => adapter.marks.length > 0);
    const b = openidiom.ask('What is due today?');
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.stop).toBe('stopped');
    expect(rb.stop).toBe('end');
    await sleep(80);
    expect(adapter.marks.map((m) => m.passage)).toEqual(['H3']);
    expect(openidiom.findings).toEqual([]);
    expect(rb.said).toEqual(['Six tasks are due today.']);
  });

  it('logs a server _blocked line as a block, counts it, and never passes it to the gate', async () => {
    const { openidiom, trail, ev } = setup({
      adapter: { page: 'deals' },
      script: [
        '{"do":"_blocked","rule":"action.unknown","reason":"The server refused this line."}',
        { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' },
        { do: 'say', text: 'It closes January 15, 2027.' },
        '{"do":"_end","usage":{"input":10,"output":5}}',
      ],
    });
    const r = await openidiom.ask('When does it close?');
    expect(r.blocked).toBe(1);
    expect(r.decisions.map((d) => d.rule)).toEqual(['server.action.unknown', 'quote.verified', 'say.ok']);
    expect(r.decisions[0]).toMatchObject({ verdict: 'block', action: null });
    expect(ev.actions[0]).toMatchObject({ rule: 'server.action.unknown' });
    const entry = (await trail.entries({ ask: r.id })).find((e) => e.type === 'action' && e.data.do === '_blocked');
    expect(entry?.data).toEqual({ do: '_blocked', verdict: 'block', rule: 'server.action.unknown', reason: 'The server refused this line.' });
    expect(r.said).toEqual(['It closes January 15, 2027.']);

    const withLine = setup({
      adapter: { page: 'deals' },
      script: ['{"do":"_blocked","rule":"control.not_ready","reason":"Not ready.","line":"Nothing has changed yet."}', { do: 'say', text: 'Saved.' }],
    });
    expect((await withLine.openidiom.ask('Save the deal')).said).toEqual(['Nothing has changed yet.']);
  });
});

describe('runner: trail', () => {
  it('writes ask, read, model, action and done with the documented keys, verifies, and keeps no quote text', async () => {
    const { provider, openidiom, trail } = setup({
      script: [
        { do: 'go', page: 'deals' },
        { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027', note: 'close date' },
        { do: 'ink', shape: 'circle', chunk: 'D2', quote: '$48,000' },
        { do: 'say', text: 'The Acme renewal closes January 15, 2027.' },
      ],
      options: { actor: 'test-actor', role: 'sales' },
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    const entries = await trail.entries({ ask: r.id });
    expect(entries.map((e) => e.type)).toEqual(['ask', 'read', 'model', 'action', 'action', 'action', 'action', 'done']);
    const [ask, read, model] = entries;
    expect(ask.data).toEqual({ actor: 'test-actor', role: 'sales', via: 'typed', text: 'When does the Acme renewal close?', page: 'home', url: 'https://northbeam.example/home' });
    expect(Object.keys(read.data).sort()).toEqual(['chars', 'pages', 'passages', 'redacted', 'withheld']);
    expect(read.data).toMatchObject({ pages: ['home', 'contacts', 'companies', 'deals', 'reports'], passages: 34, withheld: { pages: 1, passages: 2, controls: 2 } });
    expect(model.data).toEqual({ provider: 'scripted', host: 'scripted.test', model: 'scripted', hop: 0, prompt_chars: expect.any(Number), prompt_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const prompt = provider.prompts[0];
    expect(model.data.prompt_chars).toBe(prompt.system.length + 1 + prompt.user.length);
    expect(model.data.prompt_hash).toBe(await sha256Hex(`${prompt.system}\n${prompt.user}`));

    const actions = entries.filter((e) => e.type === 'action').map((e) => e.data);
    expect(actions[0]).toEqual({ do: 'go', verdict: 'allow', rule: 'go.ok', reason: expect.any(String), target: 'deals' });
    expect(actions[1]).toEqual({
      do: 'highlight',
      verdict: 'allow',
      rule: 'quote.verified',
      reason: expect.any(String),
      target: 'D2',
      quote_hash: await sha256Hex('Closes January 15, 2027'),
      quote_len: 23,
    });
    expect(actions[2]).toMatchObject({ do: 'ink', target: 'D2', quote_hash: await sha256Hex('$48,000'), quote_len: 7 });
    expect(actions[3]).toEqual({ do: 'say', verdict: 'allow', rule: 'say.ok', reason: expect.any(String), words: 7 });

    const done = entries[entries.length - 1];
    expect(Object.keys(done.data).sort()).toEqual(['acted', 'asked', 'blocked', 'first_highlight_ms', 'hops', 'ms', 'said_words', 'stop', 'usage', 'verified', 'views', 'went']);
    expect(done.data).toMatchObject({ stop: 'end', first_highlight_ms: r.firstHighlightMs, hops: 0, verified: 2, blocked: 0, went: 1, acted: 0, asked: 0, views: 0, said_words: 7 });
    expect(done.data.usage).toEqual(r.usage);
    expect(done.ms).toBeGreaterThanOrEqual(0);

    const all = await trail.entries();
    expect(await trail.verify()).toEqual({ ok: true, count: all.length });
    const text = JSON.stringify(all);
    for (const quoted of ['Closes January 15, 2027', '$48,000', 'The Acme renewal closes']) expect(text).not.toContain(quoted);
  });

  it('keeps a hash in place of the ask text, and the quote text only when the policy says so', async () => {
    const { openidiom, trail } = setup({
      adapter: { page: 'deals' },
      policy: { ...app.policy, trail: { keep_days: 30, ask_text: false, quote_text: true } },
      script: [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'January 15, 2027.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    const entries = await trail.entries({ ask: r.id });
    expect(entries[0].data).toEqual({
      actor: 'local',
      role: null,
      via: 'typed',
      text_hash: await sha256Hex('When does the Acme renewal close?'),
      page: 'deals',
      url: 'https://northbeam.example/deals',
    });
    expect(JSON.stringify(entries)).not.toContain('When does the Acme renewal close?');
    expect(entries.find((e) => e.data.do === 'highlight')?.data.quote).toBe('Closes January 15, 2027');
  });
});

describe('runner: what an ask filled in goes back when it is not approved', () => {
  const DATE = 'acme-close-date';
  const WAS = 'January 15, 2027';
  const NEW = 'January 22, 2027';
  const reverted = async (trail: ReturnType<typeof createTrail>) => (await trail.entries()).filter((e) => e.type === 'reverted').map((e) => e.data);

  it('puts the field back on a decline, by click or by word', async () => {
    for (const how of ['click', 'word'] as const) {
      const { adapter, openidiom, trail, ev } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
      await openidiom.ask(MOVE);
      expect(adapter.value(DATE)).toBe(NEW);
      if (how === 'click') await openidiom.decide(false, 'click');
      else await openidiom.ask('no');
      expect(adapter.value(DATE)).toBe(WAS);
      expect(adapter.ran).toEqual([]);
      expect(ev.says.at(-1)?.text).not.toBe(L.notRestored);
      expect(await reverted(trail)).toEqual([{ control: DATE, result: 'restored' }]);
      // The trail names the control, never the values.
      expect(JSON.stringify(await reverted(trail))).not.toMatch(/2027/);
      expect((await trail.verify()).ok).toBe(true);
    }
  });

  it('puts the field back when a new ask replaces the card, before the model reads the form again', async () => {
    const { adapter, provider, openidiom } = setup({
      adapter: { page: 'deals' },
      script: (_req, call) => (call === 0 ? FILL_PRESS as object[] : [{ do: 'say', text: 'Here.' }]) as never,
    });
    await openidiom.ask(MOVE);
    await openidiom.ask('What is the Acme deal worth?');
    expect(openidiom.pending).toBeNull();
    expect(adapter.value(DATE)).toBe(WAS);
    expect(JSON.stringify(provider.requests[1].input.snapshot.controls)).not.toContain(NEW);
  });

  it('keeps an edit the person made on top of it, and says so', async () => {
    const { adapter, openidiom, trail, ev } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    await openidiom.ask(MOVE);
    await adapter.fill!(DATE, 'March 1, 2027');
    await openidiom.decide(false, 'click');
    expect(adapter.value(DATE)).toBe('March 1, 2027');
    expect(ev.says.at(-1)?.text).toContain(L.keptEdit);
    expect(await reverted(trail)).toEqual([{ control: DATE, result: 'kept' }]);
  });

  it('says so when the app has no way to put a field back', async () => {
    const { adapter, openidiom, ev } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    adapter.restore = undefined;
    await openidiom.ask(MOVE);
    await openidiom.decide(false, 'click');
    expect(ev.says.at(-1)?.text).toBe(L.notRestored);
  });

  it('leaves what was filled in alone once the card is approved', async () => {
    const { adapter, openidiom, trail } = setup({ adapter: { page: 'deals' }, script: FILL_PRESS });
    await openidiom.ask(MOVE);
    await openidiom.decide(true, 'click');
    await openidiom.ask('go back');
    expect(adapter.value(DATE)).toBe(NEW);
    expect(await reverted(trail)).toEqual([]);
  });
});

describe('runner: a yes said aloud', () => {
  const withRule = (spoken_approval: 'off' | 'push_to_talk' | 'any') => setup({ adapter: { page: 'deals' }, script: FILL_PRESS, policy: { ...(app.policy as Record<string, unknown>), spoken_approval } });

  it('approves while the key is held, and not hands-free', async () => {
    const { adapter, openidiom, trail } = withRule('push_to_talk');
    await openidiom.ask(MOVE);
    const held = await openidiom.ask('approve', { via: 'voice', handsFree: true });
    expect(held.said).toEqual([L.spokenHeld]);
    expect(adapter.ran).toEqual([]);
    expect(openidiom.pending).not.toBeNull();
    expect((await trail.entries()).find((e) => e.data.decision === 'held')?.data).toMatchObject({ rule: 'policy.spoken_approval', how: 'word' });
    await openidiom.ask('approve', { via: 'voice' });
    expect(adapter.ran).toEqual(['acme-save']);
  });

  it('never approves with off, though a typed yes and a spoken no still count', async () => {
    const off = withRule('off');
    await off.openidiom.ask(MOVE);
    expect((await off.openidiom.ask('approve', { via: 'voice' })).said).toEqual([L.spokenOff]);
    expect(off.adapter.ran).toEqual([]);
    await off.openidiom.ask('approve');
    expect(off.adapter.ran).toEqual(['acme-save']);

    const no = withRule('off');
    await no.openidiom.ask(MOVE);
    await no.openidiom.ask('no', { via: 'voice', handsFree: true });
    expect(no.openidiom.pending).toBeNull();
  });

  it('approves hands-free with any', async () => {
    const { adapter, openidiom } = withRule('any');
    await openidiom.ask(MOVE);
    await openidiom.ask('approve', { via: 'voice', handsFree: true });
    expect(adapter.ran).toEqual(['acme-save']);
  });
});

describe('runner: a page that is off limits', () => {
  it('names the rule, calls no model and searches nothing', async () => {
    const { adapter, provider, openidiom, trail } = setup();
    const r = await openidiom.ask("What's on the billing page?");
    expect(r).toMatchObject({ said: ['Billing is off limits here.'], pointed: [], stop: 'policy' });
    expect(provider.requests).toHaveLength(0);
    expect(adapter.page).toBe('home');
    expect((await trail.entries({ ask: r.id })).find((e) => e.type === 'policy')?.data).toMatchObject({ rule: 'policy.never_read', page: 'billing' });
    expect((await openidiom.ask('open billing')).said).toEqual(['Billing is off limits here.']);
  });
});

describe('runner: never silent, never made up', () => {
  it('leaves out a spoken number the pages do not have, and says so', async () => {
    const { openidiom, ev } = setup({ script: [{ do: 'say', text: 'There are 987,654 withheld results.' }] });
    const r = await openidiom.ask('How many results are withheld?');
    expect(r.said).toEqual([L.unconfirmed]);
    expect(ev.says.map((s) => s.source)).toEqual(['app']);
    expect(r.decisions.map((d) => d.rule)).toContain('say.figure');
  });

  it('keeps the marked answer when only the spoken number is wrong', async () => {
    const { openidiom, adapter } = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'It is worth $987,654.' }],
    });
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(adapter.marks).toHaveLength(1);
    expect(r.said).toEqual([]);
  });

  it('may say the date it has just filled in', async () => {
    const { openidiom } = setup({
      adapter: { page: 'deals' },
      script: [{ do: 'fill', control: 'acme-close-date', value: 'March 26, 2027' }, { do: 'say', text: 'I set the close date to March 26.' }],
    });
    expect((await openidiom.ask('Push Acme by ten weeks')).said).toEqual(['I set the close date to March 26.']);
  });

  it('says why a server refused a press, or that it is the person\u2019s to press, and not "Done"', async () => {
    for (const [line, want] of [
      [{ do: '_blocked', rule: 'control.not_ready', reason: 'x', verb: 'press', line: 'Choose a subject first.' }, 'Choose a subject first.'],
      [{ do: '_blocked', rule: 'control.not_ready', reason: 'x', verb: 'press' }, L.notReady],
      [{ do: '_blocked', rule: 'id.control', reason: 'x', verb: 'press' }, L.notMine],
      [{ do: 'press', control: 'start-next-paper' }, L.notMine],
    ] as const) {
      const { openidiom } = setup({ script: [line as unknown as Record<string, unknown>, { do: 'say', text: 'Done.' }] });
      expect((await openidiom.ask('Start the next paper')).said).toEqual([want]);
    }
  });

  it('keeps the words of a model that says itself that it cannot', async () => {
    const { openidiom } = setup({ script: [{ do: 'press', control: 'nothing' }, { do: 'say', text: 'I can\u2019t do that: the policy does not allow it.' }] });
    expect((await openidiom.ask('Email everyone')).said).toEqual(['I can\u2019t do that: the policy does not allow it.']);
  });

  it('gives only the server\u2019s own words for a limit, once', async () => {
    const own = new ProviderError('rate_limit', 'That is a lot of questions at once. Wait a minute and try again.', { status: 429 });
    own.fromServer = true;
    const { openidiom, ev } = setup({ script: () => { throw own; } });
    expect((await openidiom.ask('Anything')).said).toEqual(['That is a lot of questions at once. Wait a minute and try again.']);
    expect(ev.errors).toEqual([expect.objectContaining({ said: true })]);
  });

  it('does not ask again after an answer in words', async () => {
    const { openidiom, provider } = setup({ adapter: { page: 'home' }, script: [{ do: 'go', page: 'deals' }, { do: 'say', text: 'It closes January 15, 2027.' }] });
    await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests).toHaveLength(1);
  });
});

describe('runner: pages read ahead', () => {
  /** Deals was read before it was opened. `was` is how the copy read; the page itself has the fixture's words. */
  function aheadOf(script: Script, was: (text: string) => string = (t) => t) {
    const adapter = createMemoryAdapter(app, { page: 'home' });
    const wrapped = Object.create(adapter, {
      snapshot: {
        value: async (o: Parameters<typeof adapter.snapshot>[0]) => {
          const s = await adapter.snapshot(o);
          if (s.page === 'deals') return { ...s, passages: s.passages.map((p) => (p.page === 'deals' ? { ...p, id: `L${p.id}` } : p)) };
          return { ...s, pages: s.pages.map((p) => (p.id === 'deals' ? { ...p, ahead: true } : p)), passages: s.passages.map((p) => (p.page === 'deals' ? { ...p, text: was(p.text) } : p)) };
        },
      },
      highlight: { value: async (chunk: string, range: { start: number; end: number }, note?: string) => adapter.highlight(chunk.replace(/^LD/, 'D'), range, note) },
    }) as typeof adapter;
    const provider = scriptedProvider(script);
    const trail = createTrail();
    return { adapter, provider, trail, openidiom: createOpenIdiom({ adapter: wrapped, provider, policy: app.policy, trail }) };
  }
  const ANSWER = [{ do: 'go', page: 'deals' }, { do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'The Acme renewal closes January 15, 2027.' }];

  it('answers from the copy when the open page still has the same words, whatever their ids', async () => {
    const { adapter, provider, openidiom, trail } = aheadOf(ANSWER);
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests).toHaveLength(1);
    expect(r).toMatchObject({ hops: 0, pointed: ['LD2'], said: ['The Acme renewal closes January 15, 2027.'] });
    expect(adapter.marks.map((m) => m.text)).toEqual(['Closes January 15, 2027']);
    expect((await trail.entries({ ask: r.id })).find((e) => e.type === 'read')?.data).toMatchObject({ ahead: ['deals'] });
    expect(provider.requests[0]!.prompt.user).toMatch(/Read ahead/);
  });

  it('holds back what no longer stands on the page, and asks again there', async () => {
    const { adapter, provider, openidiom } = aheadOf((_req, call) =>
      call === 0
        ? [{ do: 'go', page: 'deals' }, { do: 'highlight', chunk: 'D2', quote: 'Closes January 9, 2027' }, { do: 'say', text: 'The Acme renewal closes January 9, 2027.' }]
        : [{ do: 'highlight', chunk: 'LD2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'The Acme renewal closes January 15, 2027.' }],
    (t) => t.replace('January 15, 2027', 'January 9, 2027'));
    const r = await openidiom.ask('When does the Acme renewal close?');
    expect(provider.requests).toHaveLength(2);
    expect(r.decisions.map((d) => d.rule)).toEqual(['go.ok', 'page.changed', 'quote.verified', 'say.ok']);
    expect(r.said).toEqual(['The Acme renewal closes January 15, 2027.']);
    expect(adapter.marks.map((m) => m.text)).toEqual(['Closes January 15, 2027']);
  });

  it('does not say a figure with nothing marked when the page has changed', async () => {
    const { provider, openidiom } = aheadOf((_req, call) =>
      call === 0 ? [{ do: 'go', page: 'deals' }, { do: 'say', text: 'It closes January 9, 2027.' }] : [{ do: 'highlight', chunk: 'LD2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'It closes January 15, 2027.' }],
    (t) => t.replace('January 15, 2027', 'January 9, 2027'));
    expect((await openidiom.ask('When does the Acme renewal close?')).said).toEqual(['It closes January 15, 2027.']);
    expect(provider.requests).toHaveLength(2);
  });
});

describe('runner: the wider instant commands', () => {
  const SCRIPT: Script = [{ do: 'highlight', chunk: 'D2', quote: 'Closes January 15, 2027' }, { do: 'say', text: 'The Acme renewal closes January 15, 2027.' }];

  it('says the answer again, and marks it again on its own page, with no second model call', async () => {
    const { adapter, provider, openidiom } = setup({ script: SCRIPT });
    await openidiom.ask('When does the Acme renewal close?');
    expect(await openidiom.ask('say that again')).toMatchObject({ stop: 'instant', said: ['The Acme renewal closes January 15, 2027.'] });
    await openidiom.ask('clear');
    await openidiom.ask('open home');
    expect(adapter.marks).toEqual([]);
    expect(await openidiom.ask('show me again')).toMatchObject({ stop: 'instant', went: 1, pointed: ['D2'] });
    expect(adapter.page).toBe('deals');
    expect(adapter.marks.map((m) => m.text)).toEqual(['Closes January 15, 2027']);
    expect(provider.requests).toHaveLength(1);
  });

  it('will not mark again on a page that has since become private', async () => {
    const { adapter, openidiom } = setup({ script: SCRIPT });
    await openidiom.ask('When does the Acme renewal close?');
    await openidiom.ask('open home');
    openidiom.setPolicy({ ...app.policy, never_read: ['deals'] });
    const before = adapter.callsTo('highlight').length;
    await openidiom.ask('show me again');
    expect(adapter.callsTo('highlight')).toHaveLength(before);
    expect(adapter.page).toBe('home');
  });

  it('helps, and leaves "say that again" to the model when nothing was said', async () => {
    const { provider, openidiom } = setup({ script: [{ do: 'say', text: 'Nothing yet.' }] });
    expect(await openidiom.ask('what can I say?')).toMatchObject({ stop: 'instant', said: [L.help] });
    expect(provider.requests).toHaveLength(0);
    await openidiom.ask('say that again');
    expect(provider.requests).toHaveLength(1);
  });
});
