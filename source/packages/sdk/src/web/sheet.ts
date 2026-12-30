/**
 * Draws the blocks of a custom view: table, timeline, cards, figures, bars and list. The app's own page
 * (slates.ts) and the page a shared link opens (apps/view) use the same drawing, so both look alike.
 */
import type { SlateKind } from '../types';
import { SLATE_KINDS } from '../types';
import { SLATE_KIND_NAMES, pagesOf, parseAmount } from '../slates';
import type { SlateBlockView, SlateViewRow } from '../slates';
import type { SlateLook } from './look';

export const SHEET_CSS = `
*,*::before,*::after{box-sizing:border-box}
.s{height:100%;overflow:auto;overscroll-behavior:contain;background:var(--page);color:var(--ink);font-family:var(--font);font-size:var(--size);line-height:1.5;-webkit-font-smoothing:antialiased;container-type:inline-size}
.in{padding:var(--pad-t) var(--pad-r) 150px var(--pad-l);max-width:var(--max);margin:0 auto}
header{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px 24px;margin:0 0 20px}
h1{margin:0;font-family:var(--head-font);font-size:var(--title);font-weight:var(--title-w);letter-spacing:var(--title-s);line-height:1.25;overflow-wrap:anywhere}
h1:focus{outline:none}
.meta{margin:4px 0 0;color:var(--muted)}
.acts{display:flex;flex-wrap:wrap;gap:8px}
button,select{font:inherit;color:inherit}
.b{appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:38px;padding:0 14px;border:1px solid var(--line);border-radius:var(--btn);background:var(--card);color:var(--ink);font-weight:600;cursor:pointer}
.b:hover{border-color:var(--muted)}
.b.main{background:var(--accent);border-color:var(--accent);color:var(--on)}
button:focus-visible,select:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.note{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 0 16px;padding:10px 14px;border:var(--border);border-radius:var(--radius);background:var(--card)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.bk{grid-column:1/-1;min-width:0;background:var(--card);border:var(--border);border-radius:var(--radius);box-shadow:var(--shadow);padding:16px 18px 18px}
.bk.half{grid-column:span 1}
.bk.new{animation:up .42s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i)*70ms)}
.bk.new .r{animation:up .36s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i)*70ms + var(--n)*34ms + 80ms)}
.bk.new .fillbar{animation:grow .6s cubic-bezier(.2,.8,.2,1) both;animation-delay:calc(var(--i)*70ms + var(--n)*34ms + 160ms)}
@keyframes up{from{opacity:0;transform:translateY(10px)}}
@keyframes grow{from{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){.bk.new,.bk.new .r,.bk.new .fillbar{animation:none}}
.bh{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin:0 0 10px}
h2{margin:0;font-family:var(--head-font);font-size:var(--head);font-weight:var(--head-w);line-height:1.3;overflow-wrap:anywhere}
select{appearance:none;min-height:32px;padding:0 28px 0 10px;border:1px solid var(--line);border-radius:var(--btn);background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='none' stroke='%23808590' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E") no-repeat right 9px center;color:var(--muted);font-size:13px;cursor:pointer}
h3{margin:16px 0 6px;font-size:inherit;font-weight:650}
h3:first-child{margin-top:0}
.wide{overflow-x:auto}
table{width:100%;border-collapse:collapse}
th{padding:8px 12px 8px 0;border-bottom:1px solid var(--line);text-align:left;color:var(--muted);font-size:var(--th);font-weight:var(--th-w);text-transform:var(--th-c);letter-spacing:var(--th-s);white-space:nowrap}
td{padding:11px 12px 11px 0;border-bottom:1px solid var(--line);vertical-align:top}
tbody tr:last-child td{border-bottom:0}
tfoot td{border-top:1px solid var(--line);border-bottom:0;font-weight:700}
.amount{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.date{white-space:nowrap}
th.amount,td.amount{padding-right:28px}
th:last-child,td:last-child{padding-right:0}
th:last-child:not(.text,.date),td:last-child:not(.text,.date){text-align:right}
.src{appearance:none;padding:2px 0;min-height:24px;border:0;background:none;color:var(--muted);font-size:12.5px;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px;cursor:pointer;white-space:nowrap}
.src:hover{color:var(--ink);text-decoration-color:currentColor}
.ico{display:inline-grid;place-items:center;width:24px;padding:0;text-decoration:none;border-radius:6px}
.ico:hover{background:color-mix(in srgb,var(--ink) 7%,transparent)}
.from{color:var(--muted);font-size:12.5px}
.vh{font-size:0}
.strong{font-weight:650}
.quiet{color:var(--muted)}
.was{display:block;color:var(--muted);font-size:12px;font-weight:500;white-space:nowrap}
.now{padding:0 4px;margin:0 -4px;border-radius:4px;background:color-mix(in srgb,var(--mark) 24%,transparent)}
.st{display:block;color:var(--muted);font-size:12px}
.r.hit{background:color-mix(in srgb,var(--mark) 34%,transparent);border-radius:4px}
.r.gone .v{text-decoration:line-through;color:var(--muted)}
ol,ul{list-style:none;margin:0;padding:0}
.tl li{position:relative;display:grid;grid-template-columns:minmax(104px,auto) 1fr auto;gap:2px 28px;padding:0 0 18px;align-items:start}
.tl.date-first li{grid-template-columns:132px 1fr auto}
.tl li::before{content:"";position:absolute;left:138px;top:18px;bottom:-6px;width:2px;background:var(--line)}
.tl li:last-child::before{display:none}
.tl li::after{content:"";position:absolute;left:134px;top:6px;width:10px;height:10px;border-radius:50%;background:var(--accent)}
.tl li:last-child{padding-bottom:0}
.tl .end{text-align:right;font-variant-numeric:tabular-nums}
.ax{display:flex;gap:0;overflow-x:auto;padding:4px 0 6px;scroll-snap-type:x proximity}
.ax li{position:relative;flex:1 0 142px;padding:26px 14px 0 0;scroll-snap-align:start}
.ax li::before{content:"";position:absolute;left:0;right:0;top:7px;height:2px;background:var(--line)}
.ax li:last-child::before{right:auto;width:12px}
.ax li::after{content:"";position:absolute;left:0;top:3px;width:10px;height:10px;border-radius:50%;background:var(--accent)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr));gap:12px}
.cards.across{display:flex;overflow-x:auto;padding-bottom:4px}
.cards.across .c{flex:0 0 244px}
.c{display:flex;flex-direction:column;gap:10px;padding:14px 16px;border:1px solid var(--line);border-radius:calc(var(--radius)*.8)}
.big{font-size:20px;font-weight:700;letter-spacing:-.01em;line-height:1.25;font-variant-numeric:tabular-nums}
dl{display:grid;gap:4px;margin:0}
dl div{display:flex;justify-content:space-between;gap:12px}
dt{color:var(--muted)}
dd{margin:0;text-align:right;overflow-wrap:anywhere}
.c{position:relative}
.c .src{align-self:flex-start;margin-top:auto}
.c .ico{position:absolute;top:10px;right:10px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:18px 24px}
.bars li{display:grid;grid-template-columns:minmax(90px,30%) 1fr auto;gap:4px 14px;align-items:center;padding:7px 0}
.track{height:12px;border-radius:6px;background:color-mix(in srgb,var(--ink) 7%,transparent);overflow:hidden}
.fillbar{height:100%;border-radius:6px;background:var(--accent);transform-origin:left}
.pair{display:flex;align-items:center;gap:8px}
.list li{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid var(--line)}
.list li:last-child{border-bottom:0;padding-bottom:0}
.sum{display:flex;justify-content:space-between;margin:12px 0 0;padding:12px 0 0;border-top:1px solid var(--line);font-weight:700;font-variant-numeric:tabular-nums}
.b.i{width:38px;padding:0;color:var(--muted)}
.b.i:hover{color:var(--ink)}
.tray{position:sticky;top:8px;z-index:3;display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 16px;padding:8px 8px 8px 12px;border:var(--border);border-color:var(--line);border-radius:var(--radius);background:var(--card);box-shadow:0 8px 24px -14px rgba(20,22,31,.4)}
.tray .say{flex:1 1 180px;font-weight:550}
.tray canvas{flex:none}
@container (max-width:460px){.acts{gap:6px}.acts .b{padding:0 10px}.acts .b.i{width:34px;padding:0}.tray:has(.main) .say{flex-basis:calc(100% - 44px)}.tray:has(.main) .b{flex:1 1 0;white-space:nowrap}}
.share{margin:0 0 16px;padding:16px 18px;border:var(--border);border-color:var(--line);border-radius:var(--radius);background:var(--card);box-shadow:var(--shadow)}
.share p{margin:0 0 8px;max-width:68ch}
.share .lead{font-weight:650}
.share .warn{font-weight:600}
.share .line{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:12px 0}
.share .line:last-child{margin-bottom:0}
.share label{flex:1 1 220px}
.share select{margin-left:4px;color:var(--ink)}
.share input{flex:1 1 220px;min-width:0;height:38px;padding:0 12px;border:1px solid var(--line);border-radius:var(--btn);background:var(--page);color:var(--ink);font:inherit;text-overflow:ellipsis}
.share input:focus-visible{outline:2px solid var(--ink);outline-offset:1px}
.share .b:disabled{opacity:.55;cursor:default}
.noted .v{background:linear-gradient(transparent 8%,color-mix(in srgb,var(--mark) 42%,transparent) 8% 92%,transparent 92%);border-radius:3px;box-decoration-break:clone;-webkit-box-decoration-break:clone;padding:0 3px;margin:0 -3px}
.noting .in{cursor:var(--cursor)}
.noting .in :not([data-openidiom-ui]):not([data-openidiom-ui] *){cursor:var(--cursor)}
.list li{flex-wrap:wrap}
@container (max-width:680px){.bk.half{grid-column:1/-1}.tl li,.tl.date-first li{grid-template-columns:1fr auto;padding-left:24px}.tl li>.when{grid-column:1/-1}.tl li::before{left:5px}.tl li::after{left:1px}}
`;

