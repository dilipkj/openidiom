/**
 * The extension's policy rules on top of the engine's parsePolicy. The extension is show-only in this
 * version: it highlights, draws ink, speaks one line, keeps findings, builds views and opens same-site
 * links. It never types, presses a page control or submits.
 */
import { DEFAULT_POLICY, parsePolicy, stringifyPolicy } from '../../../../packages/sdk/src/policy';
import type { Policy, Verb } from '../../../../packages/sdk/src/types';
import type { PolicyState } from './types';

export const SHOW_VERBS: Verb[] = ['go', 'highlight', 'say', 'finding', 'ink', 'view'];

/** Never read, whatever a policy says: password fields and card fields. */
export const ALWAYS_OFF = ['input[type=password]', '[autocomplete^="cc-"]'];

/** What any policy turns into in the extension: show mode, show verbs, same-site links only. */
export function showOnly(policy: Policy): Policy {
  return {
    ...policy,
    mode: 'show',
    verbs: policy.verbs.filter((v) => SHOW_VERBS.includes(v)),
    off_limits: [...new Set([...ALWAYS_OFF, ...policy.off_limits])],
    navigation: { ...policy.navigation, same_origin: true },
  };
}

export function builtInPolicy(): Policy {
  return showOnly({ ...DEFAULT_POLICY, verbs: [...SHOW_VERBS] });
}

export function builtInPolicyText(): string {
  return stringifyPolicy(builtInPolicy());
}

export type PolicyRead = { ok: true; policy: Policy; notes: string[] } | { ok: false; errors: string[] };

/**
 * The person's own policy text. Empty text is the built-in policy. Anything that asks for more than
 * this version can do is an error rather than something quietly dropped, so the editor says so.
 */
export function readPersonPolicy(text: string): PolicyRead {
  if (!text.trim()) return { ok: true, policy: builtInPolicy(), notes: [] };
  const parsed = parsePolicy(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const errors: string[] = [];
  const p = parsed.policy;
  if (p.mode !== 'show' && hasKey(text, 'mode')) errors.push('mode: the extension is show-only in this version, so mode must be show.');
  const extra = p.verbs.filter((v) => !SHOW_VERBS.includes(v));
  if (extra.length && hasKey(text, 'verbs')) {
    errors.push(`verbs: ${extra.join(' and ')} ${extra.length === 1 ? 'is' : 'are'} not available in the extension. Use ${SHOW_VERBS.join(', ')}.`);
  }
  if (!p.navigation.same_origin) errors.push('navigation.same_origin: the extension only opens links on the same site, so this must stay true.');
  if (errors.length) return { ok: false, errors };
  return { ok: true, policy: showOnly(p), notes: [] };
}

/** True when the text names this key, in YAML or JSON. */
function hasKey(text: string, key: string): boolean {
  return new RegExp(`(^|[\\n{,\\s])["']?${key}["']?\\s*:`).test(text);
}

/**
 * A policy pushed by an administrator. It wins over the person's own. It is never half applied:
 * one that does not parse turns Open Idiom off until it is fixed.
 */
export function readManagedPolicy(raw: unknown): PolicyRead | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const parsed = parsePolicy(raw as Parameters<typeof parsePolicy>[0]);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const notes: string[] = [];
  if (parsed.policy.mode !== 'show') notes.push('The policy asks for act mode. The extension is show-only, so it runs in show mode.');
  return { ok: true, policy: showOnly(parsed.policy), notes };
}

export interface Effective {
  policy: Policy;
  state: PolicyState;
}

/** Decides which policy is in force and describes it for the options page. */
export function effectivePolicy(personText: string, managedRaw: unknown): Effective {
  const managed = readManagedPolicy(managedRaw);
  if (managed) {
    const text = typeof managedRaw === 'string' ? managedRaw : JSON.stringify(managedRaw, null, 2);
    if (!managed.ok) {
      return {
        policy: { ...builtInPolicy(), enabled: false },
        state: { source: 'managed', locked: true, text, errors: managed.errors, notes: ['Open Idiom is off until the policy from your administrator is fixed.'], enabled: false },
      };
    }
    return { policy: managed.policy, state: { source: 'managed', locked: true, text, errors: [], notes: managed.notes, enabled: managed.policy.enabled } };
  }
  const mine = readPersonPolicy(personText);
  if (!mine.ok) {
    // The last good policy is not kept across restarts, so a broken saved text falls back to the built-in one.
    const policy = builtInPolicy();
    return {
      policy,
      state: { source: 'built-in', locked: false, text: personText, errors: mine.errors, notes: ['Your saved policy has errors, so the built-in policy is in force.'], enabled: policy.enabled },
    };
  }
  const source = personText.trim() ? 'person' : 'built-in';
  return {
    policy: mine.policy,
    state: { source, locked: false, text: personText.trim() ? personText : builtInPolicyText(), errors: [], notes: mine.notes, enabled: mine.policy.enabled },
  };
}

/** Changes one part of the person's policy and gives the new text. Used by the form controls above the editor. */
export function editPolicy(personText: string, change: (p: Policy) => Policy): { ok: true; text: string } | { ok: false; errors: string[] } {
  const now = readPersonPolicy(personText);
  if (!now.ok) return { ok: false, errors: now.errors };
  const next = showOnly(change(structuredClone(now.policy)));
  const text = stringifyPolicy(next);
  const check = readPersonPolicy(text);
  return check.ok ? { ok: true, text } : { ok: false, errors: check.errors };
}
