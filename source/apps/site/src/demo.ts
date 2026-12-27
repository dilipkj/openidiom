/*
 * The hero demo: Northbeam with Open Idiom on top, driven by the script in script.ts. The view at any instant
 * is a fold of the script's events, so the demo can play, pause, step and jump and always look the same at
 * the same instant. Orbs are the SDK's own engine, stepped by the page's single frame loop.
 */
import { OrbEngine, OrbFlight } from '../../../packages/sdk/src/web/orb';
import { DEFAULT_THEME, THEMES, themeStops } from '../../../packages/sdk/src/web/tokens';
import { ASKS, CARD, CARD_MOMENT, EMPTY, NEW_DATE, SAYS, STATE_NAMES, STATE_NOTES, fold, moments, starts } from './script';
import type { Branch, Ev, Moment, OrbState, Target, View } from './script';
import { row, runs, type Entry, type TrailData } from './trail-view';
import type { Loop } from './loop';
import trailData from './trail.json';

const NEED = 'Needs your say-so';
const HINT = 'Ask me to show you something';
const TRAIL = runs(trailData as unknown as TrailData);

const reducedQuery = (): MediaQueryList | null => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return null;
  }
};

function $(root: ParentNode, sel: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`The demo is missing ${sel}.`);
  return el;
}

function span(cls: string, text: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

const words = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);

/** A canvas orb from the SDK, with the CSS fallback hidden once it draws. */
/** Every orb on the page, so the theme picker can recolor them together. */
const orbs = new Set<OrbEngine>();
let orbTheme = DEFAULT_THEME;

export function makeOrb(canvas: HTMLCanvasElement, size: number): OrbEngine {
  const orb = new OrbEngine(canvas, { size, autoplay: false, colors: themeStops(orbTheme) });
  canvas.parentElement?.classList.add('live');
  orbs.add(orb);
  return orb;
}

/** Recolors every orb to one of the SDK's themes. An unknown name gives the default theme. */
export function themeOrbs(theme: string): void {
  orbTheme = theme;
  for (const orb of orbs) {
    orb.setColors(themeStops(theme));
    orb.tick(16);
  }
}

/** The page's own colors for a theme: the three gradient stops and the accent. */
export function themeColors(theme: string): [string, string, string, string] {
  const t = (Object.hasOwn(THEMES, theme) ? THEMES[theme] : undefined) ?? THEMES[DEFAULT_THEME]!;
  return [t.stops[0], t.stops[1], t.stops[2], t.accent];
}

export class Demo {
  private readonly root: HTMLElement;
  private readonly loop: Loop;
  private readonly nb: HTMLElement;
  private readonly capK: HTMLElement;
  private readonly capM: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly typed: HTMLElement;
  private readonly stName: HTMLElement;
  private readonly stNote: HTMLElement;
  private readonly rows: HTMLOListElement;
  private readonly tlAsk: HTMLElement;
  private readonly tlId: HTMLElement;
  private readonly tlHead: HTMLElement;
  private readonly tlFootL: HTMLElement;
  private readonly live: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly chapT: HTMLElement;
  private readonly chapBtns: HTMLButtonElement[];
  private readonly chapBars: (HTMLElement | null)[];
  private readonly descs: HTMLElement[];
  private chap = -1;
  private readonly bar: HTMLElement;
  private readonly pillCanvas: HTMLCanvasElement;
  private readonly specCanvas: HTMLCanvasElement;
  private readonly pillEl: HTMLElement;
  private readonly pillOrb: HTMLElement;
  private readonly cap: HTMLElement;
  private readonly stop: HTMLElement;

  private pill: OrbEngine;
  private spec: OrbEngine;
  private flight: OrbFlight | null = null;
  private flying = false;

  private branch: Branch = 'approve';
  private list: Moment[] = moments('approve');
  private begins: View[] = starts(this.list);
  private entries: Entry[] = TRAIL.approve;
  private i = 0;
  private t = 0;
  private next = 0;
  private view: View = EMPTY;
  private shown: View | null = null;
  private lineKey = '';
  private pillKey = '';
  private shownAsk = '';
  private rowCount = 0;

  private playing = true;
  private inView = false;
  private userDriven = false;
  private readonly reduced: boolean;

