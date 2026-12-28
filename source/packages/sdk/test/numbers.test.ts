import { describe, expect, it } from 'vitest';
import { unbackedNumbers } from '../src/numbers';
import type { Snapshot } from '../src/types';

const year = new Date().getFullYear();
const snap = (...texts: string[]): Snapshot => ({
  page: 'home',
  pages: [{ id: 'home', name: 'Home' }],
  passages: texts.map((text, i) => ({ id: `H${i + 1}`, page: 'home', text })),
  controls: [{ id: 'seats', page: 'home', kind: 'field', label: 'Seats', value: '140', risk: 'runs' }],
});
const made = (line: string, ...texts: string[]): string[] => unbackedNumbers(line, snap(...texts), 'Is it more than 75?');

describe('numbers in a spoken line', () => {
  it('finds a number that no passage, control or ask has', () => {
    expect(made('There are 987,654 withheld results.', 'Withheld: 19 results.')).toEqual(['987,654']);
    expect(made('It costs $52,000.', 'The quote is $48,000.')).toEqual(['52,000']);
    expect(made('It is 45% done.', '40% done')).toEqual(['45%']);
    expect(made('MATH203 is late.', 'CHEM201 is late.')).toEqual(['203']);
    expect(made('It closed in 1998.', 'Closed last year.')).toEqual(['1998']);
  });

  it('takes a number as another spelling writes it', () => {
    for (const [line, text] of [
      ['It is $48,000.', 'Quote: $48000'], ['It is $48K.', 'Quote: $48,000'], ['It is 2.5 million.', 'Total $2,500,000'], ['Total 1.234,56 euros.', 'Total 1,234.56'],
      ['It is 1 234 567.', 'Sum 1,234,567'], ['It is 1,234,567.', 'Sum 1 234 567'], ['It closes January 15.', 'Close date 2027-01-15'], ['It is 25%.', 'Rate 0.25'],
    ]) expect(made(line!, text!), line).toEqual([]);
  });

  it('allows rounding, but not far', () => {
    expect(made('About 1.2 million.', '1,234,567 visits')).toEqual([]);
    expect(made('About 37%.', '36.8% of seats')).toEqual([]);
    expect(made('About 50 papers.', '45 papers')).toEqual(['50']);
    expect(made('It was 2020.', '2019 results')).toEqual(['2020']);
  });

  it('allows a value the model has just filled in, and today', () => {
    const line = 'I set the close date to January 28.';
    const s = snap('Closes January 15.');
    s.controls = [];
    const real = Date.now;
    Date.now = () => Date.parse('2027-01-10T12:00:00Z');
    try {
      expect(unbackedNumbers(line, s, 'push it two weeks')).toEqual(['28']);
      expect(unbackedNumbers(line, s, 'push it two weeks', ['2027-01-28'])).toEqual([]);
      expect(unbackedNumbers('Today is January 10.', s, 'what day is it')).toEqual([]);
    } finally {
      Date.now = real;
    }
  });

  it('allows small counts, years near now, the ask and the controls', () => {
    expect(made('Three deals, 4 of them late.', 'Acme. Initech.')).toEqual([]);
    expect(made(`It closes on March 3, ${year + 1}.`, 'Mar 3')).toEqual([]);
    expect(made('Not more than 75. The field says 140.', 'Nothing here.')).toEqual([]);
  });
});
