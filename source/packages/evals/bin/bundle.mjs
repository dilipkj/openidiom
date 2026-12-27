/**
 * Builds the eval kit for plain node. esbuild bundles src/index.ts, and the engine it drives, into one
 * file in a fresh temp folder; the file is imported and the folder removed. Nothing is written in the repo.
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EVALS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT_DIR = resolve(EVALS_DIR, '..', '..');
const SDK_SRC = join(ROOT_DIR, 'packages', 'sdk', 'src');

/** For the kit's own tests: the engine's `./gate` import resolves to a stub file instead. */
function testGatePlugin(stub) {
  return {
    name: 'openidiom-eval-test-gate',
    setup(b) {
      b.onResolve({ filter: /^\.\/gate$/ }, (args) => (resolve(args.resolveDir) === SDK_SRC ? { path: stub } : undefined));
    },
  };
}

/** Writes the bundle to outfile. */
export async function bundle(outfile, { testGate } = {}) {
  await build({
    entryPoints: [join(EVALS_DIR, 'src', 'index.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent',
    tsconfig: join(ROOT_DIR, 'tsconfig.json'),
    // Bundled CommonJS code may call require; ESM has none, so give it one.
    banner: { js: "import { createRequire as __openidiomRequire } from 'node:module'; const require = __openidiomRequire(import.meta.url);" },
    plugins: testGate ? [testGatePlugin(resolve(testGate))] : [],
  });
}

/** Bundles and imports the kit. Returns the module that src/index.ts exports. */
export async function loadHarness({ testGate } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'openidiom-eval-'));
  const file = join(dir, 'harness.mjs');
  try {
    await bundle(file, { testGate });
    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
