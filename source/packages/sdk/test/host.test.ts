/** What an app with an assistant of its own leans on: confirm(), the handoff, reads that know the ask, and its own name. */
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import { MAX_CONTROLS, buildPrompt, offlinePlan } from '../src/planner';
import { DEFAULT_POLICY } from '../src/policy';
import { DEFAULT_LINES, createOpenIdiom } from '../src/runner';
import { createMemoryAdapter, scriptedProvider } from '../src/testing';
import type { AppFixture, Script } from '../src/testing';
import { VERSION } from '../src/types';
import type { ConfirmRequest, ControlInfo, OpenIdiomEvents, OpenIdiomOptions, Policy, PolicyInput, Snapshot } from '../src/types';

const app = northbeam as unknown as AppFixture & { policy: Partial<Policy> };
const L = DEFAULT_LINES;

function setup(script: Script = [], options: Partial<OpenIdiomOptions> = {}, policy: PolicyInput = app.policy) {
  const adapter = createMemoryAdapter(app, { page: 'home' });
  const provider = scriptedProvider(script);
  const openidiom = createOpenIdiom({ adapter, provider, policy, ...options });
  const says: string[] = [];
  const approvals: OpenIdiomEvents['approval'][] = [];
  openidiom.on('say', (s) => says.push(s.text));
  openidiom.on('approval', (a) => approvals.push(a));
  const trail = async (type: string) => (await openidiom.trail.entries()).filter((e) => e.type === type).map((e) => e.data);
  return { adapter, provider, openidiom, says, approvals, trail };
}

const request = (over: Partial<ConfirmRequest<string>> = {}): ConfirmRequest<string> & { ran: number } => {
  const r = {
    ran: 0,
    title: 'Send the grant letter?',
    rows: [{ label: 'To', value: 'Dana Okafor' }, { label: 'Amount', value: '$48,000' }],
    confirmLabel: 'Send letter',
    run: () => {
      r.ran++;
      return 'sent-1';
    },
    ...over,
  };
  return r;
};

/** Lets the promises that are already settled run. */
const settle = () => new Promise<void>((done) => setTimeout(done, 5));

afterEach(() => vi.restoreAllMocks());

