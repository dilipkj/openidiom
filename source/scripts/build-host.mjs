#!/usr/bin/env node
// Puts everything one hosted address needs into dist/host:
//   openidiom-server.mjs   the Open Idiom server, which also serves the pages below (OPENIDIOM_STATIC_DIR)
//   connector/         the pages Claude opens in a chat (OPENIDIOM_CONNECTOR_DIR), answered at /mcp
//   public/            the landing page, at /
//   public/crm/        the sample CRM (Northbeam), at /crm/
//   public/try/        the try page and openidiom-bookmarklet.js, at /try/
//   public/skill/      how to add the skill, and openidiom.zip to upload, at /skill/
//   public/privacy/    what the hosted demo sends and keeps, at /privacy/
//   public/docs/       the guides in docs/ as pages, at /docs/
//   public/assets/ask.js   starts Open Idiom on the landing page and the guides, so the site answers asks about itself
//   public/.well-known/agent-skills/   the same skill for `npx skills add <this address>`
// The root Dockerfile runs this and copies dist/host into the image. Nothing here publishes anything:
// where the folder goes is up to whoever runs the host. No key is read or written.
//
//   node scripts/build-host.mjs            build the pieces, then gather them
//   node scripts/build-host.mjs --gather   only gather what is already built
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDocs, landingDocs } from './build-docs.mjs';
import { faviconSvg } from '../apps/site/tools/favicon.mjs';
import { FONT, dress } from './shell.mjs';
import { writeZip } from './zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist/host');
const pub = join(out, 'public');

/** Links that only make sense where the try page and the sample app sit next to the landing page. */
const HOSTED = {
  '<!-- hosted:nav -->': '<a href="docs/">Docs</a><a href="crm/">Try it</a>',
  '<!-- hosted:privacy -->': ' <a href="privacy/">What it sends and keeps</a>.',
  '<!-- hosted:foot -->': '<a href="docs/">Documentation</a><a href="privacy/">Privacy</a>',
  '<!-- hosted:cta -->': '<a class="btn btn-solid" href="crm/">Try it live</a>',
  '<!-- hosted:views -->': '<p class="ctas cv-cta"><a class="btn" href="crm/">Make one yourself</a></p>',
  // Tells the page that its own address is the hosted demo server, so the bookmark can load from it.
  '<!-- hosted:bookmark -->': '<span data-here hidden></span>',
  // The page that explains each way to add the skill only exists here.
  '<!-- hosted:skill -->': '<a href="skill/">Add the skill</a> <span aria-hidden="true">·</span> ',
  // The guides, and Open Idiom on this page itself, exist only where an Open Idiom server serves the site.
  '<!-- hosted:docs -->': landingDocs(),
  '<!-- hosted:ask -->': '<script src="assets/ask.js" defer></script>',
  '<!-- hosted:try -->': ' <span aria-hidden="true">·</span> <a href="try/">Open the try page</a>',
};

/**
 * The skill, twice: a zip with its folder inside, which Claude and ChatGPT take as an upload, and the
 * discovery index that `npx skills add <address>` reads, whose archive has SKILL.md at its root.
 */
