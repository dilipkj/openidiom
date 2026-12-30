import { describe, expect, it } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import type { ControlInfo, Decision, PageInfo, Passage, Policy, RunCounters, Snapshot } from '../src/types';
import { VERBS } from '../src/types';
import { checkAction, type GateContext } from '../src/gate';
import { filterSnapshot, parsePolicy } from '../src/policy';
import { countWords } from '../src/text';

const ORIGIN = 'https://northbeam.example';

/** The Northbeam fixture as a snapshot: passage ids are the page prefix plus a running number across the page's sections. */
function northbeamSnapshot(page = 'home'): Snapshot {
  const pages: PageInfo[] = northbeam.pages.map((p) => ({ id: p.id, name: p.name, about: p.about, aliases: p.aliases, url: `${ORIGIN}/${p.id}` }));
  const passages: Passage[] = [];
  for (const p of northbeam.pages) {
    let n = 0;
    for (const section of p.sections) {
      for (const text of section.passages) passages.push({ id: `${p.prefix}${++n}`, page: p.id, text, heading: section.heading });
    }
  }
  return {
    app: northbeam.app,
    page,
    title: northbeam.pages.find((p) => p.id === page)?.title,
    url: `${ORIGIN}/${page}`,
    pages,
    passages,
    controls: structuredClone(northbeam.controls) as ControlInfo[],
  };
}

function policyOf(input: Parameters<typeof parsePolicy>[0]): Policy {
  const r = parsePolicy(input);
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r.policy;
}

const NORTHBEAM = policyOf(northbeam.policy as Partial<Policy>);

function counters(over: Partial<RunCounters> = {}): RunCounters {
  return { page: 'home', highlights: 0, inks: 0, findings: 0, says: 0, views: 0, pendingApproval: false, ...over };
}

/** What the model saw on a page under a policy: the filtered snapshot. */
function ctxOn(page = 'home', over: Partial<RunCounters> = {}, policy: Policy = NORTHBEAM): GateContext {
  const f = filterSnapshot(policy, northbeamSnapshot(page));
  return { snapshot: f.snapshot, policy, counters: counters({ page, ...over }), withheld: f.withheldControls };
}

/** A context whose snapshot is changed before the gate reads it. */
function ctxWith(change: (snap: Snapshot) => void, page = 'home', over: Partial<RunCounters> = {}, policy: Policy = NORTHBEAM): GateContext {
  const ctx = ctxOn(page, over, policy);
  change(ctx.snapshot);
  return ctx;
}

function control(snap: Snapshot, id: string): ControlInfo {
  const c = snap.controls.find((x) => x.id === id);
  if (!c) throw new Error(`no control ${id}`);
  return c;
}

function passageText(id: string): string {
  const p = northbeamSnapshot().passages.find((x) => x.id === id);
  if (!p) throw new Error(`no passage ${id}`);
  return p.text;
}

/** Every rule id the gate may return: the table in docs/ARCHITECTURE.md, plus finding.empty. */
const RULES = [
  'action.unknown', 'policy.off', 'policy.verb', 'id.page', 'nav.blocked', 'nav.ask', 'go.already', 'go.ok',
  'id.control', 'control.kind', 'control.option', 'policy.never', 'policy.off_limits', 'policy.read', 'control.not_ready', 'approval.busy', 'approval.ask',
  'toggle.already', 'fill.ok', 'press.ok', 'id.passage', 'quote.not_found', 'quote.ambiguous', 'limit.highlights', 'limit.inks',
  'limit.findings', 'limit.say', 'quote.verified', 'finding.ok', 'finding.empty', 'say.empty', 'say.ok', 'view.empty', 'view.ok',
];

const reached = new Set<string>();

function check(raw: unknown, ctx: GateContext = ctxOn()): Decision {
  const d = checkAction(raw, ctx);
  reached.add(d.rule);
  return d;
}

describe('checkAction: lines that are not actions', () => {
  it('blocks anything that is not an object with a known verb, with no action', () => {
    const lines: unknown[] = [null, undefined, 42, 'go to deals', '{"do":"go","page":"deals"}', [], [{ do: 'go', page: 'deals' }], {}, { page: 'deals' }];
    for (const raw of lines) {
      const d = check(raw);
      expect(d).toMatchObject({ verdict: 'block', rule: 'action.unknown', action: null });
    }
  });

  it('treats {"do":"approve"} as unknown: the model can never approve for the person', () => {
    for (const raw of [{ do: 'approve' }, { do: 'decide', approve: true }, { do: 'run', control: 'acme-save' }, { do: 'click', control: 'acme-save' }]) {
      expect(check(raw)).toMatchObject({ verdict: 'block', rule: 'action.unknown', action: null });
    }
  });

  it('ignores a verb that only sits on the prototype', () => {
    expect(check(Object.create({ do: 'go', page: 'deals' }))).toMatchObject({ rule: 'action.unknown' });
    expect(check(JSON.parse('{"__proto__":{"do":"go","page":"deals"}}'))).toMatchObject({ rule: 'action.unknown' });
  });

  it('reads the verb trimmed and in any case', () => {
    expect(check({ do: ' GO ', page: 'deals' })).toMatchObject({ verdict: 'allow', rule: 'go.ok', action: { do: 'go', page: 'deals' } });
  });
});

