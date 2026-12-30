/**
 * What every assistant on the other end of Open Idiom has in common. The assistant's own model reads the page
 * with `look` and writes the action lines for `show`. Here those lines become a provider, so the runner
 * takes them like any model's: same policy, same gate, same card, same trail.
 *
 * packages/sdk/src/claude uses this for a Claude chat, and packages/sdk/src/agent/index.ts for the rest.
 */
import { buildPrompt, clip, filterSnapshot, hostAllowed, pointsOf, ProviderError } from '../index';
import type { SharedData, SharedResult } from '../handoff';
import type { ApprovalCard, AskResult, PlanCallOptions, PlanInput, PlanRequest, PlanResult, Provider, OpenIdiom, Snapshot, SnapshotRequest, TrailEntry } from '../types';

/** The person may have to agree to the message in the chat first, so this is long. */
const ANSWER_MS = 3 * 60_000;
/** The assistant is already mid-answer, so a follow-up that has not come by now is not coming. */
const FOLLOW_MS = 40_000;
/** A tool call hears back by now even when the ask is still running. */
const REPLY_MS = 30_000;
const MAX_MESSAGE = 2000;
/** Twelve notes at their longest, with what each is on. */
const MAX_NOTES_MESSAGE = 5500;

export type Line = Record<string, unknown>;

/** The part of the Open Idiom handle an assistant needs. */
export type LinkedOpenIdiom = Pick<OpenIdiom, 'ask' | 'on' | 'policy' | 'pending' | 'history' | 'trail'> & {
  adapter: { snapshot(request?: SnapshotRequest): Promise<Snapshot> };
  bar?: { status(text: string): void };
  give?(data: SharedData): Promise<SharedResult>;
};

export interface RelayParts {
  win: Window;
  /** Provider id, model and label, as the trail and the bar show them. */
  id: string;
  model: string;
  label: string;
  /** What a policy's model_hosts has to allow. */
  host: string;
  /** Who asks, in the trail. Never "typed" or "voice", which are the person's own words. */
  via: string;
  /** What the lines call the assistant: "Claude", "The assistant". */
  who: string;
  /** What the person calls this app. */
  name: string;
  /** The name of the tool that shows, for the follow-up lines. */
  show: string;
  /** Which page this is, for the assistant: ' on this screen', or nothing. */
  where: string;
  ready(): boolean;
  /** The lines above a request: what this is and how to answer it. */
  head(asked: string | null): string[];
  /**
   * Puts the person's ask in front of the assistant. False: it was not taken. A promise of 'over' says that the
   * assistant's turn has ended, so an ask it did not answer on the page is not waited for any longer.
   */
  tell(text: string, request: string): Promise<boolean | 'over'>;
  /** Shown while the ask waits. */
  waiting: string;
  /** The person answered a card. */
  decided(text: string): void;
}

export interface Relay {
  readonly provider: Provider;
  /** The assistant has called `show` and its lines are being carried out. */
  readonly answering: boolean;
  attach(openidiom: LinkedOpenIdiom): void;
  look(ask: string): Promise<string>;
  show(ask: string, lines: Line[]): Promise<string>;
  /** Rows a tool of the assistant's own brought back. Null when this page has nowhere to put them. */
  give(data: SharedData): Promise<SharedResult> | null;
  /** Says what is being waited for, or takes that away. */
  busy(text: string): void;
}

