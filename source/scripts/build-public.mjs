// Builds what the public repository holds (https://github.com/openidiom/openidiom), into dist/public:
//   skills/openidiom   the skill, as it is here
//   sdk            the SDK built as ES modules that share their code, its types and four commands
//   docs           the guides someone needs to use it
//   source         every committed file of this folder, so anyone can read, build and change it
//   package.json, README.md, LICENSE from public/
// `npm install openidiom` then gives an app `openidiom/web` and the rest. The npm
// package leaves source/ out. Nothing here publishes: copy dist/public over a clone and push it yourself.
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { chmod, cp, copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentScript, buildConnector, claudeScript } from './build-connector.mjs';
import { buildView } from './build-view.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist/public');
const DOCS = ['FEATURES', 'SETUP', 'QUICKSTART', 'SDK', 'PROVIDERS', 'POLICY', 'SERVER', 'MANAGE', 'SECURITY', 'CONNECTOR', 'ASSISTANTS'];

async function files(dir) {
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  return all.filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
}

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'docs'), { recursive: true });
await buildConnector({ quiet: true });

const skill = spawnSync(process.execPath, [join(root, 'scripts/build.mjs'), 'server', 'skill'], { cwd: root, encoding: 'utf8' });
if (skill.status !== 0) throw new Error(`The skill did not build.\n${skill.stdout}${skill.stderr}`);

const common = { bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'silent', external: ['@anthropic-ai/sdk'], tsconfig: join(root, 'tsconfig.json') };
const banner = { js: '/* Open Idiom SDK, MIT license. */' };
const src = join(root, 'packages/sdk/src');
await build({
  ...common,
  banner,
  platform: 'browser',
  splitting: true,
  entryPoints: { index: join(src, 'index.ts'), web: join(src, 'web/index.ts'), providers: join(src, 'providers/index.ts'), claude: join(src, 'claude/index.ts'), agent: join(src, 'agent/index.ts') },
  chunkNames: 'shared/[hash]',
  outdir: join(out, 'sdk'),
});
// The server carries the page a shared link opens, so an app that mounts it has no folder of pages to serve.
const view = { 'globalThis.__OPENIDIOM_VIEW_PAGE__': JSON.stringify(await buildView()) };
await build({ ...common, banner, platform: 'node', target: 'node20', define: view, entryPoints: [join(root, 'packages/server/src/app.ts')], outfile: join(out, 'sdk/server.js') });

