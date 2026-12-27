/*
 * The page's one script. It starts the hero demo and the large orb at the end, both on one frame loop
 * that sleeps when nothing on screen moves. Without it the page still reads in
 * full: the demo shows its first answer as a still.
 */
import type { OrbState } from '../../../packages/sdk/src/types';
import type { OrbEngine } from '../../../packages/sdk/src/web/orb';
import { Demo, makeOrb, themeColors, themeOrbs } from './demo';
import { Loop } from './loop';
import { startScenes } from './scenes';

function reduced(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * An orb that moves only while it is on screen, and only for a few seconds each time it comes into view, then
 * rests still: motion nobody can pause must not run longer than five seconds (WCAG 2.2.2).
 */
function ambient(loop: Loop, orb: OrbEngine, el: Element, forMs: number, script?: (orb: OrbEngine, ms: number) => void): void {
  if (reduced()) return;
  let ms = 0;
  const step = (dt: number): void => {
    ms += dt;
    script?.(orb, ms);
    orb.tick(dt);
    if (ms >= forMs) loop.remove(step);
  };
  new IntersectionObserver((list) => {
    for (const e of list) {
      if (e.isIntersecting) {
        ms = 0;
        loop.add(step);
      } else loop.remove(step);
    }
  }).observe(el);
}

/*
 * The bookmark someone drags to their bookmarks bar. It is the same bookmark the try page makes: it sets a
 * server and a random install id, and adds one script from that server. It needs the hosted demo server to load from,
 * so it shows only where the page is served by one, or where the page names one in an openidiom:host meta tag.
 */
/**
 * Links to the live app. A copy of this page that sits away from its server names that server in a
 * openidiom:host meta tag, and only then do these links show. Beside the server, the page's own links do the job.
 */
function startLive(): void {
  const named = document.querySelector<HTMLMetaElement>('meta[name="openidiom:host"]')?.content.trim().replace(/\/+$/, '') ?? '';
  if (!/^https:\/\//.test(named) || named === location.origin) return;
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[data-live]')) {
    a.href = `${named}/crm/`;
    a.hidden = false;
  }
}

/** The sentence someone hands to their coding agent, copied with one press. */
function startPrompt(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy-prompt]')) {
    const text = button.parentElement?.querySelector<HTMLElement>('[data-prompt]')?.textContent?.trim();
    if (!text) continue;
    const label = button.textContent ?? 'Copy prompt';
    let back = 0;
    const say = (words: string): void => {
      button.textContent = words;
      window.clearTimeout(back);
      back = window.setTimeout(() => (button.textContent = label), 2200);
    };
    button.addEventListener('click', () => {
      const byHand = (): void => {
        // Where the clipboard is closed to the page, select the words so one keypress copies them.
        const line = button.parentElement?.querySelector<HTMLElement>('[data-prompt]');
        if (line) window.getSelection()?.selectAllChildren(line);
        say('Selected. Press copy');
      };
      try {
        navigator.clipboard.writeText(text).then(() => say('Copied'), byHand);
      } catch {
        byHand();
      }
    });
  }
}

