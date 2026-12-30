import { describe, expect, it } from 'vitest';
import northbeam from '../../../fixtures/northbeam.json';
import { matchInstant } from '../src/instant';
import { createMemoryAdapter } from '../src/testing';
import type { AppFixture } from '../src/testing';
import type { PageInfo } from '../src/types';

const app = northbeam as unknown as AppFixture;

async function pages(): Promise<PageInfo[]> {
  return (await createMemoryAdapter(app).snapshot()).pages;
}

describe('matchInstant', () => {
  it('matches every scroll command', async () => {
    const ctx = { pages: await pages(), pending: false };
    const scroll = (raw: string) => matchInstant(raw, ctx);
    expect(scroll('scroll down')).toEqual({ kind: 'scroll', cmd: { kind: 'by', pages: 1 }, name: 'scroll down' });
    expect(scroll('Scroll up.')).toEqual({ kind: 'scroll', cmd: { kind: 'by', pages: -1 }, name: 'scroll up' });
    expect(scroll('page down')).toMatchObject({ cmd: { kind: 'by', pages: 1 } });
    expect(scroll('page up')).toMatchObject({ cmd: { kind: 'by', pages: -1 } });
    expect(scroll('scroll down a bit')).toMatchObject({ cmd: { kind: 'by', pages: 0.5 } });
    expect(scroll('up a little')).toMatchObject({ cmd: { kind: 'by', pages: -0.5 } });
    expect(scroll('please scroll down')).toMatchObject({ kind: 'scroll', cmd: { kind: 'by', pages: 1 } });

    expect(scroll('top')).toMatchObject({ kind: 'scroll', cmd: { kind: 'top' } });
    expect(scroll('Go to the top')).toMatchObject({ cmd: { kind: 'top' } });
    expect(scroll('bottom')).toMatchObject({ cmd: { kind: 'bottom' } });
    expect(scroll('go to the end')).toMatchObject({ cmd: { kind: 'bottom' } });
    expect(scroll('next section')).toMatchObject({ cmd: { kind: 'next-section' } });
    expect(scroll('previous section')).toMatchObject({ cmd: { kind: 'previous-section' } });
    expect(scroll('section 3')).toMatchObject({ cmd: { kind: 'section', index: 2 }, name: 'section 3' });
    expect(scroll('go to section two')).toMatchObject({ cmd: { kind: 'section', index: 1 } });
  });

  it('matches again, clear, stop and back', async () => {
    const ctx = { pages: await pages(), pending: false };
    expect(matchInstant('again', ctx)).toEqual({ kind: 'again', name: 'again' });
    expect(matchInstant('more', ctx)).toMatchObject({ kind: 'again' });
    expect(matchInstant('keep going', ctx)).toMatchObject({ kind: 'again' });
    expect(matchInstant('a little more', ctx)).toEqual({ kind: 'again', half: true, name: 'again' });
    expect(matchInstant('clear', ctx)).toEqual({ kind: 'clear', name: 'clear' });
    expect(matchInstant('Clear the highlights', ctx)).toMatchObject({ kind: 'clear' });
    expect(matchInstant('stop', ctx)).toEqual({ kind: 'stop', name: 'stop' });
    expect(matchInstant('Quiet!', ctx)).toMatchObject({ kind: 'stop' });
    expect(matchInstant('be quiet', ctx)).toMatchObject({ kind: 'stop' });
    expect(matchInstant('go back', ctx)).toEqual({ kind: 'back', name: 'go back' });
    expect(matchInstant('back', ctx)).toMatchObject({ kind: 'back' });
  });

  it('goes forward, says and shows the answer again, and helps', async () => {
    const ctx = { pages: await pages(), pending: false };
    const kind = (raw: string) => matchInstant(raw, ctx)?.kind ?? null;
    for (const q of ['go forward', 'Forward']) expect(kind(q), q).toBe('forward');
    for (const q of ['go back a page', 'the last page', 'take me back']) expect(kind(q), q).toBe('back');
    for (const q of ['say that again', 'Can you repeat that?', 'what did you say', 'repeat that please']) expect(kind(q), q).toBe('repeat');
    for (const q of ['show me again', 'show me that again', 'where was that?', 'highlight it again']) expect(kind(q), q).toBe('reshow');
    for (const q of ['help', 'What can you do?', 'what can I say', 'how does this work']) expect(kind(q), q).toBe('help');
    expect(matchInstant('scroll down a lot', ctx)).toMatchObject({ cmd: { kind: 'by', pages: 3 } });
    expect(matchInstant('scroll down some more', ctx)).toMatchObject({ cmd: { kind: 'by', pages: 1 } });
    expect(matchInstant('all the way down', ctx)).toMatchObject({ cmd: { kind: 'bottom' } });
    expect(matchInstant('back to the top of the page', ctx)).toMatchObject({ cmd: { kind: 'top' } });
    for (const q of ['go back to deals', 'let me see the deals page', "let's go to deals", 'pull up deals', 'go to deals please']) expect(matchInstant(q, ctx), q).toMatchObject({ kind: 'open', page: 'deals' });
    // A page called Help is a page.
    expect(matchInstant('help', { pages: [{ id: 'h', name: 'Help' }], pending: false })).toMatchObject({ kind: 'open', page: 'h' });
    // Anything longer is a question for the model.
    for (const q of ['help me find the Acme invoice', 'what can you do about Acme', 'show me again which deals are late', 'say that again about Globex', 'repeat customers', 'back orders', 'forward the invoice', 'what did you say Acme owes', 'go back to the deal with Globex', 'top deals', 'bottom line', 'show the last page of the contract']) expect(kind(q), q).toBeNull();
  });

  it('opens a page by name and by alias, with or without a verb', async () => {
    const ctx = { pages: await pages(), pending: false };
    expect(matchInstant('open deals', ctx)).toEqual({ kind: 'open', page: 'deals', name: 'open deals' });
    expect(matchInstant('Open the Deals page', ctx)).toMatchObject({ kind: 'open', page: 'deals' });
    expect(matchInstant('go to the pipeline', ctx)).toMatchObject({ kind: 'open', page: 'deals' });
    expect(matchInstant('show me opportunities', ctx)).toMatchObject({ kind: 'open', page: 'deals' });
    expect(matchInstant('take me to the dashboard', ctx)).toMatchObject({ kind: 'open', page: 'home' });
    expect(matchInstant('analytics please', ctx)).toMatchObject({ kind: 'open', page: 'reports' });
    expect(matchInstant('Deals', ctx)).toMatchObject({ kind: 'open', page: 'deals' });
    expect(matchInstant('open the pod bay doors', ctx)).toBeNull();
    expect(matchInstant('open deals', { pages: [], pending: false })).toBeNull();
  });

  it('gives approve and decline only while a card is open', async () => {
    const list = await pages();
    const open = { pages: list, pending: true };
    const shut = { pages: list, pending: false };
    for (const word of ['yes', 'Yes, approve!', 'approve', 'approve it', 'confirm', 'go ahead', 'do it', 'yes please']) {
      expect(matchInstant(word, open), word).toEqual({ kind: 'decide', approve: true, name: 'approve' });
      expect(matchInstant(word, shut), word).toBeNull();
    }
    for (const word of ['no', 'No.', 'cancel', 'not now', 'never mind', 'no thanks']) {
      expect(matchInstant(word, open), word).toEqual({ kind: 'decide', approve: false, name: 'decline' });
      expect(matchInstant(word, shut)?.kind ?? null, word).not.toBe('decide');
    }
    // Said in passing, so never taken as a yes.
    for (const word of ['ok', 'sure', 'yeah right', 'approve the Acme renewal and send the reminder']) {
      expect(matchInstant(word, open)?.kind ?? null, word).not.toBe('decide');
    }
  });

  it('leaves real questions to the model', async () => {
    const ctx = { pages: await pages(), pending: false };
    expect(matchInstant('What is the Acme renewal worth?', ctx)).toBeNull();
    expect(matchInstant('Move the Acme close date to January 22', ctx)).toBeNull();
    expect(matchInstant('', ctx)).toBeNull();
    expect(matchInstant('   ', ctx)).toBeNull();
    expect(matchInstant('scroll down '.repeat(20), ctx)).toBeNull();
  });
});
