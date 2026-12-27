/**
 * The landing page's hero and the sample app show the same asks, so they must say the same things.
 * The hero takes its words from the sample app; these tests fail if either side stops doing that.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LINES } from '../../../packages/sdk/src/runner';
import { DEMO_LINES, SAVE_LINES } from '../../sample-crm/src/strings';
import { wordsHTML } from '../src/prerender';
import { CARD, SAYS, moments, starts } from '../src/script';
import trail from '../src/trail.json';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('the hero says what the sample app says', () => {
  it('speaks the sample app\'s lines', () => {
    // The last two lines belong to this page alone: the pointing ask and the view made by asking.
    expect(SAYS.slice(1, 6)).toEqual([
      'The Acme Corp renewal is worth $48,000.',
      'Saved. The Acme renewal now closes January 30, 2027.',
      "I can't do that. Your team's policy does not let me email every contact.",
      'Left the Acme renewal as it was.',
      'Move Acme to January 30, 2027?',
    ]);
  });

  it('shows the sample app\'s card, with the note the bar puts on it', () => {
    expect(CARD.detail).toBe('Close date from January 15, 2027 to January 30, 2027.');
    expect(CARD.note).toBe(DEFAULT_LINES.approveNoteHold.replace('{button}', CARD.button));
  });

  it('is wired to the shared words on both sides, with no copy of its own', () => {
    const page = read('../index.html');
    for (const mark of Object.keys(wordsHTML())) expect(page).toContain(mark);
    const app = read('../../sample-crm/src/main.ts') + read('../../sample-crm/src/demo.ts');
    for (const use of ['SAVE_LINES.title', 'SAVE_LINES.button', 'SAVE_LINES.dateChange(', 'SAVE_LINES.ask(', 'SAVE_LINES.saved(', 'SAVE_LINES.declined', 'DEMO_LINES.worth(', 'DEMO_LINES.worthNote', 'DEMO_LINES.bulk']) {
      expect(app, use).toContain(use);
    }
    for (const said of [SAVE_LINES.title, SAVE_LINES.declined, DEMO_LINES.worthNote, DEMO_LINES.bulk]) expect(page).not.toContain(said);
  });

  it('puts the date back when the visitor declines, and the trail says so', () => {
    const list = moments('decline');
    const at = list.findIndex((m) => m.id === 'declined-2') + 1;
    const after = starts(list)[at];
    expect(after).toMatchObject({ edit: false, unsaved: false, typed: 0, card: false });
    expect(trail.decline.map((e) => e.type).slice(0, 2)).toEqual(['approval', 'reverted']);
  });
});