function startBookmark(): void {
  const box = document.querySelector<HTMLElement>('[data-bookmark]');
  const chip = box?.querySelector<HTMLAnchorElement>('.bm-chip');
  if (!box || !chip) return;
  const named = document.querySelector<HTMLMetaElement>('meta[name="openidiom:host"]')?.content.trim().replace(/\/+$/, '') ?? '';
  const served = /^https?:$/.test(location.protocol) && box.querySelector('[data-here]') !== null;
  const origin = named || (served ? location.origin : '');
  if (!origin) return;
  // The same server is the connector for Claude, which calls it from outside and so needs https.
  const connect = document.querySelector<HTMLElement>('[data-connect]');
  const address = connect?.querySelector('code');
  if (served && connect && address && origin.startsWith('https:')) {
    address.textContent = `${origin}/mcp`;
    connect.hidden = false;
  }

  let install = '';
  try {
    install = localStorage.getItem('openidiom-try:install') ?? '';
  } catch {
    /* Storage refused. */
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(install)) {
    install = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try {
      localStorage.setItem('openidiom-try:install', install);
    } catch {
      /* It lasts until the page closes. */
    }
  }
  const notice = 'This site blocks outside scripts, so the Open Idiom bookmark cannot run here. Try another site.';
  const code =
    `(()=>{var w=window,s=w.__openidiomBookmarklet;if(s&&s.toggle){s.toggle();return}` +
    `var n=function(){delete w.__openidiomBookmarklet;var d=document.createElement('div');d.textContent=${JSON.stringify(notice)};` +
    `d.setAttribute('role','status');d.style.cssText='position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:320px;padding:12px 14px;border-radius:12px;background:#14161F;color:#fff;font:14px/1.4 system-ui,sans-serif';` +
    `document.body.appendChild(d);setTimeout(function(){d.remove()},7000)};` +
    `try{w.__openidiomBookmarklet={config:${JSON.stringify({ server: origin, voice: origin, install, provider: 'Anthropic' })}};var e=document.createElement('script');e.src=${JSON.stringify(origin + '/try/openidiom-bookmarklet.js')};e.onerror=n;document.documentElement.appendChild(e)}catch(x){n()}})()`;
  chip.href = 'javascript:' + encodeURIComponent(code);
  // Where this page is served by an Open Idiom server, Open Idiom runs on the page itself (assets/ask.js adds
  // it), and this button opens its bar: the page is the demo.
  if (served) {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-ask-here]')) {
      button.hidden = false;
      button.addEventListener('click', () => {
        type Bar = { open(focus?: boolean): void };
        const w = window as unknown as { __openidiomBookmarklet?: { toggle?(): void; handle?(): { bar: Bar } | null }; __openidiomAsk?(): void };
        const handle = w.__openidiomBookmarklet?.handle?.();
        if (handle) handle.bar.open(true);
        else if (w.__openidiomBookmarklet?.toggle) w.__openidiomBookmarklet.toggle();
        else w.__openidiomAsk?.();
      });
    }
  }
  // Pressed here it would start Open Idiom on this page, which already shows it. The bookmark is for other pages.
  chip.addEventListener('click', (e) => e.preventDefault());
  const host = box.querySelector<HTMLElement>('[data-host]');
  if (host) host.textContent = ` (${new URL(origin).host})`;
  box.hidden = false;

  const done = box.querySelector<HTMLElement>('.bm-done');
  box.querySelector<HTMLButtonElement>('.bm-copy')?.addEventListener('click', () => {
    const say = (t: string): void => {
      if (done) done.textContent = t;
    };
    navigator.clipboard.writeText(chip.href).then(
      () => say('Copied. Add a bookmark and paste it as the address.'),
      () => say('Copying is blocked here. Drag the bookmark instead.'),
    );
  });
}

/** One pressed button in a group, and a callback with its value. */
function pickers(attr: string, onPick: (value: string) => void): void {
  const all = [...document.querySelectorAll<HTMLButtonElement>(`button[${attr}]`)];
  for (const button of all) {
    button.addEventListener('click', () => {
      for (const other of all) other.setAttribute('aria-pressed', String(other === button));
      onPick(button.getAttribute(attr) ?? '');
    });
  }
}

/** The two things on the page a visitor can change: how an answer is marked, and the colors of the whole page. */
function startPickers(): void {
  const line = document.querySelector<HTMLElement>('.mk-line');
  pickers('data-mark-pick', (style) => line?.setAttribute('data-mark', style));
  pickers('data-theme-pick', (theme) => {
    const [g1, g2, g3, accent] = themeColors(theme);
    const root = document.documentElement.style;
    root.setProperty('--g1', g1);
    root.setProperty('--g2', g2);
    root.setProperty('--g3', g3);
    root.setProperty('--accent', accent);
    root.setProperty('--hl', `color-mix(in srgb, ${g1} 42%, transparent)`);
    themeOrbs(theme);
  });
}

