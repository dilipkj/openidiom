// Builds what Claude opens inside a chat, each as one HTML file with everything inside it, because the
// frame there runs no script and loads no style from anywhere else:
//   packages/sdk/dist/openidiom-claude.js     the script a page adds to run inside Claude, global OpenIdiomClaude
//   packages/sdk/dist/openidiom-agent.js      the same for an assistant the app already has, global OpenIdiomAgent
//   apps/connector/dist/app.html          Northbeam, the sample app
//   apps/connector/dist/reader.html       the reading page
//   apps/connector/dist/connector.json    the app's name and one line about it, for Claude
// A server given this folder in OPENIDIOM_CONNECTOR_DIR answers at /mcp. See docs/CONNECTOR.md.
import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSdk, outputs } from './build-sdk.mjs';
import { buildSample, sampleDist } from './build-sample.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps/connector');
export const connectorDist = join(app, 'dist');
export const claudeScript = join(root, 'packages/sdk/dist/openidiom-claude.js');
export const agentScript = join(root, 'packages/sdk/dist/openidiom-agent.js');

const common = { bundle: true, target: 'es2022', platform: 'browser', format: 'iife', minify: true, legalComments: 'none', logLevel: 'silent' };

/** The engine is already in the page as window.OpenIdiom, so this script takes it from there and stays small. */
const engineFromPage = {
  name: 'engine-from-page',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/index$/ }, () => ({ path: 'engine', namespace: 'page' }));
    b.onLoad({ filter: /.*/, namespace: 'page' }, () => ({
      contents: 'if(!window.OpenIdiom)throw new Error("Load openidiom.js before this script.");export const {buildPrompt,clip,filterSnapshot,hostAllowed,pointsOf,ProviderError}=window.OpenIdiom;',
    }));
  },
};

/** Puts scripts and styles into the page. A closing tag inside a script would end it early, so those are broken up. */
async function inline(html, files) {
  for (const [name, file] of Object.entries(files)) {
    const text = await readFile(file, 'utf8');
    const js = name.endsWith('.js');
    const tag = js ? `<script src="${name}"></script>` : `<link rel="stylesheet" href="${name}" />`;
    if (!html.includes(tag)) throw new Error(`The page does not load ${name}.`);
    const body = js ? `<script>${text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')}</script>` : `<style>${text.replace(/<\/(style)/gi, '<\\/$1')}</style>`;
    html = html.replace(tag, () => body);
  }
  const left = /<script[^>]*\ssrc=|<link[^>]*rel="stylesheet"/i.exec(html.replace(/<script>[\s\S]*?<\/script>/g, ''));
  if (left) throw new Error(`The page still loads something from outside: ${left[0]}`);
  return html;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

/** Two small scripts for a page that loads openidiom.js: one for a Claude chat, one for the app's own assistant. */
export async function buildAssistantScripts() {
  const script = (from, globalName, outfile, about) =>
    build({
      ...common,
      entryPoints: [join(root, 'packages/sdk/src', from, 'index.ts')],
      globalName,
      outfile,
      plugins: [engineFromPage],
      banner: { js: `/* ${about}, MIT license. */` },
      footer: { js: `if(typeof window!=="undefined")window.${globalName}=${globalName};` },
    });
  await Promise.all([script('claude', 'OpenIdiomClaude', claudeScript, 'Open Idiom inside Claude'), script('agent', 'OpenIdiomAgent', agentScript, 'Open Idiom with your own assistant')]);
}

export async function buildConnector({ quiet = false } = {}) {
  await buildSample({ quiet: true });
  await buildSdk({ quiet: true });
  await buildAssistantScripts();

  await rm(connectorDist, { recursive: true, force: true });
  const parts = join(connectorDist, '.parts');
  await mkdir(parts, { recursive: true });
  await build({ ...common, entryPoints: [join(app, 'src/reader.ts')], outfile: join(parts, 'reader.js') });
  await build({ ...common, format: undefined, entryPoints: [join(app, 'src/reader.css')], outfile: join(parts, 'reader.css'), loader: { '.woff2': 'dataurl' } });

  const reader = await inline(await readFile(join(app, 'reader.html'), 'utf8'), {
    'reader.css': join(parts, 'reader.css'),
    'openidiom.js': outputs.script,
    'openidiom-claude.js': claudeScript,
    'reader.js': join(parts, 'reader.js'),
  });
  const about = JSON.parse(await readFile(join(app, 'connector.json'), 'utf8'));
  await writeFile(join(parts, 'connect.js'), `window.openidiomClaude=OpenIdiomClaude.connect({name:${JSON.stringify(about.name)}});`);
  const page = (await readFile(join(sampleDist, 'index.html'), 'utf8')).replace(
    '<script src="app.js"></script>',
    '<script src="openidiom-claude.js"></script><script src="connect.js"></script><script src="app.js"></script>',
  );
  const sample = await inline(page, {
    'app.css': join(sampleDist, 'app.css'),
    'openidiom.js': outputs.script,
    'openidiom-claude.js': claudeScript,
    'connect.js': join(parts, 'connect.js'),
    'app.js': join(sampleDist, 'app.js'),
  });
  await rm(parts, { recursive: true });
  await writeFile(join(connectorDist, 'reader.html'), reader);
  await writeFile(join(connectorDist, 'app.html'), sample);
  await copyFile(join(app, 'connector.json'), join(connectorDist, 'connector.json'));

  if (!quiet) {
    for (const file of [claudeScript, agentScript, join(connectorDist, 'app.html'), join(connectorDist, 'reader.html')]) {
      const bytes = await readFile(file);
      console.log(`${relative(root, file).padEnd(40)} ${kb(bytes.length).padStart(9)}  ${kb(gzipSync(bytes, { level: 9 }).length).padStart(8)} gzip`);
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  buildConnector().catch((err) => {
    console.error(err?.errors?.map?.((e) => e.text).join('\n') || err?.message || err);
    process.exit(1);
  });
}