const SVG = 'http://www.w3.org/2000/svg';

const STATE_TEXT: Record<NonNullable<SlateViewRow['state']>, (page: string) => string> = {
  gone: (page) => `No longer on ${page}`,
  check: () => 'Its source was reworded. Check it.',
  old: (page) => `As it was. Open ${page} to read it again.`,
  hidden: () => 'You do not have access to this row.',
};

/** The kinds a block's columns can fill. A timeline of rows with no dates would be a list with dots. */
export function kindsFor(view: SlateBlockView): SlateKind[] {
  const has = (type: string): boolean => view.columns.some((c) => c.type === type);
  return SLATE_KINDS.filter((k) => k === view.kind || (k === 'timeline' ? has('date') : k === 'bars' || k === 'numbers' ? has('amount') : true));
}

/** The look as the custom properties the style sheet above is written with. */
export function lookVars(look: SlateLook): Record<string, string> {
  return {
    font: look.font, size: look.size, ink: look.ink, muted: look.muted, page: look.page, card: look.card, border: look.border, radius: look.radius,
    shadow: look.shadow, line: look.line, accent: look.accent, on: look.onAccent, btn: look.buttonRadius, title: look.titleSize, 'title-w': look.titleWeight,
    'title-s': look.titleSpacing, head: look.headSize, 'head-w': look.headWeight, 'head-font': look.headFont, th: look.thSize, 'th-w': look.thWeight,
    'th-c': look.thCase, 'th-s': look.thSpacing,
  };
}

