/**
 * What the check reads from the app. These functions are sent to the page as text and run there, so each one
 * stands alone: nothing from this file or its imports is there when it runs.
 */

export interface Box { x: number; y: number; width: number; height: number }

export interface Seen {
  /** The Open Idiom bar is on the page, as it draws itself. */
  bar: boolean;
  /** The round button that opens it. */
  orb: Box | null;
  open: boolean;
  busy: boolean;
  /** The line under the orb that says who answered, such as "Keyword matcher". */
  by: string;
  /** What Open Idiom said, all of it, also the words not spoken yet. */
  said: string;
  /** The words marked on the page, and whether they are on screen. */
  marked: { text: string; onScreen: boolean }[];
  /** The approval card that is open. */
  card: string;
  /** The custom view that is open. */
  view: string;
  /** Tells one page of the app from another. */
  place: string;
  password: boolean;
  width: number;
  height: number;
}

export function look(): Seen {
  const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
  const box = (el: Element): Box => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  let root: ShadowRoot | null = null;
  for (const host of document.querySelectorAll('[data-openidiom-ui]')) {
    if (host.shadowRoot?.querySelector('.dock input[aria-label="Ask Open Idiom"]')) root = host.shadowRoot;
  }
  const dock = root?.querySelector<HTMLElement>('.dock') ?? null;
  const orb = [...(root?.querySelectorAll('button') ?? [])].find((b) => /^(Ask|Close) (Open Idiom|OpenIdiom)$/.test(b.getAttribute('aria-label') ?? '')) ?? null;
  const card = root?.querySelector<HTMLElement>('[role=alertdialog]') ?? null;
  const marked: Seen['marked'] = [];
  const all = (globalThis as unknown as { CSS?: { highlights?: Map<string, Iterable<Range>> } }).CSS?.highlights?.get('openidiom-hl');
  for (const range of all ?? []) {
    const r = range.getBoundingClientRect();
    const shown = r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    marked.push({ text: clean(range.toString()), onScreen: shown });
  }
  const view = document.querySelector('[data-openidiom-slate]');
  const heading = [...document.querySelectorAll('h1,[role=heading][aria-level="1"]')].find((h) => h.getClientRects().length && !h.closest('[data-openidiom-ui]'));
  return {
    bar: !!root,
    orb: orb ? box(orb) : null,
    open: /^Close /.test(orb?.getAttribute('aria-label') ?? ''),
    busy: dock?.dataset.busy === 'true',
    by: clean(root?.querySelector('#mode')?.textContent).replace(/^Answering: /, ''),
    said: clean([...(root?.querySelectorAll('.cap .m .w') ?? [])].map((w) => w.textContent).join('')),
    marked,
    card: card && !card.hidden ? clean((card.querySelector('.title') ?? card).textContent).slice(0, 200) : '',
    view: view ? clean(view.shadowRoot?.querySelector('h1')?.textContent ?? 'A custom view') : '',
    place: `${location.pathname}${location.hash.replace(/=.*/, '')} ${clean(heading?.textContent).slice(0, 80)}`.trim(),
    password: !![...document.querySelectorAll('input[type=password]')].find((i) => i.getClientRects().length),
    width: innerWidth,
    height: innerHeight,
  };
}

/** Puts the keyboard in the ask field. The check types there the way a person does. */
export function focusField(): boolean {
  for (const host of document.querySelectorAll('[data-openidiom-ui]')) {
    const field = host.shadowRoot?.querySelector<HTMLInputElement>('.dock input[aria-label="Ask Open Idiom"]');
    if (!field || field.closest('[inert]')) continue;
    field.focus({ preventScroll: true });
    field.select();
    return host.shadowRoot!.activeElement === field;
  }
  return false;
}

/** A sentence that is on the page now and only once, best one with a figure in it, to ask about when no ask was given. */
export function pickSentence(): string {
  const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const off = 'nav,header,footer,aside,button,a,label,select,textarea,script,style,noscript,template,[hidden],[inert],[aria-hidden=true],[data-private],[data-openidiom=off],[data-openidiom-ui],[contenteditable=true]';
  const from = document.querySelector('main,[role=main],[data-openidiom-read]') ?? document.body;
  const whole = clean((from as HTMLElement).innerText ?? '').toLowerCase();
  const found: { text: string; score: number }[] = [];
  for (const el of from.querySelectorAll<HTMLElement>('p,li,td,dd,blockquote,[data-openidiom-passage],div,span')) {
    if (found.length > 200) break;
    if (el.closest(off) || el.querySelector(off) || el.querySelector('p,li,td,dd,div,table,ul') || !el.getClientRects().length) continue;
    const text = clean(el.innerText).split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0]!;
    const words = text.split(' ').length;
    if (words < 4 || words > 30 || text.length > 220 || whole.split(text.toLowerCase()).length !== 2) continue;
    found.push({ text, score: (/\d/.test(text) ? 2 : 0) + (words >= 6 && words <= 18 ? 1 : 0) });
  }
  return found.sort((a, b) => b.score - a.score)[0]?.text ?? '';
}

/** Files this page loaded that hold something shaped like a model key. The key itself never leaves the page. */
export async function keysInPage(): Promise<string[]> {
  const shaped = /\b(?:sk-ant-[\w-]{20,}|sk-proj-[\w-]{20,}|sk-[A-Za-z0-9]{40,}|AIza[\w-]{35}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,})/;
  const hits: string[] = [];
  if (shaped.test(document.documentElement.outerHTML)) hits.push('the page itself');
  const files = [...new Set(performance.getEntriesByType('resource').map((e) => e.name))]
    .filter((u) => u.startsWith(`${location.origin}/`) && /\.(?:[cm]?[jt]sx?|json)(?:$|\?)|\/@/.test(u)).slice(0, 300);
  await Promise.all(files.map(async (u) => {
    try {
      const text = await (await fetch(u, { cache: 'force-cache' })).text();
      if (shaped.test(text)) hits.push(new URL(u).pathname);
    } catch {
      // A file that cannot be read again tells nothing.
    }
  }));
  return hits;
}
