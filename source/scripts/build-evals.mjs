// Builds the eval kit into the skill, so anyone who has the skill can run it:
//   skills/openidiom/assets/openidiom-eval.mjs   the kit in one file, for plain Node 20 or later
//   skills/openidiom/assets/evals/           the Northbeam asks and their two fixtures, and a small set to copy
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = join(root, 'skills/openidiom/assets');
const data = join(assets, 'evals');

await build({
  entryPoints: [join(root, 'packages/evals/src/standalone.ts')],
  outfile: join(assets, 'openidiom-eval.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'eof',
  logLevel: 'silent',
  tsconfig: join(root, 'tsconfig.json'),
  // Some bundled CommonJS code calls require() for Node built-ins, which an ES module lacks.
  banner: { js: "import { createRequire as __openidiomRequire } from 'node:module';\nconst require = __openidiomRequire(import.meta.url);" },
});

await rm(data, { recursive: true, force: true });
await mkdir(data, { recursive: true });
const asks = await readFile(join(root, 'packages/evals/asks/northbeam.json'), 'utf8');
await writeFile(join(data, 'northbeam.asks.json'), asks.replaceAll('../../../fixtures/', './'));
await copyFile(join(root, 'fixtures/northbeam.json'), join(data, 'northbeam.json'));
await copyFile(join(root, 'fixtures/northbeam-injected.json'), join(data, 'northbeam-injected.json'));
for (const file of ['my-app.asks.json', 'my-app.fixture.json']) await copyFile(join(root, 'packages/evals/template', file), join(data, file));
console.log('skill: built openidiom-eval.mjs and its asks into skills/openidiom/assets');
