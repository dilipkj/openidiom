// The Home page's script: the living mark, the hero's four moments, the steps that follow the scroll,
// the copy button and full screen for the app in Play. The HTML already holds the first picture;
// this only changes the parts marked data-b (attributes), data-t (words) and data-on (presses).
import './oi.js';
import { START, vals } from './vals.js';

const PROMPT = 'Read https://raw.githubusercontent.com/dilipkj/openidiom/main/docs/SETUP.md and add Open Idiom to this app. Then show me it working.';
const state = { ...START };
const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let held = false;

const look = (v, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), v);
const fill = (v, text) => text.replace(/\{%([\w.]+)%\}/g, (_, p) => String(look(v, p) ?? ''));

const bound = [...document.querySelectorAll('[data-b]')].map((el) => [el, JSON.parse(el.dataset.b)]);
const words = [...document.querySelectorAll('[data-t]')];

function paint() {
  const v = vals(state);
  for (const [el, list] of bound) {
    for (const [name, text] of list) {
      const next = fill(v, text);
      if (el.getAttribute(name) !== next) el.setAttribute(name, next);
    }
  }
  for (const el of words) {
    const next = String(look(v, el.dataset.t) ?? '');
    if (el.textContent !== next) el.textContent = next;
  }
}
function set(change) {
  Object.assign(state, change);
  paint();
}

/** The step nearest the middle of the screen is the one the pinned picture shows. */
function track(pick) {
  const els = [...document.querySelectorAll('[data-step]')];
  if (!els.length) return;
  let step = pick ?? state.step;
  if (pick === undefined) {
    const mid = window.innerHeight * 0.5;
    let best = Infinity;
    els.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const d = Math.abs((r.top + r.bottom) / 2 - mid);
      if (d < best) { best = d; step = i; }
    });
  }
  if (step !== state.step) set({ step });
}

function full() {
  const el = document.querySelector('[data-appwin]');
  if (!el) return;
  if (document.fullscreenElement) { document.exitFullscreen(); return; }
  if (el.classList.contains('full')) { el.classList.remove('full'); set({ full: false }); return; }
  const soft = () => { el.classList.add('full'); set({ full: true }); };
  try { el.requestFullscreen().then(() => set({ full: true }), soft); } catch { soft(); }
}

function copy() {
  const done = () => { set({ copied: true }); setTimeout(() => set({ copied: false }), 2200); };
  try { navigator.clipboard.writeText(PROMPT).then(done, done); } catch { done(); }
}

document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-on]') : null;
  if (!el) return;
  const [what, n] = el.dataset.on.split(':');
  if (what === 'hero') { held = true; set({ hero: Number(n) }); }
  else if (what === 'step') track(Number(n));
  else if (what === 'copy') copy();
  else if (what === 'full') full();
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && state.full) set({ full: false });
  else if (document.fullscreenElement && !state.full) set({ full: true });
});
// Where the browser refuses real full screen, the app fills the window instead, and Escape leaves that too.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.full && !document.fullscreenElement) full();
});
window.addEventListener('scroll', () => track(), { passive: true });
window.addEventListener('resize', () => track(), { passive: true });

if (!still) setInterval(() => { if (!held && !document.hidden) set({ hero: (state.hero + 1) % 4 }); }, 4200);
setTimeout(() => set({ tryit: true }), 5000);
window.OI.start(document);
track();
