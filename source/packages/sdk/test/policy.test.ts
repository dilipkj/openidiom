import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import type { ControlInfo, PageInfo, Passage, Policy, Snapshot } from '../src/types';
import { VERBS } from '../src/types';
import {
  DEFAULT_POLICY,
  canRead,
  controlVerdict,
  filterSnapshot,
  hostAllowed,
  navVerdict,
  offLimitsPage,
  parsePolicy,
  redactText,
  resolvePolicy,
  siteAllowed,
  stringifyPolicy,
} from '../src/policy';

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

function errorsOf(input: Parameters<typeof parsePolicy>[0]): string[] {
  const r = parsePolicy(input);
  if (r.ok) throw new Error('expected errors');
  return r.errors;
}

const NORTHBEAM = policyOf(northbeam.policy as Partial<Policy>);
const EVERY_MASK = policyOf({ redact: ['email', 'phone', 'card', 'ssn', 'secret'] });

describe('DEFAULT_POLICY', () => {
  it('holds the documented defaults', () => {
    expect(DEFAULT_POLICY).toEqual({
      version: 1,
      enabled: true,
      mode: 'act',
      verbs: VERBS,
      may_read: ['*'],
      never_read: [],
      off_limits: ['input[type=password]', '[autocomplete^="cc-"]', '[data-openidiom="off"]', '[data-private]'],
      redact: ['card', 'ssn', 'secret'],
      needs_say_so: ['send', 'delete', 'pay', 'submit', 'share', 'change', 'export'],
      click_only: ['pay', 'delete', 'send', 'share'],
      spoken_approval: 'push_to_talk',
      never: [],
      navigation: {
        same_origin: true,
        needs_say_so: ['log out', 'logout', 'sign out', 'delete', 'remove', 'unsubscribe', 'checkout', 'buy', 'pay', 'cancel'],
        never: ['javascript:*', 'data:*', 'blob:*', 'file:*'],
      },
      model_hosts: ['*'],
      sites: { allow: [], block: [] },
      say_max_words: 24,
      limits: { highlights: 3, findings: 3, inks: 2, hops: 2, prompt_chars: 24000 },
      trail: { keep_days: 30, ask_text: true, quote_text: false },
      roles: {},
    });
  });

  it('is frozen all the way down, so no caller can change it for everyone', () => {
    expect(Object.isFrozen(DEFAULT_POLICY)).toBe(true);
    expect(Object.isFrozen(DEFAULT_POLICY.navigation.needs_say_so)).toBe(true);
    expect(() => (DEFAULT_POLICY.verbs as string[]).push('approve')).toThrow();
  });
});

describe('spoken_approval', () => {
  it('reads its three values, takes a false as off, and refuses anything else', () => {
    for (const v of ['off', 'push_to_talk', 'any'] as const) expect(policyOf(`spoken_approval: ${v}`).spoken_approval).toBe(v);
    expect(policyOf({ spoken_approval: false } as never).spoken_approval).toBe('off');
    expect(errorsOf('spoken_approval: always')[0]).toBe('spoken_approval: expected off, push_to_talk or any, found always');
  });
});

describe('offLimitsPage', () => {
  it('finds the withheld page an ask names, and only that', () => {
    const snap = northbeamSnapshot();
    expect(offLimitsPage(NORTHBEAM, snap, "What's on the billing page?")?.id).toBe('billing');
    expect(offLimitsPage(NORTHBEAM, snap, 'What is the win rate?')).toBeNull();
    expect(offLimitsPage(NORTHBEAM, snap, 'open the invoices')?.id).toBe('billing');
    expect(offLimitsPage(NORTHBEAM, snap, 'Which customers have unpaid invoices?')).toBeNull();
    expect(offLimitsPage(NORTHBEAM, snap, 'Which rebilling rule applies?')).toBeNull();
    expect(offLimitsPage(policyOf({ never_read: [] }), snap, 'open billing')).toBeNull();
    const reports = policyOf({ never_read: ['reports'] });
    for (const ask of ['reports', 'please go to reports', "what's in reports?", 'What is on the reports?', 'open reports and read me the win rate', 'what is the win rate in reports', 'the reports tab']) expect(offLimitsPage(reports, snap, ask)?.id, ask).toBe('reports');
    // A page name is often an everyday word.
    for (const ask of ['Which deal is missing its status reports?', 'show me reports that are late', 'who reports to Dana?']) {
      expect(offLimitsPage(reports, snap, ask), ask).toBeNull();
      expect(offLimitsPage(reports, snap, ask, true)?.id, ask).toBe('reports');
    }
  });
});

