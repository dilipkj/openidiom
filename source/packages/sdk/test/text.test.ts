import { describe, expect, it } from 'vitest';
import type { Passage } from '../src/types';
import {
  clampWords,
  closestText,
  cleanSay,
  clip,
  countWords,
  findQuote,
  findQuotes,
  globMatch,
  idKey,
  keywords,
  locateQuote,
  matchAny,
  normMap,
  passageKey,
  rankPassages,
  startsWord,
  sha256Hex,
  stableStringify,
} from '../src/text';

/** Finds the quote and returns the raw words it points at, or null. */
function slice(text: string, quote: string): string | null {
  const r = findQuote(text, quote);
  return r ? text.slice(r.start, r.end) : null;
}

const D2 = 'Acme Corp renewal. $48,000. Stage: Proposal. Owner: Priya Raman. Closes January 15, 2027.';
const D5 = 'The renewal quote is $48,000 for 120 seats on a one year term. A 5% discount applies if Acme signs before January 15.';
const D7 = "Risk: Acme's finance team has a spending freeze until January 20, which may push the signature past the close date.";

describe('normMap', () => {
  it('collapses whitespace, straightens quotes and dashes, lower-cases and maps back to raw offsets', () => {
    const raw = '  Acme\u2019s \u201cQuote\u201d \u2014\n\tOne\u2013Year ';
    const { norm, map } = normMap(raw);
    expect(norm).toBe('acme\'s "quote" - one-year ');
    expect(map.length).toBe(norm.length);
    for (let i = 0; i < norm.length; i++) {
      if (norm[i] === ' ') expect(/\s/.test(raw[map[i]])).toBe(true);
      else expect(normMap(raw[map[i]]).norm).toBe(norm[i]);
    }
  });

  it('drops zero-width characters and keeps surrogate pairs whole', () => {
    const { norm, map } = normMap('co\u00adop \ud83d\ude00X');
    expect(norm).toBe('coop \ud83d\ude00x');
    expect(map).toEqual([0, 1, 3, 4, 5, 6, 7, 8]);
  });

  it('gives empty output for anything that is not text', () => {
    expect(normMap(undefined as unknown as string)).toEqual({ norm: '', map: [] });
  });
});

