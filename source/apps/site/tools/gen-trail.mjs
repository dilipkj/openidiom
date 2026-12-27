// Writes apps/site/src/trail.json: the trail the hero demo shows, hash-chained by the SDK's own trail module.
// Run it after changing src/script.ts: `node apps/site/tools/gen-trail.mjs`.
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '..');
const root = join(site, '..', '..');

async function load(entry) {
  const out = await build({
    stdin: { contents: entry, resolveDir: here, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}

const lib = await load(`
  export { moments, ASK_IDS, ASKS, SAYS, CARD } from '../src/script';
  export { POLICY_YAML } from '../src/content';
  export { createTrail, memoryStore, verifyEntries } from '../../../packages/sdk/src/trail';
  export { sha256Hex } from '../../../packages/sdk/src/text';
  export { parsePolicy, filterSnapshot } from '../../../packages/sdk/src/policy';
  export { buildPrompt } from '../../../packages/sdk/src/planner';
`);

// The policy on the page is the policy the run uses. If it stops parsing, the page would be showing a lie.
const parsed = lib.parsePolicy(lib.POLICY_YAML);
if (!parsed.ok) throw new Error(`The policy in src/content.ts does not parse: ${parsed.errors.join(' ')}`);
const policy = parsed.policy;

const fixture = JSON.parse(await readFile(join(root, 'fixtures', 'northbeam.json'), 'utf8'));
const pages = fixture.pages.map((p) => ({ id: p.id, name: p.name, about: p.about, aliases: p.aliases, loaded: true }));
const passages = fixture.pages.flatMap((p) => {
  let i = 0;
  return p.sections.flatMap((s) => s.passages.map((text) => ({ id: `${p.prefix}${++i}`, page: p.id, heading: s.heading, text })));
});
const snapshotOn = (page) => ({ app: fixture.app, page, pages, passages, controls: fixture.controls });

// What the runner writes for read (readData in runner.ts), from the SDK's own filter.
function readFor(page) {
  const f = lib.filterSnapshot(policy, snapshotOn(page));
  const sent = f.snapshot.passages;
  return {
    pages: [...new Set(sent.map((p) => p.page))],
    passages: sent.length,
    chars: sent.reduce((n, p) => n + p.text.length, 0),
    withheld: { ...f.withheld },
    redacted: { ...f.redacted },
  };
}

async function promptFor(ask, page, history) {
  const { prompt } = lib.buildPrompt(
    { ask: lib.ASKS[ask], snapshot: snapshotOn(page), history, hop: 0, today: fixture.today },
    { policy, name: 'Open Idiom' },
  );
  const text = `${prompt.system}\n${prompt.user}`;
  return { chars: text.length, hash: await lib.sha256Hex(text) };
}

const BASE = Date.parse('2026-12-18T14:41:12.000Z');

// What each ask leaves in the history the next prompt sees: the line actually spoken.
// When a card opens, the app's own line replaces the model's (askLine in describe).
const SPOKEN = { 1: lib.SAYS[1], 2: lib.SAYS[5], 3: lib.SAYS[3] };
const PAGE = { 1: 'home', 2: 'deals', 3: 'deals' };

async function run(branch) {
  let clock = BASE;
  const trail = lib.createTrail({ store: lib.memoryStore(), now: () => new Date(clock) });
  const list = lib.moments(branch);
  const askStart = {};
  const highlightAt = {};
  const history = [];
  let t0 = 0;
  for (const m of list) {
    for (const ev of m.events) {
      if (!ev.trail) continue;
      const abs = t0 + ev.at;
      clock = BASE + abs;
      const { ask, type } = ev.trail;
      const data = JSON.parse(JSON.stringify(ev.trail.data));
      if (type === 'ask') askStart[ask] = abs;
      const ms = abs - askStart[ask];
      if (type === 'read') Object.assign(data, readFor(PAGE[ask]));
      if (type === 'model') {
        const p = await promptFor(ask, PAGE[ask], history.slice(-3));
        Object.assign(data, { prompt_chars: p.chars, prompt_hash: p.hash });
      }
      if (data.quote_hash === 'QUOTE') { data.quote_hash = await lib.sha256Hex('$48,000'); highlightAt[ask] = ms; }
      if (type === 'done') {
        data.ms = ms;
        data.first_highlight_ms = highlightAt[ask] ?? null;
        history.push({ ask: lib.ASKS[ask], said: SPOKEN[ask], pointed: highlightAt[ask] != null ? ['D2'] : [] });
      }
      if (type === 'ran') history.push({ ask: `(The person approved: ${lib.CARD.title})`, said: lib.SAYS[2], pointed: [] });
      await trail.append(lib.ASK_IDS[ask], type, data, ms);
    }
    t0 += m.dur;
  }
  const entries = await trail.entries();
  const check = await lib.verifyEntries(entries);
  if (!check.ok) throw new Error(`The ${branch} trail does not verify at ${check.brokenAt}.`);
  return { entries };
}

const approve = await run('approve');
const decline = await run('decline');
// The decline branch shares the approve branch up to the card. Keep only where it differs.
const from = decline.entries.findIndex((e, i) => e.hash !== approve.entries[i]?.hash);
await writeFile(join(site, 'src', 'trail.json'), JSON.stringify({ approve: approve.entries, declineFrom: from, decline: decline.entries.slice(from) }) + '\n');
console.log(`trail.json: ${approve.entries.length} + ${decline.entries.length} entries, both chains verify. Read counts, prompts and hashes from the SDK.`);
