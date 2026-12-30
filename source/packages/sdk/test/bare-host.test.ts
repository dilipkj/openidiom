/** The engine in a host with nothing but the JavaScript language, like JavaScriptCore inside a native app. */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, navVerdict } from '../src/policy';
import { createStop, plainPath, readAddress } from '../src/host';
import { createOpenIdiom } from '../src/runner';
import { createMemoryAdapter, scriptedProvider } from '../src/testing';

let code = '';
beforeAll(async () => {
  const out = await build({ entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))], bundle: true, write: false, format: 'iife', globalName: 'OI', platform: 'browser', target: 'es2022' });
  code = out.outputFiles[0]!.text;
});

afterEach(() => vi.unstubAllGlobals());

/* eslint-disable @typescript-eslint/no-explicit-any */
async function bare(script: string): Promise<any> {
  const host = createContext({});
  runInContext('delete globalThis.console', host);
  // No timers, no AbortController, no TextEncoder, no crypto, no URL, no console: only the language.
  expect(runInContext('[typeof setTimeout, typeof AbortController, typeof TextEncoder, typeof crypto, typeof URL, typeof console].join()', host)).toBe(Array(6).fill('undefined').join());
  runInContext(code, host);
  return JSON.parse(await runInContext(`(async () => { ${script} })().then(JSON.stringify)`, host) as string);
}

const APP = `
  const errors = [];
  const adapter = OI.createMemoryAdapter({ app: 'Sample', pages: [{ id: 'home', passages: [{ id: 'H1', text: '🪁 Café 112 · 12 points' }] }, { id: 'log', name: 'Log', passages: ['Empty.'] }],
    controls: [{ id: 'when', page: 'home', kind: 'field', label: 'When', value: 'Monday' }, { id: 'save', page: 'home', kind: 'button', label: 'Save', intent: 'save', risk: 'asks' }] });
  const make = (lines, mode = 'show') => { const app = OI.createOpenIdiom({ adapter, provider: OI.scriptedProvider(lines), policy: { mode }, retry: false }); app.on('error', (e) => errors.push(e)); return app; };`;

