/**
 * The audit trail lives in the service worker's IndexedDB. Only the worker writes it, through one
 * hash-chained trail, so the chain never forks. Pages read it through messages.
 */
import { toOTLP } from '../../../../packages/sdk/src/export';
import { createTrail, indexedDbStore, toJSONL } from '../../../../packages/sdk/src/trail';
import type { Trail, TrailCheck, TrailEntry } from '../../../../packages/sdk/src/types';

declare const __OPENIDIOM_VERSION__: string;

export const TRAIL_DB = 'openidiom-trail';

let trail: Trail | null = null;

export function getTrail(): Trail {
  trail ??= createTrail({ store: indexedDbStore(TRAIL_DB) });
  return trail;
}

export async function listEntries(limit = 2000): Promise<TrailEntry[]> {
  const all = await getTrail().entries();
  return all.length > limit ? all.slice(all.length - limit) : all;
}

export function verifyTrail(): Promise<TrailCheck> {
  return getTrail().verify();
}

export async function exportTrail(format: 'jsonl' | 'otlp'): Promise<{ text: string; count: number }> {
  const entries = await getTrail().entries();
  if (format === 'jsonl') return { text: toJSONL(entries), count: entries.length };
  const traces = await toOTLP(entries, {
    serviceName: 'openidiom-extension',
    resource: { 'service.version': typeof __OPENIDIOM_VERSION__ === 'string' ? __OPENIDIOM_VERSION__ : '0.0.0' },
  });
  return { text: JSON.stringify(traces, null, 2), count: entries.length };
}

export function pruneTrail(keepDays: number): Promise<number> {
  return getTrail().prune(keepDays);
}

export function clearTrail(): Promise<void> {
  return getTrail().clear();
}
