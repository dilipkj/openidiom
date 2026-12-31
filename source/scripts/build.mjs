#!/usr/bin/env node
/**
 * Builds everything, in the order the pieces depend on each other.
 *
 *   node scripts/build.mjs                 every piece
 *   node scripts/build.mjs sdk site        only the pieces named
 *
 * Pieces: sdk, server, sample, connector, try, extension, site, skill.
 *   sdk        packages/sdk/dist/openidiom.js, openidiom.esm.js, openidiom-engine.esm.js
 *   server     packages/server/dist/openidiom-server.mjs and openidiom-handler.mjs
 *   sample     apps/sample-crm/dist (the Northbeam CRM, works from file://)
 *   connector  packages/sdk/dist/openidiom-claude.js and apps/connector/dist (the pages Claude opens in a chat)
 *   try        apps/try/dist (the bookmarklet and the page that hands it out)
 *   extension  apps/extension/dist and apps/extension/openidiom-extension-<version>.zip
 *   site       apps/site/dist (the landing page)
 *   skill      copies the script builds and the server into skills/openidiom/assets, builds the eval kit and the browser check there and validates the skill
 *
 * Nothing here publishes anything. Every output stays on this machine.
 */
import { spawnSync } from 'node:child_process';
import { copyFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

const STEPS = {
  sdk: () => run('build-sdk.mjs'),
  server: () => run('build-server.mjs'),
  sample: () => run('build-sample.mjs'),
  connector: () => run('build-connector.mjs'),
  try: () => run('build-try.mjs'),
  extension: () => run('build-extension.mjs', '--zip'),
  site: () => run('build-site.mjs'),
  skill: skill,
};
const ORDER = Object.keys(STEPS);

function run(script, ...args) {
  const r = spawnSync(node, [join(root, 'scripts', script), ...args], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${script} failed with exit code ${r.status}.`);
}

async function skill() {
  const parts = [
    ['packages/sdk/dist/openidiom.js', 'build-sdk.mjs'],
    ['packages/sdk/dist/tinyasr-worker.js', 'build-sdk.mjs'],
    ['packages/sdk/dist/tinyasr-audio.js', 'build-sdk.mjs'],
    ['packages/sdk/dist/openidiom-engine.js', 'build-sdk.mjs'],
    ['packages/server/dist/openidiom-server.mjs', 'build-server.mjs'],
  ];
  for (const [from, script] of parts) {
    await stat(join(root, from)).catch(() => run(script));
  }
  for (const [from] of parts) {
    await copyFile(join(root, from), join(root, 'skills/openidiom/assets', basename(from)));
  }
  console.log(`skill: copied ${parts.map(([from]) => basename(from)).join(', ')} to skills/openidiom/assets`);
  run('build-evals.mjs');
  run('build-check.mjs');
  run('validate-skill.mjs', join(root, 'skills/openidiom'));
}

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const unknown = wanted.filter((w) => !ORDER.includes(w));
if (unknown.length) {
  console.error(`Unknown piece: ${unknown.join(', ')}. Pieces: ${ORDER.join(', ')}.`);
  process.exit(1);
}
const steps = wanted.length ? ORDER.filter((s) => wanted.includes(s)) : ORDER;

const t0 = Date.now();
try {
  for (const step of steps) {
    const t = Date.now();
    console.log(`\n== ${step}`);
    await STEPS[step]();
    console.log(`== ${step} done in ${((Date.now() - t) / 1000).toFixed(1)} s`);
  }
} catch (err) {
  console.error(`\n${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
console.log(`\nBuilt ${steps.join(', ')} in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