describe('findQuote', () => {
  it('finds an exact quote and its offsets slice back to it', () => {
    const r = findQuote(D2, 'Closes January 15, 2027');
    expect(r).toEqual({ start: D2.indexOf('Closes'), end: D2.indexOf('Closes') + 'Closes January 15, 2027'.length });
  });

  it('matches across different whitespace and returns the raw span', () => {
    const text = 'Open  pipeline\n\t is $1.24M across\u00a014 deals.';
    expect(slice(text, 'Open pipeline is $1.24M across 14 deals')).toBe('Open  pipeline\n\t is $1.24M across\u00a014 deals');
    expect(slice('Open pipeline is $1.24M', '  Open   pipeline  ')).toBe('Open pipeline');
  });

  it('treats curly and straight quotes as the same', () => {
    expect(slice(D7, 'Acme\u2019s finance team')).toBe("Acme's finance team");
    const curly = 'The note says \u201csend it today\u201d and Acme\u2019s team agreed.';
    expect(slice(curly, '"send it today" and Acme\'s team')).toBe('\u201csend it today\u201d and Acme\u2019s team');
  });

  it('treats en and em dashes as hyphens', () => {
    expect(slice('A one\u2013year term \u2014 renewable.', 'one-year term - renewable')).toBe('one\u2013year term \u2014 renewable');
    expect(slice('A one-year term.', 'one\u2014year term')).toBe('one-year term');
  });

  it('ignores case', () => {
    expect(slice(D2, 'ACME CORP RENEWAL')).toBe('Acme Corp renewal');
  });

  it('drops quote marks and trailing punctuation from the quote on the second try', () => {
    expect(slice(D5, '$48,000 for 120 seats,')).toBe('$48,000 for 120 seats');
    expect(slice(D5, '\u201c$48,000 for 120 seats\u201d')).toBe('$48,000 for 120 seats');
    expect(slice(D5, '"applies if Acme signs before January 15!"')).toBe('applies if Acme signs before January 15');
    // The first try wins when the punctuation is in the text.
    expect(slice(D2, 'Closes January 15, 2027.')).toBe('Closes January 15, 2027.');
  });

  it('gives null for a quote that is not there, never the whole passage', () => {
    expect(findQuote(D2, 'Acme Corp renewal is $60,000')).toBeNull();
    expect(findQuote(D2, D2 + ' And more.')).toBeNull();
    expect(findQuote(D2, 'Initech')).toBeNull();
    expect(findQuote(D2, '')).toBeNull();
    expect(findQuote('', 'Acme')).toBeNull();
  });

  it('matches a single character only when it is the whole passage', () => {
    expect(findQuote('9', '9')).toEqual({ start: 0, end: 1 });
    expect(findQuote(' 9 ', '9')).toEqual({ start: 1, end: 2 });
    expect(findQuote('19', '9')).toBeNull();
    expect(findQuote('9 papers', '9')).toBeNull();
    expect(findQuote('—', '—')).toBeNull();
  });

  it('never matches a quote shorter than two characters', () => {
    expect(findQuote(D2, 'A')).toBeNull();
    expect(findQuote(D2, '$')).toBeNull();
    expect(findQuote(D2, ' . ')).toBeNull();
    expect(findQuote('a\ud83d\ude00b', '\ud83d\ude00')).toBeNull();
    expect(findQuote(D2, '"A"')).toBeNull();
    expect(slice(D2, '15')).toBe('15');
  });

  it('returns offsets that slice back to the right raw text in every case', () => {
    const text = 'Risk:  Acme\u2019s finance team \u2014 has a\nspending freeze until January 20.';
    for (const quote of ["Acme's finance team - has a spending freeze", 'FREEZE UNTIL JANUARY 20.', '"spending freeze"', 'Risk: Acme']) {
      const r = findQuote(text, quote);
      expect(r).not.toBeNull();
      const raw = text.slice(r!.start, r!.end);
      expect(normMap(raw).norm.trim()).toBe(normMap(quote).norm.trim().replace(/^"|"$/g, ''));
    }
  });

  it('refuses input that is not text', () => {
    expect(findQuote(D2, 48000 as unknown as string)).toBeNull();
    expect(findQuote(null as unknown as string, 'Acme')).toBeNull();
  });
});

