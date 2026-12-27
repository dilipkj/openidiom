/**
 * The reading page of the Claude connector. Claude passes a text; this page lays it out and puts Open Idiom on
 * it, so the person can ask by voice or by pointing and see the exact words that answer. It only ever
 * shows: there is nothing here to change, send or buy.
 */
import type * as OpenIdiomWeb from 'openidiom/web';
import type * as OpenIdiomClaudeApi from 'openidiom/claude';
import { blocksOf } from './text';
import type { Block } from './text';

const S = (window as unknown as { OpenIdiom: typeof OpenIdiomWeb }).OpenIdiom;
const C = (window as unknown as { OpenIdiomClaude: typeof OpenIdiomClaudeApi }).OpenIdiomClaude;
const root = document.getElementById('reader')!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

const title = el('p', 'title');
const full = el('button', 'full');
full.type = 'button';
full.hidden = true;
const top = el('header', 'top');
top.append(title, full);
const page = el('main', 'page');
page.id = 'page';
page.tabIndex = -1;
page.setAttribute('data-openidiom-read', '');
// Lines in the shape of a page until the words are here, so nothing jumps when they come.
const waiting = el('div', 'waiting');
waiting.setAttribute('aria-hidden', 'true');
for (let i = 0; i < 9; i++) waiting.append(el('i'));
page.append(waiting);
root.append(top, page);

const SVG = 'http://www.w3.org/2000/svg';
function drawFull(): void {
  full.hidden = !claude.canFullscreen;
  const on = claude.fullscreen;
  full.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
  svg.append(path);
  full.replaceChildren(svg);
}

function draw(blocks: Block[]): void {
  page.replaceChildren();
  let list: HTMLElement | null = null;
  for (const b of blocks) {
    if (b.kind === 'item') {
      if (!list) page.append((list = el('ul')));
      const li = el('li', '', b.text);
      if (b.mark) li.dataset.mark = b.mark;
      list.append(li);
      continue;
    }
    list = null;
    page.append(b.kind === 'heading' ? el(`h${b.level}` as 'h1', '', b.text) : el('p', '', b.text));
  }
}

let openidiom: OpenIdiomWeb.OpenIdiomHandle | null = null;

const claude = C.connect({
  onDocument(doc) {
    const blocks = blocksOf(doc.text);
    // The document's own first heading often repeats its title.
    if (blocks[0]?.kind === 'heading' && blocks[0].text.toLowerCase() === doc.title.toLowerCase()) blocks.shift();
    title.textContent = doc.title;
    document.title = doc.title;
    draw(blocks);
    if (openidiom) return;
    openidiom = S.init({
      app: `a reading screen that shows one document, called "${doc.title}"`,
      pages: [{ id: 'document', name: doc.title }],
      current: () => 'document',
      go: () => undefined,
      policy: { mode: 'show', model_hosts: [C.CLAUDE_HOST], trail: { keep_days: 1, ask_text: true, quote_text: false } },
      provider: () => (claude.connected ? claude.provider : null),
      mode: () => (claude.connected ? 'Your Claude' : null),
      storageKey: 'openidiom-reader',
      placeholder: 'Ask about this',
      slates: true,
      chips: { '*': ['What matters most here?', 'Which dates and amounts are in this?', 'What should I watch out for?'] },
      welcome: false,
    });
    claude.attach(openidiom);
  },
});
full.addEventListener('click', () => void claude.toggleFullscreen());
claude.onChange(() => {
  const { theme, safeAreaInsets: safe } = claude.context;
  if (theme) document.documentElement.dataset.theme = theme;
  if (safe) document.documentElement.style.setProperty('--safe-bottom', `${Math.max(0, Number(safe.bottom) || 0)}px`);
  drawFull();
});
drawFull();
