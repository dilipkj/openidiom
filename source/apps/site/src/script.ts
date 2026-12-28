import type { OrbEngine } from '../../../packages/sdk/src/web/orb';
import { DEMO_LINES, SAVE_LINES } from '../../sample-crm/src/strings';

/*
 * The hero demo as data. A run is a list of moments; each moment holds one orb state for a while and
 * fires timed events. The view at any instant is a fold of every event up to it, so the demo can jump to
 * any moment and look exactly as it would have if it had played there.
 *
 * The same script feeds tools/gen-trail.mjs, which writes the hash-chained trail the demo shows, so the
 * times in the trail are the times in the demo.
 */

export type OrbState = OrbEngine['state'];
export type Branch = 'approve' | 'decline';
export type Target = 'nav' | 'amount' | 'date' | 'contact';

export interface View {
  page: 'home' | 'deals' | 'view';
  /** The person's pointer is on the page, and then rests on a deal. */
  ptr: boolean;
  ptrAt: boolean;
  /** The ring of dots round what the person pointed at. */
  ring: boolean;
  /** The name that answers what was pointed at is marked. */
  hlContact: boolean;
  /** The view the person asked for is drawn, and then kept in the menu. */
  bars: boolean;
  kept: boolean;
  /** Which ask is in the caption, 0 for none. */
  heard: number;
  heardWords: number;
  heardFinal: boolean;
  /** Which spoken line is in the caption, 0 for none. */
  say: number;
  sayWords: number;
  /** The caption reads "Needs your say-so". */
  need: boolean;
  hl: boolean;
  note: boolean;
  /** On a phone the list scrolls so the Acme row leads. */
  scroll: boolean;
  edit: boolean;
  typed: number;
  saved: boolean;
  unsaved: boolean;
  pressSave: boolean;
  card: boolean;
  pressApprove: boolean;
  toast: boolean;
  finds: number;
  /** Trail entries written so far in this run. */
  trail: number;
}

export interface TrailSpec {
  ask: number;
  type: 'ask' | 'read' | 'model' | 'action' | 'approval' | 'ran' | 'reverted' | 'done';
  data: Record<string, unknown>;
}

export interface Ev {
  at: number;
  set?: Partial<View>;
  /** A word is heard or said: the orb gets a beat of energy. */
  beat?: boolean;
  trail?: TrailSpec;
  fly?: Target;
}

export interface Moment {
  id: string;
  state: OrbState;
  /** 0 before the first ask. */
  ask: number;
  /** Which of the five chapters under the demo this moment belongs to. */
  chap: number;
  dur: number;
  /** Where a step lands inside the moment: its most telling instant. */
  pose: number;
  events: Ev[];
}

export const ASKS = ['', 'What is the Acme renewal worth?', 'Push Acme to the 30th.', 'Email every contact we have.', 'Who is my contact on this one?', 'Compare open deals by owner.'];
/** The dates as the app writes them. */
const OLD_CLOSE = 'January 15, 2027';
const NEW_CLOSE = 'January 30, 2027';
/** What the sample app says, from the sample app's own words, so this page and the app tell one story. [4] is the decline, [5] the open card. */
export const SAYS = [
  '', DEMO_LINES.worth('$48,000'), SAVE_LINES.saved(NEW_CLOSE), DEMO_LINES.bulk, SAVE_LINES.declined, SAVE_LINES.ask(NEW_CLOSE),
  // The two asks only this page shows: pointing, and a view made by asking. [6] and [7].
  'Aisha Karim is your contact on the Northwind expansion.', 'Here are open deals by owner, from Deals.',
];
export const NOTE = DEMO_LINES.worthNote;
/** The approval card. Its note is DEFAULT_LINES.approveNoteHold in the SDK, with this button's name in it. */
export const CARD = {
  title: SAVE_LINES.title,
  detail: SAVE_LINES.dateChange(OLD_CLOSE, NEW_CLOSE),
  button: SAVE_LINES.button,
  note: `Click ${SAVE_LINES.button}, type "approve", or hold to talk and say it.`,
};
export const NEW_DATE = 'Jan 30, 2027';
export const ASK_IDS = ['', 'k3v9q2', 'm8r4t1', 'p2x7w5', 't6h1c8', 'v4n9d3'];

