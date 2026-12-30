// Builds the site's front pages into apps/site/dist/:
//   index.html    the Home page (home.html), with its schema and icon written in
//   home.css      its styles, minified
//   home.js       its one script (home/main.js), bundled and minified
//   classic.html  the earlier, longer landing page (index.html here), with the policy, the demo trail
//                 and the schema written in at build time
//   styles.css    the earlier page's styles, minified
//   site.js       the earlier page's script: the demo and the orbs, bundled and minified
//   assets/       the fonts, each with its license
// Every URL in the output is relative and nothing is loaded from another host, so dist/ works from
// file://, under any sub-path and inside a sandboxed frame. Run: node scripts/build-site.mjs
import { build, transform } from 'esbuild';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(root, 'apps/site');
const dist = join(site, 'dist');
/** Fonts beside the styles, each with its license. An inline one also goes into the styles as data (see below). */
const FONTS = [
  { file: 'dm-sans-latin-wght-normal.woff2', license: 'dm-sans-LICENSE.txt', inline: true },
  // Caveat for margin notes, cut to Basic Latin, quotes, dashes and arrows, without contextual alternates:
  // pyftsubset caveat-latin-600-normal.woff2 --unicodes="U+0020-007E,U+00A0,U+2013,U+2014,U+2018,U+2019,
  //   U+201C,U+201D,U+2026,U+2190-2193" --layout-features='kern,liga' --flavor=woff2
  // Only a note uses it, so it stays a file the browser fetches when the first note shows, and the
  // fallbacks in --hand stand in where a frame cannot fetch it.
  { file: 'caveat-latin-600-normal.woff2', license: 'caveat-LICENSE.txt', inline: false },
];
/** The Home page's fonts: DM Sans, the brand face, and DM Mono for labels and code. It also uses Caveat, above. */
const HOME_FONTS = [
  { file: 'dm-sans-latin-wght-normal.woff2', license: 'dm-sans-LICENSE.txt' },
  { file: 'dm-mono-latin-500-normal.woff2', license: 'dm-mono-LICENSE.txt' },
];

/** Bundles a module for Node and imports it, for the parts of the page that are written at build time. */
async function loadForNode(entry) {
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    write: false,
    logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Open Idiom',
  description:
    'An open-source experiment in a new way to use web apps. A person asks by typing or talking, and Open Idiom goes to the right page, highlights the exact words that answer and says one short line. Anything that sends, pays, changes or deletes waits for the person to approve it.',
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'Show-me layer for web apps, by voice or typing',
  operatingSystem: 'Any modern web browser',
  inLanguage: 'en',
  creativeWorkStatus: 'Preview',
  license: { '@type': 'CreativeWork', name: 'MIT License' },
  featureList: [
    'Goes to the right page and highlights the exact words that answer',
    'Says the answer out loud in 24 words or fewer',
    'Works the app’s own controls in plain view',
    'Stops at an approval card before anything is sent, paid, changed or deleted',
    'One policy file for what it may read, mask, ask about and never do',
    'A hash-chained trail for every ask, exported as JSON Lines or OpenTelemetry',
    'Bring your own model key',
  ],
};