describe('a host with only the language', () => {
  it('answers an ask with a checked mark, and says what the trail is missing', async () => {
    const r = await bare(`${APP}
      const app = make(['{"do":"highlight","chunk":"H1","quote":"12 points"}', '{"do":"say","text":"The reading is 12 points."}']);
      const { verified, stop, said } = await app.ask('What was the reading?');
      return { verified, stop, said, marks: adapter.marks, errors, trail: (await app.trail.entries()).length };`);
    expect(r).toMatchObject({ verified: 1, stop: 'end', said: ['The reading is 12 points.'], marks: [{ range: { start: 14, end: 23 }, text: '12 points' }], trail: 0 });
    expect(r.errors[0]).toEqual({ code: 'trail', message: 'The trail could not be written. It needs crypto.subtle and TextEncoder, which this host does not have.' });
  });

  it('opens a page by name with no model', async () => {
    const r = await bare(`${APP} const res = await make([]).ask('Open log'); return { stop: res.stop, page: adapter.page };`);
    expect(r).toEqual({ stop: 'instant', page: 'log' });
  });

  it('still stops at the approval card, and declining puts the field back', async () => {
    const r = await bare(`${APP}
      const app = make(['{"do":"fill","control":"when","value":"Friday"}', '{"do":"press","control":"save"}'], 'act');
      await app.ask('Move it to Friday');
      const open = { pending: !!app.pending, value: adapter.value('when'), ran: [...adapter.ran] };
      await app.decide(false);
      return { open, value: adapter.value('when'), ran: adapter.ran };`);
    expect(r).toEqual({ open: { pending: true, value: 'Friday', ran: [] }, value: 'Monday', ran: [] });
  });

  it('tells the provider when an ask is stopped', async () => {
    const r = await bare(`${APP}
      let heard = 0, began;
      const started = new Promise((go) => { began = go; });
      const provider = { id: 'native', host: 'native', model: 'm', plan: (_req, { signal }) => new Promise((done) => { signal.addEventListener('abort', () => { heard++; done({ stop: 'aborted' }); }, { once: true }); began(); }) };
      const app = OI.createOpenIdiom({ adapter, provider, policy: { mode: 'show' } });
      const asked = app.ask('What was the reading?');
      await started;
      app.stop();
      return { heard, stop: (await asked).stop };`);
    expect(r).toEqual({ heard: 1, stop: 'stopped' });
  });

  it('keeps a page from the model by its path, with no URL to read the path with', async () => {
    const r = await bare(`
      const adapter = OI.createMemoryAdapter({ pages: [{ id: 'home', url: 'https://app.example/home', passages: ['Hello.'] }, { id: 'p7', url: 'https://app.example/billing/cards?x=1', passages: ['Card 4242.'] }] });
      const provider = OI.scriptedProvider(['{"do":"say","text":"Hello."}']);
      await OI.createOpenIdiom({ adapter, provider, policy: { mode: 'show', never_read: ['/billing/*'] }, retry: false }).ask('What is here?');
      return provider.prompts[0].user;`);
    expect(r).toContain('Hello.');
    expect(r).not.toContain('4242');
  });

  it.each(['https://a.example/billing/x?y=1#z', '/billing', 'billing/x', 'https://a.example', '//a.example/b', '/a/../billing/./x', '/a/%2e%2e/billing/..', '/a b/\u00e9/%20', 'https://a.example\\billing', '/x[1]', '#top', ''])('reads the path of "%s" as URL does', (url) => {
    expect(plainPath(url)).toBe(new URL(url, 'http://openidiom.invalid').pathname);
  });

  it.each([
    ['https://a.example/x?y=1#z'], ['https://A.example:443/x'], ['http://a.example:8080'], ['//b.example/x', 'https://a.example/y'], ['/x/../z', 'https://a.example/y?q#h'],
    ['next', 'https://a.example/a/b?q'], ['?p=2', 'https://a.example/a/b?q'], ['#h', 'https://a.example/a/b?q'], ['https://u:p@b.example/x', 'https://a.example/'], ['https:\\\\b.example\\x', 'https://a.example/'], ['/\\b.example/x', 'https://a.example/'], ['mailto:a@b.example', 'https://a.example/'], ['https:///b.example/x', 'https://a.example/'],
  ])('reads "%s" as URL does', (url: string, base?: string) => {
    const real = new URL(url, base);
    vi.stubGlobal('URL', undefined);
    const got = readAddress(url, base);
    expect(got.origin).toBe(real.origin);
    if (real.origin !== 'null') expect(got).toEqual({ href: real.href.replace('u:p@', ''), origin: real.origin, pathname: real.pathname, search: real.search, hash: real.hash });
  });

  it('keeps an ask on its own site, with no URL to tell sites apart', () => {
    const go = (url: string) => navVerdict(DEFAULT_POLICY, { id: 'p', name: 'Next', url }, 'https://app.example/home').rule;
    vi.stubGlobal('URL', undefined);
    expect(go('https://other.example/x')).toBe('nav.cross_origin');
    expect(go('//other.example/x')).toBe('nav.cross_origin');
    expect(go('https://app.example/x')).not.toBe('nav.cross_origin');
    expect(go('/x')).not.toBe('nav.cross_origin');
  });

  it('uses the real AbortController where there is one', () => {
    expect(createStop()).toBeInstanceOf(AbortController);
  });
});

describe('where a mark stands', () => {
  // UTF-16 units into the passage as the app wrote it, from zero, with the end left out.
  it.each([
    ['an emoji and an accent', '🪁 Café 112 · 12 points', 14, 23],
    ['an accent written as its own character', '🪁 Cafe\u0301 112 · 12 points', 15, 24],
    ['an emoji made of several', '👩🏽‍💻 A 12 · 12 points', 15, 24],
    ['Japanese', '東京 112 · 12 points', 9, 18],
  ])('counts %s', async (_name, text, start, end) => {
    const adapter = createMemoryAdapter({ pages: [{ id: 'home', passages: [{ id: 'H1', text }] }] });
    const app = createOpenIdiom({ adapter, provider: scriptedProvider(['{"do":"highlight","chunk":"H1","quote":"12 points"}']), policy: { mode: 'show' }, retry: false });
    await app.ask('What was the reading?');
    expect(adapter.marks[0]?.range).toEqual({ start, end });
    expect(text.slice(start, end)).toBe('12 points');
  });
});