export const STATE_NAMES: Record<OrbState, string> = {
  idle: 'Idle', listening: 'Listening', thinking: 'Thinking', going: 'Going', landed: 'Landed',
  speaking: 'Speaking', ask: 'Needs your say-so', done: 'Done', cant: 'Cannot do that', pointing: 'Pointing', building: 'Building',
};

/** One line per state, as the design canvas wrote them. */
export const STATE_NOTES: Record<OrbState, string> = {
  idle: 'Resting. It turns slowly and breathes, so you know it is there.',
  listening: 'Your voice moves across it in bands, top to bottom.',
  thinking: 'It reads what is on the page, line by line.',
  going: 'It leaves the pill and travels to the page. Each dot trails on its own spring.',
  landed: 'It overshoots a little, settles on the exact spot and marks the words.',
  speaking: 'It takes the shape of its own voice, in step with the caption.',
  ask: 'It opens into a ring and waits. Nothing changes until you answer.',
  done: 'It becomes a check mark, then goes back to rest.',
  cant: 'It parts in two and turns grey. No drama, and no pretending.',
  pointing: 'It reaches out while you pick something on the page.',
  building: 'It stacks up into bars while it makes a view for you.',
};

export const EMPTY: View = {
  page: 'home', ptr: false, ptrAt: false, ring: false, hlContact: false, bars: false, kept: false, heard: 0, heardWords: 0, heardFinal: false, say: 0, sayWords: 0, need: false,
  hl: false, note: false, scroll: false, edit: false, typed: 0, saved: false, unsaved: false,
  pressSave: false, card: false, pressApprove: false, toast: false, finds: 0, trail: 0,
};

/*
 * What the trail records, in the shapes docs/ARCHITECTURE.md fixes. Values the script cannot know (what was
 * read, prompt sizes and hashes, quote hashes, timings) are left empty here and filled in by
 * tools/gen-trail.mjs from the fixture and the SDK's own code.
 */

const READ = {};
// The proxy provider lets the server pick the model, so the trail records its model as 'server'.
const MODEL = { provider: 'proxy', host: 'app.northbeam.example', model: 'server', hop: 0 };
const ACTOR = 'jordan.lee';

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Each word of a line, one after another: in the caption, and as a beat for the orb. */
function wordEvents(key: 'heardWords' | 'sayWords', text: string, start: number, gap: number): Ev[] {
  return Array.from({ length: words(text) }, (_, i) => ({ at: start + i * gap, set: { [key]: i + 1 }, beat: true }));
}

function typing(start: number, gap: number): Ev[] {
  return Array.from({ length: NEW_DATE.length }, (_, i) => ({ at: start + i * gap, set: { typed: i + 1 } }));
}

function listen(ask: number): Ev[] {
  return [
    { at: 0, set: { heard: ask, heardWords: 0, heardFinal: false, say: 0, sayWords: 0, toast: false } },
    ...wordEvents('heardWords', ASKS[ask]!, 120, 230),
    { at: 120 + words(ASKS[ask]!) * 230 + 140, set: { heardFinal: true } },
  ];
}

/** The asks that only this page shows leave the recorded trail as it is. */
function thinkQuiet(): Ev[] {
  return [{ at: 0, set: { hl: false, note: false, hlContact: false } }];
}

function think(ask: number, page: string): Ev[] {
  return [
    // A new ask clears highlights. Ink and findings stay.
    { at: 0, set: { hl: false, note: false }, trail: { ask, type: 'ask', data: { actor: ACTOR, role: null, via: 'voice', text: ASKS[ask], page, url: `https://app.northbeam.example/${page}` } } },
    { at: 40, trail: { ask, type: 'read', data: READ } },
    { at: 90, trail: { ask, type: 'model', data: { ...MODEL } } },
  ];
}

