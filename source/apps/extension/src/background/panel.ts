/** Live updates to the side panel and the options page, over ports they open to the worker. */
import type { ApprovalCard, OrbState, TrailEntry } from '../../../../packages/sdk/src/types';
import type { PanelTab } from '../shared/types';

export type PanelPush =
  | { t: 'trail'; entry: TrailEntry }
  | { t: 'tab'; tabId: number }
  | { t: 'state'; tabId: number; state: OrbState }
  | { t: 'say'; tabId: number; text: string }
  | { t: 'heard'; tabId: number; text: string; final: boolean }
  | { t: 'approval'; tabId: number; card: ApprovalCard | null }
  | { t: 'kept' }
  | { t: 'speaking'; on: boolean }
  | { t: 'show'; tab: PanelTab }
  | { t: 'settings' };

export const PANEL_PORT = 'openidiom-panel';

const ports = new Set<chrome.runtime.Port>();

export function addPanelPort(port: chrome.runtime.Port): void {
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
}

export function toPanels(msg: PanelPush): void {
  for (const port of [...ports]) {
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  }
}

export function panelOpen(): boolean {
  return ports.size > 0;
}
