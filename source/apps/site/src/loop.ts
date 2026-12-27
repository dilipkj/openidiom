/*
 * One animation frame loop for the whole page. Every orb, the flight and the demo clock are stepped from
 * here with the same dt, so pausing the loop freezes all of them together. Nothing runs while the tab is
 * hidden, and dt is capped so a frame after a stall never jumps far.
 */

export type Step = (dtMs: number) => void;

export class Loop {
  private readonly steps = new Set<Step>();
  private raf = 0;
  private last = 0;

  constructor() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.halt();
      else this.wake();
    });
  }

  add(step: Step): void {
    this.steps.add(step);
    this.wake();
  }

  remove(step: Step): void {
    this.steps.delete(step);
    if (!this.steps.size) this.halt();
  }

  has(step: Step): boolean {
    return this.steps.has(step);
  }

  private wake(): void {
    if (this.raf || !this.steps.size || document.hidden) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  private halt(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private frame = (now: number): void => {
    this.raf = 0;
    const dt = this.last ? Math.min(50, Math.max(0, now - this.last)) : 1000 / 60;
    this.last = now;
    for (const step of [...this.steps]) step(dt);
    if (this.steps.size && !document.hidden) this.raf = requestAnimationFrame(this.frame);
  };
}
