// Builds the page a shared link opens, as one HTML text with its script and style inside. Nothing is
// written: the server build puts the text in the server itself, so sharing needs no folder of pages.
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '../apps/view');

export async function buildView() {
  const [html, css, js] = await Promise.all([
    readFile(join(app, 'index.html'), 'utf8'),
    readFile(join(app, 'src/view.css'), 'utf8'),
    build({ entryPoints: [join(app, 'src/main.ts')], bundle: true, write: false, format: 'iife', target: 'es2022', platform: 'browser', minify: true, legalComments: 'none', logLevel: 'silent' }),
  ]);
  // A closing tag or a comment inside the script would end it early, so those are broken up.
  const script = js.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
  return html.replace('/* @css */', () => css).replace('/* @js */', () => script);
}
