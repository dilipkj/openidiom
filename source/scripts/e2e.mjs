#!/usr/bin/env node
/**
 * Runs the tests that drive a real browser: the web layer (reader, orb, bar, the SDK on the sample CRM)
 * and the extension in a persistent Chromium profile. Each suite builds what it needs first.
 *
 *   node scripts/e2e.mjs                   every browser suite
 *   node scripts/e2e.mjs extension         only the files whose path contains a word given
 *
 * Needs Playwright's Chromium: npx playwright install chromium
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUITES = [
  'packages/sdk/test/web-read.test.ts',
  'packages/sdk/test/web-orb.test.ts',
  'packages/sdk/test/web-bar.test.ts',
  'packages/sdk/test/web-sdk.test.ts',
  'packages/sdk/test/web-claude.test.ts',
  'packages/sdk/test/web-agent.test.ts',
  'apps/extension/test/extension-e2e.test.ts',
];

const words = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const files = words.length ? SUITES.filter((f) => words.some((w) => f.includes(w))) : SUITES;
if (!files.length) {
  console.error(`No browser suite matches ${words.join(', ')}. Suites:\n  ${SUITES.join('\n  ')}`);
  process.exit(1);
}

const vitest = join(root, 'node_modules/vitest/vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', ...files, '--reporter=dot'], { cwd: root, stdio: 'inherit' });
process.exit(r.status ?? 1);
