#!/usr/bin/env node
/**
 * Builds the Open Idiom Chrome extension (Manifest V3) into apps/extension/dist/.
 *
 *   node scripts/build-extension.mjs            unpacked extension in apps/extension/dist/
 *   node scripts/build-extension.mjs --zip      also apps/extension/openidiom-extension-<version>.zip
 *   node scripts/build-extension.mjs --e2e      test build: <all_urls> host access and a test hook.
 *                                               Goes to apps/extension/dist-e2e/ (or --out), never to dist/.
 *   node scripts/build-extension.mjs --icons    redraws apps/extension/src/icons/*.png with Playwright first
 *   --out <dir>                                 write somewhere else
 *
 * OPENIDIOM_ALLOWANCE_URL in the environment sets the free allowance server the build points at.
 */
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, writeZip } from './zip.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(root, 'apps/extension');
const src = path.join(app, 'src');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : '';
};

const e2e = flag('--e2e');
const wantZip = flag('--zip');
const wantIcons = flag('--icons');
const out = valueOf('--out') ? path.resolve(valueOf('--out')) : path.join(app, e2e ? 'dist-e2e' : 'dist');
if (e2e && path.resolve(out) === path.join(app, 'dist')) {
  console.error('The e2e build never goes to apps/extension/dist/. Pick another --out.');
  process.exit(1);
}

const pkg = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
const version = String(pkg.version);
const allowanceUrl = (process.env.OPENIDIOM_ALLOWANCE_URL ?? '').trim();
if (allowanceUrl && !/^https?:\/\/[^\s]+$/i.test(allowanceUrl)) {
  console.error(`OPENIDIOM_ALLOWANCE_URL must be an http or https URL, got: ${allowanceUrl}`);
  process.exit(1);
}

if (wantIcons) await drawIcons(path.join(src, 'icons'));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const define = {
  __OPENIDIOM_E2E__: e2e ? 'true' : 'false',
  __OPENIDIOM_ALLOWANCE_URL__: JSON.stringify(allowanceUrl),
  __OPENIDIOM_VERSION__: JSON.stringify(version),
};
const common = {
  bundle: true,
  platform: 'browser',
  target: ['chrome116'],
  define,
  // Syntax only: drops the test hook from normal builds and keeps the code readable for review.
  minifySyntax: true,
  legalComments: 'none',
  charset: 'utf8',
  logLevel: 'warning',
  sourcemap: false,
};

await build({ ...common, entryPoints: [path.join(src, 'background/worker.ts')], format: 'esm', outfile: path.join(out, 'background.js') });
await build({ ...common, entryPoints: [path.join(src, 'content/content.ts')], format: 'iife', outfile: path.join(out, 'content.js') });
await build({
  ...common,
  entryPoints: {
    sidepanel: path.join(src, 'sidepanel/sidepanel.ts'),
    options: path.join(src, 'options/options.ts'),
    permission: path.join(src, 'permission/permission.ts'),
  },
  format: 'iife',
  outdir: out,
});