describe('findQuotes', () => {
  const all = (text: string, quote: string) => findQuotes(text, quote).ranges.map((r) => text.slice(r.start, r.end));

  it('writes out ligatures, the one-character ellipsis and full-width forms before comparing', () => {
    expect(slice('The \ufb01nal o\ufb03ce fee', 'final office fee')).toBe('\ufb01nal o\ufb03ce fee');
    expect(slice('Loading\u2026 done', 'Loading... done')).toBe('Loading\u2026 done');
    expect(slice('\uff11\uff12\uff13 units', '123 units')).toBe('\uff11\uff12\uff13 units');
  });

  it('falls back to letters and figures when only the punctuation is off', () => {
    const text = 'Net 30, due June 4. Follow-up call; signa-\nture page (draft).';
    expect(findQuotes(text, 'Net 30 due June 4')).toEqual({ ranges: [{ start: 0, end: 18 }], loose: true });
    expect(slice(text, 'follow up call')).toBe('Follow-up call');
    expect(slice(text, 'signature page')).toBe('signa-\nture page');
    expect(slice('Total 1,219 seats', 'Total: 1219 seats')).toBe('Total 1,219 seats');
    expect(findQuotes(text, 'Net 30, due').loose).toBe(false);
  });

  it('never lets punctuation change a figure', () => {
    expect(slice('Growth was 1.5 percent', 'Growth, was 15 percent')).toBeNull();
    expect(slice('Growth was -5% this year', 'Growth: was 5% this year')).toBeNull();
    expect(slice('It costs \u20ac49 per seat', 'It costs: $49 per seat')).toBeNull();
    expect(slice('Es waren 1,5 Prozent', 'Es waren: 15 Prozent')).toBeNull();
  });

  it('never marks part of a figure or starts inside a word', () => {
    expect(slice('Paid $48,000 in full', '$48')).toBeNull();
    expect(slice('Paid $1.24M', '$1')).toBeNull();
    expect(slice('Room 1204', '204')).toBeNull();
    expect(slice('We started the art class', 'art')).toBe('art');
    expect(findQuotes('We started the art class', 'art').ranges).toEqual([{ start: 15, end: 18 }]);
    expect(slice('We started late', 'art')).toBeNull();
    // A word cut short still points at the right place when no whole one is there.
    expect(slice('Two renewals are open', 'renewal')).toBe('renewal');
    expect(slice('CHEM201 opens Monday', '201')).toBe('201');
  });

  it('has no word edges to respect in scripts written without spaces', () => {
    expect(slice('\u7d9a\u7d04\u306f\u4e00\u6708\u5341\u4e94\u65e5\u3067\u3059', '\u4e00\u6708\u5341\u4e94\u65e5')).toBe('\u4e00\u6708\u5341\u4e94\u65e5');
  });

  it('gives every place in order', () => {
    expect(all('$49 a month, or $49 a seat', '$49')).toEqual(['$49', '$49']);
  });
});

describe('locateQuote', () => {
  const plans = 'Starter is $49 a month. Team is $49 a seat. Scale is $190 a month.';
  const at = (hints?: Parameters<typeof locateQuote>[2]) => {
    const f = locateQuote(plans, '$49', hints);
    return f.range ? /^\S+ a \w+/.exec(plans.slice(f.range.start))![0] : f.miss;
  };

  it('says ambiguous rather than picking the first of two', () => {
    expect(at()).toBe('ambiguous');
    expect(locateQuote(plans, '$49')).toMatchObject({ count: 2 });
    expect(locateQuote(plans, '$50')).toEqual({ range: null, miss: 'not_found', count: 0 });
  });

  it('takes the place beside or inside the hint, the first hint that settles it', () => {
    expect(at({ near: ['Team is $49 a seat'] })).toBe('$49 a seat');
    expect(at({ near: ['a seat'] })).toBe('$49 a seat');
    expect(at({ near: ['Starter', 'a seat'] })).toBe('$49 a month');
    expect(at({ near: ['not on this page', 'a seat'] })).toBe('$49 a seat');
    const team = plans.indexOf('Team');
    expect(at({ marked: [{ start: team, end: team + 18 }] })).toBe('$49 a seat');
    // Pointing at the figure itself says nothing about which one.
    expect(at({ near: ['$49'] })).toBe('ambiguous');
  });
});

describe('closestText', () => {
  it('gives the words that share the most with the quote, or nothing', () => {
    expect(closestText(D7, 'Acme has a freeze on spending until January 20')).toContain('spending freeze until January 20');
    expect(closestText(D7, 'Globex pricing tiers')).toBeNull();
    expect(closestText('', 'anything')).toBeNull();
  });
});

describe('ids', () => {
  it('compares passage ids without brackets or spaces, in upper case', () => {
    expect(passageKey('[p2]')).toBe('P2');
    expect(passageKey(' p2 ')).toBe('P2');
    expect(passageKey('[ D 7 ]')).toBe('D7');
    expect(passageKey({})).toBe('');
  });

  it('compares page and control ids trimmed, in lower case', () => {
    expect(idKey(' Deals ')).toBe('deals');
    expect(idKey('ACME-Save')).toBe('acme-save');
    expect(idKey(null)).toBe('');
  });
});

