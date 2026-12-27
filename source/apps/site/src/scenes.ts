/*
 * The three scenes under "Three ways in". A scene is a row of steps. Every part of it carries data-on, the
 * steps it shows in ("2", "1-", "0-3,5"), and the script only moves the class "on": the styles do the rest.
 * The page is written resting on one step, so it reads in full without this script. A scene plays only
 * while it is on screen, and its own button pauses it.
 */

type Range = [number, number];

function parse(spec: string): Range[] {
  const out: Range[] = [];
  for (const part of spec.split(',')) {
    const m = /^\s*(\d+)?\s*(-)?\s*(\d+)?\s*$/.exec(part);
    if (!m || (m[1] === undefined && m[3] === undefined)) continue;
    const from = m[1] === undefined ? 0 : Number(m[1]);
    const to = m[2] ? (m[3] === undefined ? Infinity : Number(m[3])) : from;
    out.push([from, to]);
  }
  return out;
}

class Scene {
  private readonly parts: { el: HTMLElement; when: Range[]; delay: number }[] = [];
  private readonly beats: HTMLButtonElement[];
  private readonly playBtn: HTMLButtonElement | null;
  private readonly durations: number[];
  private step: number;
  private timer = 0;
  private wanted: boolean;
  private seen = false;

  constructor(private readonly root: HTMLElement, reduced: boolean) {
    this.durations = (root.dataset.steps ?? '').split(',').map(Number).filter((n) => n > 0);
    this.step = Number(root.dataset.rest ?? 0);
    this.wanted = !reduced;
    for (const el of root.querySelectorAll<HTMLElement>('[data-on]')) {
      this.parts.push({ el, when: parse(el.dataset.on ?? ''), delay: Number(el.dataset.d ?? 0) });
    }
    this.beats = [...root.querySelectorAll<HTMLButtonElement>('[data-beat]')];
    this.playBtn = root.querySelector<HTMLButtonElement>('[data-play]');
    for (const b of this.beats) {
      b.addEventListener('click', () => {
        this.wanted = false;
        this.show(Number(b.dataset.beat));
        this.sync();
      });
    }
    this.playBtn?.addEventListener('click', () => {
      this.wanted = !this.wanted;
      if (this.wanted && this.step >= this.durations.length - 1) this.show(0);
      this.sync();
    });
    new IntersectionObserver(
      (list) => {
        for (const e of list) {
          const was = this.seen;
          this.seen = e.isIntersecting;
          // Coming into view, a playing scene starts from its first step.
          if (this.seen && !was && this.wanted) this.show(0);
          this.sync();
        }
      },
      { threshold: 0.35 },
    ).observe(root);
    document.addEventListener('visibilitychange', () => this.sync());
    this.show(this.step);
    this.sync();
  }

  private get running(): boolean {
    return this.wanted && this.seen && !document.hidden;
  }

  private show(step: number): void {
    this.step = Math.max(0, Math.min(step, this.durations.length - 1));
    for (const p of this.parts) {
      const on = p.when.some(([a, b]) => this.step >= a && this.step <= b);
      if (on === p.el.classList.contains('on')) continue;
      p.el.style.transitionDelay = on && p.delay ? `${p.delay}ms` : '';
      p.el.classList.toggle('on', on);
    }
    this.beats.forEach((b, i) => {
      b.classList.toggle('done', i < this.step);
      b.classList.remove('cur');
      b.style.setProperty('--dur', `${this.durations[i] ?? 0}ms`);
      if (i === this.step) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    });
    const cur = this.beats[this.step];
    if (cur) {
      // The bar under the step restarts from empty.
      void cur.offsetWidth;
      cur.classList.add('cur');
      const row = cur.closest('ol');
      const li = cur.parentElement;
      if (row && li && row.scrollWidth > row.clientWidth) row.scrollLeft = li.offsetLeft - row.offsetLeft - (row.clientWidth - li.offsetWidth) / 2;
    }
  }

  private sync(): void {
    window.clearTimeout(this.timer);
    const run = this.running;
    this.root.classList.toggle('playing', run);
    if (this.playBtn) {
      this.playBtn.setAttribute('aria-label', this.wanted ? 'Pause' : 'Play');
      this.playBtn.querySelector('use')?.setAttribute('href', this.wanted ? '#i-pause' : '#i-play');
    }
    if (!run) return;
    this.timer = window.setTimeout(() => {
      this.show(this.step + 1 >= this.durations.length ? 0 : this.step + 1);
      this.sync();
    }, this.durations[this.step] ?? 2500);
  }
}

export function startScenes(reduced: boolean): void {
  if (!('IntersectionObserver' in window)) return;
  for (const el of document.querySelectorAll<HTMLElement>('[data-scene]')) new Scene(el, reduced);
  if (reduced) return;
  // Parts marked data-reveal draw themselves in the first time they come on screen. They are whole without this.
  const seen = new IntersectionObserver(
    (list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        e.target.classList.remove('pre');
        seen.unobserve(e.target);
      }
    },
    { threshold: 0.15 },
  );
  for (const el of document.querySelectorAll<HTMLElement>('[data-reveal]')) {
    if (el.getBoundingClientRect().top < window.innerHeight) continue;
    el.classList.add('pre');
    seen.observe(el);
  }
}
