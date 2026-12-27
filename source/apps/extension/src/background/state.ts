/**
 * What the worker holds in memory: the settings and the policy in force, refreshed whenever storage
 * changes. The policy here is the one every session's gate uses.
 */
import type { Policy } from '../../../../packages/sdk/src/types';
import { builtInPolicy, effectivePolicy } from '../shared/policy';
import { DEFAULT_SETTINGS } from '../shared/types';
import type { PolicyState, Settings } from '../shared/types';
import { forgetCache, getManagedPolicy, getSettings, whenManagedArrives } from './settings';

export const current: { settings: Settings; policy: Policy; policyState: PolicyState } = {
  settings: DEFAULT_SETTINGS,
  policy: builtInPolicy(),
  policyState: { source: 'built-in', locked: false, text: '', errors: [], notes: [], enabled: true },
};

let chain: Promise<void> = Promise.resolve();
let loadedOnce = false;

async function read(): Promise<void> {
  forgetCache();
  const settings = await getSettings();
  const managed = await getManagedPolicy();
  current.settings = settings;
  if (managed.known) {
    const eff = effectivePolicy(settings.policyText, managed.value);
    current.policy = eff.policy;
    current.policyState = eff.state;
  } else {
    // Until Chrome says whether an administrator set a policy, nothing is read: theirs may say no.
    current.policy = { ...builtInPolicy(), enabled: false };
    current.policyState = {
      source: 'managed',
      locked: true,
      text: '',
      errors: [],
      notes: ['Chrome has not said yet whether your organization set a policy for Open Idiom, so Open Idiom is off for now.'],
      enabled: false,
    };
  }
  loadedOnce = true;
}

whenManagedArrives(() => void refresh().then(() => onRefreshed?.()));

let onRefreshed: (() => void) | null = null;

/** Lets the worker apply a policy that arrived late to the open tabs. */
export function afterLateRefresh(fn: () => void): void {
  onRefreshed = fn;
}

/** Reads settings and the managed policy again. Reads run one after another, so the last one wins. */
export function refresh(): Promise<void> {
  chain = chain.then(read, read);
  return chain;
}

/** Makes sure the first read has happened. */
export async function ready(): Promise<void> {
  if (!loadedOnce) await refresh();
}