describe('clampWords', () => {
  const s = 'The renewal is $48,000. It closes January 15. Ask Priya for the quote in writing before then.';

  it('cuts at the last sentence end inside the limit', () => {
    expect(clampWords(s, 8)).toEqual({ text: 'The renewal is $48,000. It closes January 15.', trimmed: true });
    expect(clampWords(s, 6)).toEqual({ text: 'The renewal is $48,000.', trimmed: true });
  });

  it('cuts mid-sentence at the word limit and ends with a full stop', () => {
    expect(clampWords('The renewal quote is forty eight thousand dollars for the seats', 5)).toEqual({ text: 'The renewal quote is forty.', trimmed: true });
    expect(clampWords('Open pipeline, up eight percent', 2)).toEqual({ text: 'Open pipeline.', trimmed: true });
  });

  it('goes back to where the phrase starts rather than cut through it, and never drops half of a condition', () => {
    expect(clampWords('The Acme Corp renewal is worth $48,000 for 120 seats on a one year term.', 14).text).toBe('The Acme Corp renewal is worth $48,000 for 120 seats.');
    expect(clampWords('Your two notes are on the Acme renewal and the Globex pilot, so I am answering both now.', 14).text).toBe('Your two notes are on the Acme renewal and the Globex pilot.');
    expect(clampWords('Acme gets five percent off the renewal price if they sign before January 15 of 2027.', 14).text).toBe('Acme gets five percent off the renewal price if they sign before January 15.');
  });

  it('does not count an abbreviation as a sentence end', () => {
    expect(clampWords('Talk to Dr. Lee about the renewal today', 4)).toEqual({ text: 'Talk to Dr. Lee.', trimmed: true });
  });

  it('leaves a short line alone, with whitespace collapsed', () => {
    expect(clampWords('  The renewal  is $48,000. ', 14)).toEqual({ text: 'The renewal is $48,000.', trimmed: false });
    expect(countWords('  one two\nthree ')).toBe(3);
  });

  it('never ends with two full stops', () => {
    expect(clampWords('Priya works at Acme Inc. in the sales team', 5).text).toBe('Priya works at Acme Inc.');
  });
});

describe('cleanSay and clip', () => {
  it('strips markdown marks, code fences and newlines', () => {
    expect(cleanSay('**Renewal** is `$48,000`,\n\n_due_ [January 15](https://crm.example/deals).')).toBe('Renewal is $48,000, due January 15.');
    expect(cleanSay('# Answer\n- The quote is $48,000.\n> It closes soon.')).toBe('Answer The quote is $48,000. It closes soon.');
    expect(cleanSay('```json\nOpen pipeline\n```')).toBe('Open pipeline');
    expect(cleanSay('Press acme_save at 5 * 3 percent')).toBe('Press acme_save at 5 * 3 percent');
    expect(cleanSay(undefined as unknown as string)).toBe('');
  });

  it('clip trims, collapses whitespace and cuts', () => {
    expect(clip('  a  b\n c  ', 10)).toBe('a b c');
    expect(clip('abcdef', 3)).toBe('abc');
    expect(clip('ab cd', 3)).toBe('ab');
    expect(clip(48000, 10)).toBe('48000');
    expect(clip({ a: 1 }, 10)).toBe('');
    expect(clip('x'.repeat(5_000_000), 4)).toBe('xxxx');
  });
});

