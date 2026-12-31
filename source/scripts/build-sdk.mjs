// Builds the SDK for pages and bundlers:
//   packages/sdk/dist/openidiom.js            script tag, global Open Idiom (engine, web layer, fetch providers)
//   packages/sdk/dist/openidiom.esm.js        the same as an ES module
//   packages/sdk/dist/openidiom-engine.esm.js the engine alone, no DOM
//   packages/sdk/dist/openidiom-engine.js     script tag, for a page with a prompt box of its own: engine, DOM adapter, orb. Not minified, so it can be read
//   packages/sdk/dist/tinyasr-*.js            optional worker and audio worklet, served beside the speech model
// The script build must never carry @anthropic-ai/sdk: a page that holds a team's key is the wrong place for it.
import { build } from 'esbuild';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sdk = join(root, 'packages/sdk');
const dist = join(sdk, 'dist');

const alias = {
  'openidiom/providers': join(sdk, 'src/providers/index.ts'),
  'openidiom/web': join(sdk, 'src/web/index.ts'),
  'openidiom': join(sdk, 'src/index.ts'),
};

/** Fails the build the moment anything pulls in the Claude SDK. */
const noClaudeSdk = {
  name: 'no-claude-sdk',
  setup(b) {
    b.onResolve({ filter: /^@anthropic-ai\/sdk(\/|$)/ }, (args) => ({
      errors: [{ text: `The script build must not include @anthropic-ai/sdk (imported by ${relative(root, args.importer)}). Import providers/anthropic from a bundler instead.` }],
    }));
  },
};

const common = {
  bundle: true,
  target: 'es2022',
  platform: 'browser',
  legalComments: 'none',
  minify: true,
  sourcemap: false,
  logLevel: 'silent',
  alias,
  banner: { js: '/* Open Idiom SDK, MIT license. */' },
};

export const outputs = {
  script: join(dist, 'openidiom.js'),
  esm: join(dist, 'openidiom.esm.js'),
  engine: join(dist, 'openidiom-engine.esm.js'),
  readable: join(dist, 'openidiom-engine.js'),
  worker: join(dist, 'tinyasr-worker.js'),
  audio: join(dist, 'tinyasr-audio.js'),
};

/** Markers that only appear when the Claude SDK's own code is in a file. */
const CLAUDE_SDK_MARKERS = ['@anthropic-ai/sdk', 'dangerouslyAllowBrowser', 'anthropic-version', 'x-stainless'];

export async function claudeSdkMarkers(file) {
  const text = await readFile(file, 'utf8');
  return CLAUDE_SDK_MARKERS.filter((m) => text.includes(m));
}

async function sizes(file) {
  const bytes = await readFile(file);
  return { raw: (await stat(file)).size, gzip: gzipSync(bytes, { level: 9 }).length };
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

export async function buildSdk({ quiet = false } = {}) {
  await mkdir(dist, { recursive: true });
  await build({
    ...common,
    entryPoints: [join(sdk, 'src/web/index.ts')],
    format: 'iife',
    globalName: 'OpenIdiom',
    outfile: outputs.script,
    plugins: [noClaudeSdk],
    // The IIFE already sets a global var. This also covers a page that loads it inside another scope.
    footer: { js: 'if(typeof window!=="undefined")window.OpenIdiom=window.Sayso=OpenIdiom;' }, // Sayso is the old name, for pages written before the rename.
  });
  await build({ ...common, entryPoints: [join(sdk, 'src/web/index.ts')], format: 'esm', outfile: outputs.esm, plugins: [noClaudeSdk] });
  await build({
    ...common,
    entryPoints: ['tinyasr-worker', 'tinyasr-audio'].map((name) => join(sdk, `src/web/${name}.ts`)),
    format: 'iife',
    outdir: dist,
    plugins: [noClaudeSdk],
  });
  await build({
    ...common,
    entryPoints: [join(sdk, 'src/index.ts')],
    format: 'esm',
    platform: 'neutral',
    outfile: outputs.engine,
    // The engine bundle may name the Claude provider, but never carries the SDK itself.
    external: ['@anthropic-ai/sdk'],
  });
  await build({
    ...common,
    minify: false,
    entryPoints: [join(sdk, 'src/web/engine.ts')],
    format: 'iife',
    globalName: 'OpenIdiom',
    outfile: outputs.readable,
    plugins: [noClaudeSdk],
  });

  for (const file of [outputs.script, outputs.readable, outputs.worker, outputs.audio]) {
    const leaked = await claudeSdkMarkers(file);
    if (leaked.length) throw new Error(`${relative(dist, file)} carries Claude SDK code (${leaked.join(', ')}).`);
  }

  const report = {};
  for (const [name, file] of Object.entries(outputs)) report[name] = { file: relative(root, file), ...(await sizes(file)) };
  if (!quiet) {
    for (const r of Object.values(report)) console.log(`${r.file.padEnd(40)} ${kb(r.raw).padStart(9)}  ${kb(r.gzip).padStart(8)} gzip`);
  }
  return report;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  buildSdk().catch((err) => {
    console.error(err?.errors?.map?.((e) => e.text).join('\n') || err?.message || err);
    process.exit(1);
  });
}
