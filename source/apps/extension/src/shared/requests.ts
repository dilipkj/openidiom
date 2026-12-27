/**
 * Requests from the extension's own pages (side panel, options, microphone page) to the worker, and a
 * small typed client for them. Pages never hold a key after saving it and never call a model.
 */
import type { TrailCheck, TrailEntry } from '../../../../packages/sdk/src/types';
import type { KeyProvider, PanelTab, Settings, SettingsView, StoredFinding, StoredView, TabStatus, TestResult } from './types';

export type SettingsPatch = Partial<Omit<Settings, 'model'>> & { model?: Partial<Settings['model']> };

export interface PageRequests {
  'status': { args: { tabId?: number }; reply: TabStatus };
  'invoke': { args: { tabId: number }; reply: { ok: boolean; why?: string } };
  'ask': { args: { tabId: number; text: string; via: 'typed' | 'voice'; handsFree?: boolean }; reply: { ok: boolean; why?: string } };
  'stop': { args: { tabId: number }; reply: { ok: boolean } };
  'decide': { args: { tabId: number; approve: boolean }; reply: { ok: boolean } };
  'heard': { args: { tabId: number; text: string; final: boolean }; reply: { ok: boolean } };
  'dismiss': { args: { tabId: number }; reply: { ok: boolean } };
  'allowed': { args: { origin: string; on: boolean; tabId?: number }; reply: { ok: boolean } };
  'trail.list': { args: { limit?: number }; reply: TrailEntry[] };
  'trail.verify': { args: Record<string, never>; reply: TrailCheck };
  'trail.export': { args: { format: 'jsonl' | 'otlp' }; reply: { text: string; count: number } };
  'trail.clear': { args: Record<string, never>; reply: { ok: boolean } };
  'keep.list': { args: Record<string, never>; reply: { findings: StoredFinding[]; views: StoredView[] } };
  'keep.remove': { args: { kind: 'finding' | 'view'; id: string }; reply: { ok: boolean } };
  'keep.clear': { args: Record<string, never>; reply: { ok: boolean } };
  'settings.get': { args: Record<string, never>; reply: SettingsView };
  'settings.save': { args: { patch: SettingsPatch }; reply: { ok: boolean; errors?: string[]; view?: SettingsView } };
  'key.save': { args: { provider: KeyProvider; key: string }; reply: { ok: boolean; view: SettingsView } };
  'model.test': { args: Record<string, never>; reply: TestResult };
  'allowance.refresh': { args: Record<string, never>; reply: { meter: string | null; error?: string } };
  'voice.test': { args: Record<string, never>; reply: { ok: boolean } };
  'panel.take': { args: Record<string, never>; reply: { tab: PanelTab | null } };
  'options.take': { args: Record<string, never>; reply: { section: string | null } };
}

export type RequestName = keyof PageRequests;

/** Sends one request to the worker. Rejects with the worker's own message when it failed. */
export async function call<K extends RequestName>(name: K, args: PageRequests[K]['args']): Promise<PageRequests[K]['reply']> {
  const reply = (await chrome.runtime.sendMessage({ q: name, ...args })) as PageRequests[K]['reply'] | { error: string } | undefined;
  if (reply && typeof reply === 'object' && 'error' in reply && typeof (reply as { error: unknown }).error === 'string') {
    throw new Error((reply as { error: string }).error);
  }
  return reply as PageRequests[K]['reply'];
}
