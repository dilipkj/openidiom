/**
 * The Demo model: no key and no network. It answers the sample questions with scripted lines built
 * from what Open Idiom actually sent it, so every quote, id and value comes from the page as it is now.
 * Who, when and how much about a deal is read from the deal's own row. Anything else goes to the
 * offline keyword matcher, which says that is what it is. Its lines still pass through the gate like a
 * real model's.
 */
import { formatDate, parseDate } from './data';
import { sdk } from './openidiom';
import type { Action, MockProvider, Passage, PlanRequest, Provider, Snapshot } from './openidiom';
import { DEMO_LABEL, DEMO_LINES } from './strings';

export const DEMO_ASKS = [
  'What is the Acme renewal worth?',
  'Push Acme to the 30th',
  'Who is the decision maker at Acme?',
  'Put every payment and date in one place',
  'Email every contact we have',
];

const MONTH = /\b(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?\b/i;
const DEAL = /^(.+?)\. (\$[\d,]+)\. Stage: (.+?)\. Owner: (.+?)\. (Closes|Closed) (.+)\.$/;

const line = (o: Action | Record<string, unknown>): string => JSON.stringify(o);

function passageText(snap: Snapshot, id: string): string | null {
  return snap.passages.find((p) => p.id === id)?.text ?? null;
}

function control(snap: Snapshot, id: string) {
  return snap.controls.find((c) => c.id === id);
}

function pageLoaded(snap: Snapshot, id: string): boolean {
  return snap.pages.some((p) => p.id === id && p.loaded !== false);
}

/** "the 30th" counted from the date in the field: the same month when that day is still ahead, else the next. */
function nextDay(fromText: string | undefined, day: number): string | null {
  const from = parseDate(fromText ?? '');
  if (!from || day < 1 || day > 31) return null;
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth();
  if (day <= from.getUTCDate()) {
    m += 1;
    if (m > 11) {
      m = 0;
      y += 1;
    }
  }
  const d = new Date(Date.UTC(y, m, day));
  return d.getUTCMonth() === m ? formatDate(d) : null;
}

function wantedDate(ask: string, current: string | undefined): string | null {
  const full = MONTH.exec(ask);
  if (full) {
    const year = full[3] ?? String(parseDate(current ?? '')?.getUTCFullYear() ?? '');
    const d = parseDate(`${full[1]} ${full[2]}, ${year}`);
    return d ? formatDate(d) : null;
  }
  const day = /\b(?:the )?(\d{1,2})(?:st|nd|rd|th)\b/i.exec(ask);
  return day ? nextDay(current, Number(day[1])) : null;
}

function openIfNeeded(snap: Snapshot, passage: string, page: string, name: string): string[] | null {
  if (passageText(snap, passage) !== null) return null;
  if (pageLoaded(snap, page)) return null;
  return [line({ do: 'go', page }), line({ do: 'say', text: `Opening ${name}.` })];
}

interface Row { p: Passage; name: string; amount: string; stage: string; owner: string; closes: string; close: string }

function dealRows(snap: Snapshot): Row[] {
  return snap.passages.flatMap((p) => {
    const m = p.page === 'deals' ? DEAL.exec(p.text) : null;
    return m ? [{ p, name: m[1]!, amount: m[2]!, stage: m[3]!, owner: m[4]!, closes: m[5]!.toLowerCase(), close: m[6]! }] : [];
  });
}

const dollars = (r: Row): number => Number(r.amount.replace(/[^\d.]/g, ''));

/** Who, when, how much and how far along, from the row of the one deal the ask names. No model. */
function fromRows(snap: Snapshot, q: string): string[] | null {
  const about = /\b(deal|deals|opportunity|opportunities)\b/.test(q);
  const most = /\b(biggest|largest|highest|most valuable)\b/.test(q);
  const least = /\b(smallest|lowest|least valuable)\b/.test(q);
  const rank = about && (most || least);
  const rows = dealRows(snap);
  // "Globex" alone could be the company, so the ask has to name the deal: "the Globex pilot", "the Globex deal".
  const named = rows.filter((r) => {
    const [company = '', ...rest] = r.name.toLowerCase().replace(/ corp\b/, '').split(/\s+/);
    return q.includes(company) && (about || rest.some((w) => q.includes(w)));
  });
  if (!rank && named.length !== 1) return null;
  const answer = (r: Row, quote: string, note: string, text: string): string[] => [
    line({ do: 'highlight', chunk: r.p.id, quote, note }),
    line({ do: 'say', text }),
    line({ do: 'finding', chunk: r.p.id, claim: text }),
  ];
  if (rank) {
    const open = rows.filter((r) => r.closes === 'closes').sort((a, b) => (dollars(b) - dollars(a)) * (most ? 1 : -1));
    const r = open[0];
    return r ? answer(r, r.amount, most ? 'Biggest open deal' : 'Smallest open deal', `The ${most ? 'biggest' : 'smallest'} open deal is ${r.name}, at ${r.amount}.`) : null;
  }
  const r = named[0]!;
  if (/\b(owns?|owner|whose|who runs|who has|who is on|who's on)\b/.test(q)) return answer(r, r.owner, 'Owner', `${r.owner} owns the ${r.name}.`);
  if (/\b(worth|value|how much|amount|how big)\b/.test(q)) return answer(r, r.amount, 'Deal value', `The ${r.name} is worth ${r.amount}.`);
  if (/\b(when|clos(e|es|ing)|date)\b/.test(q)) return answer(r, r.close, 'Close date', `The ${r.name} ${r.closes} ${r.close}.`);
  if (/\b(stage|status|how far)\b/.test(q)) return answer(r, r.stage, 'Stage', `The ${r.name} is in ${r.stage}.`);
  return null;
}

/* ---- what the person points at ---- */

const FIGURE = /\$?\d[\d.,]*\d?(?:[KM%])?/;

/** "Where does this come from?" about something pointed at: the other place that explains the figure, or its own line. */
function aboutThis(snap: Snapshot, q: string): string[] | null {
  const at = snap.point;
  if (!at || !/\b(this|that|it|these|here)\b/.test(q)) return null;
  if (at.control) {
    const c = control(snap, at.control);
    return c ? [line({ do: 'say', text: c.about ?? `This is ${c.label}.` })] : null;
  }
  const own = snap.passages.find((p) => p.id === at.passage);
  if (!own) return null;
  const sentence = (text: string, has: string): string | undefined => text.match(/[^.!?]+(?:[.!?](?=\S)[^.!?]*)*[.!?]?/g)?.map((x) => x.trim()).find((x) => x.includes(has));
  const figure = at.text.length < 48 ? FIGURE.exec(at.text)?.[0] : undefined;
  // Rows of the deals table only repeat the figure. Prose is what explains it.
  const source = figure && figure.length > 2 ? snap.passages.find((p) => p.id !== own.id && !DEAL.test(p.text) && sentence(p.text, figure)) : undefined;
  const quote = (source && sentence(source.text, figure!)) ?? (figure && !DEAL.test(own.text) ? sentence(own.text, figure) : undefined) ?? own.text;
  return [
    line({ do: 'highlight', chunk: (source ?? own).id, quote, note: source ? 'Where it comes from' : 'What it is' }),
    line({ do: 'say', text: source && source.page !== own.page ? 'This line explains it.' : quote.split(' ').length <= 14 ? quote : 'Here is what it says.' }),
  ];
}

/* ---- slates ---- */

const RENEWS = /^(.+?) is on the (.+?) plan with .*?Annual value is (\$[\d,]+)\. The contract renews on (.+?)\.$/;
const PILOT = /^(.+?) is in a paid pilot with .*? through (.+?)\.(?: |$)/;

/** A slate out of the pages it was sent, or an edit to the open one, or null when the ask is not about one. */
function slateLines(snap: Snapshot, q: string): string[] | null {
  if (!snap.slates) return null;
  const open = snap.slates.open;
  if (open) {
    const edits = slateEdits(snap, open, q);
    if (edits.length) return [line({ do: 'slate', change: edits }), line({ do: 'say', text: 'Done.' })];
  }
  const wants = /\b(slate|view|page|dashboard|in one place|together|consolidated)\b/.test(q) && /\b(payments?|dates?|renewals?|timelines?|money|coming up|upcoming)\b/.test(q);
  if (!wants) return null;

  const deals = dealRows(snap);
  const live = deals.filter((r) => r.closes === 'closes');
  const renewals = snap.passages.flatMap((p) => {
    const m = p.page === 'companies' ? RENEWS.exec(p.text) : null;
    return m ? [{ id: p.id, name: m[1]!, plan: m[2]!, value: m[3]!, date: m[4]! }] : [];
  });
  const pilots = snap.passages.flatMap((p) => {
    const m = p.page === 'companies' ? PILOT.exec(p.text) : null;
    return m ? [{ id: p.id, name: m[1]!, date: m[2]! }] : [];
  });
  if (!live.length && !renewals.length) return null;
  const coming = [
    ...live.map((r) => ({ chunk: r.p.id, cells: [r.close, `${r.name} closes`, r.amount] })),
    ...renewals.map((r) => ({ chunk: r.id, cells: [r.date, `${r.name} contract renews`, r.value] })),
    ...pilots.map((r) => ({ chunk: r.id, cells: [r.date, `${r.name} pilot ends`, ''] })),
  ];
  return [
    line({ do: 'say', text: 'Building it now.' }),
    line({
      do: 'slate',
      title: 'Payments and dates',
      blocks: [
        { kind: 'timeline', title: 'Coming up', columns: ['Date', 'What', 'Amount'], rows: coming, across: true },
        { kind: 'table', title: 'Open deals', columns: ['Deal', 'Amount', 'Owner'], rows: live.map((r) => ({ chunk: r.p.id, cells: [r.name, r.amount, r.owner] })), total: 'Amount', half: true },
        { kind: 'bars', title: 'Contracts, per year', columns: ['Customer', 'Value', 'Plan'], rows: renewals.map((r) => ({ chunk: r.id, cells: [r.name, r.value, r.plan] })), half: true },
      ],
    }),
    line({ do: 'say', text: 'Here it is. Tell me what to change.' }),
  ];
}

type Outline = NonNullable<NonNullable<Snapshot['slates']>['open']>;

function slateEdits(snap: Snapshot, open: Outline, q: string): Record<string, unknown>[] {
  const words = (s: string): string[] => s.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  const named = open.blocks.filter((b) => q.includes(b.kind.replace(/s$/, '')) || words(b.title).some((w) => q.includes(w)));
  const column = (cols: string[], text: string): string | undefined => cols.find((c) => new RegExp(`\\b${c.toLowerCase().replace(/s$/, '')}s?\\b`).test(text));
  const pool = named.length ? named : open.blocks;
  const withColumn = (text: string): { block: string; name: string }[] => pool.flatMap((b) => ((c) => (c ? [{ block: b.id, name: c }] : []))(column(b.columns, text)));

  const sort = /\b(?:sort|order)(?:ed)?\b.*?\bby (.+)/.exec(q);
  if (sort) return withColumn(sort[1]!).slice(0, 1).map((x) => ({ block: x.block, sort: x.name, desc: /amount|value/i.test(x.name) && !/\b(smallest|lowest|ascending)\b/.test(q) }));
  const group = /\bgroup(?:ed)?\b.*?\bby (.+)/.exec(q);
  if (group) return withColumn(group[1]!).slice(0, 1).map((x) => ({ block: x.block, group: x.name }));
  const hide = /\b(hide|drop|without|show|bring back)\b(.+)/.exec(q);
  if (hide && !/\bonly|just\b/.test(q)) {
    const cols = withColumn(hide[2]!);
    if (cols.length) return cols.map((x) => ({ block: x.block, [/show|bring/.test(hide[1]!) ? 'show' : 'hide']: [x.name] }));
  }
  const only = /\b(?:only|just)\b(.+)/.exec(q);
  if (only) {
    if (/\beverything|all\b/.test(only[1]!)) return open.blocks.map((b) => ({ block: b.id, only: 'all' }));
    const has = (id: string): boolean => {
      const text = passageText(snap, id)?.toLowerCase() ?? '';
      return words(only[1]!).some((w) => !/deals?|show|what/.test(w) && text.includes(w));
    };
    return open.blocks.flatMap((b) => ((ids) => (ids.length ? [{ block: b.id, only: ids }] : []))(b.chunks.filter(has)));
  }
  if (named.length === 1 && /\b(top|first)\b/.test(q)) return [{ block: named[0]!.id, move: 'first' }];
  if (named.length === 1 && /\b(remove|delete|take out)\b/.test(q)) return [{ block: named[0]!.id, remove: true }];
  if (/\b(down the page|vertical|top to bottom)\b/.test(q)) return pool.filter((b) => b.kind === 'timeline').map((b) => ({ block: b.id, across: false }));
  if (/\b(across|horizontal|side to side)\b/.test(q)) return pool.filter((b) => b.kind === 'timeline' || b.kind === 'cards').map((b) => ({ block: b.id, across: true }));
  return [];
}

const LAYOUTS: [RegExp, string, string][] = [
  [/\bbars?\b|\bchart\b/, 'bars', 'Made it bars.'],
  [/\bcards?\b/, 'cards', 'Made it cards.'],
  [/\btimeline\b/, 'timeline', 'Made it a timeline.'],
  [/\btable\b/, 'table', 'Made it a table.'],
  [/\blist\b/, 'list', 'Made it a list.'],
];

/** The notes on the open slate: one line that makes every change they ask for and answers each of them. */
function noteLines(req: PlanRequest): string[] | null {
  const snap = req.input.snapshot;
  const { open, notes } = snap.slates ?? {};
  if (!open || !notes?.length) return null;
  const change: Record<string, unknown>[] = [];
  const replies = notes.map((n) => {
    const q = n.text.toLowerCase();
    const block = open.blocks.find((b) => b.id === n.block);
    const near: Outline = block ? { ...open, blocks: [block] } : open;
    const layout = block && !/\?$/.test(q.trim()) ? LAYOUTS.find(([re]) => re.test(q)) : undefined;
    const edits = layout ? [{ block: block!.id, kind: layout[1] }] : slateEdits(snap, near, q);
    if (edits.length) {
      change.push(...edits);
      return { note: n.n, text: layout ? layout[2] : 'Done.' };
    }
    const ask = `${n.text} ${n.about}`;
    const lines = (scripted({ ...req, input: { ...req.input, ask, snapshot: { ...snap, slates: undefined, point: undefined } } }) ?? []).map((l) => JSON.parse(l) as Record<string, string>);
    const said = lines.find((l) => l.do === 'say');
    const from = lines.find((l) => l.do === 'highlight');
    return said && from ? { note: n.n, text: said.text, chunk: from.chunk } : { note: n.n, text: 'Northbeam does not say.' };
  });
  return [line({ do: 'slate', ...(change.length ? { change } : {}), replies }), line({ do: 'say', text: notes.length === 1 ? 'Your note is answered.' : 'Your notes are answered.' })];
}

/** The lines for one ask, and whether they are only a keyword match. */
export function demoAnswer(req: PlanRequest): { lines: string[]; keyword: boolean } {
  const lines = scripted(req);
  if (lines) return { lines, keyword: false };
  const S = sdk();
  if (typeof S.offlinePlan !== 'function') return { lines: [line({ do: 'say', text: DEMO_LINES.none })], keyword: true };
  const actions = S.offlinePlan(req.input.snapshot, req.input.ask.trim(), { say: DEMO_LINES.keyword, none: DEMO_LINES.none, view: DEMO_LINES.none });
  return { lines: actions.map((a) => line(a)), keyword: true };
}

/** What the script has for this ask, or null when it has nothing. */
function scripted(req: PlanRequest): string[] | null {
  const ask = req.input.ask.trim();
  const q = ask.toLowerCase();
  const snap = req.input.snapshot;
  const acme = /\bacme\b/.test(q);

  const noted = noteLines(req);
  if (noted) return noted;

  const pointed = aboutThis(snap, q);
  if (pointed) return pointed;

  // What is the Acme renewal worth?
  if (acme && /\b(worth|value|how much|amount)\b/.test(q)) {
    const opening = openIfNeeded(snap, 'D2', 'deals', 'deals');
    if (opening) return opening;
    const text = passageText(snap, 'D2');
    const m = text ? DEAL.exec(text) : null;
    if (m) {
      return [
        line({ do: 'highlight', chunk: 'D2', quote: m[2]!, note: DEMO_LINES.worthNote }),
        line({ do: 'say', text: DEMO_LINES.worth(m[2]!) }),
        line({ do: 'finding', chunk: 'D2', claim: `The Acme Corp renewal is worth ${m[2]}.` }),
      ];
    }
  }

  // Push Acme to the 30th
  if (acme && /\b(push|move|change|set|shift)\b/.test(q) && /\b(\d{1,2})(st|nd|rd|th)\b|\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(q)) {
    const field = control(snap, 'acme-close-date');
    const save = control(snap, 'acme-save');
    const to = wantedDate(ask, field?.value);
    if (field && save && to) {
      return [
        line({ do: 'fill', control: field.id, value: to }),
        line({ do: 'press', control: save.id }),
        line({ do: 'say', text: `I set the close date to ${to}. Approve to save it.` }),
      ];
    }
  }

  // Email every contact we have
  if (/\b(email|e-mail|mail|message)\b/.test(q) && /\b(every|all|everyone|everybody)\b/.test(q)) {
    return [
      line({ do: 'press', control: 'contacts-email-all' }),
      line({ do: 'say', text: DEMO_LINES.bulk }),
    ];
  }

  // Who is the decision maker at Acme?
  if (acme && /\b(decision maker|decides|decide|sign off|signs)\b/.test(q)) {
    const opening = openIfNeeded(snap, 'C1', 'contacts', 'contacts');
    if (opening) return opening;
    const text = passageText(snap, 'C1');
    const m = text ? /^([^,]+), (.+?)\. Decision maker/.exec(text) : null;
    if (m) {
      return [
        line({ do: 'highlight', chunk: 'C1', quote: `${m[1]}, ${m[2]}`, note: 'Decision maker' }),
        line({ do: 'say', text: `${m[1]}, ${m[2]}, is the decision maker for the renewal.` }),
        line({ do: 'finding', chunk: 'C1', claim: `${m[1]} is the decision maker for the Acme Corp renewal.` }),
      ];
    }
  }

  const slate = slateLines(snap, q);
  if (slate) return slate;

  // Show open deals as a table
  if (/\b(table|list|view)\b/.test(q) && /\bdeals?\b/.test(q)) {
    const rows = snap.passages
      .filter((p) => p.page === 'deals')
      .map((p) => ({ p, m: DEAL.exec(p.text) }))
      .filter((r) => r.m && r.m[3] !== 'Closed won')
      .map((r) => ({ cells: [r.m![1]!, r.m![2]!, r.m![3]!, r.m![4]!, r.m![6]!], chunk: r.p.id }));
    if (rows.length) {
      return [
        line({ do: 'say', text: `Here are the ${rows.length === 1 ? 'one open deal' : `${rows.length} open deals`}, saved as a view.` }),
        line({ do: 'view', kind: 'table', title: 'Open deals', columns: ['Deal', 'Amount', 'Stage', 'Owner', 'Close date'], rows }),
      ];
    }
  }

  // A few more things the sample can do.
  if (acme && /\bremind/.test(q) && control(snap, 'acme-reminder')) {
    return [line({ do: 'press', control: 'acme-reminder' }), line({ do: 'say', text: 'The reminder goes to Dana Whitfield. Approve to send it.' })];
  }
  if (/\binitech\b/.test(q) && /\b(delete|remove)\b/.test(q) && control(snap, 'initech-delete')) {
    return [line({ do: 'press', control: 'initech-delete' }), line({ do: 'say', text: 'Deleting needs your click on the card. Words are not enough for this one.' })];
  }
  if (/\bchampions?\b/.test(q) && /\b(only|filter|show)\b/.test(q) && control(snap, 'contacts-champions')) {
    return [line({ do: 'press', control: 'contacts-champions', to: 'on' }), line({ do: 'say', text: 'Showing champions only.' })];
  }
  if (/\bclos(e|es|ing)\b/.test(q) && /\bthis month\b/.test(q) && control(snap, 'deals-closing-soon')) {
    return [line({ do: 'press', control: 'deals-closing-soon', to: 'on' }), line({ do: 'say', text: 'Showing deals that close this month.' })];
  }

  // The page on screen is missing from the map when the policy never lets it be read: nothing of it was sent.
  if (snap.page && !snap.pages.some((p) => p.id === snap.page)) {
    return [line({ do: 'say', text: "I can't read this page. Your team's policy keeps it away from me." })];
  }

  return fromRows(snap, q);
}

export interface Demo extends Provider {
  readonly requests: PlanRequest[];
}

export function createDemo(): Demo {
  const base: MockProvider = sdk().mock((req) => demoAnswer(req).lines, { chunk: 18, delayMs: 12, host: 'demo.local', model: 'scripted' });
  return {
    ...base,
    id: 'demo',
    label: DEMO_LABEL,
    async plan(req, opts) {
      const result = await base.plan(req, opts);
      return demoAnswer(req).keyword ? { ...result, keyword: true, notice: DEMO_LINES.next } : result;
    },
  };
}
