// The header, footer and base styles that the try, skill and privacy pages share with the home page.
// A page carries three marks: "/* @shell */" in its style tag, "<!-- @header -->" and "<!-- @footer -->".
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { faviconDataUri } from '../apps/site/tools/favicon.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FONT = join(root, 'apps/site/assets/dm-sans-latin-wght-normal.woff2');
export const FONT_LICENSE = join(root, 'apps/site/assets/dm-sans-LICENSE.txt');

const PAGES = [['docs', 'Docs'], ['crm', 'Sample app'], ['try', 'Try it'], ['skill', 'Skill'], ['privacy', 'Privacy']];
const MARK = '<span aria-hidden="true">open idi<span class="wm-o"></span>m</span>';

/**
 * Fills a page's marks. `current` is the page's own folder. `hosted` is true where the other pages sit
 * beside it; a page on its own gets the name with no links that would lead nowhere. `up` is the way
 * from the page to the home page, for a page more than one folder down.
 */
export async function dress(html, { current, hosted, assets, up = '../' }) {
  const links = hosted
    ? `<a href="${up}">Home</a>${PAGES.map(([dir, name]) => `<a href="${up}${dir}/"${dir === current ? ' aria-current="page"' : ''}>${name}</a>`).join('')}`
    : '';
  const name = hosted ? `<a class="wordmark" href="${up}" aria-label="Open Idiom, home">${MARK}</a>` : `<span class="wordmark"><span aria-label="Open Idiom" role="img">${MARK}</span></span>`;
  const css = (await readFile(join(root, 'apps/shell/shell.css'), 'utf8')).split('%ASSETS%').join(assets).replace('%ORB%', () => faviconDataUri());
  const parts = {
    '/* @shell */': css.trim(),
    '<!-- @header -->': `<a class="skip" href="#main">Skip to content</a>\n<header class="top"><div class="wrap top-in">${name}${links && `<nav class="top-nav" aria-label="Pages">${links}</nav>`}</div></header>`,
    '<!-- @footer -->': `<footer class="foot"><div class="wrap">
  <div class="foot-in"><div>${name}<p class="foot-line">Ask your app. It shows you.</p></div>${links && `<nav class="foot-nav" aria-label="Footer">${links}</nav>`}</div>
  <p class="foot-base">An open-source design experiment in showing instead of telling. In preview. Claude, ChatGPT, Codex, Gemini and Chrome are trademarks of their owners.</p>
</div></footer>`,
    // Words that are only true where the other pages sit beside this one.
    '<!-- hosted:privacy -->': hosted ? ` <a href="${up}privacy/">What it sends and keeps</a>.` : '',
  };
  let out = html;
  for (const [mark, value] of Object.entries(parts)) {
    if (mark !== '<!-- hosted:privacy -->' && !out.includes(mark)) throw new Error(`The ${current} page has no ${mark}.`);
    out = out.split(mark).join(value);
  }
  return out;
}