  constructor(root: HTMLElement, loop: Loop) {
    this.root = root;
    this.loop = loop;
    this.nb = $(root, '.nb');
    this.capK = $(root, '.cap-live .cap-k');
    this.capM = $(root, '.cap-live .cap-m');
    this.badge = $(root, '.pill .badge');
    this.typed = $(root, '.date-typed');
    this.stName = $(root, '.st-live .st-name');
    this.stNote = $(root, '.st-live .st-note');
    this.rows = $(root, '.live-rows') as HTMLOListElement;
    this.tlAsk = $(root, '.tl-ask');
    this.tlId = $(root, '.tl-id');
    this.tlHead = $(root, '.tl-head-hash');
    this.tlFootL = $(root, '.tl-foot-l');
    this.live = $(root, '#demo-live');
    this.playBtn = $(root, '[data-ctl="play"]') as HTMLButtonElement;
    this.prevBtn = $(root, '[data-ctl="prev"]') as HTMLButtonElement;
    this.nextBtn = $(root, '[data-ctl="next"]') as HTMLButtonElement;
    this.chapT = $(root, '.chap-t');
    this.chapBtns = [...root.querySelectorAll<HTMLButtonElement>('[data-chap]')];
    this.chapBars = this.chapBtns.map((b) => b.querySelector<HTMLElement>('.tab-bar i'));
    this.descs = [...root.querySelectorAll<HTMLElement>('[data-desc]')];
    this.bar = $(root, '.progress i');
    this.pillCanvas = $(root, 'canvas[data-orb="pill"]') as HTMLCanvasElement;
    this.specCanvas = $(root, 'canvas[data-orb="spec"]') as HTMLCanvasElement;
    this.pillEl = $(root, '.pill');
    this.pillOrb = $(root, '.pill-orb');
    this.cap = $(root, '.cap-live');
    this.stop = $(root, '.pill .stop');

    this.reduced = !!reducedQuery()?.matches;
    this.pill = makeOrb(this.pillCanvas, 44);
    this.spec = makeOrb(this.specCanvas, this.specSize());

    this.fit();
    this.wire();
    if (this.reduced) {
      this.root.classList.add('is-reduced');
      this.playing = false;
      this.userDriven = true;
      this.live.setAttribute('aria-live', 'polite');
      // The still that tells the whole first answer at once.
      this.seek(this.indexOf('speak-1'), this.list[this.indexOf('speak-1')]!.dur - 1);
    } else {
      this.seek(0, 0);
    }
    this.syncPlay();
  }

  /* ---------------------------------------------------------------- */
  /* Wiring                                                            */
  /* ---------------------------------------------------------------- */

  private wire(): void {
    this.playBtn.addEventListener('click', () => {
      this.takeOver();
      this.setPlaying(!this.playing);
    });
    for (const b of this.chapBtns) {
      b.addEventListener('click', () => {
        this.toChapter(Number(b.dataset.chap));
        b.blur();
      });
    }
    this.prevBtn.addEventListener('click', () => this.step(-1));
    this.nextBtn.addEventListener('click', () => this.step(1));
    this.root.querySelector('[data-ctl="replay"]')?.addEventListener('click', () => {
      this.takeOver();
      this.replay();
    });
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('[data-decide]')) {
      b.addEventListener('click', () => {
        this.takeOver();
        this.decide(b.dataset.decide === 'decline' ? 'decline' : 'approve');
      });
    }

    const io = new IntersectionObserver(
      (list) => {
        for (const e of list) this.setInView(e.isIntersecting && e.intersectionRatio >= 0.2);
      },
      { threshold: [0, 0.2, 0.5] },
    );
    io.observe(this.root);

    // The flying orb is fixed to the window. If the page moves under it, it is put away.
    window.addEventListener('scroll', () => this.dropFlight(), { passive: true });
    window.addEventListener(
      'resize',
      () => {
        this.dropFlight();
        this.refit();
      },
      { passive: true },
    );
    // Sizes depend on the font, so measure again once it has loaded.
    void document.fonts?.ready.then(() => this.refit());

