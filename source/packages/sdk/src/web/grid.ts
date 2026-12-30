/**
 * Long lists that draw only the rows on screen. The rest of their rows are not in the page, so nothing can
 * read them. This finds such a list and brings the row a person asks about into the page: through the
 * list's own search box when Open Idiom may fill it, and else by scrolling the list until the row is there.
 */

const GRID = '[role="grid"],[role="treegrid"],[role="table"],table';
const ROW = '[role="row"],tr';
const BOX = 'input[type="search"],[role="searchbox"],input[placeholder*="search" i],input[placeholder*="filter" i],input[aria-label*="search" i],input[aria-label*="filter" i]';
const QUIET_MS = 120;
const FILTER_MS = 2000;
const SCAN_MS = 6000;

export interface LongList {
  el: Element;
  scroller: HTMLElement | null;
  /** Rows in the page now, headings left out. */
  drawn: number;
  /** Rows in all, when the list says so. */
  total?: number;
  name: string;
}

export interface Found {
  found: boolean;
  /** What brought the row in. */
  by?: 'here' | 'search' | 'scroll';
  /** False when the time ran out before the end of the list. */
  whole: boolean;
}

const words = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const shown = (el: Element): boolean => el.getClientRects().length > 0;

function rowsOf(el: Element): HTMLElement[] {
  return Array.from(el.querySelectorAll<HTMLElement>(ROW)).filter((r) => shown(r) && (!!r.querySelector('td,[role="gridcell"],[role="cell"]') || !r.querySelector('th,[role="columnheader"]')));
}

function scrollerOf(row: Element, win: Window): HTMLElement | null {
  for (let at = row.parentElement; at && at !== at.ownerDocument.body; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight + 4 && /auto|scroll|overlay/.test(win.getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/** The list on the page with the most rows left out, or null when every list is all there. */
export function longList(root: Element, win: Window, off: (el: Element) => boolean): LongList | null {
  let best: { list: LongList; missing: number } | null = null;
  for (const el of Array.from(root.querySelectorAll(GRID))) {
    if (!shown(el) || el.closest('[data-openidiom-ui]') || off(el)) continue;
    const rows = rowsOf(el);
    if (rows.length < 3) continue;
    const scroller = scrollerOf(rows[0]!, win);
    const says = Number(el.getAttribute('aria-rowcount'));
    const total = Number.isInteger(says) && says > 0 ? says : undefined;
    // One or two of the rows a list counts are its headings.
    let missing = total !== undefined ? total - rows.length - 2 : 0;
    if (missing <= 0 && scroller) {
      const high = rows.reduce((n, r) => n + r.getBoundingClientRect().height, 0);
      // A list that is all there is about as high as its rows. One that draws a few is mostly empty space.
      if (high > 0 && scroller.scrollHeight > high * 1.5 && scroller.scrollHeight - high > scroller.clientHeight) missing = Math.round((scroller.scrollHeight / high - 1) * rows.length);
    }
    if (missing <= 0 || (best && best.missing >= missing)) continue;
    const label = el.getAttribute('aria-label') ?? (el.getAttribute('aria-labelledby') ? el.ownerDocument.getElementById(el.getAttribute('aria-labelledby')!)?.textContent : null) ?? el.querySelector('caption')?.textContent;
    best = { list: { el, scroller, drawn: rows.length, ...(total !== undefined ? { total } : {}), name: words(label ?? '') ? label!.trim().slice(0, 60) : 'this list' }, missing };
  }
  return best?.list ?? null;
}

/** The one search box that belongs to the list: the nearest place around it that has one, and has only one. */
export function searchBox(list: LongList): HTMLInputElement | null {
  let at: Element | null = list.el;
  for (let up = 0; at && up < 6; up++, at = at.parentElement) {
    const boxes = Array.from(at.querySelectorAll<HTMLInputElement>(BOX)).filter((b) => b instanceof HTMLInputElement && shown(b) && !b.disabled && !b.readOnly && !b.closest('[data-openidiom-ui]'));
    if (boxes.length) return boxes.length === 1 ? boxes[0]! : null;
  }
  return null;
}

/** Resolves when the list has changed and then kept still, or has not changed at all, within the time given. */
function still(el: Element, win: Window, max: number, idle: number, quiet = QUIET_MS): Promise<void> {
  return new Promise((done) => {
    const t0 = Date.now();
    let last = 0;
    const eyes = new MutationObserver(() => (last = Date.now()));
    eyes.observe(el, { subtree: true, childList: true, characterData: true });
    const tick = (): void => {
      const now = Date.now();
      const over = now - t0 >= max || (last ? now - last >= quiet : now - t0 >= idle);
      if (!over) return void win.setTimeout(tick, Math.min(20, quiet));
      eyes.disconnect();
      done();
    };
    tick();
  });
}

/** The list after its search box was emptied again. */
export const settled = (el: Element, win: Window): Promise<void> => still(el, win, FILTER_MS, 300);

/** Brings the row that holds every one of these words into the page. The list is put back when there is none. */
export async function findRow(list: LongList, text: string, win: Window, box: HTMLInputElement | null, write: (el: HTMLInputElement, value: string) => void, ms = SCAN_MS): Promise<Found> {
  const want = words(text).split(' ').filter(Boolean);
  if (!want.length) return { found: false, whole: true };
  // "Company 9" is not "Company 1509". A row that only has the words inside others counts when no other row will do.
  const exact = want.map((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u'));
  const hit = (loose = false): HTMLElement | undefined => rowsOf(list.el).find((r) => {
    const has = words(r.innerText ?? r.textContent ?? '');
    return loose ? want.every((w) => has.includes(w)) : exact.every((re) => re.test(has));
  });
  const land = (row: HTMLElement, by: Found['by']): Found => {
    row.scrollIntoView({ block: 'nearest' });
    return { found: true, by, whole: true };
  };
  // A list goes back to its top when it is searched, so this is read first.
  const from = list.scroller?.scrollTop ?? 0;
  const t0 = Date.now();

  /** Goes down the list as it is now. */
  const scan = async (): Promise<{ row?: HTMLElement; whole: boolean }> => {
    const scroller = list.scroller;
    if (!scroller?.isConnected) return { row: hit() ?? hit(true), whole: false };
    let near = -1;
    for (let top = 0; ; top = scroller.scrollTop + Math.max(40, scroller.clientHeight * 0.9)) {
      scroller.scrollTop = top;
      // Drawing the next rows takes a frame or two. Waiting longer at each step would make a long list take minutes.
      await still(list.el, win, 400, 40, 8);
      const row = hit();
      if (row) return { row, whole: true };
      if (near < 0 && hit(true)) near = scroller.scrollTop;
      const end = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      if (!end && Date.now() - t0 < ms) continue;
      if (near < 0) return { whole: end };
      scroller.scrollTop = near;
      await still(list.el, win, 400, 40);
      return { row: hit(true), whole: end };
    }
  };

  const here = hit();
  if (here) return land(here, 'here');
  if (box) {
    const before = box.value;
    write(box, text);
    // Its rows may come from a server, so the first change is waited for longer.
    await still(list.el, win, FILTER_MS, FILTER_MS / 2);
    const row = hit() ?? (await scan()).row;
    if (row) return land(row, 'search');
    write(box, before);
    await still(list.el, win, FILTER_MS, 300);
  }
  const got = await scan();
  if (got.row) return land(got.row, 'scroll');
  if (list.scroller) {
    list.scroller.scrollTop = from;
    await still(list.el, win, 400, 40);
  }
  return { found: false, whole: got.whole };
}