/** Something on the sheet a note can be written beside. */
export interface Spot { block: string; row?: string; about: string }

/** A row in a few words: what it is called and what it says. */
export const aboutRow = (row: SlateViewRow): string => row.cells.map((c) => c.text).filter(Boolean).slice(0, 4).join(', ');

export type Kid = Node | string | null | undefined | false;
export interface Maker {
  el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, ...kids: Kid[]): HTMLElementTagNameMap[K];
  button(label: string, cls: string, run: () => void): HTMLButtonElement;
  icon(path: string, size?: number): SVGSVGElement;
}

export function maker(doc: Document): Maker {
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, ...kids: Kid[]): HTMLElementTagNameMap[K] {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    for (const k of kids) if (k) e.append(k);
    return e;
  }
  function button(label: string, cls: string, run: () => void): HTMLButtonElement {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  }
  function icon(path: string, size = 18): SVGSVGElement {
    const svg = doc.createElementNS(SVG, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, String(v));
    const line = doc.createElementNS(SVG, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }
  return { el, button, icon };
}

export interface DrawerOptions {
  doc: Document;
  pageName(id: string): string;
  /** Opens the row's source in the app. Left out where there is no app to open. */
  onSource?(row: SlateViewRow): void;
  /** Whether a row of this page has a place to open. Default: every one has. */
  canOpen?(page: string): boolean;
  /** Another layout was picked for a block. Left out where the view cannot be changed. */
  onKind?(block: string, kind: SlateKind): void;
  /** The app's own drawing of a block, or null to have it drawn here. */
  own?(view: SlateBlockView): HTMLElement | null;
}