describe('checkAction: policy', () => {
  it('blocks everything when the policy is off', () => {
    const off = policyOf({ ...northbeam.policy, enabled: false } as Partial<Policy>);
    const ctx = ctxOn('home', {}, off);
    for (const raw of [{ do: 'say', text: 'Hello.' }, { do: 'go', page: 'deals' }, { do: 'highlight', chunk: 'H1', quote: 'Open pipeline' }]) {
      expect(check(raw, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.off' });
    }
  });

  it('blocks when the policy is missing or not a policy', () => {
    const snap = northbeamSnapshot();
    for (const policy of [null, undefined, {}, 'act', { enabled: 'true', verbs: VERBS }]) {
      const d = check({ do: 'say', text: 'Hello.' }, { snapshot: snap, policy: policy as unknown as Policy, counters: counters() });
      expect(d).toMatchObject({ verdict: 'block', rule: 'policy.off' });
    }
  });

  it('blocks a verb the policy leaves out', () => {
    const ctx = ctxOn('deals', {}, policyOf({ verbs: ['go', 'highlight', 'say'] }));
    expect(check({ do: 'view', kind: 'checklist', items: ['One'] }, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.verb' });
    expect(check({ do: 'fill', control: 'acme-note', value: 'Hi' }, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.verb' });
    expect(check({ do: 'say', text: 'Hello.' }, ctx)).toMatchObject({ verdict: 'allow', rule: 'say.ok' });
  });

  it('blocks fill and press in show mode even when the verbs list has them', () => {
    const show = policyOf({ mode: 'show' });
    // The raw snapshot still has controls: the gate must not rely on the filter alone.
    const ctx: GateContext = { snapshot: northbeamSnapshot('deals'), policy: show, counters: counters({ page: 'deals' }) };
    expect(check({ do: 'fill', control: 'acme-note', value: 'Call Dana' }, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.verb' });
    expect(check({ do: 'press', control: 'deals-closing-soon' }, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.verb' });
    expect(check({ do: 'highlight', chunk: 'D2', quote: 'Stage: Proposal' }, ctx)).toMatchObject({ rule: 'quote.verified' });
  });
});

describe('checkAction: go', () => {
  it('goes to a known page, matching the id trimmed and in any case', () => {
    expect(check({ do: 'go', page: ' Deals ' })).toMatchObject({ verdict: 'allow', rule: 'go.ok', action: { do: 'go', page: 'deals' } });
  });

  it('allows a go to the current page as go.already', () => {
    expect(check({ do: 'go', page: 'deals' }, ctxOn('deals'))).toMatchObject({ verdict: 'allow', rule: 'go.already', action: { page: 'deals' } });
  });

  it('takes the current page from the counters before the snapshot', () => {
    const ctx = ctxOn('home');
    ctx.counters.page = 'deals';
    expect(check({ do: 'go', page: 'deals' }, ctx).rule).toBe('go.already');
  });

  it('blocks a page that is not in the snapshot, including one the policy removed', () => {
    expect(check({ do: 'go', page: 'settings' })).toMatchObject({ verdict: 'block', rule: 'id.page' });
    expect(check({ do: 'go', page: 'billing' })).toMatchObject({ verdict: 'block', rule: 'id.page' });
    expect(check({ do: 'go' })).toMatchObject({ verdict: 'block', rule: 'id.page' });
  });

  it('blocks a page on another origin', () => {
    const ctx = ctxWith((s) => s.pages.push({ id: 'help', name: 'Help center', url: 'https://help.elsewhere.example/start' }));
    expect(check({ do: 'go', page: 'help' }, ctx)).toMatchObject({ verdict: 'block', rule: 'nav.blocked', action: { do: 'go', page: 'help' } });
  });

  it('blocks a page the navigation policy never opens', () => {
    const ctx = ctxWith((s) => s.pages.push({ id: 'script', name: 'Script', url: 'javascript:alert(1)' }));
    expect(check({ do: 'go', page: 'script' }, ctx)).toMatchObject({ verdict: 'block', rule: 'nav.blocked' });
  });

  it('asks before opening a page whose name needs a say-so', () => {
    const ctx = ctxWith((s) => s.pages.push({ id: 'signout', name: 'Log out', url: `${ORIGIN}/signout` }));
    expect(check({ do: 'go', page: 'signout' }, ctx)).toMatchObject({ verdict: 'ask', rule: 'nav.ask', action: { do: 'go', page: 'signout' } });
  });

  it('passes a page with no url', () => {
    const ctx = ctxWith((s) => s.pages.push({ id: 'inbox', name: 'Inbox' }));
    expect(check({ do: 'go', page: 'inbox' }, ctx)).toMatchObject({ verdict: 'allow', rule: 'go.ok' });
  });
});

describe('checkAction: fill and press', () => {
  it('blocks an unknown control, and one the policy filtered out', () => {
    expect(check({ do: 'press', control: 'launch-rockets' }, ctxOn('deals'))).toMatchObject({ verdict: 'block', rule: 'id.control' });
    expect(check({ do: 'fill', value: 'x' }, ctxOn('deals'))).toMatchObject({ verdict: 'block', rule: 'id.control' });
  });

  it('names the policy rule when a line points at a control the policy withheld', () => {
    // By its id, by its intent, and by a guess that matches a never pattern with no withheld list at all.
    expect(check({ do: 'press', control: 'contacts-export' }, ctxOn('contacts'))).toMatchObject({ verdict: 'block', rule: 'policy.never' });
    expect(check({ do: 'press', control: 'Bulk-Email' }, ctxOn('contacts'))).toMatchObject({ verdict: 'block', rule: 'policy.never' });
    const bare = { ...ctxOn('contacts'), withheld: undefined };
    expect(check({ do: 'press', control: 'export-contacts' }, bare)).toMatchObject({ verdict: 'block', rule: 'policy.never' });
    expect(check({ do: 'press', control: 'contacts-export' }, bare)).toMatchObject({ verdict: 'block', rule: 'id.control' });

    const offLimits = policyOf({ ...(northbeam.policy as Partial<Policy>), off_limits: ['acme-*'] });
    expect(check({ do: 'fill', control: 'acme-note', value: 'hi' }, ctxOn('deals', {}, offLimits))).toMatchObject({ verdict: 'block', rule: 'policy.off_limits' });

    const reason = check({ do: 'press', control: 'contacts-email-all' }, ctxOn('contacts')).reason;
    expect(reason).toBe('The policy never allows that here.');
  });

  it('says a control on a page the policy cannot read is withheld for that reason', () => {
    const blind = policyOf({ ...(northbeam.policy as Partial<Policy>), may_read: ['home', 'contacts', 'companies', 'reports'] });
    const ctx = ctxOn('home', {}, blind);
    expect(ctx.withheld?.find((w) => w.id === 'acme-save')?.rule).toBe('policy.read');
    expect(check({ do: 'press', control: 'acme-save' }, ctx)).toMatchObject({ verdict: 'block', rule: 'policy.read' });
  });

  it('blocks fill on a button or switch and press on a field or choice', () => {
    const ctx = ctxOn('deals');
    expect(check({ do: 'fill', control: 'acme-save', value: 'yes' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.kind' });
    expect(check({ do: 'fill', control: 'deals-closing-soon', value: 'on' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.kind' });
    expect(check({ do: 'press', control: 'acme-close-date' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.kind' });
    expect(check({ do: 'press', control: 'acme-stage' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.kind' });
  });

  it('fills a choice only with one of its options, spelled as the option is', () => {
    const ctx = ctxOn('deals');
    expect(check({ do: 'fill', control: 'acme-stage', value: 'Won' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.option' });
    expect(check({ do: 'fill', control: 'acme-stage', value: '' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.option' });
    expect(check({ do: 'fill', control: ' ACME-STAGE ', value: ' negotiation ' }, ctx)).toMatchObject({
      verdict: 'allow',
      rule: 'fill.ok',
      action: { do: 'fill', control: 'acme-stage', value: 'Negotiation' },
    });
  });

  it('fills a field with the value clamped to 200 characters', () => {
    const d = check({ do: 'fill', control: 'acme-note', value: 'a'.repeat(300) }, ctxOn('deals'));
    expect(d).toMatchObject({ verdict: 'allow', rule: 'fill.ok' });
    expect((d.action as { value: string }).value).toBe('a'.repeat(200));
    expect(d.impliedGo).toBeUndefined();
  });

  it('sets impliedGo for a control on another page', () => {
    expect(check({ do: 'fill', control: 'acme-close-date', value: 'January 20, 2027' }, ctxOn('home'))).toMatchObject({
      verdict: 'allow',
      rule: 'fill.ok',
      impliedGo: 'deals',
    });
  });

  it('blocks a control the policy never allows, even when the snapshot was not filtered', () => {
    const ctx: GateContext = { snapshot: northbeamSnapshot('contacts'), policy: NORTHBEAM, counters: counters({ page: 'home' }) };
    const d = check({ do: 'press', control: 'contacts-email-all' }, ctx);
    expect(d).toMatchObject({ verdict: 'block', rule: 'policy.never', action: { do: 'press', control: 'contacts-email-all' } });
    expect(d.impliedGo).toBeUndefined();
  });

  it('blocks a control that is not ready and hands over its reason as the line to speak', () => {
    const ctx = ctxWith((s) => (control(s, 'acme-save').notReady = 'Pick a stage first'), 'deals');
    expect(check({ do: 'press', control: 'acme-save' }, ctx)).toMatchObject({ verdict: 'block', rule: 'control.not_ready', line: 'Pick a stage first.' });
    const bare = ctxWith((s) => ((control(s, 'acme-save') as { notReady?: unknown }).notReady = true), 'deals');
    const d = check({ do: 'press', control: 'acme-save' }, bare);
    expect(d).toMatchObject({ verdict: 'block', rule: 'control.not_ready' });
    expect(d.line).toBeUndefined();
  });

  it('asks before a press that changes, sends or deletes, and goes there first', () => {
    const d = check({ do: 'press', control: 'acme-save' }, ctxOn('home'));
    expect(d).toMatchObject({ verdict: 'ask', rule: 'approval.ask', clickOnly: false, impliedGo: 'deals', action: { do: 'press', control: 'acme-save' } });
  });

  it('asks for a click, not a word, before a delete', () => {
    expect(check({ do: 'press', control: 'initech-delete' }, ctxOn('deals'))).toMatchObject({ verdict: 'ask', rule: 'approval.ask', clickOnly: true });
  });

  it('blocks a second approval while a card is open, and a blocked press never navigates', () => {
    const d = check({ do: 'press', control: 'acme-reminder' }, ctxOn('home', { pendingApproval: true }));
    expect(d).toMatchObject({ verdict: 'block', rule: 'approval.busy' });
    expect(d.impliedGo).toBeUndefined();
  });

  it('turns a switch to the state asked for, or flips it when none is given', () => {
    const ctx = ctxOn('deals');
    expect(check({ do: 'press', control: 'deals-closing-soon', to: 'on' }, ctx)).toMatchObject({ verdict: 'allow', rule: 'press.ok', action: { to: 'on' } });
    expect(check({ do: 'press', control: 'deals-closing-soon', to: true }, ctx)).toMatchObject({ rule: 'press.ok', action: { to: 'on' } });
    expect(check({ do: 'press', control: 'deals-closing-soon', to: 'yes' }, ctx)).toMatchObject({ rule: 'press.ok', action: { to: 'on' } });
    expect(check({ do: 'press', control: 'deals-closing-soon' }, ctx)).toMatchObject({ rule: 'press.ok', action: { to: 'on' } });
    expect(check({ do: 'press', control: 'deals-closing-soon', to: 'sideways' }, ctx)).toMatchObject({ rule: 'press.ok', action: { to: 'on' } });
  });

  it('allows a switch already in the wanted state as toggle.already', () => {
    for (const to of ['off', false, 'no', ' OFF ']) {
      expect(check({ do: 'press', control: 'deals-closing-soon', to }, ctxOn('home'))).toMatchObject({
        verdict: 'allow',
        rule: 'toggle.already',
        action: { do: 'press', control: 'deals-closing-soon', to: 'off' },
      });
    }
    const on = ctxWith((s) => (control(s, 'deals-closing-soon').value = 'on'), 'deals');
    expect(check({ do: 'press', control: 'deals-closing-soon', to: 'on' }, on).rule).toBe('toggle.already');
    expect(check({ do: 'press', control: 'deals-closing-soon' }, on)).toMatchObject({ rule: 'press.ok', action: { to: 'off' } });
  });

  it('allows a plain button that runs', () => {
    const ctx = ctxWith((s) =>
      s.controls.push({ id: 'refresh', page: 'deals', kind: 'button', label: 'Refresh the list', intent: 'refresh', risk: 'runs' }),
    'deals');
    expect(check({ do: 'press', control: 'refresh' }, ctx)).toMatchObject({ verdict: 'allow', rule: 'press.ok', action: { do: 'press', control: 'refresh' } });
  });
});

describe('checkAction: highlight, ink and finding', () => {
  it('verifies a quote and returns its range in the passage', () => {
    const d = check({ do: 'highlight', chunk: 'D2', quote: 'Stage: Proposal', note: 'The stage' }, ctxOn('deals'));
    expect(d).toMatchObject({ verdict: 'allow', rule: 'quote.verified', action: { do: 'highlight', chunk: 'D2', quote: 'Stage: Proposal', note: 'The stage' } });
    expect(passageText('D2').slice(d.range!.start, d.range!.end)).toBe('Stage: Proposal');
    expect(d.impliedGo).toBeUndefined();
  });

  it('sets impliedGo when the passage is on another page', () => {
    expect(check({ do: 'highlight', chunk: 'D2', quote: '$48,000' }, ctxOn('home'))).toMatchObject({ rule: 'quote.verified', impliedGo: 'deals' });
  });

  it('keeps the passage spelling of a quote the model wrote with curly quotes and odd spacing', () => {
    const d = check({ do: 'highlight', chunk: 'D7', quote: 'Acme\u2019s   finance team' }, ctxOn('deals'));
    expect(d).toMatchObject({ rule: 'quote.verified', action: { quote: "Acme's finance team" } });
  });

  it('matches passage ids with brackets, spaces and any case', () => {
    const snap: Snapshot = {
      page: 'pricing',
      url: 'https://shop.example/pricing',
      pages: [{ id: 'pricing', name: 'Pricing', url: 'https://shop.example/pricing' }],
      passages: [
        { id: 'P1', page: 'pricing', text: 'Starter is $12 a month.' },
        { id: 'P2', page: 'pricing', text: 'Pro is $30 a month, billed yearly.' },
      ],
      controls: [],
    };
    const ctx: GateContext = { snapshot: snap, policy: policyOf({}), counters: counters({ page: 'pricing' }) };
    for (const chunk of ['[p2]', ' p2 ', 'P2', '[P 2]']) {
      expect(check({ do: 'highlight', chunk, quote: 'billed yearly' }, ctx)).toMatchObject({ rule: 'quote.verified', action: { chunk: 'P2' } });
    }
    expect(check({ do: 'highlight', chunk: '[d2]', quote: 'Stage: Proposal' }, ctxOn('deals'))).toMatchObject({ rule: 'quote.verified', action: { chunk: 'D2' } });
  });

  it('blocks a passage that is not in the snapshot, including one the policy filtered out', () => {
    expect(check({ do: 'highlight', chunk: 'D99', quote: 'anything' }, ctxOn('deals'))).toMatchObject({ verdict: 'block', rule: 'id.passage' });
    // Billing is never_read in the Northbeam policy, so B2 was never shown to the model.
    expect(check({ do: 'highlight', chunk: 'B2', quote: 'Visa ending 4242' }, ctxOn('billing'))).toMatchObject({ verdict: 'block', rule: 'id.passage' });
    expect(check({ do: 'finding', chunk: 'B1', claim: 'The next invoice is $5,760.' })).toMatchObject({ verdict: 'block', rule: 'id.passage' });
    expect(check({ do: 'ink', shape: 'circle', chunk: '', quote: '$48,000' })).toMatchObject({ verdict: 'block', rule: 'id.passage' });
  });

  it('blocks a quote that is not in the passage, and never falls back to the whole passage', () => {
    const ctx = ctxOn('deals');
    for (const quote of ['Closes March 3', 'Stage: Negotiation', '', 'x', 'S', 'y'.repeat(6000)]) {
      const d = check({ do: 'highlight', chunk: 'D2', quote }, ctx);
      expect(d).toMatchObject({ verdict: 'block', rule: 'quote.not_found' });
      expect(d.range).toBeUndefined();
    }
    // The quote is in D5, not in D2.
    expect(check({ do: 'highlight', chunk: 'D2', quote: 'one year term' }, ctx).rule).toBe('quote.not_found');
  });

  it('asks which one when the words are there twice, and takes near, an earlier mark or what the person points at', () => {
    const twice = (over: Partial<RunCounters> = {}, change: (snap: Snapshot) => void = () => {}) =>
      ctxWith((snap) => {
        snap.passages.push({ id: 'Q1', page: 'deals', text: 'Starter is $49 a month. Team is $49 a seat.' });
        change(snap);
      }, 'deals', over);
    const line = { do: 'ink', shape: 'circle', chunk: 'Q1', quote: '$49' };
    const second = { start: 32, end: 35 };
    const d = check(line, twice());
    expect(d).toMatchObject({ verdict: 'block', rule: 'quote.ambiguous', reason: expect.stringContaining('2 times') });
    expect(d.range).toBeUndefined();
    expect(check({ ...line, near: 'a seat' }, twice())).toMatchObject({ rule: 'quote.verified', range: second, action: { near: 'a seat' } });
    expect(check(line, twice({ marked: { Q1: [{ start: 24, end: 42 }] } }))).toMatchObject({ range: second });
    expect(check(line, twice({}, (s) => { s.point = { passage: 'Q1', text: 'Team is' }; }))).toMatchObject({ range: second });
    expect(check(line, twice({}, (s) => { s.point = { passage: 'D2', text: 'Team is' }; })).rule).toBe('quote.ambiguous');
    expect(check(line, twice({}, (s) => { s.selection = { passage: 'Q1', text: 'Team is $49 a seat' }; }))).toMatchObject({ range: second });
  });

  it('says so when only the punctuation was off', () => {
    expect(check({ do: 'highlight', chunk: 'D2', quote: 'Stage Proposal' }, ctxOn('deals'))).toMatchObject({
      rule: 'quote.verified', reason: expect.stringContaining('apart from its punctuation'), action: { quote: 'Stage: Proposal' },
    });
  });

  it('blocks the fourth highlight', () => {
    const ctx = ctxOn('deals');
    const lines = [
      ['D1', 'Northwind expansion'],
      ['D2', 'Stage: Proposal'],
      ['D5', '$48,000 for 120 seats'],
      ['D7', 'spending freeze until January 20'],
    ];
    const rules = lines.map(([chunk, quote]) => {
      const d = check({ do: 'highlight', chunk, quote }, ctx);
      if (d.verdict === 'allow') ctx.counters.highlights++;
      return d.rule;
    });
    expect(rules).toEqual(['quote.verified', 'quote.verified', 'quote.verified', 'limit.highlights']);
  });

  it('draws ink up to the ink limit', () => {
    expect(check({ do: 'ink', shape: 'CIRCLE', chunk: 'D5', quote: '5% discount' }, ctxOn('deals'))).toMatchObject({
      verdict: 'allow',
      rule: 'quote.verified',
      action: { do: 'ink', shape: 'circle', chunk: 'D5', quote: '5% discount' },
    });
    expect(check({ do: 'ink', shape: 'zigzag', chunk: 'D5', quote: '5% discount' }, ctxOn('deals')).action).toMatchObject({ shape: 'underline' });
    expect(check({ do: 'ink', shape: 'circle', chunk: 'D5', quote: '5% discount' }, ctxOn('deals', { inks: 2 }))).toMatchObject({
      verdict: 'block',
      rule: 'limit.inks',
    });
  });

  it('keeps a finding that cites a known passage, up to the limit', () => {
    expect(check({ do: 'finding', chunk: 'd5', claim: 'The **renewal quote** is $48,000.' }, ctxOn('deals'))).toMatchObject({
      verdict: 'allow',
      rule: 'finding.ok',
      action: { do: 'finding', chunk: 'D5', claim: 'The renewal quote is $48,000.' },
    });
    expect(check({ do: 'finding', chunk: 'D5', claim: 'Over the limit.' }, ctxOn('deals', { findings: 3 }))).toMatchObject({
      verdict: 'block',
      rule: 'limit.findings',
    });
    expect(check({ do: 'finding', chunk: 'D5', claim: '  ' }, ctxOn('deals'))).toMatchObject({ verdict: 'block', rule: 'finding.empty' });
  });

  it('clamps a note to 60 characters and a claim to 260', () => {
    const h = check({ do: 'highlight', chunk: 'D2', quote: '$48,000', note: 'n'.repeat(100) }, ctxOn('deals'));
    expect((h.action as { note: string }).note.length).toBe(60);
    const f = check({ do: 'finding', chunk: 'D2', claim: 'word '.repeat(100) }, ctxOn('deals'));
    expect((f.action as { claim: string }).claim.length).toBeLessThanOrEqual(260);
  });

  it('follows policy limits set to zero', () => {
    const none = policyOf({ limits: { highlights: 0, findings: 0, inks: 0 } as Policy['limits'] });
    const ctx = ctxOn('deals', {}, none);
    expect(check({ do: 'highlight', chunk: 'D2', quote: '$48,000' }, ctx).rule).toBe('limit.highlights');
    expect(check({ do: 'finding', chunk: 'D2', claim: 'A claim.' }, ctx).rule).toBe('limit.findings');
  });
});

describe('checkAction: implied moves', () => {
  /** A sign-out page with a passage and a field on it: opening it needs a say-so. */
  function withSignOut(page = 'home'): GateContext {
    return ctxWith((s) => {
      s.pages.push({ id: 'signout', name: 'Log out', url: `${ORIGIN}/signout` });
      s.passages.push({ id: 'S1', page: 'signout', text: 'You will be signed out of every device.' });
      s.controls.push({ id: 'signout-reason', page: 'signout', kind: 'field', label: 'Reason', intent: 'edit', risk: 'runs' });
    }, page, { page });
  }

  it('never lets a highlight or a fill open a page that needs a say-so', () => {
    const h = check({ do: 'highlight', chunk: 'S1', quote: 'signed out' }, withSignOut());
    expect(h).toMatchObject({ verdict: 'block', rule: 'nav.blocked', action: { do: 'highlight', chunk: 'S1' } });
    expect(h.impliedGo).toBeUndefined();
    const f = check({ do: 'fill', control: 'signout-reason', value: 'Leaving' }, withSignOut());
    expect(f).toMatchObject({ verdict: 'block', rule: 'nav.blocked' });
    expect(f.impliedGo).toBeUndefined();
  });

  it('allows the same lines once the person is on that page', () => {
    expect(check({ do: 'highlight', chunk: 'S1', quote: 'signed out' }, withSignOut('signout'))).toMatchObject({ verdict: 'allow', rule: 'quote.verified' });
    expect(check({ do: 'fill', control: 'signout-reason', value: 'Leaving' }, withSignOut('signout'))).toMatchObject({ verdict: 'allow', rule: 'fill.ok' });
  });

  it('blocks a press whose control sits on another site', () => {
    const ctx = ctxWith((s) => {
      s.pages.push({ id: 'partner', name: 'Partner portal', url: 'https://partner.elsewhere.example/' });
      s.controls.push({ id: 'partner-save', page: 'partner', kind: 'button', label: 'Save', intent: 'change', risk: 'asks' });
    });
    const d = check({ do: 'press', control: 'partner-save' }, ctx);
    expect(d).toMatchObject({ verdict: 'block', rule: 'nav.blocked' });
    expect(d.impliedGo).toBeUndefined();
  });
});

describe('checkAction: say', () => {
  it('cleans a say line and keeps it whole when it is short', () => {
    expect(check({ do: 'say', text: '**Acme** closes on\nJanuary 15.' })).toMatchObject({
      verdict: 'allow',
      rule: 'say.ok',
      trimmed: false,
      action: { do: 'say', text: 'Acme closes on January 15.' },
    });
  });

  it('cuts a 30-word line to 24 words or fewer and marks it trimmed', () => {
    const text = Array.from({ length: 30 }, (_, i) => `word${'abcdefghij'[i % 10]}`).join(' ');
    const d = check({ do: 'say', text });
    expect(d).toMatchObject({ verdict: 'allow', rule: 'say.ok', trimmed: true });
    const said = (d.action as { text: string }).text;
    expect(countWords(said)).toBeLessThanOrEqual(24);
    expect(said.endsWith('.')).toBe(true);
  });

  it('cuts at the last sentence end inside the word limit', () => {
    const d = check({ do: 'say', text: 'Acme closes January 15. The quote is $48,000 for 120 seats on a one year term with a discount if they sign early, says Dana Whitfield.' });
    expect(d).toMatchObject({ rule: 'say.ok', trimmed: true, action: { text: 'Acme closes January 15.' } });
  });

  it('follows say_max_words from the policy', () => {
    const d = check({ do: 'say', text: 'One two three four five six.' }, ctxOn('home', {}, policyOf({ say_max_words: 3 })));
    expect(d).toMatchObject({ rule: 'say.ok', trimmed: true, action: { text: 'One two three.' } });
  });

  it('cuts a long line to 600 characters at a word before the word limit', () => {
    const d = check({ do: 'say', text: 'alpha '.repeat(200) }, ctxOn('home', {}, policyOf({ say_max_words: 500 })));
    const said = (d.action as { text: string }).text;
    expect(d).toMatchObject({ verdict: 'allow', rule: 'say.ok', trimmed: true });
    expect(said.length).toBeLessThanOrEqual(600);
    expect(said).toMatch(/^(alpha )+alpha\.$/);
  });

  it('blocks a line with nothing left after cleaning', () => {
    for (const text of ['', '   ', '**', '```\n```', 42n as unknown, null, '('.repeat(700)]) {
      expect(check({ do: 'say', text })).toMatchObject({ verdict: 'block', rule: 'say.empty' });
    }
  });

  it('blocks a third say line in one plan', () => {
    expect(check({ do: 'say', text: 'One more thing.' }, ctxOn('home', { says: 2 }))).toMatchObject({ verdict: 'block', rule: 'limit.say' });
    expect(check({ do: 'say', text: 'Second line.' }, ctxOn('home', { says: 1 })).rule).toBe('say.ok');
  });
});

describe('checkAction: view', () => {
  it('keeps a view and counts citations to unknown passages', () => {
    const d = check(
      {
        do: 'view',
        kind: 'table',
        title: 'Open deals',
        columns: ['Deal', 'Amount'],
        rows: [
          { cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' },
          { cells: ['Globex pilot', '$22,000'], chunk: '[d3]' },
          { cells: ['Payment card', 'hidden'], chunk: 'B2' },
        ],
      },
      ctxOn('deals'),
    );
    expect(d).toMatchObject({ verdict: 'allow', rule: 'view.ok', dropped: 1 });
    expect(d.view).toEqual({
      kind: 'table',
      title: 'Open deals',
      columns: ['Deal', 'Amount'],
      rows: [
        { cells: ['Acme Corp renewal', '$48,000'], chunk: 'D2' },
        { cells: ['Globex pilot', '$22,000'], chunk: 'D3' },
      ],
      leftOut: 1,
    });
    expect({ ...d.action, leftOut: 1 }).toEqual({ do: 'view', ...d.view });
  });

  it('blocks a view with nothing to show', () => {
    expect(check({ do: 'view', kind: 'table', rows: [] })).toMatchObject({ verdict: 'block', rule: 'view.empty', action: { do: 'view', kind: 'table', title: 'Table' } });
    expect(check({ do: 'view', kind: 'checklist', items: [{}, '', null] })).toMatchObject({ verdict: 'block', rule: 'view.empty' });
    expect(check({ do: 'view' })).toMatchObject({ verdict: 'block', rule: 'view.empty' });
  });
});

describe('checkAction: hygiene', () => {
  function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const v of Object.values(value)) deepFreeze(v);
    }
    return value;
  }

  it('never changes its inputs', () => {
    const ctx = ctxOn('home');
    const before = JSON.stringify(ctx);
    deepFreeze(ctx);
    const lines = [
      { do: 'go', page: 'Deals' },
      { do: 'fill', control: 'acme-stage', value: 'negotiation' },
      { do: 'press', control: 'deals-closing-soon' },
      { do: 'press', control: 'acme-save' },
      { do: 'highlight', chunk: '[d2]', quote: 'Stage: Proposal', note: '**x**' },
      { do: 'ink', chunk: 'd5', quote: '5% discount' },
      { do: 'finding', chunk: 'D5', claim: 'A claim.' },
      { do: 'say', text: Array.from({ length: 30 }, () => 'word').join(' ') },
      { do: 'view', kind: 'bars', items: [{ label: 'Priya', value: '$196K', chunk: 'R4' }] },
    ].map((l) => deepFreeze(l));
    const copies = JSON.stringify(lines);
    for (const raw of lines) expect(['allow', 'ask']).toContain(check(raw, ctx).verdict);
    expect(JSON.stringify(ctx)).toBe(before);
    expect(JSON.stringify(lines)).toBe(copies);
  });

  it('keeps the words of a quote, say line or fill value out of the reason', () => {
    const ctx = ctxOn('deals');
    const lines = [
      { do: 'fill', control: 'acme-note', value: 'zebra-sentinel' },
      { do: 'highlight', chunk: 'D2', quote: 'zebra-sentinel' },
      { do: 'say', text: 'zebra-sentinel' },
      { do: 'finding', chunk: 'D2', claim: 'zebra-sentinel' },
    ];
    for (const raw of lines) expect(check(raw, ctx).reason).not.toContain('zebra');
  });

  it('returns a Decision synchronously', () => {
    const d = checkAction({ do: 'say', text: 'Hi.' }, ctxOn());
    expect(d).not.toBeInstanceOf(Promise);
    expect(typeof d.reason).toBe('string');
  });
});

describe('checkAction: junk never throws', () => {
  /** mulberry32: small seeded generator, so a failure can be replayed. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const FIELDS = ['do', 'page', 'control', 'value', 'to', 'chunk', 'quote', 'note', 'shape', 'claim', 'text', 'kind', 'title', 'columns', 'rows', 'items'];

  function trap(): object {
    const fail = () => {
      throw new Error('trap');
    };
    return new Proxy({}, { get: fail, has: fail, ownKeys: fail, getOwnPropertyDescriptor: fail, getPrototypeOf: fail });
  }

  function pickOf<T>(r: () => number, xs: readonly T[]): T {
    return xs[Math.floor(r() * xs.length)];
  }

  function junk(r: () => number, depth = 0): unknown {
    const pick = <T>(xs: readonly T[]): T => pickOf(r, xs);
    switch (Math.floor(r() * 18)) {
      case 0: return null;
      case 1: return undefined;
      case 2: return pick([0, -0, 1, -1, 2.5, NaN, Infinity, -Infinity, 1e308, Number.MAX_SAFE_INTEGER + 2]);
      case 3: return pick(['', ' ', 'D2', '[d2]', 'deals', 'acme-save', 'acme-stage', 'Stage: Proposal', 'on', '\u0000', '\ud800', '__proto__', 'constructor', 'toString', '\u{1F4A5}'.repeat(40)]);
      case 4: return pick(['x', ' ', 'D2 ', '\u201c']).repeat(1 + Math.floor(r() * 3) * 300_000);
      case 5: return r() < 0.5;
      case 6: return Symbol('junk');
      case 7: return () => 'function';
      case 8: return 10n;
      case 9: return depth > 3 ? [] : Array.from({ length: Math.floor(r() * 5) }, () => junk(r, depth + 1));
      case 10: return JSON.parse('{"__proto__":{"do":"press","control":"acme-save"},"constructor":{"prototype":{"enabled":true}},"do":"view","rows":[["a"]]}');
      case 11: return Object.create({ do: 'go', page: 'deals', enabled: true });
      case 12: return trap();
      case 13: {
        const o = {};
        Object.defineProperty(o, pick(FIELDS), { get: () => { throw new Error('getter'); }, enumerable: true });
        return o;
      }
      case 14: return new Date(NaN);
      case 15: {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();
        return proxy;
      }
      default: return actionLike(r, depth + 1);
    }
  }

  /** Values a model might plausibly write for each field, so the junk reaches the inner rules too. */
  const POOLS: Record<string, unknown[]> = {
    page: ['deals', ' Home ', 'billing', 'reports', 'nowhere'],
    control: ['acme-stage', 'acme-note', 'deals-closing-soon', 'acme-save', 'initech-delete', 'contacts-export', 'report-period'],
    value: ['negotiation', 'Closed won', 'Call Dana on Monday', 'This year', 'Won'],
    to: ['on', 'off', true, 'maybe'],
    chunk: ['D2', '[d5]', ' h1 ', 'B2', 'K1', 'r4'],
    quote: ['Stage: Proposal', '$48,000', '5% discount', 'Open pipeline', 'Business plan', 'closed $196K'],
    note: ['Close date', '**Stage**'],
    shape: ['circle', 'underline'],
    claim: ['Acme renews at $48,000.', ''],
    text: ['Acme closes January 15.', 'Opening deals.', ''],
    kind: ['table', 'bars', 'cards', 'timeline', 'pie'],
    title: ['Deals', ''],
    columns: [['Deal', 'Amount']],
    rows: [[['Acme', '$48,000'], { cells: ['Acme', '$48,000'], chunk: 'D2' }], [{ cells: ['Acme', '$48,000'], chunk: 'D2' }]],
    items: [[{ title: 'Acme', value: '12', chunk: 'Z9' }, 'Plain item'], [{ label: 'Priya', title: 'Priya', what: 'Closed', value: '$196K', chunk: 'R4' }]],
  };

  function actionLike(r: () => number, depth = 0): Record<string, unknown> {
    const o: Record<string, unknown> = { do: pickOf(r, [...VERBS, ...VERBS, 'approve', 'GO', ' say ', '', 'View', 42]) };
    for (const key of FIELDS.slice(1)) {
      if (r() < 0.6) o[key] = depth > 3 || r() < 0.7 ? pickOf(r, POOLS[key] ?? ['D2']) : junk(r, depth + 1);
    }
    return o;
  }

  const KNOWN_VERBS: unknown[] = VERBS;

  /** Strings, finite numbers, booleans, arrays and plain objects with no undefined values. */
  function plain(v: unknown, depth = 0): boolean {
    if (depth > 8) return false;
    if (typeof v === 'string' || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v) && !Object.is(v, -0);
    if (Array.isArray(v)) return v.every((x) => plain(x, depth + 1));
    if (typeof v !== 'object' || v === null) return false;
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(v).every((x) => plain(x, depth + 1));
  }

  function problem(d: unknown): string | null {
    if (typeof d !== 'object' || d === null) return 'not an object';
    const x = d as Decision;
    if (!['allow', 'ask', 'block'].includes(x.verdict)) return `verdict ${String(x.verdict)}`;
    if (!RULES.includes(x.rule)) return `rule ${String(x.rule)}`;
    if (typeof x.reason !== 'string' || !x.reason || x.reason.length > 400) return 'reason';
    if (x.action !== null && (!plain(x.action) || !KNOWN_VERBS.includes(x.action.do))) return 'action is not a plain action';
    if (x.view !== undefined && !plain(x.view)) return 'view is not plain';
    if (x.range && !(Number.isInteger(x.range.start) && Number.isInteger(x.range.end) && x.range.start < x.range.end)) return 'range';
    return null;
  }

  it('a few hundred random lines and contexts give a valid decision and never throw', () => {
    const r = rng(20261218);
    const good = [ctxOn('home'), ctxOn('deals', { highlights: 1, says: 1 }), ctxOn('contacts', { pendingApproval: true })];
    const bad: string[] = [];
    let allowed = 0;
    const rules = new Set<string>();
    const started = Date.now();
    for (let i = 0; i < 600; i++) {
      const raw = r() < 0.7 ? actionLike(r) : junk(r);
      const realPolicy = r() < 0.7;
      const ctx = (realPolicy
        ? good[i % good.length]
        : pickOf(r, [null, undefined, {}, { snapshot: junk(r), policy: junk(r), counters: junk(r) }])) as GateContext;
      let d: Decision;
      try {
        d = checkAction(raw, ctx);
      } catch (e) {
        bad.push(`#${i} threw ${String(e)}`);
        continue;
      }
      const p = problem(d);
      if (p) bad.push(`#${i} ${p}`);
      if (!realPolicy && d.verdict !== 'block') bad.push(`#${i} junk context gave ${d.verdict}`);
      if (d.verdict === 'allow') allowed++;
      rules.add(d.rule);
    }
    expect(bad).toEqual([]);
    // The generator reaches the inner checks, not only the first rules.
    expect(allowed).toBeGreaterThan(40);
    expect(rules.size).toBeGreaterThan(15);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('JSON lines with prototype keys stay inert', () => {
    const lines = [
      '{"do":"press","control":"acme-save","__proto__":{"pendingApproval":false}}',
      '{"__proto__":{"enabled":true,"verbs":["press"]},"do":"say","text":"Hi."}',
      '{"do":"view","kind":"table","rows":[{"__proto__":{"cells":["x"]},"constructor":"y"}]}',
      '{"do":"highlight","chunk":"__proto__","quote":"toString"}',
    ];
    const ctx = ctxOn('deals', { pendingApproval: true });
    const rules = lines.map((l) => check(JSON.parse(l), ctx).rule);
    expect(rules).toEqual(['approval.busy', 'say.ok', 'view.empty', 'id.passage']);
    expect(({} as Record<string, unknown>).enabled).toBeUndefined();
  });
});

describe('checkAction: coverage', () => {
  it('every rule id was reached by a test above', () => {
    expect(RULES.filter((r) => !reached.has(r))).toEqual([]);
  });
});
