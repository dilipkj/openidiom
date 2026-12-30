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
  | { kind: 'forward' }
  | { kind: 'repeat' }
  | { kind: 'reshow' }
  | { kind: 'help' }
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

const SCROLL_BY = /^(?:(?:scroll|page|go|move|keep scrolling) )?(down|up)( a bit| a little| a little bit| a tad| slightly| half a page| some more| more)?$/;
const SCROLL_FAR = /^(?:(?:scroll|go|move) )?(down|up) a lot$/;
const AGAIN = /^(?:again|more|keep going|(a little more|a bit more))$/;
const TOP = /^(?:(?:(?:go|scroll|back|jump|take me)(?: back)?(?: up)? )?(?:to )?(?:the )?(?:very )?top(?: of (?:the|this) page)?|(?:(?:go|scroll) )?all the way up)$/;
const BOTTOM = /^(?:(?:(?:go|scroll|jump|take me)(?: down)? )?(?:to )?(?:the )?(?:very )?(?:bottom|end)(?: of (?:the|this) page)?|(?:(?:go|scroll) )?all the way down)$/;
const NEXT_SECTION = new RegExp('^(?:(?:go|scroll|jump|skip) to )?(?:the )?next ' + UNIT + '$');
const PREVIOUS_SECTION = new RegExp('^(?:(?:go|scroll|jump) (?:back )?to )?(?:the )?(?:previous|last|prior) ' + UNIT + '$');
const SECTION_N = new RegExp('^(?:(?:go to|jump to|scroll to|show|open) )?(?:the )?' + UNIT + ' (?:number )?' + NUMBER + '$');
const CLEAR = /^(?:clear(?: everything| all| it| highlights| the highlights| the page| ink| the ink)?|erase(?: everything| all)?)$/;
const STOP = /^(?:stop|stop it|stop talking|quiet|be quiet|hush|cancel)$/;
const BACK = /^(?:(?:go |take me )?back(?: a page| one page)?|(?:go (?:back )?to the |go to |the )?(?:previous|last) page)$/;
const FORWARD = /^(?:go )?forward(?: a page| one page)?$/;
const REPEAT = /^(?:(?:say|repeat) (?:that|it)(?: again| once more| one more time)?|(?:can you )?repeat(?: that| it| yourself)?|what did you (?:just )?say|come again|once more)$/;
const RESHOW = /^(?:show(?: me)?(?: (?:that|it))? again|show me (?:that|it) (?:again|once more)|where was (?:that|it)(?: again)?|highlight (?:that|it) again|(?:take me|go) back to that)$/;
const HELP = /^(?:help|help me|what can (?:you do|i (?:say|ask|do))(?: here)?|what can i ask you|how does this work|how do i use (?:this|you))$/;
const OPEN_VERB = /^(?:go to|go back to|back to|open|open up|show me|show|let me see|i want to see|can i see|take me to|take me back to|switch to|navigate to|bring up|pull up|jump to|move to|lets go to|lets see|go) /;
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
    const pages = (m[2] && !/more$/.test(m[2]) ? 0.5 : 1) * (down ? 1 : -1);
    return { kind: 'scroll', cmd: { kind: 'by', pages }, name: down ? 'scroll down' : 'scroll up' };
  }
  m = q.match(SCROLL_FAR);
  if (m) return { kind: 'scroll', cmd: { kind: 'by', pages: m[1] === 'down' ? 3 : -3 }, name: m[1] === 'down' ? 'scroll down' : 'scroll up' };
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
  if (FORWARD.test(q)) return { kind: 'forward', name: 'go forward' };
  if (REPEAT.test(q) || REPEAT.test(full)) return { kind: 'repeat', name: 'say it again' };
  if (RESHOW.test(q)) return { kind: 'reshow', name: 'show it again' };

  const page = findPage(q.replace(OPEN_VERB, ''), ctx.pages ?? []);
  if (page) return { kind: 'open', page: page.id, name: 'open ' + (page.name.trim().toLowerCase() || page.id) };
  // After the pages, because an app can have one called Help.
  if (HELP.test(q) || HELP.test(full)) return { kind: 'help', name: 'help' };
  return null;
}
