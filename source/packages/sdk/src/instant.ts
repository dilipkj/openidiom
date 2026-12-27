import type { PageInfo, ScrollCommand } from './types';

/**
 * A request that is matched locally and never sent to a model.
 * `half` on `again` means "a little more": repeat the last scroll at half the distance.
 */
export type InstantCommand = { name: string } & (
  | { kind: 'scroll'; cmd: ScrollCommand }
  | { kind: 'again'; half?: boolean }
  | { kind: 'clear' }
  | { kind: 'stop' }
  | { kind: 'back' }
  | { kind: 'open'; page: string }
  | { kind: 'decide'; approve: boolean }
);

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const NUMBER = '(\\d{1,2}|' + Object.keys(NUMBER_WORDS).join('|') + ')';
const UNIT = '(?:section|clause|part|heading)';

// Only deliberate words approve. "ok" and "sure" are left out on purpose: they are said in passing.
const APPROVE = /^(?:yes|yes please|approve|approved|i approve|approve it|approve that|yes approve|yes approve it|confirm|confirmed|i confirm|yes confirm|go ahead|yes go ahead|do it|yes do it)$/;
const DECLINE = /^(?:no|no thanks|no thank you|not now|no not now|cancel|cancel it|cancel that|no cancel|no cancel it|do not|dont|no dont|decline|never mind|nevermind|stop)$/;

const SCROLL_BY = /^(?:(?:scroll|page|go|move) )?(down|up)( a bit| a little| a little bit)?$/;
const AGAIN = /^(?:again|more|keep going|(a little more|a bit more))$/;
const TOP = /^(?:(?:go|scroll|back|jump) )?(?:to )?(?:the )?top$/;
const BOTTOM = /^(?:(?:go|scroll|jump) )?(?:to )?(?:the )?(?:bottom|end)$/;
const NEXT_SECTION = new RegExp('^(?:(?:go|scroll|jump|skip) to )?(?:the )?next ' + UNIT + '$');
const PREVIOUS_SECTION = new RegExp('^(?:(?:go|scroll|jump) (?:back )?to )?(?:the )?(?:previous|last|prior) ' + UNIT + '$');
const SECTION_N = new RegExp('^(?:(?:go to|jump to|scroll to|show|open) )?(?:the )?' + UNIT + ' (?:number )?' + NUMBER + '$');
const CLEAR = /^(?:clear(?: everything| all| it| highlights| the highlights| the page| ink| the ink)?|erase(?: everything| all)?)$/;
const STOP = /^(?:stop|stop it|stop talking|quiet|be quiet|hush|cancel)$/;
const BACK = /^(?:(?:go )?back|(?:go to the |go to |the )?previous page)$/;
const OPEN_VERB = /^(?:go to|open|show me|show|take me to|switch to|navigate to|bring up|jump to) /;
const LEADING_POLITE = /^(?:(?:please|can you|could you|would you|will you) )+/;
const TRAILING_POLITE = /(?: (?:please|for me|thanks|thank you))+$/;

/** Lower case, apostrophes dropped, every run of anything that is not a letter or digit becomes one space. */
function norm(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/['\u2018\u2019]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function findPage(rest: string, pages: PageInfo[]): PageInfo | null {
  const wants = new Set<string>();
  for (const a of [rest, rest.replace(/^(?:the|my) /, '')]) {
    wants.add(a);
    wants.add(a.replace(/ (?:page|tab|screen)$/, ''));
  }
  wants.delete('');
  for (const page of pages) {
    const keys = [page.name, page.id, ...(page.aliases ?? [])].map(norm).filter(Boolean);
    if (keys.some((k) => wants.has(k))) return page;
  }
  return null;
}

/**
 * Match a typed or spoken request against the commands that need no model.
 * Pure and synchronous. The caller runs the command and keeps what "again" needs (the last scroll).
 */
export function matchInstant(raw: string, ctx: { pages: PageInfo[]; pending: boolean }): InstantCommand | null {
  const full = norm(raw);
  if (!full || full.length > 80) return null;
  const q = full.replace(LEADING_POLITE, '').replace(TRAILING_POLITE, '') || full;

  if (ctx.pending) {
    if (APPROVE.test(full) || APPROVE.test(q)) return { kind: 'decide', approve: true, name: 'approve' };
    if (DECLINE.test(full) || DECLINE.test(q)) return { kind: 'decide', approve: false, name: 'decline' };
  }

  let m = q.match(SCROLL_BY);
  if (m) {
    const down = m[1] === 'down';
    const pages = (m[2] ? 0.5 : 1) * (down ? 1 : -1);
    return { kind: 'scroll', cmd: { kind: 'by', pages }, name: down ? 'scroll down' : 'scroll up' };
  }
  m = q.match(AGAIN);
  if (m) return m[1] ? { kind: 'again', half: true, name: 'again' } : { kind: 'again', name: 'again' };
  if (TOP.test(q)) return { kind: 'scroll', cmd: { kind: 'top' }, name: 'top' };
  if (BOTTOM.test(q)) return { kind: 'scroll', cmd: { kind: 'bottom' }, name: 'bottom' };
  if (NEXT_SECTION.test(q)) return { kind: 'scroll', cmd: { kind: 'next-section' }, name: 'next section' };
  if (PREVIOUS_SECTION.test(q)) return { kind: 'scroll', cmd: { kind: 'previous-section' }, name: 'previous section' };
  m = q.match(SECTION_N);
  if (m) {
    const n = NUMBER_WORDS[m[1]] ?? Number(m[1]);
    // The spoken number counts from 1, the command's index from 0.
    if (n >= 1) return { kind: 'scroll', cmd: { kind: 'section', index: n - 1 }, name: 'section ' + n };
  }
  if (CLEAR.test(q)) return { kind: 'clear', name: 'clear' };
  if (STOP.test(q)) return { kind: 'stop', name: 'stop' };
  if (BACK.test(q)) return { kind: 'back', name: 'go back' };

  const page = findPage(q.replace(OPEN_VERB, ''), ctx.pages ?? []);
  if (page) return { kind: 'open', page: page.id, name: 'open ' + (page.name.trim().toLowerCase() || page.id) };
  return null;
}
