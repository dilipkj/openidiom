/** The public package: it builds, its guides name nothing private, and each import works outside a page. */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const root = join(import.meta.dirname, '../../..');
const out = join(root, 'dist/public');

describe('the public package', () => {
  beforeAll(async () => {
    await run(process.execPath, ['scripts/build-public.mjs'], { cwd: root });
  }, 60_000);

  it('gives what each import promises, without a page', async () => {
    const pkg = JSON.parse(await readFile(join(out, 'package.json'), 'utf8')) as { exports: Record<string, { types: string; default: string } | string> };
    const wanted: Record<string, string[]> = {
      '.': ['createOpenIdiom', 'createMemoryAdapter', 'scriptedProvider'],
      './web': ['init', 'auto', 'proxy', 'mock'],
      './providers': ['proxy', 'anthropic', 'gemini'],
      './claude': ['connect'],
      './server': ['createOpenIdiomHandler', 'nodeListener', 'gemini', 'createOpenIdiomConnector'],
    };
    for (const [name, names] of Object.entries(wanted)) {
      const entry = pkg.exports[name] as { types: string; default: string };
      await readFile(join(out, entry.types), 'utf8');
      const code = `const m = await import(${JSON.stringify(pathToFileURL(join(out, entry.default)).href)}); console.log(JSON.stringify(Object.keys(m)));`;
      const { stdout } = await run(process.execPath, ['--input-type=module', '-e', code]);
      expect(JSON.parse(stdout), name).toEqual(expect.arrayContaining(names));
    }
  });

  it('keeps the Claude SDK out of the page', async () => {
    const seen = new Set<string>();
    const walk = async (file: string): Promise<void> => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = await readFile(file, 'utf8');
      expect(text, file).not.toMatch(/(?:from|import)\s*["']@anthropic-ai\/sdk/);
      for (const m of text.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) await walk(join(file, '..', m[1]!));
    };
    await walk(join(out, 'sdk/web.js'));
    expect(seen.size).toBeGreaterThan(1);
  });

  it('has commands that run', async () => {
    const { stdout } = await run(process.execPath, [join(out, 'sdk/bin/openidiom-check-policy.js'), join(out, 'skills/openidiom/assets/openidiom.policy.yaml')]);
    expect(stdout).toContain('PASS');
  });

  it('ships the TinyASR worker and worklet beside the script build', async () => {
    const fromPackage = createRequire(join(out, 'package.json'));
    for (const name of ['tinyasr-worker.js', 'tinyasr-audio.js']) {
      const published = await readFile(fromPackage.resolve(`openidiom/${name}`), 'utf8');
      expect(published).toBe(await readFile(join(root, 'packages/sdk/dist', name), 'utf8'));
    }
  });
});
