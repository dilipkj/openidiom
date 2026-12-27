/** The SDK comes from the script build (openidiom.js), loaded before this app, as window.OpenIdiom. */
import type { ClaudeLink } from 'openidiom/claude';
import type * as OpenIdiomWeb from 'openidiom/web';

export type OpenIdiomApi = typeof OpenIdiomWeb;
export type { OpenIdiomHandle, DomControl, DomPage, ReadPassage, MockProvider, VoiceSource, SlateComponent } from 'openidiom/web';
export type { Provider, PlanRequest, PlanCallOptions, PlanResult, Passage, Snapshot, Action, ApprovalInfo, RunOutcome, SavedView, SlateViewRow } from 'openidiom';

export function sdk(): OpenIdiomApi {
  const found = (window as unknown as { OpenIdiom?: OpenIdiomApi }).OpenIdiom;
  if (!found) throw new Error('openidiom.js did not load. Build it with node scripts/build-sample.mjs.');
  return found;
}

/** Set by the page Claude opens in a chat (scripts/build-connector.mjs), and nowhere else. */
export function claudeLink(): ClaudeLink | null {
  return (window as unknown as { openidiomClaude?: ClaudeLink }).openidiomClaude ?? null;
}