describe('confirm()', () => {
  it('shows the card, runs once after a click, and resolves with the result', async () => {
    const { openidiom, approvals, trail } = setup();
    const r = request();
    const done = openidiom.confirm(r);
    expect(openidiom.pending).toMatchObject({ kind: 'confirm', target: 'confirm', by: 'openidiom', title: 'Send the grant letter?', detail: 'To: Dana Okafor\nAmount: $48,000', confirmLabel: 'Send letter', clickOnly: false });
    await settle();
    expect(r.ran).toBe(0);
    const id = openidiom.pending!.id;
    await openidiom.decide(true, 'click');
    expect(await done).toEqual({ outcome: 'approved', result: 'sent-1' });
    expect(r.ran).toBe(1);
    expect(approvals.at(-1)).toEqual({ card: null, closed: { id, target: 'confirm', outcome: 'approved' } });
    expect((await trail('approval')).map((d) => d.decision)).toEqual(['asked', 'approved']);
    expect(await trail('ran')).toHaveLength(1);
    expect((await openidiom.trail.verify()).ok).toBe(true);
  });

  it('resolves declined, and dropped when a new ask or the signal takes the card away, and runs nothing', async () => {
    const { openidiom, says } = setup([{ do: 'say', text: 'Hello.' }]);
    const r = request({ noLine: 'Not sent.' });
    let done = openidiom.confirm(r);
    await openidiom.decide(false, 'click');
    expect(await done).toEqual({ outcome: 'declined' });
    expect(says).toContain('Not sent.');

    done = openidiom.confirm(r);
    await openidiom.ask('What closes in January?');
    expect(await done).toEqual({ outcome: 'dropped' });

    const stop = new AbortController();
    done = openidiom.confirm(request({ signal: stop.signal }));
    stop.abort();
    expect(await done).toEqual({ outcome: 'dropped' });
    expect(openidiom.pending).toBeNull();
    expect(await openidiom.confirm(request({ signal: stop.signal }))).toEqual({ outcome: 'dropped' });
    expect(r.ran).toBe(0);
  });

  it('follows the policy: never, show mode, off, click only, and one card at a time', async () => {
    const never = setup();
    expect(await never.openidiom.confirm(request({ id: 'mail-all', intent: 'bulk-email' }))).toMatchObject({ outcome: 'blocked', rule: 'policy.never' });
    expect(await setup([], {}, { ...app.policy, mode: 'show' } as PolicyInput).openidiom.confirm(request())).toMatchObject({ outcome: 'blocked', rule: 'policy.verb' });
    expect(await setup([], {}, { ...app.policy, enabled: false } as PolicyInput).openidiom.confirm(request())).toMatchObject({ outcome: 'blocked', rule: 'policy.off' });
    expect(await never.openidiom.confirm(request({ title: '' }))).toMatchObject({ outcome: 'blocked', rule: 'confirm.empty' });

    const { openidiom } = setup();
    const r = request({ intent: 'send' });
    const done = openidiom.confirm(r);
    expect(openidiom.pending?.clickOnly).toBe(true);
    expect(await openidiom.confirm(request())).toMatchObject({ outcome: 'blocked', rule: 'approval.busy' });
    await openidiom.decide(true, 'word');
    await openidiom.decide(true, 'click', { byCode: true });
    await settle();
    expect(r.ran).toBe(0);
    await openidiom.decide(true, 'click');
    expect((await done).outcome).toBe('approved');
  });

  it('is dropped when the policy forbids it while the card is open', async () => {
    const { openidiom } = setup();
    const r = request({ id: 'letter' });
    const done = openidiom.confirm(r);
    openidiom.setPolicy({ ...app.policy, never: ['letter'] } as PolicyInput);
    await openidiom.decide(true, 'click');
    expect(await done).toEqual({ outcome: 'dropped' });
    expect(r.ran).toBe(0);
  });

  it('resolves failed when run throws, and says so', async () => {
    const { openidiom, says } = setup();
    const error = new Error('The mail server is down.');
    const done = openidiom.confirm(request({ run: () => Promise.reject(error) }));
    await openidiom.decide(true, 'click');
    expect(await done).toEqual({ outcome: 'failed', error });
    expect(says).toContain(L.failed);
  });

  it('says how much of a long list the card does not show', () => {
    const { openidiom } = setup();
    void openidiom.confirm(request({ rows: Array.from({ length: 30 }, (_, i) => ({ label: `Row ${i}`, value: 'v'.repeat(400) })) }));
    const shown = openidiom.pending!.detail.split('\n');
    expect(shown).toHaveLength(13);
    expect(shown[0]!.endsWith('\u2026')).toBe(true);
    expect(shown[12]).toBe('And 18 more, not shown here');
  });

  it('links the decision of a press to how its card ended', async () => {
    const { openidiom, adapter, approvals } = setup();
    adapter.setValue('acme-note', 'Call Dana');
    const d = await openidiom.perform({ do: 'press', control: 'acme-save' });
    expect(d.verdict).toBe('ask');
    expect(d.card).toBe(openidiom.pending?.id);
    await openidiom.decide(false, 'click');
    expect(approvals.at(-1)?.closed).toEqual({ id: d.card, target: 'acme-save', outcome: 'declined' });
  });
});

