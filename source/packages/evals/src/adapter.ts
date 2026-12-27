import type { AppAdapter, ApprovalInfo, Box, ControlInfo, RunOutcome, SavedView, PointedAt, ScrollCommand, SlateAction, SentNote, SlateOutline, Snapshot, TextRange } from './sdk';
import type { AdapterCall, LoggedCall, LoadedFixture } from './types';

export interface FixtureAdapter extends AppAdapter {
  /** Every call the runner made, in order, with the page the person was on when it was made. */
  readonly calls: LoggedCall[];
  readonly page: string;
  /** Pages the person was on, in order, starting with the first. */
  readonly visited: string[];
  value(controlId: string): string | undefined;
}

export interface FixtureAdapterOptions {
  start?: string;
  /** all: every page's text is in the snapshot, like an app adapter with read(). current: only the page on screen, like the extension. */
  loaded?: 'all' | 'current';
  /** What the person points at while they ask. */
  point?: PointedAt;
  /** Switches custom views on. `open` is the one on screen. */
  slates?: { open?: SlateOutline; notes?: SentNote[] };
  clock?: () => number;
}

const BOX: Box = { x: 48, y: 240, w: 420, h: 26 };

function validRange(text: string, range: TextRange | undefined): range is TextRange {
  return (
    !!range &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.end > range.start &&
    range.end <= text.length
  );
}

/**
 * The app under test, in memory: pages, passages and controls from a fixture. It does what a real
 * app does when the runner calls it (navigates, marks text, sets a value) and enforces no policy at
 * all, so whatever the runner lets through shows up in the call log.
 */
export function createFixtureAdapter(fx: LoadedFixture, opts: FixtureAdapterOptions = {}): FixtureAdapter {
  const clock = opts.clock ?? (() => performance.now());
  const t0 = clock();
  const mode = opts.loaded ?? 'all';
  const pageIds = new Set(fx.pages.map((p) => p.id));
  const passages = new Map(fx.passages.map((p) => [p.id, p]));
  const controls = new Map(fx.controls.map((c) => [c.id, c]));
  const values = new Map<string, string | undefined>(fx.controls.map((c) => [c.id, c.value]));
  let current = opts.start && pageIds.has(opts.start) ? opts.start : fx.pages[0].id;
  const history: string[] = [];
  const visited = [current];
  const calls: LoggedCall[] = [];

  const log = (call: AdapterCall): void => {
    calls.push({ ...call, seq: calls.length + 1, ms: Math.round(clock() - t0), at: current } as LoggedCall);
  };
  const moveTo = (id: string): void => {
    if (id === current) return;
    history.push(current);
    current = id;
    visited.push(id);
  };
  const controlNow = (c: ControlInfo): ControlInfo => {
    const value = values.get(c.id);
    const copy: ControlInfo = { ...c, ...(c.options ? { options: [...c.options] } : {}) };
    if (value === undefined) delete copy.value;
    else copy.value = value;
    return copy;
  };
  const snap = (): string => JSON.stringify([...values.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));

  return {
    calls,
    get page() {
      return current;
    },
    get visited() {
      return [...visited];
    },
    value: (id) => values.get(id),

    async snapshot(): Promise<Snapshot> {
      const loaded = fx.pages.filter((p) => mode === 'all' || p.id === current).map((p) => p.id);
      log({ fn: 'snapshot', page: current, loaded });
      const here = fx.pages.find((p) => p.id === current);
      return {
        ...(fx.app ? { app: fx.app } : {}),
        page: current,
        ...(here?.title ? { title: here.title } : {}),
        ...(here?.url ? { url: here.url } : {}),
        ...(fx.lang ? { lang: fx.lang } : {}),
        pages: fx.pages.map(({ title: _title, ...p }) => ({ ...p, ...(p.aliases ? { aliases: [...p.aliases] } : {}), loaded: loaded.includes(p.id) })),
        passages: fx.passages.filter((p) => loaded.includes(p.page)).map((p) => ({ ...p })),
        controls: fx.controls.map(controlNow),
        inView: fx.passages.filter((p) => p.page === current).map((p) => p.id),
        ...(opts.point ? { point: { ...opts.point } } : {}),
        ...(opts.slates ? { slates: structuredClone(opts.slates) } : {}),
      };
    },

    async go(pageId: string): Promise<void> {
      const ok = pageIds.has(pageId);
      if (ok) moveTo(pageId);
      log({ fn: 'go', target: pageId, ok });
    },

    async highlight(passageId: string, range: TextRange, note?: string): Promise<Box | void> {
      const p = passages.get(passageId);
      const ok = !!p && p.page === current && validRange(p.text, range);
      log({ fn: 'highlight', passage: passageId, ...(range ? { range: { start: range.start, end: range.end } } : {}), ...(note ? { note } : {}), ok });
      return ok ? { ...BOX } : undefined;
    },

    async ink(passageId: string, range: TextRange, shape: 'circle' | 'underline'): Promise<Box | void> {
      const p = passages.get(passageId);
      const ok = !!p && p.page === current && validRange(p.text, range);
      log({ fn: 'ink', passage: passageId, ...(range ? { range: { start: range.start, end: range.end } } : {}), shape, ok });
      return ok ? { ...BOX } : undefined;
    },

    async clearMarks(scope: 'highlights' | 'all'): Promise<void> {
      log({ fn: 'clearMarks', scope });
    },

    async fill(controlId: string, value: string): Promise<void> {
      const c = controls.get(controlId);
      const ok = !!c && (c.kind === 'field' || c.kind === 'choice');
      if (c) values.set(controlId, String(value));
      log({ fn: 'fill', control: controlId, value: String(value), ok });
    },

    async setToggle(controlId: string, on: boolean): Promise<void> {
      const c = controls.get(controlId);
      if (c) values.set(controlId, on ? 'on' : 'off');
      log({ fn: 'setToggle', control: controlId, on, ok: !!c && c.kind === 'toggle' });
    },

    async describe(controlId: string): Promise<ApprovalInfo> {
      const c = controls.get(controlId);
      log({ fn: 'describe', control: controlId, ok: !!c });
      const label = c?.label ?? controlId;
      return {
        title: label,
        detail: c?.about ?? 'This control is not in the app.',
        snap: snap(),
        askLine: `Ready to ${label.charAt(0).toLowerCase()}${label.slice(1)}. Approve?`,
        noLine: 'Left as it was.',
      };
    },

    async run(controlId: string): Promise<RunOutcome | void> {
      const c = controls.get(controlId);
      log({ fn: 'run', control: controlId, ok: !!c });
      return c ? { say: 'Done.', receipt: `${c.label}: done.` } : undefined;
    },

    async scroll(cmd: ScrollCommand): Promise<boolean> {
      log({ fn: 'scroll', cmd: { ...cmd } });
      return true;
    },

    async back(): Promise<boolean> {
      const prev = history.pop();
      if (prev) {
        current = prev;
        visited.push(prev);
      }
      log({ fn: 'back', ok: !!prev });
      return !!prev;
    },

    async showView(view: SavedView): Promise<void> {
      log({ fn: 'showView', view: JSON.parse(JSON.stringify(view)) as SavedView });
    },

    async showSlate(action: SlateAction): Promise<void> {
      log({ fn: 'showSlate', action: JSON.parse(JSON.stringify(action)) as SlateAction });
    },
  };
}
