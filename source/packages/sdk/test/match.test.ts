import { describe, expect, it } from 'vitest';
import { matchRows, shortDate, wordsOf } from '../src/web/match';

const page = (...lines: string[]) => lines.map((text, i) => ({ id: `P${i + 1}`, page: 'x', heading: '', text }));
const found = (columns: string[], rows: string[][], lines: string[]): (string | null)[] => {
  const m = matchRows(columns, rows, page(...lines));
  return rows.map((_, i) => m.get(i)?.passage ?? null);
};

describe('finding a tool\'s rows on the page', () => {
  it('goes by the name, whole words only', () => {
    expect(found(['Company', 'Stage'], [['Company 9', 'Won']], ['Company 95 | $9 | Won', 'Company 9 | $4 | Open'])).toEqual(['P2']);
  });
  it('never goes by a value many rows share', () => {
    expect(found(['Company', 'Stage', 'Amount', 'Close date'], [['Globex', 'Won', '$4,000', '2027-01-05']], ['Acme | Won | $4,000 | January 5, 2027'])).toEqual([null]);
  });
  it('uses the other values when a name is there twice, and leaves it when they do not settle it', () => {
    const lines = ['Acme | Renewal | $4,000', 'Acme | Pilot | $900'];
    expect(found(['Company', 'Amount'], [['Acme', '900']], lines)).toEqual(['P2']);
    expect(found(['Company', 'Amount'], [['Acme', '77']], lines)).toEqual([null]);
  });
  it('takes a number as a name only where the heading says it is one', () => {
    expect(found(['Order no', 'Amount'], [['10234', '500']], ['10234 | Acme'])).toEqual(['P1']);
    expect(found(['Score', 'Amount'], [['10234', '500']], ['10234 | Acme'])).toEqual([null]);
  });
  it('says which values the page does not have, however they are written', () => {
    const m = matchRows(['Client', 'Amount', 'Closed', 'By'], [['Acme', '4000', '2026-12-04', 'Card']], page('Acme. $4,000.00, on December 4, 2026.')).get(0)!;
    expect(m.missing).toEqual([3]);
    expect(m.range).toEqual({ start: 0, end: 4 });
    expect(wordsOf('4000')!.test('$14,000')).toBe(false);
    expect(wordsOf('4000')!.test('$4,000,000')).toBe(false);
    expect(['2026-12-04', 'December 4, 2026', 'May 4, 2026', 'Acme'].map(shortDate)).toEqual(['Dec 4, 2026', 'Dec 4, 2026', 'May 4, 2026', 'Acme']);
    expect(wordsOf('(a+')!.test('x (a+ y')).toBe(true);
  });
});