    try {
      const wide = window.matchMedia('(min-width: 1100px)');
      wide.addEventListener('change', () => this.spec.resize(this.specSize()));
    } catch {
      /* Older browsers: the orb keeps its first size. */
    }
  }

  private specSize(): number {
    try {
      return window.matchMedia('(min-width: 1100px)').matches ? 88 : 64;
    } catch {
      return 64;
    }
  }

  /** The visitor has taken the wheel: from now on the caption is read out as it changes. */
  private takeOver(): void {
    if (this.userDriven) return;
    this.userDriven = true;
    this.live.setAttribute('aria-live', 'polite');
  }

  private setInView(v: boolean): void {
    if (v === this.inView) return;
    this.inView = v;
    if (!v) this.dropFlight();
    this.syncLoop();
  }

  private setPlaying(p: boolean): void {
    if (this.reduced) p = false;
    this.playing = p;
    if (!p) this.dropFlight();
    this.syncPlay();
    this.syncLoop();
  }

  private syncPlay(): void {
    const p = this.playing;
    this.root.classList.toggle('is-paused', !p);
    this.playBtn.setAttribute('aria-label', p ? 'Pause the demo' : 'Play the demo');
    const t = this.playBtn.querySelector('.ctl-t');
    if (t) t.textContent = p ? 'Pause' : 'Play';
    this.playBtn.querySelector('use')?.setAttribute('href', p ? '#i-pause' : '#i-play');
  }

  private syncLoop(): void {
    const run = this.playing && this.inView && !this.reduced;
    if (run) this.loop.add(this.frame);
    else this.loop.remove(this.frame);
  }

  /* ---------------------------------------------------------------- */
  /* Time                                                              */
  /* ---------------------------------------------------------------- */

  private frame = (dt: number): void => {
    this.advance(dt);
    this.pill.tick(dt);
    this.spec.tick(dt);
    if (this.flight && this.flying) this.flight.tick(dt);
    this.paintProgress();
  };

  private advance(dt: number): void {
    let left = dt;
    let guard = 0;
    while (left > 0 && guard++ < 64) {
      const m = this.list[this.i]!;
      const room = m.dur - this.t;
      const step = Math.min(left, room);
      this.t += step;
      left -= step;
      this.fire(m, this.t);
      if (this.t >= m.dur) {
        if (this.i + 1 < this.list.length) this.enter(this.i + 1);
        else this.restart();
      }
    }
    this.render(false);
  }

  /** Every event due by `t` in the current moment, once. */
  private fire(m: Moment, t: number): void {
    while (this.next < m.events.length && m.events[this.next]!.at <= t) {
      const ev = m.events[this.next++]!;
      this.view = fold(this.view, [ev], Infinity);
      this.effects(ev, true);
    }
  }

  private effects(ev: Ev, live: boolean): void {
    if (ev.beat) {
      this.pill.setLevel(0.75);
      this.spec.setLevel(0.75);
    }
    if (ev.fly && live) this.fly(ev.fly);
  }

  private enter(i: number): void {
    this.i = i;
    this.t = 0;
    this.next = 0;
    const m = this.list[i]!;
    this.view = this.begins[i]!;
    this.setState(m.state);
    this.fire(m, 0);
  }

  private restart(): void {
    this.useBranch('approve');
    this.dropFlight();
    this.enter(0);
    this.render(true);
  }

  /** Jump to an instant: rebuild the view by folding the script, and give the orbs that moment's pose. */
  private seek(i: number, t: number): void {
    this.dropFlight();
    this.i = Math.max(0, Math.min(this.list.length - 1, i));
    const m = this.list[this.i]!;
    this.t = Math.max(0, Math.min(m.dur, t));
    this.view = fold(this.begins[this.i]!, m.events, this.t);
    this.next = m.events.findIndex((e) => e.at > this.t);
    if (this.next < 0) this.next = m.events.length;
    this.pose(m.state, this.t);
    // A jump lands at once: no page fades or slides on the way.
    this.root.classList.add('no-anim');
    this.render(true);
    this.paintProgress();
    void this.root.offsetHeight;
    this.root.classList.remove('no-anim');
  }

  /** Fresh engines, set to the state and stepped to the instant, so a step always looks the same. */
  private pose(state: OrbState, t: number): void {
    this.pill.destroy();
    this.spec.destroy();
    this.pill = makeOrb(this.pillCanvas, 44);
    this.spec = makeOrb(this.specCanvas, this.specSize());
    this.setState(state);
    const settle = Math.min(Math.max(t, 420), 1400);
    this.pill.tick(settle);
    this.spec.tick(settle);
  }

  private setState(s: OrbState): void {
    this.pill.setState(s);
    this.spec.setState(s);
    this.root.dataset.state = s;
    this.stName.textContent = STATE_NAMES[s];
    this.stNote.textContent = STATE_NOTES[s];
    this.centreState();
  }

  /** The panel keeps the height of its longest text. Beside the orb, the text showing is centred in it. */
  private centreState(): void {
    const p = this.stName.parentElement;
    const cell = p?.parentElement;
    const panel = cell?.parentElement;
    if (!p || !cell || !panel) return;
    const beside = getComputedStyle(panel).flexDirection !== 'column';
    const y = beside ? Math.max(0, Math.round((cell.clientHeight - p.offsetHeight) / 2)) : 0;
    p.style.transform = y ? `translateY(${y}px)` : '';
  }

  private step(by: number): void {
    this.takeOver();
    if (!this.reduced) this.setPlaying(false);
    const i = Math.max(0, Math.min(this.list.length - 1, this.i + by));
    this.seek(i, this.list[i]!.pose);
    this.announceStep();
  }

  /** Jumps to the start of one of the demo's five chapters and plays on from there. */
  private toChapter(chap: number): void {
    this.useBranch('approve');
    const i = this.list.findIndex((m) => m.chap === chap);
    if (i < 0) return;
    this.takeOver();
    if (this.reduced) {
      this.seek(i, this.list[i]!.pose);
      this.announceStep();
      return;
    }
    this.seek(i, 0);
    this.setPlaying(true);
  }

  private replay(): void {
    this.useBranch('approve');
    if (this.reduced) {
      this.seek(0, this.list[0]!.pose);
      return;
    }
    this.seek(0, 0);
    this.setPlaying(true);
  }

  /** Public: the closing section's Replay link. */
  replayFromLink(): void {
    this.takeOver();
    this.replay();
  }

  private decide(choice: Branch): void {
    const cardOpen = this.i === CARD_MOMENT && this.view.card;
    if (!cardOpen) return;
    this.useBranch(choice);
    if (this.playing) {
      this.dropFlight();
      this.enter(CARD_MOMENT + 1);
      this.render(false);
    } else {
      const i = CARD_MOMENT + 1;
      this.seek(i, this.list[i]!.pose);
    }
    // The card is gone, so focus goes to a control that stays.
    this.nextBtn.focus({ preventScroll: true });
  }

  private useBranch(b: Branch): void {
    if (b === this.branch) return;
    this.branch = b;
    this.list = moments(b);
    this.begins = starts(this.list);
    this.entries = b === 'approve' ? TRAIL.approve : TRAIL.decline;
  }

  private indexOf(id: string): number {
    const i = this.list.findIndex((m) => m.id === id);
    return i < 0 ? 0 : i;
  }

  /* ---------------------------------------------------------------- */
  /* The flying orb                                                    */
  /* ---------------------------------------------------------------- */

  private fly(target: Target): void {
    if (this.reduced || !this.inView || document.hidden) return;
    const to = this.box(target === 'nav' ? '[data-fly="nav"]' : `[data-fly="${target}"]`);
    if (!to) return;
    const from = target === 'amount' && !this.flying ? this.box('[data-fly="nav"]') : this.rect(this.pillCanvas);
    if (!from) return;
    if (!this.flight) this.flight = new OrbFlight({ autoplay: false });
    this.flying = true;
    const f = this.flight;
    void f.fly(from, to).then(() => {
      if (this.flight === f) this.flying = false;
    });
  }

  /** Puts the person's pointer on the deal they point at, or back where it waits. */
  private placePtr(at: boolean): void {
    const ptr = this.nb.querySelector<HTMLElement>('.nb-ptr');
    const target = this.nb.querySelector<HTMLElement>('.ptr-target');
    const home = ptr?.offsetParent;
    if (!ptr || !target || !home) return;
    if (!at) {
      ptr.style.transform = '';
      return;
    }
    const a = target.getBoundingClientRect();
    const b = home.getBoundingClientRect();
    if (a.width <= 0) return;
    const z = this.zoom();
    ptr.style.transform = `translate(${Math.round((a.left - b.left + a.width * 0.78) / z)}px, ${Math.round((a.top - b.top + a.height * 0.55) / z)}px)`;
  }

  private dropFlight(): void {
    if (!this.flight) return;
    this.flight.destroy();
    this.flight = null;
    this.flying = false;
  }

  private rect(el: Element): { x: number; y: number; w: number; h: number } | null {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  /** The first matching element that is on screen and inside the window. */
  private box(sel: string): { x: number; y: number; w: number; h: number } | null {
    for (const el of this.root.querySelectorAll(sel)) {
      const b = this.rect(el);
      if (b && b.y >= 0 && b.y + b.h <= window.innerHeight && b.x >= 0 && b.x + b.w <= window.innerWidth) return b;
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* Drawing                                                           */
  /* ---------------------------------------------------------------- */

  private render(full: boolean): void {
    const v = this.view;
    const s = full ? null : this.shown;
    const cls = this.root.classList;
    if (!s || s.page !== v.page) {
      this.nb.dataset.page = v.page;
      this.root.dataset.page = v.page;
    }
    if (!s || s.ptrAt !== v.ptrAt || s.ptr !== v.ptr) this.placePtr(v.ptrAt);
    const flags: [string, boolean][] = [
      ['is-hl', v.hl], ['is-note', v.note], ['is-scroll', v.scroll], ['is-edit', v.edit],
      ['is-unsaved', v.unsaved], ['is-press-save', v.pressSave], ['is-saved', v.saved],
      ['is-card', v.card], ['is-press-approve', v.pressApprove], ['is-toast', v.toast], ['has-finds', v.finds > 0],
      ['is-talk', !!(v.heard || v.say || v.card)],
      ['is-ptr', v.ptr], ['is-ptr-at', v.ptrAt], ['is-ring', v.ring], ['is-hl-contact', v.hlContact], ['is-bars', v.bars], ['is-kept', v.kept],
    ];
    for (const [c, on] of flags) if (cls.contains(c) !== on) cls.toggle(c, on);
    if (!s || s.card !== v.card) this.applyScroll(v.card);
    if (!s || s.typed !== v.typed) this.typed.textContent = NEW_DATE.slice(0, v.typed);
    if (!s || s.finds !== v.finds) this.badge.textContent = String(v.finds);
    this.paintCaption(v, s);
    const pk = `${cls.contains('is-talk')}|${v.finds > 0}|${this.lineKey}`;
    if (full || pk !== this.pillKey) {
      this.pillKey = pk;
      this.fitPill();
    }
    this.paintTrail(v, full);
    const chap = this.list[this.i]!.chap;
    if (full || !s || chap !== this.chap) {
      this.chap = chap;
      for (const b of this.chapBtns) {
        const on = Number(b.dataset.chap) === chap;
        b.setAttribute('aria-current', on ? 'true' : 'false');
        if (on) this.chapT.textContent = b.dataset.title ?? '';
      }
      for (const d of this.descs) d.classList.toggle('on', Number(d.dataset.desc) === chap);
    }
    if (full || !s || this.prevBtn.disabled !== (this.i === 0) || this.nextBtn.disabled !== (this.i === this.list.length - 1)) {
      this.prevBtn.disabled = this.i === 0;
      this.nextBtn.disabled = this.i === this.list.length - 1;
    }
    this.shown = v;
  }

  /** How much smaller than its own size the app is drawn. 1 when it is not scaled. */
  private zoom(): number {
    const w = this.nb.offsetWidth;
    return w > 0 ? this.nb.getBoundingClientRect().width / w || 1 : 1;
  }

  /**
   * On a wide screen the app is laid out at the width of a real desktop window, so it shows its whole menu and
   * table, and is then drawn smaller to fit beside the words. On a narrow screen it is the app's own phone layout.
   */
  private fit(): void {
    const box = this.root.querySelector<HTMLElement>('.frame-fit');
    const frame = this.root.querySelector<HTMLElement>('.frame');
    if (!box || !frame) return;
    const FULL = 1000;
    const lay = (): void => {
      const room = box.clientWidth;
      let wide = false;
      try {
        wide = window.matchMedia('(min-width: 1040px)').matches;
      } catch {
        /* Stays in its own layout. */
      }
      const grid = box.closest<HTMLElement>('.hero-grid');
      if (!wide || room <= 0 || room >= FULL) {
        box.classList.remove('is-fit');
        frame.style.transform = '';
        box.style.height = '';
        // The words beside the app are centred on the app itself, so they need its height.
        if (wide) grid?.style.setProperty('--frame-h', `${frame.offsetHeight}px`);
        else grid?.style.removeProperty('--frame-h');
        return;
      }
      box.classList.add('is-fit');
      const z = room / FULL;
      frame.style.transform = `scale(${z.toFixed(4)})`;
      box.style.height = `${Math.ceil(frame.offsetHeight * z)}px`;
      grid?.style.setProperty('--frame-h', box.style.height);
    };
    lay();
    try {
      new ResizeObserver(lay).observe(box);
    } catch {
      window.addEventListener('resize', lay);
    }
  }

  /** While the card is up, scroll the deals page so the row it is about stays in view above it. */
  private applyScroll(on: boolean): void {
    const px = on ? this.scrollNeed() : 0;
    this.nb.style.setProperty('--nb-scroll', `${-px}px`);
  }

  private scrollNeed(): number {
    const frame = this.root.querySelector<HTMLElement>('.frame-view');
    const view = this.nb.querySelector<HTMLElement>('.nb-view');
    const page = this.nb.querySelector<HTMLElement>('.nb-deals');
    const row = this.nb.querySelector<HTMLElement>('.is-acme');
    const card = this.root.querySelector<HTMLElement>('.card');
    if (!frame || !view || !page || !row || !card) return 0;
    // Row and page move together, so their difference holds at any scroll. offsetTop ignores the card's rise.
    const p = page.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const z = this.zoom();
    const top = (r.top - p.top) / z;
    const bottom = (r.bottom - p.top) / z;
    const viewTop = (view.getBoundingClientRect().top - frame.getBoundingClientRect().top) / z;
    const room = card.offsetTop - viewTop - 12;
    return Math.max(0, Math.min(Math.ceil(bottom - room), Math.floor(top - 6)));
  }

  private paintProgress(): void {
    const m = this.list[this.i]!;
    const p = (this.i + Math.min(1, this.t / m.dur)) / this.list.length;
    this.bar.style.transform = `scaleX(${p.toFixed(4)})`;
    // Each chapter's tab fills as its own moments play.
    let before = 0;
    let total = 0;
    for (let k = 0; k < this.list.length; k++) {
      const x = this.list[k]!;
      if (x.chap !== m.chap) continue;
      total += x.dur;
      if (k < this.i) before += x.dur;
    }
    const part = total ? (before + Math.min(this.t, m.dur)) / total : 0;
    this.chapBtns.forEach((b, k) => {
      const n = Number(b.dataset.chap);
      const bar = this.chapBars[k];
      if (bar) bar.style.transform = `scaleX(${(n < m.chap ? 1 : n === m.chap ? part : 0).toFixed(4)})`;
    });
  }

  /** The caption, as the SDK's bar draws it: what was asked, small, over what Open Idiom says, large. */
  private paintCaption(v: View, s: View | null): void {
    const line = v.say ? SAYS[v.say]! : '';
    const heard = v.heard ? ASKS[v.heard]! : '';
    const key = `${v.say}|${v.heard}|${v.heardFinal}|${v.card}|${line ? 'l' : v.heard ? `h${v.heardWords}` : ''}`;
    if (key !== this.lineKey) {
      this.lineKey = key;
      const k = this.capK;
      const m = this.capM;
      k.className = 'cap-k';
      m.className = 'cap-m';
      k.textContent = '';
      m.textContent = '';
      if (line) {
        m.append(...words(line).map((w, i, all) => span('w', i < all.length - 1 ? `${w} ` : w)));
        if (v.card) {
          k.textContent = NEED;
          k.classList.add('need');
        } else if (heard) k.textContent = heard;
      } else if (v.card) {
        m.textContent = NEED;
        m.classList.add('need');
        k.textContent = heard;
      } else if (heard) {
        m.classList.add('heard');
        if (!v.heardFinal) m.classList.add('dim');
        m.textContent = v.heardFinal ? heard : words(heard).slice(0, v.heardWords).join(' ');
      } else {
        m.classList.add('hint');
        m.textContent = HINT;
      }
      this.announce(v, s);
    }
    if (line) {
      const ws = this.capM.children;
      for (let i = 0; i < ws.length; i++) ws[i]!.classList.toggle('on', i < v.sayWords);
    }
  }

  /** One sentence for a screen reader when something new is said, asked or waits for approval. */
  private announce(v: View, s: View | null): void {
    let text = '';
    if (v.say && (!s || s.say !== v.say)) text = `OpenIdiom: ${SAYS[v.say]}`;
    else if (v.card && (!s || !s.card)) text = `${NEED}. ${CARD.title} ${CARD.detail} ${CARD.button} or Decline.`;
    else if (v.heard && v.heardFinal && (!s || !s.heardFinal || s.heard !== v.heard)) text = `Asked: ${ASKS[v.heard]}`;
    if (text && this.live.textContent !== text) this.live.textContent = text;
  }

  private announceStep(): void {
    const m = this.list[this.i]!;
    const parts = [`Step ${this.i + 1} of ${this.list.length}. ${STATE_NAMES[m.state]}.`];
    const v = this.view;
    if (v.card) {
      const lead = STATE_NAMES[m.state] === NEED ? '' : `${NEED}. `;
      parts.push(`${lead}${CARD.title} ${CARD.detail} ${CARD.button} or Decline.`);
    } else if (v.say) parts.push(`OpenIdiom: ${SAYS[v.say]}`);
    else if (v.heard) parts.push(`Asked: ${ASKS[v.heard]}`);
    this.live.textContent = parts.join(' ');
  }

  /** The current ask's trail entries, newest at the bottom. */
  private paintTrail(v: View, full: boolean): void {
    const count = Math.min(v.trail, this.entries.length);
    const last = count ? this.entries[count - 1]! : null;
    const ask = last ? last.ask : '';
    if (full || ask !== this.shownAsk || count < this.rowCount) {
      this.rows.textContent = '';
      this.shownAsk = ask;
      this.rowCount = 0;
      this.tlId.textContent = ask;
      this.tlAsk.hidden = !ask;
      const first = this.entries.findIndex((e) => e.ask === ask);
      const from = ask && first >= 0 ? first : count;
      for (let k = from; k < count; k++) this.rows.append(this.rowEl(this.entries[k]!, false));
      this.rowCount = count;
      if (!count) this.rows.append(this.emptyEl());
      this.placeRows(false);
    } else if (count > this.rowCount) {
      for (let k = this.rowCount; k < count; k++) this.rows.append(this.rowEl(this.entries[k]!, true));
      this.rowCount = count;
      this.placeRows(true);
    }
    const head = last ? row(last).hash : '';
    if (this.tlHead.textContent !== head) {
      this.tlHead.textContent = head;
      this.tlFootL.textContent = head ? 'Chain head' : 'The chain starts with the first ask.';
    }
  }

  /**
   * The list is laid out from the top, so a new row never moves the others in the layout. A transform keeps the
   * newest row at the bottom of the box: the list slides up when a row comes in.
   */
  private placeRows(animate: boolean): void {
    const list = this.rows;
    const box = list.parentElement;
    if (!box) return;
    const y = list.querySelector('.rr-empty') ? 0 : box.clientHeight - list.offsetHeight;
    list.classList.toggle('moving', animate && !this.reduced);
    list.style.setProperty('--ty', `${y}px`);
  }

  /** After a resize or the font loading: the same picture at the new size, without animating. */
  private refit(): void {
    this.root.classList.add('no-anim');
    this.rows.classList.remove('moving');
    this.applyScroll(this.view.card);
    this.fitPill();
    this.placeRows(false);
    this.centreState();
    void this.root.offsetHeight;
    this.root.classList.remove('no-anim');
  }

  /**
   * The pill as the SDK's bar would size it: the orb, the caption at its own width, Stop while a turn is on and
   * the findings count once there is one, centred, and taller when the caption runs to three lines. The layout box
   * never changes; the round ends slide and scale, the middle stretches and the contents slide, all with
   * transforms, so nothing on the page shifts.
   */
  private fitPill(): void {
    const pill = this.pillEl;
    const cs = getComputedStyle(pill);
    const W = pill.offsetWidth;
    const H = pill.offsetHeight;
    if (!W || !H) return;
    const px = (v: string): number => parseFloat(v) || 0;
    const padL = px(cs.paddingLeft);
    const padR = px(cs.paddingRight);
    const padT = px(cs.paddingTop);
    const padB = px(cs.paddingBottom);
    const gap = px(cs.columnGap);
    const talk = this.root.classList.contains('is-talk');
    const finds = this.root.classList.contains('has-finds');
    const stopCs = getComputedStyle(this.stop);
    const badgeCs = getComputedStyle(this.badge);
    const stopML = px(stopCs.marginLeft);
    const badgeML = px(badgeCs.marginLeft);
    const stopW = this.stop.offsetWidth + stopML + px(stopCs.marginRight);
    const badgeW = this.badge.offsetWidth + badgeML + px(badgeCs.marginRight);
    const orbW = this.pillOrb.offsetWidth;
    const rest = (talk ? gap + stopW : 0) + (finds ? gap + badgeW : 0);
    // The caption: while talking, its set width (on a phone it takes all the room there is); else the hint's width.
    let capW = this.cap.offsetWidth;
    const fill = W - padL - orbW - gap - rest - padR;
    if (talk) capW = getComputedStyle(this.cap).flexGrow === '0' ? Math.min(capW, fill) : fill;
    else {
      const r = document.createRange();
      r.selectNodeContents(this.capM);
      capW = Math.min(Math.ceil(r.getBoundingClientRect().width), fill);
    }
    const Wv = Math.min(W, padL + orbW + gap + capW + rest + padR);
    const L = (W - Wv) / 2;
    // Up and down: the asked line keeps its row in the layout even when empty. The pill grows to fit what shows.
    const kH = this.capK.offsetHeight;
    const k = this.capK.textContent ? kH : 0;
    const h = k + this.capM.offsetHeight;
    const Hv = Math.max(H, h + padT + padB);
    const s = Hv / H;
    const grow = Hv - H;
    // Where each part sits in that pill, against where it sits in the layout.
    const capX = padL + orbW + gap;
    const stopX = capX + capW + gap + stopML;
    const badgeX = (talk ? stopX - stopML + stopW : capX + capW) + gap + badgeML;
    const r2 = (n: number): string => String(Math.round(n * 10000) / 10000);
    const set = (name: string, n: number): void => pill.style.setProperty(name, `${r2(n)}px`);
    set('--to', L + padL - this.pillOrb.offsetLeft);
    set('--tc', L + capX - this.cap.offsetLeft);
    set('--ts', L + stopX - this.stop.offsetLeft);
    set('--tb', L + badgeX - this.badge.offsetLeft);
    set('--oy', -grow / 2);
    set('--cy', padT - grow + (Hv - padT - padB - h) / 2 - padT - (k ? 0 : kH));
    // The shape: ends of height Hv (scaled from the bottom), the middle between their centres.
    const R = H / 2;
    set('--pl', L);
    set('--pr', -(W - L - Wv));
    set('--mx', L + R * s - R);
    pill.style.setProperty('--pm', r2((Wv - H * s) / Math.max(1, W - H)));
    pill.style.setProperty('--pw', r2(Wv / W));
    pill.style.setProperty('--s', r2(s));
  }


  private rowEl(e: Entry, fresh: boolean): HTMLLIElement {
    const r = row(e);
    const li = document.createElement('li');
    li.className = `rr tone-${r.tone}${fresh ? ' fresh' : ''}`;
    li.append(span('rr-seq', r.seq), span('rr-l', r.label), span('rr-d', r.detail));
    if (r.rule) {
      const c = document.createElement('code');
      c.className = 'rr-r';
      c.textContent = r.rule;
      li.append(c);
    }
    return li;
  }

  private emptyEl(): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'rr rr-empty';
    li.textContent = 'Nothing yet. Each ask adds its entries here.';
    return li;
  }
}
