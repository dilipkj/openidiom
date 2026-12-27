/**
 * Three buttons the extension adds to the bar and its settings: a microphone that opens the side panel (where
 * speech in works), "Always on this site", and "Close". The bar is a view with a fixed API and no slot for
 * extra buttons, so they go into its open shadow root next to its own controls. If the bar's layout ever
 * changes so they cannot be placed, they sit in a small dock of their own instead.
 */

const SVG = 'http://www.w3.org/2000/svg';
const MIC = 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3';
const PIN = 'M12 21s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0c0 5.4 6.5 11 6.5 11zM12 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z';
const CROSS = 'M6 6l12 12M18 6 6 18';

const CSS = `
.sx-mic{display:grid;place-items:center;flex:none;min-width:44px;min-height:44px;color:var(--mut,#555B6B)}
.sx-mic>span{display:grid;place-items:center;width:36px;height:36px;border-radius:50%}
.sx-mic:hover{color:var(--ink,#14161F)}
.sx-dock{position:fixed;right:12px;bottom:84px;z-index:2147483000;display:flex;gap:6px;padding:6px;border:1px solid #DDE0E6;border-radius:24px;background:#fff;font:500 13px/1.2 system-ui,sans-serif;color:#14161F}
.sx-dock button{min-height:36px;padding:0 12px;border:1px solid #DDE0E6;border-radius:18px;background:#fff;color:inherit;font:inherit;cursor:pointer}
`;

export interface ExtrasHandlers {
  mic(e: MouseEvent): void;
  allow(on: boolean, e: MouseEvent): void;
  close(e: MouseEvent): void;
}

export interface Extras {
  setAllowed(on: boolean, offered: boolean): void;
  destroy(): void;
}

function icon(d: string): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    s.setAttribute(k, v);
  }
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

/** A row shaped like the ones in the bar's own settings. A switch gets the bar's switch. */
function row(label: string, face: string, isSwitch: boolean): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tg sx-tg';
  const span = document.createElement('span');
  span.textContent = label;
  b.append(icon(face), span);
  if (isSwitch) {
    const sw = document.createElement('i');
    sw.className = 'sw';
    b.append(sw);
  }
  return b;
}

export function addExtras(barHost: HTMLElement, on: ExtrasHandlers): Extras {
  const made: Element[] = [];
  const root = barHost.shadowRoot;
  const form = root?.querySelector('form');
  const send = form?.querySelector('button[type=submit]');
  const list = root?.querySelector('.set');

  const mic = document.createElement('button');
  mic.type = 'button';
  mic.className = 'sx-mic';
  mic.setAttribute('aria-label', 'Talk: opens the Open Idiom side panel');
  mic.title = 'Talk in the Open Idiom side panel';
  const face = document.createElement('span');
  face.append(icon(MIC));
  mic.append(face);
  mic.addEventListener('click', (e) => on.mic(e));

  const allow = row('Always on this site', PIN, true);
  allow.setAttribute('aria-pressed', 'false');
  allow.addEventListener('click', (e) => on.allow(allow.getAttribute('aria-pressed') !== 'true', e));

  const close = row('Close Open Idiom', CROSS, false);
  close.classList.add('sx-close');
  close.setAttribute('aria-label', 'Close Open Idiom on this page');
  close.addEventListener('click', (e) => on.close(e));

  let dock: HTMLElement | null = null;
  if (root && form && send && list) {
    const style = document.createElement('style');
    style.textContent = CSS;
    root.append(style);
    made.push(style);
    form.insertBefore(mic, send);
    const foot = list.querySelector('.foot');
    list.insertBefore(allow, foot);
    list.insertBefore(close, foot);
    made.push(mic, allow, close);
  } else {
    dock = document.createElement('div');
    dock.setAttribute('data-openidiom-ui', '');
    const shadow = dock.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const box = document.createElement('div');
    box.className = 'sx-dock';
    mic.textContent = 'Talk';
    box.append(mic, allow, close);
    shadow.append(style, box);
    (document.body ?? document.documentElement).append(dock);
  }

  return {
    setAllowed(isOn, offered) {
      allow.setAttribute('aria-pressed', String(isOn));
      allow.hidden = !offered && !isOn;
    },
    destroy() {
      for (const el of made) el.remove();
      dock?.remove();
    },
  };
}