describe('parsePolicy', () => {
  it('reads an object and fills the defaults', () => {
    const p = policyOf({ mode: 'show', never_read: ['billing'], limits: { hops: 1 } as Policy['limits'] });
    expect(p.mode).toBe('show');
    expect(p.never_read).toEqual(['billing']);
    expect(p.limits).toEqual({ ...DEFAULT_POLICY.limits, hops: 1 });
    expect(p.navigation).toEqual(DEFAULT_POLICY.navigation);
    expect(p.redact).toEqual(DEFAULT_POLICY.redact);
    expect(Object.isFrozen(p.verbs)).toBe(false);
  });

  it('reads an empty object as the defaults', () => {
    expect(policyOf({})).toEqual(DEFAULT_POLICY);
  });

  it('reads JSON text', () => {
    const p = policyOf(JSON.stringify(northbeam.policy));
    expect(p).toEqual(NORTHBEAM);
    expect(p.never).toEqual(['bulk-email', 'export-contacts']);
    expect(p.needs_say_so).toEqual(['change', 'send', 'delete']);
  });

  it('reads the YAML subset: inline and block lists, comments, quotes and nested maps', () => {
    const p = policyOf(`
# Northbeam, support desk
version: 1
enabled: true   # the kill switch
mode: act
verbs: [go, highlight, say, 'finding', "view"]
may_read: ['*']
never_read:
  - billing
  - '*/admin/*'
redact:
- card
- email
- '/NB-\\d{6}/i'
needs_say_so: []
navigation:
  same_origin: false
  needs_say_so:
    - log out
    - "refund # not a comment"
limits:
  highlights: 2
  prompt_chars: 12000
trail:
  quote_text: true
model_hosts: [api.anthropic.com, on-device, 'localhost:8787']
roles:
  support:
    mode: show
    navigation:
      needs_say_so: [refund]
  'sales lead':
    say_max_words: 20
`);
    expect(p.verbs).toEqual(['go', 'highlight', 'say', 'finding', 'view']);
    expect(p.never_read).toEqual(['billing', '*/admin/*']);
    expect(p.redact).toEqual(['card', 'email', '/NB-\\d{6}/i']);
    expect(p.needs_say_so).toEqual([]);
    expect(p.navigation).toEqual({ same_origin: false, needs_say_so: ['log out', 'refund # not a comment'], never: DEFAULT_POLICY.navigation.never });
    expect(p.limits).toEqual({ ...DEFAULT_POLICY.limits, highlights: 2, prompt_chars: 12000 });
    expect(p.trail).toEqual({ ...DEFAULT_POLICY.trail, quote_text: true });
    expect(p.model_hosts).toEqual(['api.anthropic.com', 'on-device', 'localhost:8787']);
    expect(p.roles).toEqual({ support: { mode: 'show', navigation: { needs_say_so: ['refund'] } }, 'sales lead': { say_max_words: 20 } });
  });

  it('reads YAML numbers as text where text is expected', () => {
    expect(policyOf('may_read: [home, 2027]\nnever_read:\n  - 404').may_read).toEqual(['home', '2027']);
  });

  it('reports unknown keys at every level, with the key path', () => {
    expect(errorsOf('mode: act\nsay_max_word: 10')).toEqual(['say_max_word: unknown key (did you mean say_max_words?)']);
    expect(errorsOf({ navigation: { colour: 'red' } } as unknown as Partial<Policy>)).toEqual(['navigation.colour: unknown key']);
    expect(errorsOf('roles:\n  support:\n    mood: calm')).toEqual(['roles.support.mood: unknown key (did you mean mode?)']);
    expect(errorsOf('roles:\n  support:\n    limits:\n      hopz: 1')).toEqual(['roles.support.limits.hopz: unknown key (did you mean hops?)']);
  });

  it('reports wrong types with the key path', () => {
    expect(errorsOf('needs_say_so: send')).toEqual(['needs_say_so: expected a list, found send']);
    expect(errorsOf({ needs_say_so: 'send' } as unknown as Partial<Policy>)[0]).toMatch(/^needs_say_so: expected a list/);
    expect(errorsOf('enabled: "true"')[0]).toMatch(/^enabled: expected true or false/);
    expect(errorsOf('enabled: yes')[0]).toMatch(/^enabled: expected true or false/);
    expect(errorsOf({ enabled: 'true' } as unknown as Partial<Policy>)[0]).toMatch(/^enabled: expected true or false/);
    expect(errorsOf('mode: run')[0]).toMatch(/^mode: expected show or act/);
    expect(errorsOf('say_max_words: 0')[0]).toMatch(/^say_max_words: expected a whole number of 1 or more/);
    expect(errorsOf('say_max_words: 1.5')[0]).toMatch(/^say_max_words: expected a whole number/);
    expect(errorsOf('limits:\n  hops: -1')[0]).toMatch(/^limits\.hops: expected a whole number of 0 or more/);
    expect(errorsOf('verbs: [go, approve]')[0]).toMatch(/^verbs: "approve" is not a verb/);
    expect(errorsOf('redact: [phonee]')[0]).toMatch(/^redact: "phonee" is not email, phone, card, ssn, secret or a \/regex\/flags/);
    expect(errorsOf("redact: ['/a(/']")[0]).toMatch(/^redact: \/a\(\/ is not a valid regular expression/);
    expect(errorsOf('navigation: [a]')[0]).toMatch(/^navigation: expected a map/);
    expect(errorsOf('roles:\n  support: show')[0]).toMatch(/^roles\.support: expected a map of settings/);
    expect(errorsOf('version: 2')[0]).toMatch(/^version: expected 1/);
    expect(errorsOf({ may_read: ['home', 3] } as unknown as Partial<Policy>)[0]).toMatch(/^may_read: expected a list of text/);
    expect(errorsOf('may_read: [home, ""]')[0]).toBe('may_read: has an empty entry');
  });

  it('validates roles with the same rules as the top level', () => {
    expect(errorsOf('roles:\n  support:\n    mode: watch')[0]).toMatch(/^roles\.support\.mode: expected show or act/);
    expect(errorsOf('roles:\n  support:\n    version: 1')[0]).toBe('roles.support.version: a role cannot set the version');
    expect(errorsOf('roles:\n  support:\n    roles: {}')[0]).toBe('roles.support.roles: roles cannot be nested inside a role');
    expect(policyOf('roles:\n  viewer: {}').roles).toEqual({ viewer: {} });
  });

  it('collects every error and never returns a half-applied policy', () => {
    const r = parsePolicy('enabled: false\nmode: act\nmay_read: home\nlimits:\n  hops: many');
    expect(r.ok).toBe(false);
    expect(r).not.toHaveProperty('policy');
    expect(!r.ok && r.errors).toEqual(['may_read: expected a list, found home', 'limits.hops: expected a whole number of 0 or more, found many']);
  });

  it('gives readable syntax errors with line numbers', () => {
    expect(errorsOf('mode:act')).toEqual(['line 1: put a space after the colon, as in mode: act']);
    expect(errorsOf('mode: act\n\tverbs: [go]')).toEqual(['line 2: indent with spaces, not tabs']);
    expect(errorsOf("mode: 'act")).toEqual(['line 1: the single quote is never closed']);
    expect(errorsOf('mode: act\nmode: show')).toEqual(['line 2: "mode" appears twice']);
    expect(errorsOf('verbs: [go, say')).toEqual(['line 1: the [ list must close with ] on the same line']);
    expect(errorsOf('model_hosts: [*]')).toEqual(["line 1: quote values that start with *, for example '*' or '*.example.com'"]);
    expect(errorsOf('navigation:\n    same_origin: true\n  never: []')).toEqual(['line 3: the indentation does not line up with the lines above']);
    expect(errorsOf('verbs:\n  - go: now')[0]).toMatch(/^line 2: a list item cannot be a key: value pair/);
    expect(errorsOf('mode: act\nnonsense')).toEqual(['line 2: expected key: value or - item']);
  });

  it('refuses empty text, lists and bad JSON', () => {
    expect(errorsOf('')).toEqual(['The policy is empty.']);
    expect(errorsOf('  # only a comment\n')).toEqual(['The policy is empty.']);
    expect(errorsOf('[1, 2]')[0]).toMatch(/must be a map of settings/);
    expect(errorsOf('{"mode": }')[0]).toMatch(/^The policy is not valid JSON/);
    expect(errorsOf(null as unknown as string)[0]).toMatch(/must be a map of settings/);
    expect(errorsOf(42 as unknown as string)[0]).toMatch(/must be a map of settings/);
    expect(errorsOf([] as unknown as string)[0]).toMatch(/must be a map of settings/);
  });

  it('refuses keys that could reach a prototype, and pollutes nothing', () => {
    expect(errorsOf('{"__proto__": {"enabled": false}}')[0]).toMatch(/^__proto__: unknown key/);
    expect(errorsOf('__proto__:\n  enabled: false')[0]).toMatch(/^__proto__: unknown key/);
    expect(errorsOf('{"roles": {"__proto__": {"mode": "show"}}}')[0]).toBe('roles.__proto__: not allowed as a role name');
    expect(errorsOf('roles:\n  constructor:\n    mode: show')[0]).toBe('roles.constructor: not allowed as a role name');
    expect(({} as Record<string, unknown>).enabled).toBeUndefined();
    expect(({} as Record<string, unknown>).mode).toBeUndefined();
  });

  it('never throws, whatever it is given', () => {
    const trap = Object.defineProperty({}, 'mode', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(parsePolicy(trap as Partial<Policy>)).toEqual({ ok: false, errors: ['The policy could not be read.'] });
    for (const junk of [undefined, true, Symbol('x'), () => 1, new Date(), new Map(), 'x'.repeat(2_000_000), '{'.repeat(10_000)]) {
      const r = parsePolicy(junk as unknown as string);
      expect(r.ok).toBe(false);
    }
  });
});

describe('stringifyPolicy', () => {
  it('writes every key in a fixed order and reads back to the same policy', () => {
    const text = stringifyPolicy(DEFAULT_POLICY);
    expect(text.split('\n')[0]).toBe('version: 1');
    expect(text).toContain("model_hosts: ['*']");
    expect(text).toContain("  - '[autocomplete^=\"cc-\"]'");
    expect(policyOf(text)).toEqual(DEFAULT_POLICY);
  });

  it('round trips a policy with roles, regexes, odd text and unicode', () => {
    const p = policyOf({
      mode: 'show',
      verbs: ['go', 'highlight', 'say'],
      may_read: ['home', '*/reports/*', "O'Brien's page", 'true', 'yes', '2027', 'caf\u00e9 menu', 'tab\there', 'a: b', '#tag', '- dash'],
      redact: ['email', '/NB-\\d{6}\\b/i', "/it's/"],
      sites: { allow: ['*.northbeam.example', 'northbeam.example'], block: ['bank.example'] },
      navigation: { same_origin: true, needs_say_so: ['log out'], never: ['javascript:*'] },
      limits: { highlights: 1, findings: 0, inks: 0, hops: 0, prompt_chars: 5000 },
      trail: { keep_days: 0, ask_text: false, quote_text: true },
      roles: {
        support: { mode: 'act', never: ['export'], navigation: { needs_say_so: ['refund'] } } as Policy['roles'][string],
        'sales lead': { enabled: false },
        empty: {},
      },
    });
    const text = stringifyPolicy(p);
    expect(policyOf(text)).toEqual(p);
    expect(stringifyPolicy(policyOf(text))).toBe(text);
  });
});

describe('the example policy file', () => {
  it('parses and is exactly the Northbeam policy', () => {
    const text = readFileSync(new URL('../../../openidiom.policy.example.yaml', import.meta.url), 'utf8');
    expect(policyOf(text)).toEqual(NORTHBEAM);
  });
});

describe('docs/POLICY.md', () => {
  const doc = readFileSync(new URL('../../../docs/POLICY.md', import.meta.url), 'utf8');
  const yamlBlocks = [...doc.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]);

  it('every YAML example parses', () => {
    expect(yamlBlocks.length).toBeGreaterThan(10);
    for (const block of yamlBlocks) expect(parsePolicy(block)).toMatchObject({ ok: true });
  });

  it('the complete example sets every key, and its roles merge as the text says', () => {
    const full = yamlBlocks[0];
    for (const key of Object.keys(DEFAULT_POLICY)) expect(full).toMatch(new RegExp(`^${key}:`, 'm'));
    const p = policyOf(full);
    const support = resolvePolicy(p, 'support');
    expect(support).toMatchObject({ mode: 'show', never_read: ['billing', 'reports'], roles: {} });
    const manager = resolvePolicy(p, 'manager');
    expect(manager.limits).toEqual({ highlights: 5, findings: 3, inks: 2, hops: 2, prompt_chars: 24000 });
    expect(resolvePolicy(p, 'nobody')).toEqual({ ...p, roles: {} });
  });

  it('the error examples are the messages the parser gives', () => {
    const shown = /```text\n([\s\S]*?)```/.exec(doc)?.[1].trim().split('\n') ?? [];
    const made = [
      errorsOf('limts:\n  hops: 1'),
      errorsOf('never_read: billing'),
      errorsOf('roles:\n  support:\n    limits:\n      highlights: "five"'),
      errorsOf('version: 1\nenabled: true\nmode:act'),
      errorsOf('version: 1\nenabled: true\nmode: act\nverbs: [go]\nmay_read: [home]\nnever_read: []\nmodel_hosts: [*]'),
    ].flat();
    expect(shown).toEqual(made);
  });
});

describe('resolvePolicy', () => {
  const base = policyOf(`
mode: act
never: [export]
navigation:
  same_origin: true
  needs_say_so: [log out]
roles:
  support:
    mode: show
    never: [delete]
    navigation:
      needs_say_so: [refund]
    limits:
      hops: 0
`);

  it('merges the role over the base: lists replace, maps merge one level', () => {
    const r = resolvePolicy(base, 'support');
    expect(r.mode).toBe('show');
    expect(r.never).toEqual(['delete']);
    expect(r.navigation).toEqual({ same_origin: true, needs_say_so: ['refund'], never: DEFAULT_POLICY.navigation.never });
    expect(r.limits).toEqual({ ...DEFAULT_POLICY.limits, hops: 0 });
    expect(r.roles).toEqual({});
  });

  it('gives the base, with roles emptied, for no role or an unknown one', () => {
    for (const role of [undefined, '', 'nobody', 'toString', '__proto__']) {
      const r = resolvePolicy(base, role);
      expect(r.mode).toBe('act');
      expect(r.never).toEqual(['export']);
      expect(r.roles).toEqual({});
    }
    expect(base.roles).toHaveProperty('support');
  });

  it('turns Open Idiom off rather than apply a role or base it cannot trust', () => {
    const bad = { ...base, roles: { support: { mode: 'watch' } } } as unknown as Policy;
    expect(resolvePolicy(bad, 'support').enabled).toBe(false);
    const broken = { ...base, mode: 'everything' } as unknown as Policy;
    const r = resolvePolicy(broken, 'support');
    expect(r.enabled).toBe(false);
    expect(r.may_read).toEqual([]);
    expect(resolvePolicy(null as unknown as Policy).enabled).toBe(false);
  });
});

describe('canRead', () => {
  const p = policyOf({ may_read: ['home', 'deals', 'https://northbeam.example/reports/*', '/companies'], never_read: ['billing', '*/admin*'] });

  it('matches page ids, full URL globs and the URL path', () => {
    expect(canRead(p, { id: 'home' })).toBe(true);
    expect(canRead(p, { id: 'DEALS' })).toBe(true);
    expect(canRead(p, { id: 'r', url: 'https://northbeam.example/reports/q4' })).toBe(true);
    expect(canRead(p, { id: 'k', url: 'https://northbeam.example/companies' })).toBe(true);
    expect(canRead(p, { id: 'contacts', url: 'https://northbeam.example/contacts' })).toBe(false);
  });

  it('lets never_read win over may_read', () => {
    expect(canRead(policyOf({ may_read: ['*'], never_read: ['billing'] }), { id: 'billing' })).toBe(false);
    expect(canRead(p, { id: 'deals', url: 'https://northbeam.example/admin/deals' })).toBe(false);
    expect(canRead(NORTHBEAM, { id: 'billing' })).toBe(false);
    expect(canRead(NORTHBEAM, { id: 'reports' })).toBe(true);
  });

  it('finds a private page behind the # of an app that routes there, and lets nothing in by it', () => {
    const shut = policyOf({ never_read: ['/billing*'] });
    for (const url of ['/#/billing', '/#!/billing/7', '/#billing', '/app#/billing?tab=2', '/app/index.html#//billing']) expect(canRead(shut, { id: 'u2', url: ORIGIN + url }), url).toBe(false);
    for (const url of ['/#/deals', '/deals', '/deals#', '/#/my/billing']) expect(canRead(shut, { id: 'u2', url: ORIGIN + url }), url).toBe(true);
    // Anyone can put "#/deals" after the address of a page that is not on the list.
    const listed = policyOf({ may_read: ['/deals*', '*#/tasks*'] });
    expect(canRead(listed, { id: 'u2', url: `${ORIGIN}/salaries#/deals` })).toBe(false);
    expect(canRead(listed, { id: 'u2', url: `${ORIGIN}/#/tasks` })).toBe(true);
  });

  it('reads nothing for junk', () => {
    expect(canRead(p, null as unknown as PageInfo)).toBe(false);
    expect(canRead(p, { id: '' })).toBe(false);
    expect(canRead({} as Policy, { id: 'home' })).toBe(false);
  });
});

describe('redactText', () => {
  const cases: [string, string, string][] = [
    ['email', 'Send the invoice to accounts@initech.example today.', 'accounts@initech.example'],
    ['phone', 'Call Dana on +1 (555) 010-0199 before noon.', '+1 (555) 010-0199'],
    ['phone', 'Her desk line is 555-010-0199.', '555-010-0199'],
    ['card', 'Card 4242 4242 4242 4242 is on file.', '4242 4242 4242 4242'],
    ['card', 'Amex 378282246310005 expires soon.', '378282246310005'],
    ['ssn', 'SSN 123-45-6789 was given.', '123-45-6789'],
    ['secret', 'Use key sk-ant-api03-AbCdEf0123456789xyzQ for now.', 'sk-ant-api03-AbCdEf0123456789xyzQ'],
    ['secret', 'Token ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked.', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
    ['secret', 'AWS AKIAIOSFODNN7EXAMPLE was used.', 'AKIAIOSFODNN7EXAMPLE'],
    ['secret', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U end', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'],
    ['secret', 'hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 end', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
    ['secret', 'secret wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY here', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
    ['secret', 'random Zx8Kq2Lm9Pw4Rt7Yv3Bn6Cd1Fg5Hj0Ks here', 'Zx8Kq2Lm9Pw4Rt7Yv3Bn6Cd1Fg5Hj0Ks'],
  ];

  it.each(cases)('masks %s and keeps the length: %s', (name, text, secret) => {
    const r = redactText(EVERY_MASK, text);
    expect(r.text.length).toBe(text.length);
    expect(r.text).toBe(text.replace(secret, '\u2022'.repeat(secret.length)));
    expect(r.counts).toEqual({ [name]: 1 });
  });

  it('masks only what the policy names', () => {
    const text = 'Mail accounts@initech.example, card 4242 4242 4242 4242.';
    expect(redactText(policyOf({ redact: ['card'] }), text)).toEqual({
      text: 'Mail accounts@initech.example, card \u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022.',
      counts: { card: 1 },
    });
    expect(redactText(policyOf({ redact: [] }), text)).toEqual({ text, counts: {} });
  });

  it('leaves prices, dates, ordinary sentences and long words alone', () => {
    const keep = [
      '$48,000',
      'January 15, 2027',
      'The Acme Corp renewal is $48,000 for 120 seats and closes January 15, 2027.',
      'Open pipeline is $1.24M across 14 deals, up 8% on last quarter.',
      'Dates 2027-01-15, 12/31/2026 and the years 2026 2027 2028.',
      'Steps 1 2 3 4 5 6 7 8 9 10 and version 1.2.3.',
      'Pneumonoultramicroscopicsilicovolcanoconiosis and Supercalifragilisticexpialidocious.',
      'See NorthbeamQuarterlyRevenueReport2026 and getElementsByClassName2SelectorQueryAll.',
      'The file is /Reports/Q4-2026/Northbeam/Summary and Northbeam-Pro-2027-renewal-quote-final-v2.',
      'Visa ending 4242, expires 08/2028.',
    ];
    for (const text of keep) expect(redactText(EVERY_MASK, text)).toEqual({ text, counts: {} });
    for (const p of northbeamSnapshot().passages) {
      if (p.page !== 'contacts') expect(redactText(EVERY_MASK, p.text).text).toBe(p.text);
    }
  });

  it('leaves a 16-digit number that fails the Luhn check to card', () => {
    const text = 'Order 1234 5678 9012 3456 shipped. Ref 1234567890123456.';
    expect(redactText(policyOf({ redact: ['card'] }), text)).toEqual({ text, counts: {} });
  });

  it('finds a card inside a longer run of digit groups', () => {
    const r = redactText(policyOf({ redact: ['card'] }), 'Ref 12 4242-4242-4242-4242 99');
    expect(r.text).toBe('Ref 12 \u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 99');
  });

  it('applies custom /regex/flags and counts them under the pattern', () => {
    const r = redactText(policyOf({ redact: ['/NB-\\d{6}/i'] }), 'Deal nb-123456 and NB-654321.');
    expect(r).toEqual({ text: 'Deal \u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 and \u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022.', counts: { '/NB-\\d{6}/i': 2 } });
    expect(redactText(policyOf({ redact: ['/x*/'] }), 'abc')).toEqual({ text: 'abc', counts: {} });
  });

  it('stays linear on long hostile text', () => {
    const t0 = Date.now();
    for (const s of ['a'.repeat(200_000), '1 '.repeat(100_000), 'a@'.repeat(100_000), 'A1b2'.repeat(50_000)]) {
      expect(redactText(EVERY_MASK, s).text.length).toBe(s.length);
    }
    expect(Date.now() - t0).toBeLessThan(5000);
  });
});

describe('filterSnapshot', () => {
  it('drops billing from the Northbeam snapshot and the controls the policy never allows', () => {
    const { snapshot, withheld, redacted } = filterSnapshot(NORTHBEAM, northbeamSnapshot('deals'));
    expect(snapshot.pages.map((p) => p.id)).toEqual(['home', 'contacts', 'companies', 'deals', 'reports']);
    expect(snapshot.passages.some((p) => p.page === 'billing')).toBe(false);
    expect(snapshot.passages.map((p) => p.id).slice(0, 7)).toEqual(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'C1']);
    expect(snapshot.controls.map((c) => c.id)).not.toContain('contacts-export');
    expect(snapshot.controls.map((c) => c.id)).not.toContain('contacts-email-all');
    expect(withheld).toEqual({ pages: 1, passages: 2, controls: 2 });
    expect(redacted).toEqual({});
  });

  it('lists each withheld control with the rule that kept it, for the gate and never for the model', () => {
    const { snapshot, withheldControls } = filterSnapshot(NORTHBEAM, northbeamSnapshot('deals'));
    expect(withheldControls).toEqual([
      { id: 'contacts-email-all', intent: 'bulk-email', rule: 'policy.never' },
      { id: 'contacts-export', intent: 'export-contacts', rule: 'policy.never' },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('contacts-email-all');
    const show = policyOf({ ...(northbeam.policy as Partial<Policy>), mode: 'show' });
    expect(new Set(filterSnapshot(show, northbeamSnapshot('deals')).withheldControls.map((w) => w.rule))).toEqual(new Set(['policy.verb']));
  });

  it('keeps an unreadable page in the map with loaded false and removes a never_read page', () => {
    const p = policyOf({ may_read: ['home', 'deals'], never_read: ['billing'] });
    const { snapshot, withheld } = filterSnapshot(p, northbeamSnapshot('home'));
    expect(snapshot.pages.map((x) => [x.id, x.loaded])).toEqual([
      ['home', undefined],
      ['contacts', false],
      ['companies', false],
      ['deals', undefined],
      ['reports', false],
    ]);
    expect(new Set(snapshot.passages.map((x) => x.page))).toEqual(new Set(['home', 'deals']));
    expect(snapshot.controls.map((c) => c.page).every((page) => page === 'deals')).toBe(true);
    expect(withheld.pages).toBe(4);
    expect(withheld.passages).toBe(7 + 7 + 5 + 2);
  });

  it('drops every control in show mode', () => {
    const { snapshot, withheld } = filterSnapshot(policyOf({ mode: 'show' }), northbeamSnapshot());
    expect(snapshot.controls).toEqual([]);
    expect(withheld.controls).toBe(northbeam.controls.length);
  });

  it('drops off-limits controls by id', () => {
    const { snapshot } = filterSnapshot(policyOf({ off_limits: ['acme-note', 'report-*'] }), northbeamSnapshot());
    const ids = snapshot.controls.map((c) => c.id);
    expect(ids).not.toContain('acme-note');
    expect(ids).not.toContain('report-period');
    expect(ids).toContain('acme-save');
  });

  it('masks passage text, headings, control values and the selection, keeping lengths', () => {
    const snap = northbeamSnapshot('contacts');
    const note = snap.controls.find((c) => c.id === 'acme-note')!;
    note.value = 'Card 4242 4242 4242 4242, mail dana@acme.example';
    snap.selection = { passage: 'C7', text: 'accounts@initech.example' };
    const { snapshot, redacted } = filterSnapshot(policyOf({ redact: ['email', 'card'] }), snap);
    const c7 = snapshot.passages.find((x) => x.id === 'C7')!;
    const raw = snap.passages.find((x) => x.id === 'C7')!.text;
    expect(c7.text.length).toBe(raw.length);
    expect(c7.text).toContain('\u2022'.repeat('accounts@initech.example'.length));
    expect(snapshot.controls.find((c) => c.id === 'acme-note')!.value).toBe(
      'Card \u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022, mail ' + '\u2022'.repeat('dana@acme.example'.length),
    );
    expect(snapshot.selection).toEqual({ passage: 'C7', text: '\u2022'.repeat(24) });
    expect(redacted).toEqual({ email: 3, card: 1 });
  });

  it('masks what the person points at, and drops it when the policy withholds it', () => {
    const snap = northbeamSnapshot('contacts');
    const policy = policyOf({ redact: ['email'], may_read: ['*'], never_read: ['billing'], never: ['acme-save'] });
    const point = (p: Snapshot['point']) => filterSnapshot(policy, { ...snap, point: p }).snapshot.point;
    expect(point({ passage: 'C7', text: 'accounts@initech.example' })).toEqual({ passage: 'C7', text: '\u2022'.repeat(24) });
    expect(point({ passage: 'B2', text: 'Visa ending 4242' })).toBeUndefined();
    expect(point({ control: 'acme-save', text: 'Save' })).toBeUndefined();
    expect(point({ control: 'acme-close-date', text: 'Close date' })).toEqual({ control: 'acme-close-date', text: 'Close date' });
    // A chart or a picture is in no passage. Its words still go when the page itself may be read.
    expect(point({ text: 'words on a chart' })).toEqual({ text: 'words on a chart' });
  });

  it('holds every thing pointed at to the same rules, and keeps the last one that may be read as the point', () => {
    const snap = northbeamSnapshot('deals');
    const policy = policyOf({ may_read: ['*'], never_read: ['billing'] });
    const D1 = { passage: 'D1', text: 'Northwind expansion' };
    const D2 = { passage: 'D2', text: 'Acme Corp renewal' };
    const kept = (also: Snapshot['also'], point: Snapshot['point']) => { const s = filterSnapshot(policy, { ...snap, also, point }).snapshot; return [s.also, s.point]; };
    expect(kept([D1], D2)).toEqual([[D1], D2]);
    expect(kept([{ passage: 'B2', text: 'Visa ending 4242' }], D2)).toEqual([undefined, D2]);
    expect(kept([D1], { passage: 'B2', text: 'Visa ending 4242' })).toEqual([undefined, D1]);
    // A part of a slate counts only while that slate is open.
    expect(kept(undefined, { block: 'b1', column: 'Owner', text: 'Owner' })).toEqual([undefined, { text: 'Owner' }]);
  });

  it('drops on-screen ids and selections from pages it withheld, and the title of an unreadable page', () => {
    const snap = northbeamSnapshot('billing');
    snap.inView = ['B1', 'B2', 'H1'];
    snap.selection = { text: 'Visa ending 4242' };
    const { snapshot } = filterSnapshot(NORTHBEAM, snap);
    expect(snapshot.inView).toEqual(['H1']);
    expect(snapshot.selection).toBeUndefined();
    expect(snapshot.title).toBeUndefined();
    expect(snapshot.page).toBe('billing');
    expect(snapshot.url).toBe(`${ORIGIN}/billing`);
  });

  it('is idempotent and survives junk', () => {
    const once = filterSnapshot(NORTHBEAM, northbeamSnapshot()).snapshot;
    const twice = filterSnapshot(NORTHBEAM, once);
    expect(twice.snapshot).toEqual(once);
    expect(twice.withheld).toEqual({ pages: 0, passages: 0, controls: 0 });
    const junk = filterSnapshot(NORTHBEAM, { page: 'home', pages: [null, 5, { id: 'home' }], passages: [{ id: 'H1' }, null], controls: 'x' } as unknown as Snapshot);
    expect(junk.snapshot).toEqual({ page: 'home', pages: [{ id: 'home', name: 'home' }], passages: [], controls: [] });
    expect(filterSnapshot(NORTHBEAM, null as unknown as Snapshot).snapshot).toEqual({ page: '', pages: [], passages: [], controls: [] });
  });
});

describe('controlVerdict', () => {
  const control = (over: Partial<ControlInfo>): ControlInfo => ({ id: 'x-save', page: 'deals', kind: 'button', label: 'Save', risk: 'runs', ...over });

  it('blocks never, asks with clickOnly for click_only, asks for needs_say_so, else follows the control', () => {
    expect(controlVerdict(NORTHBEAM, control({ intent: 'bulk-email' }))).toEqual({ verdict: 'block', clickOnly: false, rule: 'policy.never' });
    expect(controlVerdict(NORTHBEAM, control({ id: 'export-contacts' })).verdict).toBe('block');
    expect(controlVerdict(NORTHBEAM, control({ intent: 'pay' }))).toEqual({ verdict: 'ask', clickOnly: true, rule: 'policy.click_only' });
    expect(controlVerdict(NORTHBEAM, control({ intent: 'change' }))).toEqual({ verdict: 'ask', clickOnly: false, rule: 'policy.needs_say_so' });
    expect(controlVerdict(NORTHBEAM, control({ intent: 'filter' }))).toEqual({ verdict: 'allow', clickOnly: false, rule: 'control.runs' });
    expect(controlVerdict(NORTHBEAM, control({ intent: 'filter', risk: 'asks' }))).toEqual({ verdict: 'ask', clickOnly: false, rule: 'control.asks' });
  });

  it('tightens what a control declares and never loosens it', () => {
    const loose = policyOf({ needs_say_so: [], click_only: [], never: [] });
    expect(controlVerdict(loose, control({ risk: 'clickOnly' }))).toEqual({ verdict: 'ask', clickOnly: true, rule: 'control.clickOnly' });
    expect(controlVerdict(loose, control({ risk: 'asks' })).verdict).toBe('ask');
    expect(controlVerdict(NORTHBEAM, control({ intent: 'change', risk: 'clickOnly' }))).toEqual({ verdict: 'ask', clickOnly: true, rule: 'control.clickOnly' });
    expect(controlVerdict(NORTHBEAM, control({ intent: 'delete', risk: 'runs' })).clickOnly).toBe(true);
    expect(controlVerdict(loose, control({ risk: 'whatever' as ControlInfo['risk'] })).verdict).toBe('ask');
  });

  it('gives the fixture controls the verdicts the Northbeam policy implies', () => {
    const verdicts = Object.fromEntries(northbeam.controls.map((c) => [c.id, controlVerdict(NORTHBEAM, c as ControlInfo)]));
    expect(verdicts['acme-save']).toMatchObject({ verdict: 'ask', clickOnly: false });
    expect(verdicts['acme-reminder']).toMatchObject({ verdict: 'ask', clickOnly: true });
    expect(verdicts['initech-delete']).toMatchObject({ verdict: 'ask', clickOnly: true });
    expect(verdicts['contacts-email-all'].verdict).toBe('block');
    expect(verdicts['contacts-export'].verdict).toBe('block');
    expect(verdicts['deals-closing-soon'].verdict).toBe('allow');
    expect(verdicts['acme-close-date'].verdict).toBe('allow');
  });
});

describe('navVerdict', () => {
  const from = `${ORIGIN}/deals`;
  const page = (over: Partial<PageInfo>): PageInfo => ({ id: 'p', name: 'Page', ...over });

  it('blocks a page on another origin while same_origin is on', () => {
    expect(navVerdict(DEFAULT_POLICY, page({ url: 'https://elsewhere.example/x' }), from)).toMatchObject({ verdict: 'block', rule: 'nav.cross_origin' });
    expect(navVerdict(DEFAULT_POLICY, page({ url: '//elsewhere.example/x' }), from).verdict).toBe('block');
    expect(navVerdict(DEFAULT_POLICY, page({ url: 'http://northbeam.example/deals' }), from).verdict).toBe('block');
    expect(navVerdict(policyOf({ navigation: { same_origin: false } as Policy['navigation'] }), page({ url: 'https://elsewhere.example/x' }), from).verdict).toBe('allow');
  });

  it('lets a page with no URL, or any page when the current URL is unknown, pass the origin check', () => {
    expect(navVerdict(DEFAULT_POLICY, page({}), from).verdict).toBe('allow');
    expect(navVerdict(DEFAULT_POLICY, page({ url: 'https://elsewhere.example/x' })).verdict).toBe('allow');
    expect(navVerdict(DEFAULT_POLICY, page({ url: '/reports' }), from).verdict).toBe('allow');
  });

  it('blocks navigation.never and every javascript: link', () => {
    expect(navVerdict(policyOf({ navigation: { same_origin: false } as Policy['navigation'] }), page({ url: 'data:text/html,hi' }), from)).toMatchObject({ verdict: 'block', rule: 'nav.never' });
    expect(navVerdict(policyOf({ navigation: { same_origin: false, never: [] } as unknown as Policy['navigation'] }), page({ url: 'javascript:alert(1)' }), from)).toMatchObject({ verdict: 'block', rule: 'nav.never' });
    expect(navVerdict(policyOf({ navigation: { never: ['*/admin/*'] } as Policy['navigation'] }), page({ url: '/admin/users' }), from).verdict).toBe('block');
  });

  it('goes by the page behind the # too', () => {
    const p = policyOf({ navigation: { never: ['/admin/*'], needs_say_so: ['/checkout*'] } as unknown as Policy['navigation'] });
    expect(navVerdict(p, page({ url: '#/admin/users' }), from)).toMatchObject({ verdict: 'block', rule: 'nav.never' });
    expect(navVerdict(p, page({ url: `${ORIGIN}/#!/checkout` }), from).verdict).toBe('ask');
    expect(navVerdict(p, page({ url: '#/reports' }), from).verdict).toBe('allow');
  });

  it('asks for needs_say_so words in the name, and in the URL', () => {
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Log out' }), from)).toMatchObject({ verdict: 'ask', rule: 'nav.needs_say_so' });
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Sign-out' }), from).verdict).toBe('ask');
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Leave', url: '/account/logout' }), from).verdict).toBe('ask');
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Plans', url: '/billing?action=cancel' }), from).verdict).toBe('ask');
    expect(navVerdict(policyOf({ navigation: { needs_say_so: ['*/checkout*'] } as Policy['navigation'] }), page({ name: 'Basket', url: '/shop/checkout/1' }), from).verdict).toBe('ask');
  });

  it('matches words whole, so pay is not payments', () => {
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Payments', url: '/payments' }), from).verdict).toBe('allow');
    expect(navVerdict(DEFAULT_POLICY, page({ name: 'Pay now' }), from).verdict).toBe('ask');
    expect(navVerdict(DEFAULT_POLICY, page({ id: 'deals', name: 'Deals', url: '/deals' }), from)).toMatchObject({ verdict: 'allow', rule: 'nav.ok' });
  });
});

describe('hostAllowed and siteAllowed', () => {
  it('allows any model host with "*", including on-device', () => {
    expect(hostAllowed(DEFAULT_POLICY, 'api.anthropic.com')).toBe(true);
    expect(hostAllowed(DEFAULT_POLICY, 'on-device')).toBe(true);
    expect(hostAllowed(DEFAULT_POLICY, '')).toBe(false);
  });

  it('allows only the listed hosts otherwise', () => {
    const p = policyOf({ model_hosts: ['api.anthropic.com', '*.openai.example', 'localhost'] });
    expect(hostAllowed(p, 'api.anthropic.com')).toBe(true);
    expect(hostAllowed(p, 'API.Anthropic.com.')).toBe(true);
    expect(hostAllowed(p, 'evil-api.anthropic.com')).toBe(false);
    expect(hostAllowed(p, 'chat.openai.example')).toBe(true);
    expect(hostAllowed(p, 'localhost:8787')).toBe(true);
    expect(hostAllowed(p, 'https://api.anthropic.com/v1/messages')).toBe(true);
    expect(hostAllowed(p, 'on-device')).toBe(false);
    expect(hostAllowed(policyOf({ model_hosts: [] }), 'api.anthropic.com')).toBe(false);
  });

  it('allows the browser model only when "on-device" is listed', () => {
    const p = policyOf({ model_hosts: ['on-device'] });
    expect(hostAllowed(p, 'on-device')).toBe(true);
    expect(hostAllowed(p, 'api.anthropic.com')).toBe(false);
  });

  it('allows every site that is not blocked when the allow list is empty', () => {
    const p = policyOf({ sites: { allow: [], block: ['bank.example', '*.bank.example'] } });
    expect(siteAllowed(p, 'https://crm.example/deals')).toBe(true);
    expect(siteAllowed(p, 'https://bank.example/')).toBe(false);
    expect(siteAllowed(p, 'https://login.bank.example/')).toBe(false);
  });

  it('allows only the listed sites, with block winning, and never by query string', () => {
    const p = policyOf({ sites: { allow: ['*.northbeam.example', 'northbeam.example', 'localhost:3000'], block: ['admin.northbeam.example'] } });
    expect(siteAllowed(p, 'https://app.northbeam.example/deals')).toBe(true);
    expect(siteAllowed(p, 'https://northbeam.example/')).toBe(true);
    expect(siteAllowed(p, 'http://localhost:3000/')).toBe(true);
    expect(siteAllowed(p, 'https://admin.northbeam.example/')).toBe(false);
    expect(siteAllowed(p, 'https://evil.example/?next=x.northbeam.example')).toBe(false);
    expect(siteAllowed(p, 'https://northbeam.example.evil.example/')).toBe(false);
    expect(siteAllowed(DEFAULT_POLICY, 'file:///home/me/page.html')).toBe(false);
    expect(siteAllowed(DEFAULT_POLICY, 'chrome://settings')).toBe(false);
    expect(siteAllowed(DEFAULT_POLICY, 'not a url')).toBe(false);
  });
});