describe('onUnanswered', () => {
  const NOT_HERE: Script = [{ do: 'say', text: 'The pages do not say.' }];

  it('says nothing when the app takes the ask', async () => {
    const onUnanswered = vi.fn(() => true);
    const { openidiom, says, trail } = setup(NOT_HERE, { onUnanswered });
    const r = await openidiom.ask('Who won the match last night?');
    expect(onUnanswered).toHaveBeenCalledWith('Who won the match last night?', { id: r.id, via: 'typed', page: 'home', said: 'The pages do not say.' });
    expect(says).toEqual([]);
    expect(r).toMatchObject({ handedOff: true, said: [] });
    expect((await trail('done')).at(-1)).toMatchObject({ handed_off: true });
  });

  it('says the line it held when the app does not, or when the app throws', async () => {
    const no = setup(NOT_HERE, { onUnanswered: () => false });
    expect((await no.openidiom.ask('Who won the match last night?')).handedOff).toBeUndefined();
    expect(no.says).toEqual(['The pages do not say.']);
    const broken = setup(NOT_HERE, { onUnanswered: () => { throw new Error('no'); } });
    await broken.openidiom.ask('Who won the match last night?');
    expect(broken.says).toEqual(['The pages do not say.']);
    const silent = setup([], { onUnanswered: () => false });
    await silent.openidiom.ask('Who won the match last night?');
    expect(silent.says).toEqual([L.notFound]);
  });

  it('is not called when something was shown, and the line is said after it', async () => {
    const onUnanswered = vi.fn(() => true);
    const { openidiom, says } = setup([{ do: 'say', text: 'Acme is worth $48,000.' }, { do: 'highlight', chunk: 'D2', quote: '$48,000' }], { onUnanswered });
    const r = await openidiom.ask('What is Acme worth?');
    expect(onUnanswered).not.toHaveBeenCalled();
    expect(says).toEqual(['Acme is worth $48,000.']);
    expect(r.verified).toBe(1);
  });

  it('is not called for what the policy refused, a failed model or an instant command', async () => {
    const onUnanswered = vi.fn(() => true);
    const { openidiom, says } = setup(NOT_HERE, { onUnanswered });
    await openidiom.ask('Open billing');
    await openidiom.ask('scroll down');
    expect(says).toContain('Billing is off limits here.');
    const off = setup(NOT_HERE, { onUnanswered }, { ...app.policy, enabled: false } as PolicyInput);
    await off.openidiom.ask('Who won?');
    const failing = setup([], { onUnanswered, offlineFallback: false, provider: { id: 'x', host: 'x.example', model: 'x', plan: () => Promise.reject(new Error('down')) } });
    await failing.openidiom.ask('Who won?');
    expect(onUnanswered).not.toHaveBeenCalled();
  });
});

describe('a page that is never read', () => {
  const policy = { ...app.policy, never_read: ['reports', 'billing'] } as PolicyInput;

  it('does not stop an ask that only has its name in it', async () => {
    const { openidiom, says, provider } = setup([{ do: 'highlight', chunk: 'D2', quote: '$48,000' }, { do: 'say', text: 'Acme, on Deals.' }], {}, policy);
    const r = await openidiom.ask('Which deal is missing its status reports?');
    expect(r.verified).toBe(1);
    expect(says).toEqual(['Acme, on Deals.']);
    expect(provider.requests).toHaveLength(1);
  });

  it('is named when the other pages did not answer, and an ask for it still stops before a model', async () => {
    const { openidiom, says, provider } = setup([{ do: 'say', text: 'I do not see that.' }], {}, policy);
    await openidiom.ask('Which deal is missing its status reports?');
    expect(says).toEqual([`${L.notFound} Reports is off limits here.`]);
    await openidiom.ask('What is in reports?');
    expect(says.at(-1)).toBe('Reports is off limits here.');
    expect(provider.requests).toHaveLength(1);
  });
});