function common(): Moment[] {
  return [
    { id: 'idle', state: 'idle', ask: 0, chap: 1, dur: 1300, pose: 600, events: [] },
    { id: 'listen-1', state: 'listening', ask: 1, chap: 1, dur: 1900, pose: 1700, events: listen(1) },
    { id: 'think-1', state: 'thinking', ask: 1, chap: 1, dur: 1100, pose: 700, events: think(1, 'home') },
    {
      id: 'go-1', state: 'going', ask: 1, chap: 2, dur: 1000, pose: 380, events: [
        { at: 0, fly: 'nav', trail: { ask: 1, type: 'action', data: { do: 'go', verdict: 'allow', rule: 'go.ok', reason: "Going to 'deals'.", target: 'deals' } } },
        { at: 560, set: { page: 'deals' } },
      ],
    },
    {
      id: 'land-1', state: 'landed', ask: 1, chap: 2, dur: 1500, pose: 960, events: [
        { at: 0, fly: 'amount' },
        { at: 600, set: { hl: true }, trail: { ask: 1, type: 'action', data: { do: 'highlight', verdict: 'allow', rule: 'quote.verified', reason: 'Quote verified in D2.', target: 'D2', quote_hash: 'QUOTE', quote_len: 7 } } },
        { at: 880, set: { note: true } },
      ],
    },
    {
      id: 'speak-1', state: 'speaking', ask: 1, chap: 2, dur: 2600, pose: 1500, events: [
        { at: 0, set: { say: 1, sayWords: 0 }, trail: { ask: 1, type: 'action', data: { do: 'say', verdict: 'allow', rule: 'say.ok', reason: `Say line of ${words(SAYS[1]!)} words.`, words: words(SAYS[1]!) } } },
        ...wordEvents('sayWords', SAYS[1]!, 60, 260),
        { at: 700, set: { finds: 1 }, trail: { ask: 1, type: 'action', data: { do: 'finding', verdict: 'allow', rule: 'finding.ok', reason: 'Finding cites D2.', target: 'D2' } } },
        { at: 2300, trail: { ask: 1, type: 'done', data: { stop: 'end', ms: 0, first_highlight_ms: 0, hops: 0, verified: 1, blocked: 0, went: 1, acted: 0, asked: 0, views: 0, said_words: words(SAYS[1]!), usage: null } } },
      ],
    },
    { id: 'rest-1', state: 'idle', ask: 1, chap: 2, dur: 1100, pose: 400, events: [] },
    // Pointing: the person's pointer rests on a deal, a ring of dots goes round it, and they ask about "this one".
    {
      id: 'point-4', state: 'idle', ask: 4, chap: 3, dur: 1500, pose: 1300, events: [
        { at: 0, set: { heard: 0, say: 0, sayWords: 0, hl: false, note: false, ptr: true } },
        { at: 80, set: { ptrAt: true } },
        { at: 900, set: { ring: true } },
      ],
    },
    { id: 'listen-4', state: 'listening', ask: 4, chap: 3, dur: 1500, pose: 1300, events: listen(4) },
    { id: 'think-4', state: 'thinking', ask: 4, chap: 3, dur: 900, pose: 600, events: thinkQuiet() },
    {
      id: 'land-4', state: 'landed', ask: 4, chap: 3, dur: 1300, pose: 900, events: [
        { at: 0, fly: 'contact' },
        { at: 600, set: { hlContact: true } },
      ],
    },
    {
      id: 'speak-4', state: 'speaking', ask: 4, chap: 3, dur: 2400, pose: 1500, events: [
        { at: 0, set: { say: 6, sayWords: 0 } },
        ...wordEvents('sayWords', SAYS[6]!, 60, 260),
        { at: 700, set: { finds: 2 } },
      ],
    },
    { id: 'rest-4', state: 'idle', ask: 4, chap: 3, dur: 900, pose: 400, events: [{ at: 0, set: { ptr: false, ptrAt: false, ring: false } }] },
    // A view made by asking: a page the app never had, drawn from the deals it already shows.
    { id: 'listen-5', state: 'listening', ask: 5, chap: 4, dur: 1700, pose: 1500, events: listen(5) },
    { id: 'think-5', state: 'thinking', ask: 5, chap: 4, dur: 1100, pose: 700, events: thinkQuiet() },
    {
      id: 'build-5', state: 'landed', ask: 5, chap: 4, dur: 1700, pose: 1400, events: [
        { at: 0, set: { page: 'view' } },
        { at: 350, set: { bars: true } },
        { at: 1200, set: { kept: true } },
      ],
    },
    {
      id: 'speak-5', state: 'speaking', ask: 5, chap: 4, dur: 2600, pose: 1600, events: [
        { at: 0, set: { say: 7, sayWords: 0 } },
        ...wordEvents('sayWords', SAYS[7]!, 60, 260),
      ],
    },
    { id: 'rest-5', state: 'idle', ask: 5, chap: 4, dur: 1000, pose: 400, events: [] },
    // Back on Deals for the change. Opening a page is free, so nothing asks.
    { id: 'listen-2', state: 'listening', ask: 2, chap: 5, dur: 1700, pose: 1500, events: [{ at: 0, set: { page: 'deals', bars: false } }, ...listen(2)] },
    { id: 'think-2', state: 'thinking', ask: 2, chap: 5, dur: 1000, pose: 600, events: think(2, 'deals') },
    // On a phone the list scrolls first, so the orb flies to where the date ends up.
    { id: 'go-2', state: 'going', ask: 2, chap: 5, dur: 800, pose: 330, events: [{ at: 0, set: { scroll: true } }, { at: 450, fly: 'date' }] },
    {
      id: 'fill-2', state: 'landed', ask: 2, chap: 5, dur: 1600, pose: 1250, events: [
        { at: 0, set: { edit: true }, trail: { ask: 2, type: 'action', data: { do: 'fill', verdict: 'allow', rule: 'fill.ok', reason: "Filling 'acme-close-date'.", target: 'acme-close-date' } } },
        ...typing(150, 55),
        { at: 900, set: { unsaved: true } },
      ],
    },
    {
      id: 'ask-2', state: 'ask', ask: 2, chap: 5, dur: 3200, pose: 1300, events: [
        { at: 0, set: { pressSave: true } },
        { at: 220, set: { pressSave: false, card: true, need: true }, trail: { ask: 2, type: 'action', data: { do: 'press', verdict: 'ask', rule: 'approval.ask', reason: "'acme-save' needs your say-so.", target: 'acme-save' } } },
        { at: 230, trail: { ask: 2, type: 'approval', data: { kind: 'control', target: 'acme-save', decision: 'asked' } } },
        { at: 300, trail: { ask: 2, type: 'action', data: { do: 'say', verdict: 'allow', rule: 'say.ok', reason: 'Say line of 7 words.', words: 7 } } },
        { at: 320, set: { say: 5, sayWords: 0 } },
        ...wordEvents('sayWords', SAYS[5]!, 380, 320),
        { at: 420, trail: { ask: 2, type: 'done', data: { stop: 'end', ms: 0, first_highlight_ms: null, hops: 0, verified: 0, blocked: 0, went: 0, acted: 1, asked: 1, views: 0, said_words: words(SAYS[5]!), usage: null } } },
        { at: 2750, set: { pressApprove: true } },
      ],
    },
  ];
}