async function main() {
  const started = Date.now();
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, 'assets'), { recursive: true });

  // The script.
  await build({
    entryPoints: [join(site, 'src/main.ts')],
    outfile: join(dist, 'site.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'warning',
  });

  // The styles. The main font goes in twice: first as data, so it loads in a sandboxed frame with an opaque
  // origin (a font is always fetched with CORS, and a frame like that may not fetch files next to it),
  // and then as the file next to the styles, for a host whose policy refuses data fonts.
  let withFont = await readFile(join(site, 'styles.css'), 'utf8');
  for (const font of FONTS) {
    const fontSrc = `src: url("assets/${font.file}") format("woff2");`;
    if (!withFont.includes(fontSrc)) throw new Error(`styles.css no longer has ${fontSrc}`);
    if (font.inline) {
      const fontData = (await readFile(join(site, 'assets', font.file))).toString('base64');
      withFont = withFont.replace(fontSrc, `src: url("data:font/woff2;base64,${fontData}") format("woff2"), url("assets/${font.file}") format("woff2");`);
    }
    await copyFile(join(site, 'assets', font.file), join(dist, 'assets', font.file));
    await copyFile(join(site, 'assets', font.license), join(dist, 'assets', font.license));
  }
  const min = await transform(withFont, { loader: 'css', minify: true, target: ['chrome100', 'safari15', 'firefox100'], legalComments: 'none' });
  await writeFile(join(dist, 'styles.css'), min.code);

  // The page, with its build-time parts written in.
  const pre = await loadForNode(join(site, 'src/prerender.ts'));
  const { faviconDataUri } = await import(join(site, 'tools/favicon.mjs'));
  let html = await readFile(join(site, 'index.html'), 'utf8');
  const parts = {
    ...pre.wordsHTML(),
    '<!-- @policy -->': pre.policyHTML(),
    '<!-- @receipts -->': pre.receiptsHTML(),
    '<!-- @raw -->': pre.rawHTML(),
    '<!-- @live -->': pre.liveHTML(),
    '<!-- @live-head -->': pre.liveHeadHTML(),
    '<!-- @state-sizes -->': pre.stateSizesHTML(),
    '<!-- @schema -->': JSON.stringify(SCHEMA, null, 2).replace(/</g, '\\u003c'),
    '"@favicon"': JSON.stringify(faviconDataUri()).replace(/'/g, '&#39;'),
  };
  for (const [mark, value] of Object.entries(parts)) {
    if (!html.includes(mark)) throw new Error(`index.html has no ${mark}.`);
    html = html.split(mark).join(value);
  }
  const left = html.match(/<!-- @[a-z0-9-]+ -->|"@favicon"/);
  if (left) throw new Error(`index.html still has ${left[0]}.`);
  checkLocal(html, 'index.html');
  await writeFile(join(dist, 'classic.html'), html);

  // The Home page: its script, its styles with their fonts, and the page itself.
  await build({
    entryPoints: [join(site, 'home/main.js')],
    outfile: join(dist, 'home.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    logLevel: 'warning',
  });
  const homeCss = await readFile(join(site, 'home.css'), 'utf8');
  for (const font of HOME_FONTS) {
    if (!homeCss.includes(`url("assets/${font.file}")`)) throw new Error(`home.css no longer uses ${font.file}`);
    await copyFile(join(site, 'assets', font.file), join(dist, 'assets', font.file));
    await copyFile(join(site, 'assets', font.license), join(dist, 'assets', font.license));
  }
  const homeMin = await transform(homeCss, { loader: 'css', minify: true, target: ['chrome100', 'safari15', 'firefox100'], legalComments: 'none' });
  await writeFile(join(dist, 'home.css'), homeMin.code);
  let home = await readFile(join(site, 'home.html'), 'utf8');
  for (const mark of ['<!-- @schema -->', '"@favicon"']) {
    if (!home.includes(mark)) throw new Error(`home.html has no ${mark}.`);
    home = home.split(mark).join(parts[mark]);
  }
  checkLocal(home, 'home.html');
  await writeFile(join(dist, 'index.html'), home);

  const sizes = await Promise.all(
    ['index.html', 'home.css', 'home.js', 'classic.html', 'styles.css', 'site.js', ...[...FONTS, ...HOME_FONTS].map((f) => `assets/${f.file}`)].map(async (f) => {
      const buf = await readFile(join(dist, f));
      return `${f} ${(buf.length / 1024).toFixed(1)} KB (${(gzipSync(buf).length / 1024).toFixed(1)} KB gzip)`;
    }),
  );
  console.log(`Built apps/site/dist in ${Date.now() - started} ms\n  ${sizes.join('\n  ')}`);
}

/** The outside places the page links to: the repository and the author's contact page. A link loads nothing until someone presses it. */
const REPO_LINK =
  /<a href="https:\/\/(?:github\.com\/openidiom\/openidiom(?:\/[^"]*)?|www\.linkedin\.com\/in\/dilipkj\/)" target="_blank" rel="noopener">/g;

/** Nothing on a page may load from another host: every src and href is relative, a fragment or data. */
function checkLocal(page, name) {
  const html = page.replace(REPO_LINK, '<a>');
  const bad = [];
  for (const m of html.matchAll(/\s(?:src|href|action|poster|srcset)=("([^"]*)"|'([^']*)')/g)) {
    const url = (m[2] ?? m[3] ?? '').trim();
    if (!url || url.startsWith('#') || url.startsWith('data:')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//') || url.startsWith('/')) bad.push(url);
  }
  if (bad.length) throw new Error(`${name} points outside the page: ${bad.join(', ')}`);
}

await stat(join(site, 'index.html'));
await main();