function start(): void {
  document.documentElement.classList.add('js-on');
  const loop = new Loop();
  startScenes(reduced());

  const demoEl = document.getElementById('demo');
  const demo = demoEl ? new Demo(demoEl, loop) : null;

  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-replay]')) {
    link.addEventListener('click', () => demo?.replayFromLink());
  }

  startLive();
  startPrompt();
  startBookmark();
  startPickers();

  // The floating menu shows how far down the page you are.
  const pct = document.querySelector<HTMLElement>('.top-pct');
  if (pct) {
    const read = (): void => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      pct.textContent = `${max > 0 ? Math.round((window.scrollY / max) * 100) : 0}%`;
    };
    window.addEventListener('scroll', read, { passive: true });
    read();
  }

  // The orb in a scene is the same dot-matrix orb as everywhere else, in the state its step calls for.
  // It moves only while its scene plays, so the scene's pause button stops it too.
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>('canvas[data-orb="scene"]')) {
    const stage = canvas.closest<HTMLElement>('[data-scene]');
    if (!stage) continue;
    const states = (canvas.dataset.states ?? '').split(',') as OrbState[];
    const orb = makeOrb(canvas, 44);
    const at = (): OrbState => {
      const beat = stage.querySelector<HTMLElement>('[aria-current="step"]')?.dataset.beat ?? stage.dataset.rest ?? '0';
      return states[Number(beat)] ?? 'idle';
    };
    let last = at();
    orb.setState(last);
    orb.tick(600);
    if (reduced()) continue;
    loop.add((dt) => {
      if (!stage.classList.contains('playing')) return;
      const want = at();
      if (want !== last) {
        last = want;
        orb.setState(want);
      }
      orb.tick(dt);
    });
  }

  // Every small orb on the page is the real dot-matrix orb, drawn once at rest. The CSS dots stay as the no-script fallback.
  for (const host of document.querySelectorAll<HTMLElement>('.ext-orb, .wm-o')) {
    const size = Math.max(12, Math.round(host.getBoundingClientRect().width)) || 16;
    const canvas = document.createElement('canvas');
    canvas.dataset.orb = 'mini';
    canvas.setAttribute('aria-hidden', 'true');
    host.append(canvas);
    host.classList.add('orb-real');
    makeOrb(canvas, Math.round(size * 1.5)).tick(600);
  }

  // The theme picker's orbs: the same orb at rest, listening and speaking, for as long as they are on screen.
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>('canvas[data-orb="theme"]')) {
    const orb = makeOrb(canvas, Number(canvas.dataset.size) || 76);
    orb.setState((canvas.dataset.state ?? 'idle') as OrbState);
    orb.tick(600);
    // An orb with a cycle walks through its states in turn, each held long enough to read, instead of staying in one.
    const cycle = (canvas.dataset.cycle ?? '').split(',').map((part) => part.split(':')).filter((p) => p[0] && Number(p[1]) > 0)
      .map((p) => ({ state: p[0] as OrbState, ms: Number(p[1]) }));
    if (!cycle.length) {
      ambient(loop, orb, canvas, Infinity);
      continue;
    }
    const whole = cycle.reduce((sum, c) => sum + c.ms, 0);
    let shown = '';
    ambient(loop, orb, canvas, Infinity, (o, ms) => {
      let t = ms % whole;
      let want = cycle[0]!.state;
      for (const c of cycle) {
        if (t < c.ms) {
          want = c.state;
          break;
        }
        t -= c.ms;
      }
      if (want !== shown) {
        shown = want;
        o.setState(want);
      }
    });
  }

  // The closing orb rests, gives the warm pulse of a finished ask once, and settles.
  const closeCanvas = document.querySelector<HTMLCanvasElement>('canvas[data-orb="close"]');
  if (closeCanvas) {
    const size = (): number => (window.matchMedia('(min-width: 900px)').matches ? 168 : 132);
    const close = makeOrb(closeCanvas, size());
    close.tick(600);
    let last = 'idle';
    // The one orb that never rests: it breathes for as long as it is on screen, with the warm pulse now and then.
    // Reduced motion still keeps it still.
    ambient(loop, close, closeCanvas, Infinity, (orb, ms) => {
      const t = ms % 11000;
      const want = t > 1400 && t < 2600 ? 'done' : 'idle';
      if (want !== last) {
        last = want;
        orb.setState(want);
      }
    });
    try {
      window.matchMedia('(min-width: 900px)').addEventListener('change', () => close.resize(size()));
    } catch {
      /* Keeps its first size. */
    }
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