function approved(): Moment {
  return {
    id: 'done-2', state: 'done', ask: 2, chap: 5, dur: 2600, pose: 1900, events: [
      { at: 0, set: { card: false, need: false, pressApprove: false }, trail: { ask: 2, type: 'approval', data: { kind: 'control', target: 'acme-save', decision: 'approved', how: 'click' } } },
      { at: 40, set: { saved: true, edit: false, unsaved: false, toast: true, finds: 3 }, trail: { ask: 2, type: 'ran', data: { control: 'acme-save' } } },
      { at: 200, set: { say: 2, sayWords: 0 } },
      ...wordEvents('sayWords', SAYS[2]!, 260, 240),
    ],
  };
}

function declined(): Moment {
  return {
    id: 'declined-2', state: 'idle', ask: 2, chap: 5, dur: 2400, pose: 1800, events: [
      { at: 0, set: { card: false, need: false, pressApprove: false }, trail: { ask: 2, type: 'approval', data: { kind: 'control', target: 'acme-save', decision: 'declined', how: 'click' } } },
      // A decline puts back what Open Idiom filled, as it does in the app.
      { at: 40, set: { edit: false, typed: 0, unsaved: false }, trail: { ask: 2, type: 'reverted', data: { control: 'acme-close-date', result: 'restored' } } },
      { at: 200, set: { say: 4, sayWords: 0 } },
      ...wordEvents('sayWords', SAYS[4]!, 260, 240),
    ],
  };
}

