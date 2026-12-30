// The guides in docs/ as pages: an overview at <public>/docs/ and one page per guide under it.
// They exist only on a host, beside the landing page. build-host.mjs calls this.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from './md.mjs';
import { dress } from './shell.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_REPO = 'https://github.com/openidiom/openidiom/blob/main/';

/**
 * The guides that are published, in reading order. `name` and `about` together are the words of each
 * link, and Open Idiom picks the page to open from those words, so they say what the page holds.
 * ARCHITECTURE.md and BUILDING.md are for people working on Open Idiom itself and stay in the repository.
 */
const ALL = [
  { group: 'Start here', file: 'QUICKSTART.md', slug: 'quickstart', name: 'Quickstart', about: 'Add the SDK to your app in ten minutes' },
  { group: 'Start here', file: 'SETUP.md', slug: 'setup', name: 'Set up with an agent', about: 'Steps a coding agent follows for you' },
  { group: 'Start here', file: 'CONCEPTS.md', slug: 'how-it-works', name: 'How Open Idiom works', about: 'One ask, from question to trail' },
  { group: 'Start here', file: 'FEATURES.md', slug: 'features', name: 'Features', about: 'Everything Open Idiom does, and what is on' },
  { group: 'Build', file: 'SDK.md', slug: 'sdk', name: 'SDK reference', about: 'Options, pages, controls, voice, views' },
  { group: 'Build', file: 'RECIPES.md', slug: 'recipes', name: 'Recipes', about: 'Short how-to answers with code' },
  { group: 'Build', file: 'POLICY.md', slug: 'policy', name: 'Policy file', about: 'Every key, roles, the kill switch' },
  { group: 'Build', file: 'PROVIDERS.md', slug: 'providers', name: 'Providers', about: 'Where the model call goes, and keys' },
  { group: 'Build', file: 'SERVER.md', slug: 'server', name: 'Server', about: 'Settings, free asks, cost, deploying' },
  { group: 'Build', file: 'MANAGE.md', slug: 'manage', name: 'Run and manage it', about: 'Rules, settings, what people asked' },
  { group: 'Build', file: 'CONNECTOR.md', slug: 'inside-claude', name: 'Inside Claude', about: 'The connector, with no key' },
  { group: 'Trust', file: 'SECURITY.md', slug: 'security', name: 'Security', about: 'What leaves the device, threats' },
  { group: 'Trust', file: 'EVALS.md', slug: 'evals', name: 'Evals', about: 'Measure Open Idiom on your own app' },
  { group: 'Help', file: 'TROUBLESHOOTING.md', slug: 'troubleshooting', name: 'Troubleshooting', about: 'What to check when it fails' },
  { group: 'Help', file: 'GLOSSARY.md', slug: 'glossary', name: 'Glossary', about: 'The words the guides use' },
];
/** A guide that this checkout does not have is left out, with the links to it. */
export const GUIDES = ALL.filter((g) => existsSync(join(root, 'docs', g.file)));
const has = (slug) => GUIDES.some((g) => g.slug === slug);

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const bySlug = new Map(GUIDES.map((g) => [g.file, g]));