async function gatherSkill() {
  const skill = join(root, 'skills/openidiom');
  await need(join(skill, 'assets/openidiom.js'), 'skill');
  await need(join(skill, 'assets/openidiom-server.mjs'), 'skill');
  await mkdir(join(pub, 'skill'), { recursive: true });
  const zip = await writeZip(skill, join(pub, 'skill/openidiom.zip'), 'openidiom/');
  await cp(join(pub, 'skill/openidiom.zip'), join(pub, 'skill/sayso.zip'));
  const sum = createHash('sha256').update(zip).digest('hex');
  await writeFile(join(pub, 'skill/openidiom.zip.sha256'), `${sum}  openidiom.zip\n`);
  await page('skill', (html) => html.replace('<!-- @sum -->', sum));

  const known = join(pub, '.well-known/agent-skills');
  await mkdir(known, { recursive: true });
  const bytes = await writeZip(skill, join(known, 'openidiom.zip'));
  const about = /^description: (.+)$/m.exec(await readFile(join(skill, 'SKILL.md'), 'utf8'));
  if (!about) throw new Error('skills/openidiom/SKILL.md has no description on one line.');
  const index = {
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: [{ name: 'openidiom', description: about[1], type: 'archive', url: 'openidiom.zip', digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }],
  };
  await writeFile(join(known, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
}

/**
 * Starts Open Idiom on the site's own pages, with the bar closed. It is the bookmarklet's script with the
 * site's own address as the server, so no key is here and the free allowance counts the asks. An ask
 * that opens another page of the site carries on there, because that page starts Open Idiom too.
 */
const ASK = `(() => {
  const w = window;
  if (w.__openidiomBookmarklet || !/^https?:$/.test(location.protocol)) return;
  const KEY = 'openidiom-try:install';
  let install = '';
  try { install = localStorage.getItem(KEY) || ''; } catch {}
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(install)) {
    install = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(KEY, install); } catch {}
  }
  let waiting = false;
  try { waiting = !!sessionStorage.getItem('openidiom:resume'); } catch {}
  let asked = false;
  const start = (open) => {
    if (w.__openidiomBookmarklet) {
      const h = w.__openidiomBookmarklet.handle && w.__openidiomBookmarklet.handle();
      if (h && open) h.bar.open(true);
      else if (open) asked = true;
      return;
    }
    asked = !!open;
    w.__openidiomBookmarklet = { config: {
      server: location.origin, voice: location.origin, install, provider: 'Anthropic', site: true,
      app: 'the Open Idiom website: a landing page and the documentation for Open Idiom, a layer that answers questions inside a web app by opening the right page and marking the answer',
      chips: ['How do I add Open Idiom to my app?', 'What needs my approval?', 'What leaves my browser?'],
    } };
    const s = document.createElement('script');
    s.src = location.origin + '/try/openidiom-bookmarklet.js';
    s.onload = () => {
      const tick = (n) => {
        const h = w.__openidiomBookmarklet && w.__openidiomBookmarklet.handle && w.__openidiomBookmarklet.handle();
        if (h) { if (asked) h.bar.open(true); }
        else if (n > 0) setTimeout(() => tick(n - 1), 150);
      };
      tick(40);
    };
    s.onerror = () => { delete w.__openidiomBookmarklet; };
    document.head.append(s);
  };
  w.__openidiomAsk = start;
  // An ask carried over from the last page starts at once. Otherwise wait until the page is quiet.
  if (waiting) start(false);
  else if ('requestIdleCallback' in w) requestIdleCallback(() => start(false), { timeout: 2500 });
  else setTimeout(() => start(false), 1200);
})();
`;

/** One of the pages beside the landing page, with the header and footer they share. */
async function page(name, change = (html) => html) {
  const html = change(await readFile(join(root, 'apps', name, 'index.html'), 'utf8'));
  await mkdir(join(pub, name), { recursive: true });
  await writeFile(join(pub, name, 'index.html'), await dress(html, { current: name, hosted: true, assets: '../assets/' }));
}

/** The public address. Link previews and search engines need full addresses, so they are written here. */
const SITE = 'https://openidiom.com';
/** Pages search engines are asked to list. The try page and the sample app are for people already here. */
const LISTED = /^(|docs\/.*|skill\/|privacy\/)$/;

/** What a page is about, from its own first real sentence, for pages that do not say so themselves. */
function about(html) {
  const main = html.slice(Math.max(0, html.search(/<main\b/)));
  for (const [, body] of main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)) {
    const text = body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (text.length < 40) continue;
    if (text.length <= 160) return text;
    const cut = text.slice(0, 157);
    return `${cut.slice(0, cut.lastIndexOf(' '))}...`;
  }
  return '';
}

/**
 * Gives every hosted page its icon, its own address and a picture for shared links, then writes
 * robots.txt and sitemap.xml. Runs last, so a page added later gets the same without extra work.
 */
async function findable() {
  for (const f of ['og.png', 'apple-touch-icon.png']) await cp(join(root, 'apps/site/assets', f), join(pub, 'assets', f));
  await cp(join(root, 'apps/site/assets/favicon.ico'), join(pub, 'favicon.ico'));
  await writeFile(join(pub, 'favicon.svg'), faviconSvg());
  const files = (await readdir(pub, { recursive: true })).filter((f) => basename(f) === 'index.html').sort();
  const listed = [];
  for (const f of files) {
    const at = dirname(f) === '.' ? '' : `${dirname(f).split('\\').join('/')}/`;
    let html = await readFile(join(pub, f), 'utf8');
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1];
    if (!title) throw new Error(`${f} has no title.`);
    const tags = [];
    let text = /<meta name="description" content="([^"]*)"/.exec(html)?.[1];
    if (!text && (text = about(html).replace(/"/g, '&quot;'))) tags.push(`<meta name="description" content="${text}">`);
    if (LISTED.test(at)) listed.push(`${SITE}/${at}`);
    else tags.push('<meta name="robots" content="noindex">');
    tags.push(`<link rel="canonical" href="${SITE}/${at}">`, `<meta property="og:url" content="${SITE}/${at}">`);
    if (!html.includes('property="og:title"')) {
      tags.push('<meta property="og:type" content="website">', '<meta property="og:site_name" content="Open Idiom">', `<meta property="og:title" content="${title}">`);
      if (text) tags.push(`<meta property="og:description" content="${text}">`);
    }
    tags.push(
      `<meta property="og:image" content="${SITE}/assets/og.png">`,
      '<meta property="og:image:width" content="1200">',
      '<meta property="og:image:height" content="630">',
      '<meta property="og:image:alt" content="Show and tell. Ask your web app. It shows you, right on the page.">',
      `<meta name="twitter:image" content="${SITE}/assets/og.png">`,
    );
    html = html.replace(/<meta name="twitter:card"[^>]*>\n?/, '');
    tags.push('<meta name="twitter:card" content="summary_large_image">');
    // The sample app keeps its own icon, because it stands for somebody else's product.
    if (at !== 'crm/') {
      html = html.replace(/<link rel="icon"[^>]*>\n?/, '');
      tags.push('<link rel="icon" href="/favicon.ico" sizes="48x48">', '<link rel="icon" href="/favicon.svg" type="image/svg+xml">', '<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">');
    }
    await writeFile(join(pub, f), html.replace('</head>', () => `${tags.join('\n')}\n</head>`));
  }
  await writeFile(join(pub, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
  await writeFile(join(pub, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`);
  return listed.length;
}

async function need(file, piece) {
  const ok = await stat(file).then((s) => s.isFile(), () => false);
  if (!ok) throw new Error(`${relative(root, file)} is missing. Run: node scripts/build.mjs ${piece}`);
}

async function main() {
  if (!process.argv.includes('--gather')) {
    const r = spawnSync(process.execPath, [join(root, 'scripts/build.mjs'), 'sdk', 'server', 'sample', 'connector', 'try', 'site', 'skill'], { cwd: root, stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`The build failed with exit code ${r.status}.`);
  }
  const server = join(root, 'packages/server/dist/openidiom-server.mjs');
  const site = join(root, 'apps/site/dist');
  const sample = join(root, 'apps/sample-crm/dist');
  const tryDir = join(root, 'apps/try/dist');
  const connector = join(root, 'apps/connector/dist');
  await need(server, 'server');
  await need(join(site, 'index.html'), 'site');
  await need(join(sample, 'index.html'), 'sample');
  await need(join(connector, 'app.html'), 'connector');
  await need(join(tryDir, 'openidiom-bookmarklet.js'), 'try');

  await rm(out, { recursive: true, force: true });
  await mkdir(pub, { recursive: true });
  await cp(server, join(out, 'openidiom-server.mjs'));
  await cp(connector, join(out, 'connector'), { recursive: true });
  await cp(site, pub, { recursive: true });
  await cp(sample, join(pub, 'crm'), { recursive: true });
  await cp(tryDir, join(pub, 'try'), { recursive: true });
  // Bookmarks saved before the rename load this address.
  await cp(join(tryDir, 'openidiom-bookmarklet.js'), join(pub, 'try/sayso-bookmarklet.js'));

  // The earlier landing page stays at /classic.html, out of search. The Home page at / needs no hosted
  // parts: its links to the guides, the skill and the app in Play are relative and exist on this server.
  let classic = await readFile(join(pub, 'classic.html'), 'utf8');
  for (const [mark, links] of Object.entries(HOSTED)) {
    if (!classic.includes(mark)) throw new Error(`The earlier landing page has no ${mark}.`);
    classic = classic.split(mark).join(links);
  }
  await writeFile(join(pub, 'classic.html'), classic.replace('</head>', () => '<meta name="robots" content="noindex">\n</head>'));
  await stat(join(pub, 'assets', basename(FONT)));
  await page('try');
  await page('privacy');
  await gatherSkill();
  await writeFile(join(pub, 'assets/ask.js'), ASK);
  const docs = await buildDocs(pub);
  const listed = await findable();

  console.log(`\n${relative(root, out)}: openidiom-server.mjs, connector/ (answered at /mcp) and public/ (landing page at /, sample CRM at /crm/, try page at /try/, skill at /skill/, privacy at /privacy/, ${docs} pages of guides at /docs/). ${listed} pages in sitemap.xml.`);
  console.log('Run it: OPENIDIOM_STATIC_DIR=dist/host/public OPENIDIOM_CONNECTOR_DIR=dist/host/connector node dist/host/openidiom-server.mjs');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