function tail(): Moment[] {
  return [{ id: 'end', state: 'idle', ask: 2, chap: 5, dur: 1700, pose: 400, events: [] }];
}

/** The ask a policy refuses. The hero no longer plays it, and the trail further down the page still records it. */
export function refusal(): Moment[] {
  return [
    { id: 'rest-2', state: 'idle', ask: 2, chap: 5, dur: 900, pose: 400, events: [] },
    { id: 'listen-3', state: 'listening', ask: 3, chap: 5, dur: 1700, pose: 1500, events: listen(3) },
    { id: 'think-3', state: 'thinking', ask: 3, chap: 5, dur: 1100, pose: 600, events: think(3, 'deals') },
    {
      // The policy's never list keeps the bulk email button out of the snapshot and the prompt, so the model
      // cannot name it. It answers with a say line, shows nothing, and the run ends as cant.
      id: 'cant-3', state: 'cant', ask: 3, chap: 5, dur: 3400, pose: 2100, events: [
        { at: 0, set: { say: 3, sayWords: 0 }, trail: { ask: 3, type: 'action', data: { do: 'say', verdict: 'allow', rule: 'say.ok', reason: `Say line of ${words(SAYS[3]!)} words.`, words: words(SAYS[3]!) } } },
        ...wordEvents('sayWords', SAYS[3]!, 120, 220),
        { at: 160, trail: { ask: 3, type: 'done', data: { stop: 'end', ms: 0, first_highlight_ms: null, hops: 0, verified: 0, blocked: 0, went: 0, acted: 0, asked: 0, views: 0, said_words: words(SAYS[3]!), usage: null } } },
      ],
    },
    { id: 'end', state: 'idle', ask: 3, chap: 5, dur: 1700, pose: 400, events: [] },
  ];
}

export function moments(branch: Branch): Moment[] {
  const list = [...common(), branch === 'approve' ? approved() : declined(), ...tail()];
  // Events fire in time order. The sort is stable, so events at the same instant keep their written order.
  for (const m of list) m.events.sort((a, b) => a.at - b.at);
  return list;
}

/** The index of the moment where a visitor's own Approve or Decline takes over. */
export const CARD_MOMENT = common().findIndex((m) => m.id === 'ask-2');

export function fold(view: View, events: Ev[], upTo: number): View {
  let next = view;
  for (const ev of events) {
    if (ev.at > upTo) break;
    if (ev.set || ev.trail) next = { ...next, ...ev.set, trail: next.trail + (ev.trail ? 1 : 0) };
  }
  return next;
}

/** The view as each moment begins. */
export function starts(list: Moment[]): View[] {
  const out: View[] = [];
  let v = EMPTY;
  for (const m of list) {
    out.push(v);
    v = fold(v, m.events, Infinity);
  }
  return out;
}