/** Where a link in a guide goes on the site. `here` is the way from the page to /docs/. */
function linker(here) {
  return (href) => {
    if (/^(https?:|mailto:|#)/.test(href)) return href;
    const [path, hash = ''] = href.split('#');
    const guide = bySlug.get(path);
    if (guide) return `${here}${guide.slug}/${hash ? `#${hash}` : ''}`;
    if (path.startsWith('../skills/')) return `${SKILL_REPO}${path.slice(3)}${hash ? `#${hash}` : ''}`;
    // A file that is not published. Its words stay, without a link that would lead nowhere.
    return null;
  };
}

function side(here, current) {
  const groups = [...new Set(GUIDES.map((g) => g.group))];
  const lists = groups
    .map((group) => {
      const items = GUIDES.filter((g) => g.group === group)
        .map((g) => `<li><a href="${here}${g.slug}/"${g.slug === current ? ' aria-current="page"' : ''}>${esc(g.name)}<span>${esc(g.about)}</span></a></li>`)
        .join('\n');
      return `<h2>${esc(group)}</h2>\n<ul>\n${items}\n</ul>`;
    })
    .join('\n');
  const home = `<ul><li><a href="${here}"${current ? '' : ' aria-current="page"'}>Docs home<span>All the guides, and where to start</span></a></li></ul>`;
  return `<nav class="side" aria-label="Guides"><details${current ? '' : ' open'} data-side><summary>All guides</summary>\n${home}\n${lists}\n</details></nav>
<script>(()=>{const d=document.querySelector('[data-side]');const m=matchMedia('(min-width: 900px)');const f=()=>{if(m.matches)d.open=true};f();m.addEventListener('change',f)})()</script>`;
}

const TIP = `<p class="ask-tip"><span>These pages run Open Idiom. <button type="button" data-ask>Ask a question</button> and it opens the right guide and marks the answer.</span></p>
<script>document.querySelector('[data-ask]').addEventListener('click',()=>{const b=window.__openidiomBookmarklet;const h=b&&b.handle&&b.handle();if(h)h.bar.open(true);else if(window.__openidiomAsk)window.__openidiomAsk(true)})</script>`;

function overview() {
  const groups = [...new Set(GUIDES.map((g) => g.group))];
  const lists = groups
    .map((group) => {
      const items = GUIDES.filter((g) => g.group === group)
        .map((g) => `<li><a href="${g.slug}/"><b>${esc(g.name)}</b><span>${esc(g.about)}</span></a></li>`)
        .join('\n');
      return `<h2 id="${esc(group.toLowerCase().replace(/ /g, '-'))}">${esc(group)}</h2>\n<ul class="guides">\n${items}\n</ul>`;
    })
    .join('\n');
  return `<h1>Open Idiom documentation</h1>
<p>Open Idiom is a layer you put on your own web app. A person asks by typing, talking or pointing. Open Idiom opens the right page, marks the answer in the app's own words and says one short line. Before anything is saved, sent, paid or deleted, it stops at an approval card and waits for that person.</p>
<p>New here? Read <a href="how-it-works/">How Open Idiom works</a>, then follow the <a href="quickstart/">Quickstart</a>.${has('setup') ? ' If you use a coding agent, <a href="setup/">give it one sentence</a> and let it do the work.' : ''} All of this is a preview.</p>
${lists}
<h2 id="pick-your-way-in">Pick your way in</h2>
<div class="table"><table><thead><tr><th scope="col">You want to</th><th scope="col">Read</th></tr></thead><tbody>
<tr><td>See it on your own app in a minute, with no key</td><td><a href="quickstart/#2-see-it-on-your-app-with-no-key">Quickstart, step 2</a></td></tr>
${has('setup') ? '<tr><td>Let your coding agent add it</td><td><a href="setup/">Set up with an agent</a></td></tr>' : ''}
<tr><td>Get real answers without a key in the page</td><td><a href="server/">Server</a> and <a href="providers/">Providers</a></td></tr>
<tr><td>Decide what may be read, done and never done</td><td><a href="policy/">Policy file</a></td></tr>
<tr><td>Guard a save, a send or a delete</td><td><a href="sdk/#the-approval-card">The approval card</a></td></tr>
<tr><td>Let people make their own pages</td><td><a href="sdk/#custom-views">Custom views</a></td></tr>
<tr><td>Use it inside a Claude chat</td><td><a href="inside-claude/">Inside Claude</a></td></tr>
<tr><td>Know what leaves the device</td><td><a href="security/#what-leaves-the-device">Security</a></td></tr>
<tr><td>Measure how well it answers on your app</td><td><a href="evals/">Evals</a></td></tr>
<tr><td>Fix something that does not work</td><td><a href="troubleshooting/">Troubleshooting</a></td></tr>
</tbody></table></div>`;
}

/** Writes the docs pages into `pub`, the host's public folder. Returns how many pages it wrote. */
export async function buildDocs(pub) {
  const template = await readFile(join(root, 'apps/docs/page.html'), 'utf8');
  const fill = (parts) => {
    let out = template;
    for (const [mark, value] of Object.entries(parts)) {
      if (!out.includes(mark)) throw new Error(`apps/docs/page.html has no ${mark}.`);
      out = out.split(mark).join(value);
    }
    return out;
  };
  const write = async (dir, html, up) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.html'), await dress(html, { current: 'docs', hosted: true, assets: `${up}assets/`, up }));
  };

  await write(
    join(pub, 'docs'),
    fill({
      '<!-- @title -->': 'Open Idiom documentation',
      '<!-- @about -->': 'Guides for adding Open Idiom to a web app: quickstart, SDK reference, policy, server, security and more.',
      '<!-- @side -->': side('', ''),
      '<!-- @tip -->': TIP,
      '<!-- @body -->': overview(),
      '<!-- @pager -->': `<nav class="pager" aria-label="Next"><a class="next" href="${GUIDES[0].slug}/"><small>Start</small>${esc(GUIDES[0].name)}</a></nav>`,
      '<!-- @toc -->': '',
      '<!-- @up -->': '../',
    }),
    '../',
  );

  for (const [i, guide] of GUIDES.entries()) {
    const { html, title, heads } = render(await readFile(join(root, 'docs', guide.file), 'utf8'), { link: linker('../') });
    if (!title) throw new Error(`docs/${guide.file} has no first heading.`);
    const prev = GUIDES[i - 1];
    const next = GUIDES[i + 1];
    const pager = `<nav class="pager" aria-label="More guides">${prev ? `<a href="../${prev.slug}/"><small>Before</small>${esc(prev.name)}</a>` : ''}${next ? `<a class="next" href="../${next.slug}/"><small>Next</small>${esc(next.name)}</a>` : ''}</nav>`;
    const toc = heads.length > 1 ? `<nav class="toc" aria-label="On this page"><h2>On this page</h2>\n${heads.map((h) => `<a href="#${esc(h.id)}">${esc(h.text)}</a>`).join('\n')}\n</nav>` : '';
    await write(
      join(pub, 'docs', guide.slug),
      fill({
        '<!-- @title -->': `${esc(title)} · Open Idiom docs`,
        '<!-- @about -->': esc(`${guide.name}: ${guide.about}.`),
        '<!-- @side -->': side('../', guide.slug),
        '<!-- @tip -->': '',
        '<!-- @body -->': html,
        '<!-- @pager -->': pager,
        '<!-- @toc -->': toc,
        '<!-- @up -->': '../../',
      }),
      '../../',
    );
  }
  return GUIDES.length + 1;
}

/** The guides as tiles for the landing page. Each tile is one link. */
export function landingDocs() {
  const pick = ['quickstart', 'how-it-works', 'sdk', 'recipes', 'policy', 'server', 'security', 'troubleshooting'];
  const tiles = pick
    .map((slug) => GUIDES.find((g) => g.slug === slug))
    .filter(Boolean)
    .map((g) => `<a href="docs/${g.slug}/"><b>${esc(g.name)}</b><span>${esc(g.about)}</span></a>`)
    .join('\n      ');
  return `<section class="sec docs" id="docs" aria-labelledby="docs-title">
  <div class="wrap">
    <div class="sec-head">
      <p class="eyebrow">Documentation</p>
      <h2 id="docs-title">Every detail, <span class="h-2">and you can ask it.</span></h2>
      <p class="lede">The guides run it too. Ask a question here or there, and it opens the right guide and marks the answer.</p>
    </div>
    <div class="docs-grid">
      ${tiles}
    </div>
    <p class="docs-more"><a class="btn" href="docs/">All the guides</a></p>
  </div>
</section>`;
}