// Types. The source imports without file extensions, which only some module settings accept, so they are added.
const types = join(out, 'sdk/types');
const tsc = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(root, 'public/tsconfig.json'), '--outDir', types], { cwd: root, encoding: 'utf8' });
if (tsc.status !== 0) throw new Error(`The types did not build.\n${tsc.stdout}`);
for (const file of await files(types)) {
  let text = await readFile(file, 'utf8');
  for (const [whole, before, spec, after] of [...text.matchAll(/(from |import\()(["'])(\.{1,2}\/[^"']*|\.{1,2})\2/g)].map((m) => [m[0], m[1] + m[2], m[3], m[2]])) {
    const base = join(dirname(file), spec);
    const target = await stat(`${base}.d.ts`).then(() => `${spec}.js`, () => `${spec}/index.js`);
    await stat(join(dirname(file), target.replace(/\.js$/, '.d.ts')));
    text = text.replaceAll(whole, `${before}${target}${after}`);
  }
  await writeFile(file, text);
}

await copyFile(claudeScript, join(out, 'sdk/openidiom-claude.js'));
await copyFile(agentScript, join(out, 'sdk/openidiom-agent.js'));
await cp(join(root, 'public/bin'), join(out, 'sdk/bin'), { recursive: true });
for (const file of await files(join(out, 'sdk/bin'))) await chmod(file, 0o755);
await cp(join(root, 'skills/openidiom'), join(out, 'skills/openidiom'), { recursive: true });
for (const doc of DOCS) await copyFile(join(root, 'docs', `${doc}.md`), join(out, 'docs', `${doc}.md`));
// The example, set to use the package it now sits in.
const example = join(out, 'examples/copilotkit');
await cp(join(root, 'examples/copilotkit'), example, { recursive: true, filter: (from) => !/[/\\](?:node_modules|dist|package-lock\.json)$/.test(from) });
for (const [file, was, now] of [
  ['package.json', '"file:../../dist/public"', '"file:../.."'],
  ['README.md', /From the root of the repository[^]*?Then here, with your own key/, 'Copy the repository, then in this folder, with your own key'],
]) {
  const text = await readFile(join(example, file), 'utf8');
  const next = text.replace(was, now);
  if (next === text) throw new Error(`examples/copilotkit/${file} no longer has the part this changes`);
  await writeFile(join(example, file), next);
}
// The source, as committed. A file that git does not know, such as .env, never goes in.
const listed = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
if (listed.status === 0) {
  // Tests and the redaction rules hold made-up keys, and the built files are checked as their source.
  const madeUp = /(?:^|\/)test\/|^skills\/openidiom\/assets\//;
  const secret = /sk-ant-api\d\d-[\w-]{16}|AIza[\w-]{30}|gh[opsu]_[A-Za-z0-9]{30}|npm_[A-Za-z0-9]{30}|-----BEGIN [A-Z ]*PRIVATE KEY|claude\.ai\/(?:code|artifact)\/|\/home\/user\//;
  const self = relative(root, fileURLToPath(import.meta.url));
  for (const file of listed.stdout.split('\0').filter(Boolean)) {
    if (/(?:^|\/)\.env(?!\.example$)/.test(file)) throw new Error(`${file} is committed, and may hold a key`);
    const found = file === self || madeUp.test(file) ? null : secret.exec(await readFile(join(root, file), 'latin1'));
    if (found) throw new Error(`${file} holds something private: ${found[0].slice(0, 12)}...`);
    await mkdir(dirname(join(out, 'source', file)), { recursive: true });
    await copyFile(join(root, file), join(out, 'source', file));
  }
} else console.warn('This folder is not a git clone, so source/ is left out.');
await copyFile(join(root, 'LICENSE'), join(out, 'LICENSE'));
for (const file of ['README.md', 'package.json']) await copyFile(join(root, 'public', file), join(out, file));

// A guide that names something only this repository has would leave its reader stuck.
const problems = [];
for (const file of [join(out, 'README.md'), ...(await files(join(out, 'docs')))]) {
  // Commands that start in source/ do have the files they name.
  const text = (await readFile(file, 'utf8')).replace(/```\w*\ncd source\n[^]*?```/g, '');
  const name = relative(out, file);
  for (const m of text.matchAll(/(?:^|[\s`(])((?:packages|apps|fixtures)\/[\w./-]+|(?<!skills\/openidiom\/)scripts\/[\w./-]+|npm run \w+)/g)) problems.push(`${name} names ${m[1]}, which is not in the public repository`);
  for (const m of text.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#([^)]*))?\)/g)) {
    if (listed.status !== 0 && m[1].includes('source/')) continue;
    const target = join(dirname(file), m[1]);
    const body = await readFile(target, 'utf8').catch(() => stat(target).then(() => '', () => null));
    if (body === null) problems.push(`${name} links to ${m[1]}, which is not there`);
    else if (m[2] && !body.split('\n').some((l) => /^#+ /.test(l) && l.replace(/^#+ /, '').toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-') === m[2])) problems.push(`${name} links to a heading that is not there: ${m[1]}#${m[2]}`);
  }
}
if (problems.length) throw new Error(problems.join('\n'));

let bytes = 0;
for (const file of await files(out)) bytes += (await stat(file)).size;
console.log(`dist/public  ${(bytes / 1024 / 1024).toFixed(1)} MB`);
