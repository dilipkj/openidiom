// Builds the Open Idiom server into files that plain Node 20 or later runs:
//   packages/server/dist/openidiom-server.mjs   the program: running it starts a server
//   packages/server/dist/openidiom-handler.mjs  the same handler to import into an app's own server
// @anthropic-ai/sdk is bundled into both, so each file works on its own with no node_modules next to
// it. That is what the Dockerfile relies on: it copies dist/ and nothing else.
import { build } from 'esbuild';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildView } from './build-view.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = join(root, 'packages/server');
export const outfile = join(server, 'dist/openidiom-server.mjs');
export const handlerFile = join(server, 'dist/openidiom-handler.mjs');

/** Code that belongs in a page, never in the server. */
const PAGE_ONLY = ['createDomAdapter', 'speechSynthesis', 'document.createElement'];

/** Where the page a shared link opens goes. It is put in after the check for page code, because it is page code on purpose. */
const VIEW = '@@openidiom-view-page@@';

async function bundle(entry, outfile, view) {
  await build({
    entryPoints: [join(server, 'src', entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: false,
    // Readable on purpose: whoever deploys it can read what runs. License notices go at the end.
    minify: false,
    legalComments: 'eof',
    logLevel: 'silent',
    define: { 'globalThis.__OPENIDIOM_VIEW_PAGE__': JSON.stringify(VIEW) },
    alias: {
      'openidiom/providers': join(root, 'packages/sdk/src/providers/index.ts'),
      'openidiom': join(root, 'packages/sdk/src/index.ts'),
    },
    // Some bundled CommonJS code calls require() for Node built-ins, which an ES module lacks.
    banner: { js: "import { createRequire as __openidiomRequire } from 'node:module';\nconst require = __openidiomRequire(import.meta.url);" },
  });

  const text = await readFile(outfile, 'utf8');
  const leaked = PAGE_ONLY.filter((marker) => text.includes(marker));
  const name = basename(outfile);
  if (leaked.length) throw new Error(`${name} carries page code (${leaked.join(', ')}).`);
  if (!text.includes('x-stainless')) throw new Error(`${name} does not carry @anthropic-ai/sdk, so it cannot run on its own.`);

  const parts = text.split(JSON.stringify(VIEW));
  if (parts.length !== 2) throw new Error(`${name} has no place for the page a shared link opens.`);
  await writeFile(outfile, parts.join(JSON.stringify(view)));

  return { file: relative(root, outfile), size: (await stat(outfile)).size };
}

export async function buildServer({ quiet = false } = {}) {
  await mkdir(dirname(outfile), { recursive: true });
  const view = await buildView();
  const [program, handler] = await Promise.all([bundle('main.ts', outfile, view), bundle('app.ts', handlerFile, view)]);
  if (!quiet) for (const f of [program, handler]) console.log(`${f.file}  ${(f.size / 1024).toFixed(1)} KB`);
  return { ...program, handler };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  buildServer().catch((err) => {
    console.error(err?.errors?.map?.((e) => e.text).join('\n') || err?.message || err);
    process.exit(1);
  });
}
