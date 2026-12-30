// The Home page's script: the living mark, the hero's four moments, the steps that follow the scroll,
// the copy button and full screen for the app in Play. The HTML already holds the first picture;
// this only changes the parts marked data-b (attributes), data-t (words) and data-on (presses).
import './oi.js';
import { START, vals } from './vals.js';

const PROMPT = 'Read https://raw.githubusercontent.com/openidiom/openidiom/main/docs/SETUP.md and add Open Idiom to this app. Then show me it working.';
const state = { ...START };
const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let held = false;
let stepHeld = false;

const look = (v, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), v);
const fill = (v, text) => text.replace(/\{%([\w.]+)%\}/g, (_, p) => String(look(v, p) ?? ''));

const bound = [...document.querySelectorAll('[data-b]')].map((el) => [el, JSON.parse(el.dataset.b)]);
const words = [...document.querySelectorAll('[data-t]')];
const steps = [...document.querySelectorAll('[data-step]')];

function paint() {
  const v = vals(state);
  for (const [el, list] of bound) {
    for (const [name, text] of list) {
      const next = fill(v, text);
      if (el.getAttribute(name) !== next) el.setAttribute(name, next);
    }
  }
  steps.forEach((el, i) => el.classList.toggle('on', i === state.step));
  for (const el of words) {
    const next = String(look(v, el.dataset.t) ?? '');
    if (el.textContent !== next) el.textContent = next;
  }
}
function set(change) {
  Object.assign(state, change);
  paint();
  if ('full' in change) { tellFrame(); requestAnimationFrame(fit); }
}

/**
 * The app in Play. It is laid out a little larger than its place and scaled down, so its first page fits with
 * nothing to scroll. While nobody has clicked into it, the wheel belongs to this page: see `play.ts` in the app.
 */
const frame = document.querySelector('[data-appwin] iframe');
const ROOM = 730;
function fit() {
  if (!frame) return;
  const box = frame.parentElement;
  const h = box.clientHeight - (box.querySelector('.appexit')?.offsetHeight ?? 0);
  const wide = box.clientWidth > 720;
  const k = wide && h > 0 ? Math.min(1, Math.max(0.72, h / ROOM)) : 1;
  frame.style.flex = 'none';
  frame.style.width = `${box.clientWidth / k}px`;
  frame.style.height = `${h / k}px`;
  frame.style.transform = k === 1 ? 'none' : `scale(${k})`;
}
function tellFrame() {
  try { frame?.contentDocument?.documentElement.classList.toggle('play-full', state.full); } catch { /* not ready */ }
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
  else if (what === 'step') { stepHeld = true; set({ step: Number(n) }); }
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
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.matches('[data-step]')) { e.preventDefault(); e.target.click(); }
});
if (frame) {
  new ResizeObserver(fit).observe(frame.parentElement);
  frame.addEventListener('load', tellFrame);
  fit();
}

/** The steps take turns while they are on screen, until someone picks one. Beside each other only: on a phone each has its own picture. */
let seen = false;
if (steps.length && 'IntersectionObserver' in window) {
  new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; }, { threshold: 0.5 }).observe(document.querySelector('#does'));
  if (!still) setInterval(() => { if (seen && !stepHeld && !document.hidden && window.innerWidth > 900) set({ step: (state.step + 1) % 4 }); }, 5200);
}

if (!still) setInterval(() => { if (!held && !document.hidden) set({ hero: (state.hero + 1) % 4 }); }, 4200);
setTimeout(() => set({ tryit: true }), 5000);
window.OI.start(document);
