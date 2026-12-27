/*
 * The last ask, to watch again: where Open Idiom went, what it marked and what it said, step by step. It plays
 * from what was recorded on this page, so no model is asked and nothing is pressed or filled in.
 */
import type { Decision, TextRange } from '../types';
import type { OpenIdiomBarReplay, OpenIdiomBarReplayEvent } from './bar';

interface Step {
  name: string;
  text: string;
  page: string;
  mark?: { chunk: string; range: TextRange; note?: string; ink?: 'circle' | 'underline' };
}

export interface ReplayParts {
  win: Window;
  current(): string;
  pageName(id: string): string;
  /** The policy as it is now. A page that has been closed off since is not opened again. */
  canRead(page: string): boolean;
  go(page: string): Promise<void>;
  mark(step: NonNullable<Step['mark']>): Promise<void>;
  clear(): Promise<void>;
  show(replay: OpenIdiomBarReplay | null): void;
}

export interface Replay {
  begin(): void;
  action(d: Decision): void;
  say(text: string): void;
  done(): void;
  event(e: OpenIdiomBarReplayEvent): void;
  destroy(): void;
}

const SPEEDS = [1, 1.5, 2];
const STEP_MS = 1500;
const MAX_STEPS = 24;

export function createReplay(parts: ReplayParts): Replay {
  const { win } = parts;
  let steps: Step[] = [];
  let page = '';
  let at = 0;
  let playing = false;
  let speed = 1;
  let timer = 0;
  /** A newer move wins over one that is still opening its page. */
  let turn = 0;

  const show = (): void =>
    parts.show(steps.some((s) => s.name !== 'Answer') ? { steps: steps.map(({ name, text }) => ({ name, text })), at, playing, speed } : null);
  const add = (step: Step): void => {
    if (steps.length < MAX_STEPS) steps.push(step);
  };
  const halt = (): void => {
    win.clearTimeout(timer);
    playing = false;
  };

  async function to(next: number): Promise<void> {
    const mine = ++turn;
    win.clearTimeout(timer);
    at = Math.max(0, Math.min(steps.length - 1, next));
    show();
    const step = steps[at]!;
    if (!parts.canRead(step.page)) {
      halt();
      show();
      return;
    }
    if (parts.current() !== step.page) await parts.go(step.page);
    if (mine !== turn) return;
    await parts.clear();
    // The newest mark goes first, because the first one is what the page scrolls to.
    const marks = steps.slice(0, at + 1).reverse();
    for (const s of marks) {
      if (s.page !== step.page) break;
      if (s.mark) await parts.mark(s.mark);
      if (mine !== turn) return;
    }
    if (!playing) return;
    timer = win.setTimeout(() => {
      if (at < steps.length - 1) void run(at + 1);
      else {
        halt();
        show();
      }
    }, (STEP_MS + step.text.length * 18) / speed);
  }

  const run = (next: number): Promise<void> => to(next).catch(() => { halt(); show(); });

  return {
    begin() {
      halt();
      turn++;
      steps = [];
      at = 0;
      page = parts.current();
      show();
    },
    action(d) {
      const a = d.action;
      if (d.verdict !== 'allow' || !a) return;
      const goes = a.do === 'go' ? a.page : d.impliedGo;
      if (goes && goes !== page) {
        page = goes;
        add({ name: 'Open', text: parts.pageName(goes), page });
      }
      if ((a.do === 'highlight' || a.do === 'ink') && d.range) {
        const more = a.do === 'ink' ? { ink: a.shape } : a.note ? { note: a.note } : {};
        add({ name: 'Mark', text: a.quote, page, mark: { chunk: a.chunk, range: d.range, ...more } });
      }
    },
    say(text) {
      add({ name: 'Answer', text, page });
    },
    done: show,
    event(e) {
      if (!steps.length) return;
      if (e.do === 'close') {
        halt();
        turn++;
      } else if (e.do === 'open') {
        playing = true;
        void run(0);
      } else if (e.do === 'play') {
        playing = true;
        void run(at >= steps.length - 1 ? 0 : at);
      } else if (e.do === 'pause') {
        halt();
        show();
      } else if (e.do === 'speed') {
        speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
        show();
      } else {
        halt();
        void run(e.do === 'seek' ? e.at ?? 0 : at + (e.do === 'next' ? 1 : -1));
      }
    },
    destroy() {
      halt();
      turn++;
      steps = [];
    },
  };
}
