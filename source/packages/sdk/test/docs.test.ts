/** What the code offers and what the guides say, side by side. A new option with no guide fails here. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HELP as CHECK } from '../../check/src/cli';
import { HELP as EVALS } from '../../evals/src/cli';
import { DEFAULT_POLICY } from '../src/policy';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const guides = Object.fromEntries(readdirSync(join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => [f, read(`docs/${f}`)]));
/** Everything a guide writes as code: `like this`, or in a fenced block. */
const codeIn = (text: string): string => [...text.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)].map((m) => m[0]).join('\n');
const code = codeIn(Object.values(guides).join('\n'));
const named = (word: string): boolean => new RegExp(`(?<![\\w-])${word.replace(/[^\w]/g, '\\$&')}(?![\\w-])`).test(code);

function members(file: string, name: string): string[] {
  const body = new RegExp(`export interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(read(file))?.[1];
  if (!body) throw new Error(`${file} has no interface ${name}.`);
  return [...body.matchAll(/^ {2}(?:readonly )?(\w+)\??[:(]/gm)].map((m) => m[1]!);
}

describe('the guides', () => {
  it.each([
    ['packages/sdk/src/web/index.ts', 'OpenIdiomConfig'],
    ['packages/sdk/src/web/index.ts', 'OpenIdiomHandle'],
    ['packages/sdk/src/web/index.ts', 'OpenIdiomVoiceConfig'],
    ['packages/sdk/src/web/tinyasr.ts', 'TinyASROptions'],
    ['packages/sdk/src/types.ts', 'OpenIdiom'],
    ['packages/sdk/src/web/bar.ts', 'OpenIdiomBarFeatures'],
    ['packages/sdk/src/web/adapter.ts', 'DomPage'],
    ['packages/sdk/src/web/adapter.ts', 'DomControl'],
    ['packages/sdk/src/web/auto.ts', 'AutoConfig'],
    ['packages/sdk/src/web/slates.ts', 'SlatesConfig'],
    ['packages/sdk/src/web/slates.ts', 'SlateDesk'],
    ['packages/sdk/src/web/share.ts', 'ShareConfig'],
    ['packages/sdk/src/providers/proxy.ts', 'ProxyOptions'],
    ['packages/sdk/src/claude/index.ts', 'ClaudeLink'],
    ['packages/sdk/src/agent/index.ts', 'AgentConnectOptions'],
    ['packages/sdk/src/agent/index.ts', 'AgentLink'],
    ['packages/server/src/handler.ts', 'OpenIdiomHandlerOptions'],
    ['packages/server/src/shares.ts', 'SharesOptions'],
    ['packages/server/src/allowance.ts', 'AllowanceOptions'],
  ])('name every member of %s %s', (file, name) => {
    const all = members(file, name);
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((m) => !named(m))).toEqual([]);
  });

  it('name every setting of the server', () => {
    const settings = [...new Set(read('packages/server/src/start.ts').match(/\b(?:OPENIDIOM|ELEVENLABS|ANTHROPIC)_[A-Z_]+\b/g))];
    expect(settings.length).toBeGreaterThan(15);
    expect(settings.filter((s) => !codeIn(guides['SERVER.md']!).includes(s))).toEqual([]);
  });

  it('name every key of the policy, in the policy guide', () => {
    expect(Object.keys(DEFAULT_POLICY).filter((k) => !new RegExp(`^### \`${k}\``, 'm').test(guides['POLICY.md']!))).toEqual([]);
  });

  it('name every flag of the two commands', () => {
    const flags = (help: string): string[] => [...new Set(help.match(/--[a-z][a-z-]*/g))];
    expect(flags(CHECK).filter((f) => f !== '--help' && !codeIn(guides['SDK.md']!).includes(f))).toEqual([]);
    expect(flags(EVALS).filter((f) => f !== '--help' && !codeIn(guides['EVALS.md']!).includes(f))).toEqual([]);
  });

  it('link only to pages and headings that are there', () => {
    const slug = (h: string): string => h.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-');
    const wrong: string[] = [];
    for (const [file, text] of [...Object.entries(guides).map(([f, t]) => [`docs/${f}`, t] as const), ['README.md', read('README.md')] as const]) {
      for (const [, target, heading] of text.matchAll(/\]\((?!https?:|#)([^)#]+)(?:#([^)]*))?\)/g)) {
        const path = join(ROOT, file, '..', target!);
        let body = '';
        try { body = readFileSync(path, 'utf8'); } catch { wrong.push(`${file}: ${target}`); continue; }
        if (heading && !body.split('\n').some((l) => /^#+ /.test(l) && slug(l.replace(/^#+ /, '')) === heading)) wrong.push(`${file}: ${target}#${heading}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('list every guide a person needs on the features page', () => {
    for (const f of ['SETUP', 'QUICKSTART', 'SDK', 'SERVER', 'POLICY', 'PROVIDERS', 'SECURITY', 'CONNECTOR', 'ASSISTANTS']) expect(guides['FEATURES.md'], f).toContain(`(${f}.md`);
  });
});