describe('what the adapter and the model are told', () => {
  it('snapshot() gets the ask when a model is about to answer', async () => {
    const { openidiom, adapter } = setup([{ do: 'highlight', chunk: 'D2', quote: '$48,000' }]);
    await openidiom.ask('What is Acme worth?');
    expect(adapter.callsTo('snapshot')[0]!.args).toEqual([{ ask: 'What is Acme worth?', reason: 'ask' }]);
    await openidiom.perform({ do: 'go', page: 'deals' });
    expect(adapter.callsTo('snapshot').at(-1)!.args).toEqual([{ reason: 'check' }]);
  });

  const many = (n: number): ControlInfo[] =>
    Array.from({ length: n }, (_, i) => ({ id: `row-${i}-archive`, page: 'deals', kind: 'button', label: i === n - 1 ? 'Archive the Zephyr deal' : `Archive row ${i}`, about: '', risk: 'asks' }));
  const snap = (controls: ControlInfo[]): Snapshot => ({ page: 'deals', pages: [{ id: 'deals', name: 'Deals', about: '', loaded: true }], passages: [], controls });

  it('keeps the controls the ask is about when there are too many, and says how many were left out', () => {
    const policy = DEFAULT_POLICY;
    const built = buildPrompt({ ask: 'Archive Zephyr', snapshot: snap(many(60)), history: [], hop: 0 }, { policy });
    expect(built.sent.controlsLeftOut).toBe(60 - MAX_CONTROLS);
    expect(built.prompt.user).toContain('Archive the Zephyr deal');
    expect(built.prompt.user).toContain('more controls than fit');
    const few = buildPrompt({ ask: 'Archive Zephyr', snapshot: snap(many(3)), history: [], hop: 0 }, { policy });
    expect(few.sent.controlsLeftOut).toBe(0);
    expect(few.prompt.user).not.toContain('more controls than fit');
  });

  it('warns once in the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { openidiom, adapter, trail } = setup([{ do: 'highlight', chunk: 'D2', quote: '$48,000' }]);
    const read = adapter.snapshot.bind(adapter);
    adapter.snapshot = async (r) => ({ ...(await read(r)), controls: many(45) });
    await openidiom.ask('What is Acme worth?');
    await openidiom.ask('What is Acme worth?');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('5 controls did not fit');
    expect((await trail('model'))[0]).toMatchObject({ controls_left_out: 5 });
  });

  it('the keyword matcher marks the cell of a table row, not the row', () => {
    const s: Snapshot = { ...snap([]), passages: [{ id: 'D1', page: 'deals', text: 'Name: NIH | Next action: IRB quote | Owner: Dana' }] };
    const quote = (ask: string) => (offlinePlan(s, ask) as { do: string; quote?: string }[]).find((l) => l.do === 'highlight')?.quote;
    expect(quote('What is the next action?')).toBe('Next action: IRB quote');
    s.passages[0]!.text = 'Paid: yes | Sent: yes | yes | yes';
    expect(s.passages[0]!.text).toContain(quote('Was it paid?')!);
  });
});

describe('the assistant\'s own name', () => {
  it('is in the lines and never "Open Idiom" in what the trail says', async () => {
    const { openidiom, says } = setup([], { name: 'the Brain' }, { ...app.policy, enabled: false } as PolicyInput);
    await openidiom.ask('Who won?');
    expect(says[0]).toContain('The Brain');
    expect(JSON.stringify([says, await openidiom.trail.entries()])).not.toContain('Open Idiom');
    const on = setup([{ do: 'press', control: 'nope' }, { do: 'approve' }, { do: 'press', control: 'contacts-email-all' }], { name: 'the Brain' });
    await on.openidiom.ask('Email everyone');
    expect(JSON.stringify([on.says, (await on.trail('action')).map((d) => d.reason)])).not.toContain('Open Idiom');
  });
});

it('every package says the version the code does', async () => {
  for (const file of ['packages/sdk', 'packages/server', 'packages/evals', 'packages/check', 'public']) {
    expect(JSON.parse(await readFile(new URL(`../../../${file}/package.json`, import.meta.url), 'utf8')).version, file).toBe(VERSION);
  }
  expect(await readFile(new URL('../../../skills/openidiom/SKILL.md', import.meta.url), 'utf8')).toContain(`version: "${VERSION}"`);
});
