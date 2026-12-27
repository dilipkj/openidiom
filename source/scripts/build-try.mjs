// Builds the bookmarklet and the page that hands it out, into apps/try/dist:
//   openidiom-bookmarklet.js  the SDK plus a call to OpenIdiom.auto(), loaded by the bookmark
//   index.html            the try page: pick what answers, drag the bookmark, practise
// The folder is served from this machine by `npm run serve`. Nothing here is published.
import { build } from 'esbuild';
import { copyFile, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { claudeSdkMarkers } from './build-sdk.mjs';
import { FONT, FONT_LICENSE, dress } from './shell.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = join(root, 'packages/sdk');
const app = join(root, 'apps/try');
export const tryDist = join(app, 'dist');
export const bookmarkletFile = join(tryDist, 'openidiom-bookmarklet.js');

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

export async function buildTry({ quiet = false } = {}) {
  await rm(tryDist, { recursive: true, force: true });
  await mkdir(tryDist, { recursive: true });
  await build({
    entryPoints: [join(sdk, 'src/web/bookmarklet.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    outfile: bookmarkletFile,
    banner: { js: '/* Open Idiom bookmarklet, MIT license. */' },
    plugins: [{
      name: 'no-claude-sdk',
      setup(b) {
        b.onResolve({ filter: /^@anthropic-ai\/sdk(\/|$)/ }, (args) => ({
          errors: [{ text: `The bookmarklet must not include @anthropic-ai/sdk (imported by ${relative(root, args.importer)}).` }],
        }));
      },
    }],
  });
  const leaked = await claudeSdkMarkers(bookmarkletFile);
  if (leaked.length) throw new Error(`openidiom-bookmarklet.js carries Claude SDK code (${leaked.join(', ')}).`);
  await writeFile(join(tryDist, 'index.html'), await dress(await readFile(join(app, 'index.html'), 'utf8'), { current: 'try', hosted: false, assets: 'assets/' }));
  await mkdir(join(tryDist, 'assets'));
  for (const file of [FONT, FONT_LICENSE]) await copyFile(file, join(tryDist, 'assets', basename(file)));

  const bytes = await readFile(bookmarkletFile);
  const report = { file: relative(root, bookmarkletFile), raw: (await stat(bookmarkletFile)).size, gzip: gzipSync(bytes, { level: 9 }).length };
  if (!quiet) console.log(`${report.file.padEnd(40)} ${kb(report.raw).padStart(9)}  ${kb(report.gzip).padStart(8)} gzip`);
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  buildTry().catch((err) => {
    console.error(err?.errors?.map?.((e) => e.text).join('\n') || err?.message || err);
    process.exit(1);
  });
}