// Pages, styles, icons and the font are copied as they are.
for (const file of ['sidepanel/sidepanel.html', 'sidepanel/sidepanel.css', 'options/options.html', 'options/options.css', 'permission/permission.html', 'shared/ui.css', 'managed_schema.json']) {
  await copyFile(path.join(src, file), path.join(out, path.basename(file)));
}
await mkdir(path.join(out, 'icons'), { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const icon = path.join(src, 'icons', `icon${size}.png`);
  if (!existsSync(icon)) {
    console.error(`Missing ${path.relative(root, icon)}. Run with --icons once to draw the icons.`);
    process.exit(1);
  }
  await copyFile(icon, path.join(out, 'icons', `icon${size}.png`));
}
const fontDir = path.join(root, 'node_modules/@fontsource-variable/dm-sans');
await mkdir(path.join(out, 'fonts'), { recursive: true });
await copyFile(path.join(fontDir, 'files/dm-sans-latin-wght-normal.woff2'), path.join(out, 'fonts/dm-sans-latin-wght-normal.woff2'));
await copyFile(path.join(fontDir, 'files/dm-sans-latin-ext-wght-normal.woff2'), path.join(out, 'fonts/dm-sans-latin-ext-wght-normal.woff2'));
await copyFile(path.join(fontDir, 'LICENSE'), path.join(out, 'fonts/dm-sans-LICENSE.txt'));

const manifest = JSON.parse(await readFile(path.join(src, 'manifest.json'), 'utf8'));
manifest.version = version;
if (e2e) {
  manifest.name = 'Open Idiom (test build)';
  manifest.description = 'Test build with access to every site and a test hook. Never publish this build.';
  manifest.host_permissions = ['<all_urls>'];
}
await writeFile(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

await check();

if (wantZip) {
  const zipPath = path.join(app, e2e ? `openidiom-extension-${version}-e2e.zip` : `openidiom-extension-${version}.zip`);
  await writeZip(out, zipPath);
  console.log(`Wrote ${path.relative(root, zipPath)}`);
}
console.log(`Built Open Idiom ${version}${e2e ? ' (e2e test build)' : ''} into ${path.relative(root, out) || out}`);

/** Fails the build when a rule from the extension's design is broken. */
async function check() {
  const content = await readFile(path.join(out, 'content.js'), 'utf8');
  const worker = await readFile(path.join(out, 'background.js'), 'utf8');
  const problems = [];
  if (/anthropic-ai|@anthropic|new Anthropic|dangerouslyAllowBrowser/.test(content)) problems.push('content.js carries the Claude SDK.');
  for (const [name, code] of [['content.js', content], ['background.js', worker]]) {
    if (/\beval\(|new Function\(/.test(code)) problems.push(`${name} uses eval or new Function.`);
  }
  if (/\bimport\(\s*[^'"`\s)]/.test(worker) || /\bimport\(\s*['"`][./]/.test(worker)) problems.push('background.js has a dynamic import, which service workers refuse.');
  if (!e2e && /__openidiomTest|e2eManaged/.test(worker)) problems.push('The test hook leaked into a normal build.');
  const pages = ['sidepanel.js', 'options.js', 'permission.js'];
  for (const page of pages) {
    const code = await readFile(path.join(out, page), 'utf8');
    if (/anthropic-ai|new Anthropic/.test(code)) problems.push(`${page} carries the Claude SDK.`);
  }
  if (problems.length) {
    console.error(problems.map((p) => `  ${p}`).join('\n'));
    process.exit(1);
  }
}

/* ---------------------------------------------------------------- */
/* Icons: a small dot-matrix orb in the honey gradient, drawn on a   */
/* canvas in headless Chromium and saved as PNG.                     */
/* ---------------------------------------------------------------- */

async function drawIcons(dir) {
  const { chromium } = await import('playwright');
  await mkdir(dir, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><canvas id="c"></canvas>');
    for (const size of [16, 32, 48, 128]) {
      const dataUrl = await page.evaluate(drawOrbIcon, { size });
      const png = Buffer.from(String(dataUrl).split(',')[1], 'base64');
      await writeFile(path.join(dir, `icon${size}.png`), png);
      console.log(`Drew icons/icon${size}.png (${png.length} bytes)`);
    }
    // A large sheet to look at the icons by eye.
    const sheet = await page.evaluate(drawOrbIcon, { size: 512 });
    await mkdir(path.join(root, '.e2e/extension'), { recursive: true });
    await writeFile(path.join(root, '.e2e/extension/icon-512.png'), Buffer.from(String(sheet).split(',')[1], 'base64'));
  } finally {
    await browser.close();
  }
}

/** Runs in the page. A dot matrix on a sphere seen from a little above, bigger dots toward the middle, coloured along the honey gradient. */
function drawOrbIcon({ size }) {
  const canvas = document.getElementById('c');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  const stops = [[0xff, 0xb5, 0x4a], [0xff, 0x7a, 0x59], [0xc2, 0x35, 0x6f]];
  const mix = (t) => {
    const u = Math.min(1, Math.max(0, t));
    const [a, b, k] = u < 0.5 ? [stops[0], stops[1], u / 0.5] : [stops[1], stops[2], (u - 0.5) / 0.5];
    return a.map((v, i) => Math.round(v + (b[i] - v) * k));
  };
  // Fewer, bolder dots at small sizes so the shape still reads in a toolbar.
  const rows = size <= 16 ? 5 : size <= 32 ? 7 : size <= 48 ? 8 : size <= 128 ? 11 : 15;
  const cx = size / 2;
  const cy = size / 2;
  const R = size * (size <= 32 ? 0.47 : 0.45);
  const pitch = (2 * R) / rows;
  if (size >= 48) {
    const glow = ctx.createRadialGradient(cx - R * 0.2, cy - R * 0.25, R * 0.05, cx, cy, R * 1.04);
    glow.addColorStop(0, 'rgba(255,150,90,0.26)');
    glow.addColorStop(1, 'rgba(255,150,90,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.04, 0, Math.PI * 2);
    ctx.fill();
  }
  const base = pitch * (size <= 16 ? 0.5 : size <= 32 ? 0.44 : 0.36);
  for (let i = 0; i < rows; i++) {
    const v = -1 + (i + 0.5) * (2 / rows);
    const ring = Math.sqrt(Math.max(0, 1 - v * v));
    const count = Math.max(1, Math.round((2 * R * ring) / pitch));
    for (let j = 0; j < count; j++) {
      const u = (count === 1 ? 0 : -1 + (j + 0.5) * (2 / count)) * ring;
      const z = Math.sqrt(Math.max(0, 1 - u * u - v * v));
      const x = cx + R * u;
      const y = cy + R * v - R * 0.08 * z;
      const t = (u + v + 2) / 4;
      const [r, g, b] = mix(t);
      const radius = base * ((size <= 16 ? 0.7 : 0.5) + (size <= 16 ? 0.3 : 0.5) * z);
      ctx.fillStyle = `rgba(${r},${g},${b},${(0.78 + 0.22 * z).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return canvas.toDataURL('image/png');
}

