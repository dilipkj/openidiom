/** Small DOM helpers. Text always goes in as text nodes, never as markup. */
import { initials, tint } from './data';

type Attrs = Record<string, string | number | boolean | null | undefined>;
export type Kid = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = String(v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, kids);
  return el;
}

export function append(el: Element, kids: Kid[]): void {
  for (const kid of kids) {
    if (kid == null || kid === false) continue;
    el.append(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
}

/** Words that complete a passage's sentence for Open Idiom and screen readers but are not drawn. */
export function vh(text: string): HTMLSpanElement {
  return h('span', { class: 'vh' }, text);
}

const SVG = 'http://www.w3.org/2000/svg';

const ICONS: Record<string, string[]> = {
  home: ['M3.5 10.5 12 3.5l8.5 7V20a1 1 0 0 1-1 1H15v-6.5H9V21H4.5a1 1 0 0 1-1-1z'],
  inbox: ['M3.5 13.5h5l1.5 2.5h4l1.5-2.5h5', 'M6 5h12l2.5 8.5V19a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-5.5z'],
  contacts: ['M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z', 'M2.5 20c.7-3.4 3.3-5.5 6.5-5.5s5.8 2.1 6.5 5.5', 'M15.5 4.7a3.5 3.5 0 0 1 0 6.6', 'M18 14.6c1.9.7 3.1 2.6 3.5 5.4'],
  companies: ['M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16', 'M15 9h4a1 1 0 0 1 1 1v11', 'M2.5 21h19', 'M8 8h3M8 12h3M8 16h3'],
  deals: ['M4 7.5h16a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z', 'M9 7.5V5.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5v2', 'M3 13h18'],
  reports: ['M5 20v-6M11 20V9M17 20V4', 'M3 20.5h18'],
  billing: ['M4 5.5h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z', 'M3 10h18', 'M7 15h3'],
  search: ['M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14z', 'm20 20-4-4'],
  sliders: ['M4 7h9M17 7h3', 'M15 5v4', 'M4 17h3M11 17h9', 'M9 15v4'],
  calendar: ['M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M4 10h16', 'M8 3v4M16 3v4'],
  trash: ['M4 7h16', 'M10 11v6M14 11v6', 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12', 'M9 7V4.5h6V7'],
  mail: ['M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z', 'm3.5 7 8.5 6 8.5-6'],
  download: ['M12 4v11', 'm7 10 5 5 5-5', 'M5 20h14'],
  menu: ['M4 7h16M4 12h16M4 17h16'],
  x: ['M6 6l12 12M18 6 6 18'],
  chevron: ['m6 9 6 6 6-6'],
  info: ['M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z', 'M12 11v5', 'M12 8h.01'],
  check: ['m5 12.5 4.5 4.5L19 7'],
  clock: ['M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z', 'M12 7v5l3 2'],
  alert: ['M12 4 2.8 19.5a1 1 0 0 0 .9 1.5h16.6a1 1 0 0 0 .9-1.5z', 'M12 10v4.5', 'M12 17.5h.01'],
  phone: ['M5 4h3.5l1.5 4.5-2 1.5a11 11 0 0 0 6 6l1.5-2 4.5 1.5V19a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z'],
  doc: ['M7 3.5h7l4.5 4.5V20a.5.5 0 0 1-.5.5H7a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z', 'M14 3.5V8h4.5', 'M9.5 12.5h5M9.5 16h5'],
  pen: ['M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z', 'm13.5 6.5 4 4'],
  arrow: ['M5 12h14', 'm13 6 6 6-6 6'],
  lock: ['M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z', 'M8 11V8a4 4 0 0 1 8 0v3'],
  shield: ['M12 3.5 5 6v5.5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6z', 'm9 12 2 2 4-4'],
  filter: ['M4 5h16l-6.5 7.5V19l-3 1.5v-8z'],
  key: ['M14.5 4a5.5 5.5 0 1 1-4.4 8.8L4 19v2H2v-3l6.2-6.1A5.5 5.5 0 0 1 14.5 4z', 'M16 8h.01'],
  server: ['M4 4.5h16v6H4zM4 13.5h16v6H4z', 'M7.5 7.5h.01M7.5 16.5h.01'],
  play: ['M7 5v14l11-7z'],
  expand: ['M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'],
  shrink: ['M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5'],
};

export function icon(name: string, size = 18): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('ic');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** A round avatar. The initials are drawn by CSS from data-i, so they never become part of the page's text. */
export function avatar(name: string, cls = 'av'): HTMLSpanElement {
  const t = tint(name);
  const el = h('span', { class: cls, 'data-i': initials(name), 'aria-hidden': 'true' });
  el.style.setProperty('--av-bg', t.bg);
  el.style.setProperty('--av-fg', t.fg);
  return el;
}

/** A square logo tile for a company, drawn the same way. */
export function logo(name: string): HTMLSpanElement {
  return avatar(name, 'av sq');
}

export function button(label: string, opts: { id?: string; kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; icon?: string; type?: 'button' | 'submit'; aria?: string } = {}): HTMLButtonElement {
  const b = h('button', { type: opts.type ?? 'button', id: opts.id, class: `btn ${opts.kind ?? 'secondary'}`, 'aria-label': opts.aria });
  if (opts.icon) b.append(icon(opts.icon, 16));
  if (label) b.append(h('span', null, label));
  return b;
}

let toastTimer = 0;
/** A short note at the bottom of the screen, above the Open Idiom pill. */
export function toast(text: string): void {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.add('on');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el?.classList.remove('on'), 4200);
}
