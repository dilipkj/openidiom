/**
 * Words the sample app says that the landing page shows as well. The page's hero takes them from
 * here, so the two never tell a different story: apps/site/test/strings.test.ts holds them together.
 */
export const DEMO_LABEL = 'Demo, scripted';
export const LIVE_LABEL = 'Live model';
export const CLAUDE_LABEL = 'Your Claude';

export const DEMO_LINES = {
  worth: (amount: string): string => `The Acme Corp renewal is worth ${amount}.`,
  worthNote: 'Renewal value',
  keyword: 'Demo mode knows the sample questions. This is only a keyword match.',
  none: 'Demo mode knows the sample questions. Try one of those.',
  bulk: "I can't do that. Your team's policy does not let me email every contact.",
  next: 'Pick another model in settings for your own questions',
};

/** What the save card and the lines around it say. */
export const SAVE_LINES = {
  title: 'Save changes to the Acme Corp renewal?',
  button: 'Save changes',
  dateChange: (from: string, to: string): string => `Close date from ${from} to ${to}.`,
  ask: (to: string): string => `Move Acme to ${to}?`,
  saved: (close: string): string => `Saved. The Acme renewal now closes ${close}.`,
  declined: 'Left the Acme renewal as it was.',
};
