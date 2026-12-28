// Turns packages/check/src/finder.ts into text the browser check can send to a page: packages/check/src/finder.generated.ts.
// The generated file is committed, so tests and builds need no extra step. A test fails when it is out of date.
import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FILE = join(root, 'packages/check/src/finder.generated.ts');

export async function finderSource() {
  const { outputFiles } = await build({
    entryPoints: [join(root, 'packages/check/src/finder.ts')],
    bundle: true, minify: true, write: false, format: 'iife', globalName: 'openidiomFinder', target: 'es2022', charset: 'ascii', legalComments: 'none',
    tsconfig: join(root, 'tsconfig.json'),
  });
  return `// Made by scripts/build-finder.mjs from finder.ts and the SDK's finder. Do not edit.\nexport const FINDER = ${JSON.stringify(outputFiles[0].text.trim())};\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await writeFile(FILE, await finderSource());
  console.log('check: built finder.generated.ts');
}
