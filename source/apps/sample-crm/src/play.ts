/**
 * The app inside the site's Home page. Two things keep it from moving the page around it:
 *
 * - A browser's own scrollIntoView also scrolls the page that holds the frame, so a marked answer would pull the
 *   visitor up or down the site. Here it moves only what is inside the app.
 * - Until someone clicks or types in the app, it does not take the wheel. The page keeps scrolling past it.
 */
export function stayInPlace(): void {
  Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions): void {
    const o: ScrollIntoViewOptions = typeof arg === 'object' && arg ? arg : { block: arg === false ? 'end' : 'start' };
    const root = document.scrollingElement ?? document.documentElement;
    for (let el = this.parentElement; el; el = el.parentElement) {
      const isRoot = el === root;
      if (!isRoot && (el === document.body || !/auto|scroll/.test(getComputedStyle(el).overflowY))) continue;
      const box = isRoot ? { top: 0, bottom: window.innerHeight } : el.getBoundingClientRect();
      const r = this.getBoundingClientRect();
      const above = r.top - box.top;
      const below = r.bottom - box.bottom;
      let by = above;
      if (o.block === 'center') by = (above + below) / 2;
      else if (o.block === 'end') by = below;
      else if (o.block === 'nearest') by = above < 0 ? above : below > 0 ? Math.min(below, above) : 0;
      if (Math.abs(by) >= 1) el.scrollBy({ top: by, behavior: o.behavior });
    }
  };

  const html = document.documentElement;
  html.classList.add('in-play');
  const awake = (on: boolean) => html.classList.toggle('play-awake', on);
  document.addEventListener('click', () => awake(true), true);
  document.addEventListener('keydown', () => awake(true), true);
  html.addEventListener('mouseleave', () => awake(false));
}