describe('stableStringify and sha256Hex', () => {
  it('sorts keys at every level', () => {
    const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: null }, u: undefined };
    const b = { a: { c: null, d: [3, { y: 2, z: 1 }] }, b: 1 };
    expect(stableStringify(a)).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
    expect(stableStringify(a)).toBe(stableStringify(b));
  });

  it('matches JSON for plain values and never throws', () => {
    expect(stableStringify([1, 'two', true, null, undefined])).toBe('[1,"two",true,null,null]');
    expect(stableStringify(new Date(0))).toBe('"1970-01-01T00:00:00.000Z"');
    const cycle: Record<string, unknown> = { a: 1 };
    cycle.self = cycle;
    expect(stableStringify(cycle)).toBe('{"a":1,"self":"[Circular]"}');
    const trap = Object.defineProperty({}, 'x', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    expect(stableStringify({ trap })).toBe('{"trap":"[Unreadable]"}');
  });

  it('hashes known values', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('globMatch and matchAny', () => {
  it('is case-insensitive and needs the whole value to match', () => {
    expect(globMatch('deals', 'DEALS')).toBe(true);
    expect(globMatch('deals', 'deals-2')).toBe(false);
    expect(globMatch(' deals ', 'deals')).toBe(true);
  });

  it('lets * match any run of characters, including none', () => {
    expect(globMatch('*', '')).toBe(true);
    expect(globMatch('*', 'https://crm.example/anything?x=1')).toBe(true);
    expect(globMatch('*.example.com', 'api.example.com')).toBe(true);
    expect(globMatch('*.example.com', 'example.com')).toBe(false);
    expect(globMatch('https://crm.example/*', 'https://crm.example/deals/42')).toBe(true);
    expect(globMatch('a*b*c', 'aXbYc')).toBe(true);
    expect(globMatch('a*b*c', 'abc')).toBe(true);
    expect(globMatch('a*b*c', 'aXcYb')).toBe(false);
    expect(globMatch('a*a', 'a')).toBe(false);
  });

  it('treats every other character literally', () => {
    expect(globMatch('a.b', 'axb')).toBe(false);
    expect(globMatch('a?b', 'axb')).toBe(false);
    expect(globMatch('[x]', '[x]')).toBe(true);
  });

  it('matchAny tries every pattern against every candidate and skips empty ones', () => {
    expect(matchAny(['billing', '*/admin/*'], ['deals', 'https://crm.example/admin/users'])).toBe(true);
    expect(matchAny(['billing'], [undefined, '', null, 'deals'])).toBe(false);
    expect(matchAny(['*'], [])).toBe(false);
  });
});

describe('keywords and rankPassages', () => {
  it('drops stop words and short words and stems', () => {
    expect(keywords('When does the Acme renewal close?')).toEqual(['acme', 'renewal', 'close']);
    expect(keywords('red deals')).toEqual(['red', 'deal']);
  });

  it('weighs heading hits 3, text hits 1, the current page 0.5 and the bias', () => {
    const passages: Passage[] = [
      { id: 'A1', page: 'a', text: 'Something about renewals.' },
      { id: 'B1', page: 'b', text: 'Nothing here.', heading: 'Renewal terms' },
      { id: 'C1', page: 'c', text: 'Renewal date.', bias: -1 },
    ];
    const ranked = rankPassages(passages, 'renewal', 'a');
    expect(ranked.map((r) => [r.passage.id, r.score])).toEqual([
      ['B1', 3],
      ['A1', 1.5],
      ['C1', 0],
    ]);
  });

  it('matches keywords at the start of a word only', () => {
    const passages: Passage[] = [
      { id: 'N1', page: 'x', text: 'Northwind Traders renewal.' },
      { id: 'W1', page: 'x', text: 'Deals we won and lost.', heading: 'Wins this quarter' },
    ];
    expect(rankPassages(passages, 'wins').map((r) => [r.passage.id, r.score])).toEqual([
      ['W1', 3],
      ['N1', 0],
    ]);
    expect(startsWord('the winning deal', 'win')).toBe(true);
    expect(startsWord('northwind', 'win')).toBe(false);
    expect(startsWord('$48,000 renewal', '$48')).toBe(true);
    expect(startsWord('', 'x')).toBe(false);
  });

  it('keeps document order on ties and survives junk', () => {
    const passages = [
      { id: 'P1', page: 'x', text: 'alpha' },
      null,
      { id: 'P2', page: 'x', text: 'alpha' },
      { id: 'P3', page: 'x', text: 42 },
    ] as unknown as Passage[];
    expect(rankPassages(passages, 'alpha').map((r) => r.passage.id)).toEqual(['P1', 'P2', 'P3']);
  });
});