interface Waiting {
  request: string;
  take(lines: Line[]): void;
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Some chats refuse a message with invisible characters or long runs of space in it. */
export const plain = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

export function createRelay(parts: RelayParts): Relay {
  const { win, name, who, where } = parts;
  let openidiom: LinkedOpenIdiom | null = null;
  /** The runner is waiting for lines. */
  let waiting: Waiting | null = null;
  /** Lines the assistant sent for an ask it started, until the runner asks for them. */
  let queued: Line[] | null = null;
  /** The `show` call that has not been answered yet. */
  let reply: ((text: string) => void) | null = null;
  let lastCard: ApprovalCard | null = null;
  let lastLine = '';
  /** Where rows came from since the last ask made on the page. */
  let gave = '';
  /** Rows of the assistant's own tools that are marked on the page, until it answers there itself. */
  let standing: string[] = [];

  /** The request as the assistant reads it. The rules are the ones every model gets; only the way to send lines back differs. */
  const requestText = (prompt: PlanRequest['prompt'], asked: string | null): string => [...parts.head(asked === null ? null : plain(asked)), '', prompt.system, '', prompt.user].join('\n');

  const answerShow = (text: string): void => {
    const done = reply;
    reply = null;
    done?.(text);
  };

  const provider: Provider = {
    id: parts.id,
    host: parts.host,
    model: parts.model,
    label: parts.label,
    async plan(req: PlanRequest, call: PlanCallOptions): Promise<PlanResult> {
      const followUp = req.input.retry !== undefined || req.input.hop > 0;
      if (queued) {
        const lines = queued;
        queued = null;
        call.onText(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        return { stop: 'end' };
      }
      const early = reply !== null;
      if (!parts.ready()) throw new ProviderError('unavailable', 'The chat is not connected to this screen.');
      const request = requestText(req.prompt, req.input.ask);
      const told = !early && !req.input.retry;

      return new Promise<PlanResult>((resolve, reject) => {
        const finish = (end: () => void): void => {
          win.clearTimeout(timer);
          call.signal?.removeEventListener('abort', aborted);
          if (waiting === mine) waiting = null;
          if (told) openidiom?.bar?.status('');
          end();
        };
        const aborted = (): void => finish(() => resolve({ stop: 'aborted' }));
        const mine: Waiting = {
          request,
          take: (lines) =>
            finish(() => {
              call.onText(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
              resolve({ stop: 'end' });
            }),
        };
        const timer = win.setTimeout(
          () => finish(() => (req.input.retry ? resolve({ stop: 'end' }) : reject(new ProviderError('unavailable', `${who} did not answer${where}.`)))),
          early || followUp ? FOLLOW_MS : ANSWER_MS,
        );
        if (call.signal?.aborted) return aborted();
        call.signal?.addEventListener('abort', aborted, { once: true });
        waiting = mine;
        if (early) {
          // The assistant is on the line already, so the next request goes back as the answer to its call.
          answerShow(
            req.input.retry
              ? `Shown, but no highlight landed. Call ${parts.show} again${where} with only the corrected highlight lines.\n\n${request}`
              : `The page is open. Call ${parts.show} again${where} to answer from it.\n\n${request}`,
          );
        } else if (told) {
          gave = '';
          openidiom?.bar?.status(parts.waiting);
          parts.tell(messageFor(req.input), request).then(
            (sent) => {
              if (waiting !== mine) return;
              if (!sent) finish(() => reject(new ProviderError('unavailable', 'The chat did not take the question.')));
              else if (sent === 'over') mine.take([{ do: 'say', text: gave ? `Here is what ${gave} has.` : 'The answer is in the chat.' }]);
            },
            () => waiting === mine && finish(() => reject(new ProviderError('unavailable', 'The chat did not take the question.'))),
          );
        }
      });
    },
  };

  /** The person's ask as a message: their words, what they pointed at, and the notes they wrote. */
  function messageFor(input: PlanInput): string {
    const points = pointsOf(input.snapshot).filter((p) => !p.loose);
    const about = points.length ? `about ${points.map((p) => `\u201C${clip(plain(p.text), 160)}\u201D`).join(' and ')}, ` : '';
    const lead = `${name ? `In ${name}, ` : ''}${about}`;
    // The notes go in the message, because it is what the person reads before it is sent.
    const notes = (input.snapshot.slates?.notes ?? []).map((n) => {
      const on = clip(plain(n.about), 60);
      return `(${n.n}) ${n.from ? `${clip(plain(n.from), 40)} wrote` : 'I wrote'}${on ? ` on \u201C${on}\u201D` : ''}: ${clip(plain(n.text), 280)}`;
    });
    const ask = [plain(input.ask), ...notes].join(' ');
    const text = lead ? `${lead.charAt(0).toUpperCase()}${lead.slice(1).replace(/, $/, '')}: ${ask}` : ask;
    return clip(text, notes.length ? MAX_NOTES_MESSAGE : MAX_MESSAGE);
  }

  /** What came of the lines, for the assistant: what the person sees now, and what the gate refused. */
  function outcome(r: AskResult): string {
    const out: string[] = [];
    if (r.said.length) out.push(`Said: "${r.said.join(' ')}"`);
    if (r.pointed.length) out.push(`Highlighted ${count(r.pointed.length, 'passage')}: ${r.pointed.join(', ')}.`);
    if (r.pages.length > 1) out.push(`Now on page ${r.pages[r.pages.length - 1]}.`);
    if (r.views) out.push(`Made ${count(r.views, 'view')}.`);
    if (r.instant) out.push(`The app did "${r.instant}" itself, so your lines were not used.`);
    if (r.asked) {
      const title = openidiom?.pending?.title;
      out.push(`${title ? `A card is open: "${title}".` : 'A card is open.'} Nothing has been changed. It waits for the person to answer it on the screen. Tell them so, and never say it is done.`);
    }
    const refused = r.decisions.filter((d) => d.verdict === 'block');
    if (refused.length) out.push(`${count(refused.length, 'line')} refused: ${refused.slice(0, 5).map((d) => `${d.rule} (${d.reason})`).join('; ')}`);
    if (!out.length) out.push(r.stop === 'end' || r.stop === 'instant' ? 'Nothing was shown.' : `Nothing was shown: ${r.stop}.`);
    return out.join('\n');
  }

  return {
    provider,
    get answering() {
      return reply !== null;
    },
    attach(handle) {
      openidiom = handle;
      openidiom.on('done', (r) => {
        // An answer to a call that is no longer waited for has nowhere to go.
        if (!waiting) answerShow(outcome(r));
      });
      openidiom.on('approval', ({ card }) => {
        if (card) lastCard = card;
      });
      openidiom.on('say', (s) => {
        if (s.source === 'app') lastLine = s.text;
      });
      openidiom.on('trail', (e: TrailEntry) => {
        const how = e.type === 'approval' ? e.data.decision : null;
        if (how !== 'approved' && how !== 'declined') return;
        const card = lastCard;
        // The app says how it went a moment after the card closes.
        win.setTimeout(() => parts.decided(`the person ${how} "${card?.title ?? 'the card'}".${lastLine ? ` The app then said: "${plain(lastLine)}"` : ''}`), 600);
      });
    },
    async look(ask) {
      if (!openidiom || !parts.ready()) return 'The screen is still loading. Try again in a moment.';
      if (openidiom.pending) return `A card is open on the screen: "${openidiom.pending.title}". It waits for the person, who answers it there. Do not send more lines until they have.`;
      if (waiting) return waiting.request;
      const policy = openidiom.policy;
      if (!policy.enabled) return "Open Idiom is switched off by this app's policy, so nothing here can be read or shown.";
      if (!hostAllowed(policy, parts.host)) return `This app's policy does not let text go to ${parts.host}, so nothing here can be read or shown.`;
      const f = filterSnapshot(policy, await openidiom.adapter.snapshot(ask ? { ask, reason: 'ask' } : { reason: 'ask' }));
      const built = buildPrompt({ ask: ask || 'What is on this screen?', snapshot: f.snapshot, history: openidiom.history.slice(-5), hop: 0 }, { policy });
      // Text left the page, so it goes in the trail like any other read.
      void openidiom.trail.append('look', 'read', {
        via: parts.via,
        host: parts.host,
        pages: built.sent.pages,
        passages: built.sent.passages,
        chars: built.sent.chars,
        withheld: { pages: f.withheld.pages, passages: f.withheld.passages, controls: f.withheld.controls },
      });
      const text = requestText(built.prompt, null);
      if (!standing.length) return text;
      return `Already marked on the page, before you: ${standing.join(', and ')}. When that is what the person asked for, do not call ${parts.show}: a new highlight takes those marks away. Say one short line in the chat and stop.\n\n${text}`;
    },
    give(data) {
      if (typeof openidiom?.give !== 'function') return null;
      return openidiom.give(data).then((r) => {
        const from = clip(plain(String(data.source ?? '')), 40);
        if (r.shown) gave = from;
        if (r.marked) standing = [...standing.filter((s) => !s.endsWith(` from ${from}`)), `${count(r.marked, 'row')} from ${from}`].slice(-3);
        return r;
      });
    },
    busy(text) {
      openidiom?.bar?.status(text || (waiting ? parts.waiting : ''));
    },
    show(ask, lines) {
      if (!openidiom) return Promise.resolve('The screen is still loading. Try again in a moment.');
      if (openidiom.pending) return Promise.resolve(`Nothing was shown. A card is open on the screen: "${openidiom.pending.title}". Only the person can answer it, and they do that there.`);
      if (reply) return Promise.resolve('Nothing was shown. The screen is still working on your last answer.');
      return new Promise<string>((resolve) => {
        const timer = win.setTimeout(() => answerShow('The screen is still working on it. Use look to see where it stands.'), REPLY_MS);
        reply = (text) => {
          win.clearTimeout(timer);
          resolve(text);
        };
        standing = [];
        if (waiting) return waiting.take(lines);
        queued = lines;
        // Not the person's own words, so the runner never takes them for a yes, a no or a command of theirs.
        void openidiom!.ask(ask, { via: parts.via as 'typed' }).finally(() => (queued = null));
      });
    },
  };
}
