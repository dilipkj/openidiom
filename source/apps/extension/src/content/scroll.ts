/** Instant scroll commands on the page itself: a bit, a page, top, bottom, sections by heading. */
import type { ScrollCommand } from '../../../../packages/sdk/src/types';

const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role=heading]';

function reduced(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function scroller(): Element {
  return document.scrollingElement ?? document.documentElement;
}

function visible(el: Element): boolean {
  if (el.closest('[data-openidiom-ui],[hidden],[aria-hidden="true"]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function headings(list?: Element[]): Element[] {
  const all = list && list.length ? list : [...document.querySelectorAll(HEADINGS)];
  return all.filter(visible);
}

/** Scrolls to a document offset. False when there is nowhere to go. */
function to(top: number): boolean {
  const el = scroller();
  const max = Math.max(0, el.scrollHeight - window.innerHeight);
  const target = Math.max(0, Math.min(max, Math.round(top)));
  if (Math.abs(target - window.scrollY) < 2) return false;
  window.scrollTo({ top: target, behavior: reduced() ? 'auto' : 'smooth' });
  return true;
}

/** Puts a heading a little below the top edge. */
function toHeading(el: Element): boolean {
  return to(window.scrollY + el.getBoundingClientRect().top - 24);
}

export function runScroll(cmd: ScrollCommand, known?: Element[]): boolean {
  switch (cmd.kind) {
    case 'by':
      return to(window.scrollY + cmd.pages * window.innerHeight * 0.85);
    case 'top':
      return to(0);
    case 'bottom':
      return to(scroller().scrollHeight);
    case 'next-section': {
      const next = headings(known).find((h) => h.getBoundingClientRect().top > 40);
      return next ? toHeading(next) : false;
    }
    case 'previous-section': {
      const before = headings(known).filter((h) => h.getBoundingClientRect().top < 8);
      const prev = before[before.length - 2] ?? (before.length === 1 ? before[0] : undefined);
      return prev ? toHeading(prev) : to(0);
    }
    case 'section': {
      const list = headings(known);
      const h = list[Math.max(0, Math.min(list.length - 1, cmd.index - 1))];
      return h && cmd.index >= 1 && cmd.index <= list.length ? toHeading(h) : false;
    }
    default:
      return false;
  }
}
