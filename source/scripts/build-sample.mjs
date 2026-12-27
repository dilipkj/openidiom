// Builds Northbeam, the sample CRM, into apps/sample-crm/dist:
//   index.html, app.css (Figtree inlined), app.js (the app), openidiom.js (the SDK's script build).
// The folder works when opened straight from disk: nothing is fetched from anywhere else.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSdk, outputs } from './build-sdk.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps/sample-crm');
export const sampleDist = join(app, 'dist');

/** The app uses window.OpenIdiom from openidiom.js. A value import of the SDK would bundle a second copy. */
const sdkFromScriptTag = {
  name: 'sdk-from-script-tag',
  setup(b) {
    b.onResolve({ filter: /^@openidiom\// }, (args) => ({
      errors: [{ text: `${relative(root, args.importer)} imports ${args.path} as a value. Use sdk() from src/openidiom.ts so the app uses openidiom.js.` }],
    }));
  },
};

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

export async function buildSample({ quiet = false } = {}) {
  const sdk = await buildSdk({ quiet: true });
  await rm(sampleDist, { recursive: true, force: true });
  await mkdir(sampleDist, { recursive: true });

  await build({
    entryPoints: [join(app, 'src/main.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    outfile: join(sampleDist, 'app.js'),
    plugins: [sdkFromScriptTag],
  });
  await build({
    entryPoints: [join(app, 'src/styles.css')],
    bundle: true,
    minify: true,
    logLevel: 'silent',
    outfile: join(sampleDist, 'app.css'),
    // Inlined, because a page opened from disk may not load a font file next to it.
    loader: { '.woff2': 'dataurl' },
  });
  await copyFile(outputs.script, join(sampleDist, 'openidiom.js'));
  await copyFile(join(app, 'index.html'), join(sampleDist, 'index.html'));
  const license = await readFile(join(root, 'node_modules/@fontsource-variable/figtree/LICENSE'), 'utf8');
  await writeFile(join(sampleDist, 'FIGTREE-LICENSE.txt'), license);

  const report = { sdk };
  for (const name of ['index.html', 'app.js', 'app.css', 'openidiom.js']) {
    const file = join(sampleDist, name);
    const bytes = await readFile(file);
    report[name] = { file: relative(root, file), raw: (await stat(file)).size, gzip: gzipSync(bytes, { level: 9 }).length };
  }
  if (!quiet) {
    for (const r of Object.values(sdk)) console.log(`${r.file.padEnd(40)} ${kb(r.raw).padStart(9)}  ${kb(r.gzip).padStart(8)} gzip`);
    for (const [name, r] of Object.entries(report)) {
      if (name !== 'sdk') console.log(`${r.file.padEnd(40)} ${kb(r.raw).padStart(9)}  ${kb(r.gzip).padStart(8)} gzip`);
    }
  }
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  buildSample().catch((err) => {
    console.error(err?.errors?.map?.((e) => e.text).join('\n') || err?.message || err);
    process.exit(1);
  });
}