export interface Drawer {
  drawBlock(view: SlateBlockView, i: number, fresh: boolean): HTMLElement;
  /** What each drawn row and block heading stands for. */
  spots: WeakMap<Element, Spot>;
}

export function createDrawer(o: DrawerOptions): Drawer {
  const { doc } = o;
  const { el, button } = maker(doc);
  const spots = new WeakMap<Element, Spot>();
  /** The block being drawn. */
  let drawing = '';

  function arrow(): SVGSVGElement {
    const svg = doc.createElementNS(SVG, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    const path = doc.createElementNS(SVG, 'path');
    path.setAttribute('d', 'M5 11 11 5M6 5h5v5');
    svg.append(path);
    return svg;
  }
  /** True while a block is drawn whose rows all come from one page: the heading names it, and each row needs only an arrow. */
  let onePage = false;
  function source(row: SlateViewRow): HTMLElement | null {
    if (row.state === 'hidden' || row.state === 'gone') return null;
    // Someone else's copy cannot open the app, so it only says where the row is from.
    if (!o.onSource || o.canOpen?.(row.page) === false) return onePage ? null : el('span', 'from', o.pageName(row.page));
    const b = button(onePage ? '' : o.pageName(row.page), onePage ? 'src ico' : 'src', () => o.onSource!(row));
    if (onePage) b.append(arrow());
    b.setAttribute('aria-label', `Show where this comes from, on ${o.pageName(row.page)}`);
    return b;
  }
  function cell(row: SlateViewRow, i: number, cls = ''): HTMLElement | null {
    const c = row.cells[i];
    if (!c?.text) return null;
    const value = el('span', c.was ? 'v now' : 'v', c.text);
    return el('span', cls, value, c.was ? el('span', 'was', `was ${c.was}`) : null);
  }
  const state = (row: SlateViewRow): HTMLElement | null => (row.state ? el('span', 'st', STATE_TEXT[row.state](o.pageName(row.page))) : null);
  function rowOf<T extends HTMLElement>(node: T, row: SlateViewRow, n: number): T {
    node.classList.add('r');
    node.setAttribute('data-chunk', row.chunk);
    spots.set(node, { block: drawing, row: row.key, about: aboutRow(row) });
    if (row.state) node.classList.add(row.state);
    node.style.setProperty('--n', String(Math.min(n, 14)));
    return node;
  }
  /** The cells that have no part of their own in this layout. */
  function rest(view: SlateBlockView, row: SlateViewRow, used: number[]): HTMLElement | null {
    const dl = el('dl');
    view.columns.forEach((c, i) => {
      const value = used.includes(i) ? null : cell(row, i);
      if (value) dl.append(el('div', '', el('dt', '', c.name), el('dd', '', value)));
    });
    return dl.childElementCount ? dl : null;
  }

  function drawTable(view: SlateBlockView, rows: SlateViewRow[], last: boolean): HTMLElement {
    const table = el('table');
    const head = el('tr');
    for (const c of view.columns) {
      const th = el('th', c.type, c.name);
      th.scope = 'col';
      head.append(th);
    }
    const sourced = !onePage || (!!o.onSource && rows.some((r) => o.canOpen?.(r.page) !== false));
    if (sourced) {
      const where = el('th', onePage ? 'vh' : '', onePage ? 'Source' : 'From');
      where.scope = 'col';
      head.append(where);
    }
    table.append(el('thead', '', head));
    const body = el('tbody');
    rows.forEach((row, n) => {
      const tr = rowOf(el('tr'), row, n);
      view.columns.forEach((c, i) => tr.append(el('td', c.type, cell(row, i, i === view.roles.title ? 'strong' : ''), i === 0 ? state(row) : null)));
      if (sourced) tr.append(el('td', '', source(row)));
      body.append(tr);
    });
    table.append(body);
    const at = view.columns.findIndex((c) => c.name === view.total?.column);
    if (last && view.total && at >= 0) {
      const tr = el('tr');
      view.columns.forEach((c, i) => tr.append(el('td', i === at ? c.type : '', i === at ? view.total!.text : i === 0 ? 'Total' : '')));
      if (sourced) tr.append(el('td'));
      table.append(el('tfoot', '', tr));
    }
    return el('div', 'wide', table);
  }

  function drawTimeline(view: SlateBlockView, rows: SlateViewRow[]): HTMLElement {
    const { when, title, value } = view.roles;
    const ol = el('ol', view.across ? 'ax' : 'tl date-first');
    rows.forEach((row, n) => {
      const others = view.columns.map((_, i) => i).filter((i) => ![when, title, value].includes(i) && row.cells[i]?.text);
      const body = el('div', '', cell(row, title, 'strong'), view.across && value >= 0 ? el('div', '', cell(row, value)) : null, ...others.map((i) => el('div', 'quiet', cell(row, i))), state(row), view.across ? source(row) : null);
      const li = el('li', '', el('div', 'when', cell(row, when)), body, view.across ? null : el('div', 'end pair', cell(row, value, 'strong'), source(row)));
      ol.append(rowOf(li, row, n));
    });
    return ol;
  }

  function drawCards(view: SlateBlockView, rows: SlateViewRow[]): HTMLElement {
    const { title, value } = view.roles;
    const box = el('div', view.across ? 'cards across' : 'cards');
    rows.forEach((row, n) => box.append(rowOf(el('article', 'c', el('div', '', cell(row, title, 'strong'), value >= 0 ? el('div', 'big', cell(row, value)) : null), rest(view, row, [title, value]), state(row), source(row)), row, n)));
    return box;
  }

  function drawNumbers(view: SlateBlockView, rows: SlateViewRow[]): HTMLElement {
    const { title } = view.roles;
    const value = view.roles.value >= 0 ? view.roles.value : view.roles.when;
    const box = el('div', 'tiles');
    rows.forEach((row, n) => {
      const notes = view.columns.map((_, i) => i).filter((i) => i !== title && i !== value && row.cells[i]?.text);
      box.append(rowOf(el('div', '', el('div', 'quiet', cell(row, title)), el('div', 'big', cell(row, value)), ...notes.map((i) => el('div', 'quiet', cell(row, i))), state(row), source(row)), row, n));
    });
    return box;
  }

  function drawBars(view: SlateBlockView, rows: SlateViewRow[]): HTMLElement {
    const { title, value } = view.roles;
    const size = (row: SlateViewRow): number => parseAmount(row.cells[value]?.text ?? '')?.value ?? 0;
    const most = Math.max(...view.rows.map(size), 0);
    const ul = el('ul', 'bars');
    rows.forEach((row, n) => {
      const bar = el('div', 'fillbar');
      bar.style.width = `${most > 0 ? Math.max(1, (size(row) / most) * 100) : 0}%`;
      ul.append(rowOf(el('li', '', el('div', '', cell(row, title), state(row)), el('div', 'track', bar), el('div', 'amount pair', cell(row, value, 'strong'), source(row))), row, n));
    });
    return ul;
  }

  function drawList(view: SlateBlockView, rows: SlateViewRow[]): HTMLElement {
    const { title } = view.roles;
    const ul = el('ul', 'list');
    rows.forEach((row, n) => {
      const others = view.columns.map((_, i) => i).filter((i) => i !== title && row.cells[i]?.text);
      const facts = el('div', 'quiet');
      others.forEach((i, k) => facts.append(...(k ? [' · '] : []), cell(row, i)!));
      ul.append(rowOf(el('li', '', el('div', '', cell(row, title, 'strong'), facts, state(row)), source(row)), row, n));
    });
    return ul;
  }

  const DRAW: Record<SlateKind, (view: SlateBlockView, rows: SlateViewRow[], last: boolean) => HTMLElement> = {
    table: drawTable, timeline: drawTimeline, cards: drawCards, numbers: drawNumbers, bars: drawBars, list: drawList,
  };

  function drawBlock(view: SlateBlockView, i: number, fresh: boolean): HTMLElement {
    const box = el('section', `bk${view.half ? ' half' : ''}${fresh ? ' new' : ''}`);
    box.style.setProperty('--i', String(i));
    const title = el('h2', '', view.title);
    title.id = `t-${view.id}`;
    box.setAttribute('aria-labelledby', title.id);
    const pick = o.onKind ? el('select') : null;
    if (pick) {
      pick.setAttribute('aria-label', `Layout of ${view.title}`);
      for (const k of kindsFor(view)) {
        const choice = el('option', '', SLATE_KIND_NAMES[k]);
        choice.value = k;
        choice.selected = k === view.kind;
        pick.append(choice);
      }
      pick.addEventListener('change', () => o.onKind!(view.id, pick.value as SlateKind));
    }
    const pages = [...new Set(view.rows.map((r) => r.page))];
    const all = [...new Set(view.rows.flatMap(pagesOf))];
    onePage = pages.length === 1;
    drawing = view.id;
    box.append(el('div', 'bh', el('div', '', title, onePage ? el('div', 'from', `From ${all.map((id) => o.pageName(id)).join(', ')}`) : null), pick));
    spots.set(title, { block: view.id, about: view.title });
    const own = o.own?.(view) ?? null;
    if (own) box.append(own);
    else {
      // A block whose roles are not there is still worth reading, as a table.
      const draw = view.kind === 'timeline' && view.roles.when < 0 ? drawList : view.kind === 'bars' && view.roles.value < 0 ? drawTable : DRAW[view.kind];
      view.groups.forEach((g, n) => box.append(...(g.name ? [el('h3', '', g.name)] : []), draw(view, g.rows, n === view.groups.length - 1)));
      if (view.total && draw !== drawTable) box.append(el('div', 'sum', el('span', '', 'Total'), el('span', '', view.total.text)));
    }
    return box;
  }

  return { drawBlock, spots };
}
