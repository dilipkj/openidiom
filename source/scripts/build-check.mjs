// Builds the browser check into the skill: skills/openidiom/assets/openidiom-check.mjs, one file for plain Node 20 or later.
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [join(root, 'packages/check/src/standalone.ts')],
  outfile: join(root, 'skills/openidiom/assets/openidiom-check.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'none',
  logLevel: 'silent',
  tsconfig: join(root, 'tsconfig.json'),
  banner: { js: '// The Open Idiom browser check. Run it with: node openidiom-check.mjs --help' },
});
console.log('skill: built openidiom-check.mjs into skills/openidiom/assets');
