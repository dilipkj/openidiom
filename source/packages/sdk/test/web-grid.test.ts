/**
 * Long lists that draw only the rows on screen, in headless Chromium: an ask about a row that is not in the page
 * is answered by looking for it, through the list's own search box when that is allowed, and else by scrolling.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error A build script with no types.
import { buildSdk } from '../../../scripts/build-sdk.mjs';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

/** 1,000 deals, 12 drawn at a time. The search box answers after a moment, like one that asks a server. */
const APP = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Deals</title><body>
<main><h1>Deals</h1><label>Search deals <input id="q" type="search"></label><p id="note">Totals are on the Reports page.</p>
<div id="g" role="grid" aria-label="Deals" style="height:360px;width:600px;overflow:auto"><div id="in" style="position:relative"></div></div></main>
<script src="/openidiom.js"></script><script>
const ALL = Array.from({ length: 1000 }, (_, i) => ['Company ' + i, '$' + (i * 100 + 50), i % 3 ? 'Open' : 'Won']);
let rows = ALL; const g = document.getElementById('g'), box = document.getElementById('in');
window.typed = [];
const draw = () => {
  g.setAttribute('aria-rowcount', window.silent ? -1 : rows.length + 1);
  box.style.height = rows.length * 30 + 'px';
  const from = Math.floor(g.scrollTop / 30);
  box.innerHTML = rows.slice(from, from + 12).map((r, k) => '<div role="row" style="position:absolute;height:30px;top:' + (from + k) * 30 + 'px">' + r.map((c) => '<span role="gridcell">' + c + ' </span>').join('') + '</div>').join('');
};
g.onscroll = () => requestAnimationFrame(draw); draw();
document.getElementById('q').addEventListener('input', (e) => { typed.push(e.target.value); setTimeout(() => { rows = ALL.filter((r) => r.join(' ').includes(e.target.value)); g.scrollTop = 0; draw(); }, 250); });
const Q = { id: 'search', page: 'deals', kind: 'field', label: 'Search deals', risk: 'runs', el: '#q' };
window.seen = [];
// The stand-in model answers from a row it can read, and looks for the words of the ask when there is none.
window.start = (init = {}) => {
  window.openidiom = OpenIdiom.init({
    pages: [{ id: 'deals', name: 'Deals' }], current: () => 'deals', go: () => {}, controls: init.searchable ? [Q] : [], voice: { speak: false }, welcome: false,
    provider: OpenIdiom.mock(({ input }) => {
      const want = /Company \\d+/.exec(input.ask)?.[0] ?? '';
      const list = input.snapshot.controls.find((c) => c.id === 'find_in_list');
      seen.push({ hop: input.hop, list: list?.about ?? null, n: input.snapshot.passages.length });
      const row = input.snapshot.passages.find((p) => p.text.includes(want + ' '));
      if (row) return [JSON.stringify({ do: 'highlight', chunk: row.id, quote: want }), JSON.stringify({ do: 'say', text: 'Here it is.' })];
      if (list && !list.about.includes('Last looked for "' + want + '"')) return [JSON.stringify({ do: 'fill', control: 'find_in_list', value: want })];
      return [JSON.stringify({ do: 'say', text: 'That deal is not in the list.' })];
    }), ...init,
  });
};
</script></body></html>`;

let browser: Browser;
let server: Server;
let url = '';
let page: Page;

beforeAll(async () => {
  await buildSdk({ quiet: true });
  const js = await readFile(join(root, 'packages/sdk/dist/openidiom.js'), 'utf8');
  server = createServer((req, res) => {
    const script = req.url === '/openidiom.js';
    res.writeHead(200, { 'content-type': script ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8' }).end(script ? js : APP);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  url = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}/`;
  browser = await chromium.launch();
}, 60_000);
afterEach(() => page?.close());
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const run = <T = any>(js: string): Promise<T> => page.evaluate(js) as Promise<T>;
async function open(init = '{}', before = ''): Promise<void> {
  page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(url);
  if (before) await run(before);
  await run(`start(${init})`);
}
const ask = (text: string): Promise<{ said: string[]; pointed: string[]; stop: string }> => run(`openidiom.ask(${JSON.stringify(text)}).then((r) => ({ said: r.said, pointed: r.pointed, stop: r.stop }))`);
const marked = (): Promise<string[]> => run(`[...(CSS.highlights.get('openidiom-hl') ?? [])].map(String)`);

describe('a row that is not in the page', () => {
  it('is found by scrolling, and marked', async () => {
    await open();
    expect((await ask('Where is Company 640?')).said).toEqual(['Here it is.']);
    expect(await marked()).toEqual(['Company 640']);
    expect(await run('typed')).toEqual([]);
    expect(await run('seen.map((s) => s.hop)')).toEqual([0, 1]);
    expect(await run('seen[0].list')).toContain('of 1001');
  }, 30_000);

  it('is found with the list\'s own search box when the app listed it, and the next ask starts from the whole list', async () => {
    await open('{ searchable: true }');
    expect((await ask('Where is Company 877?')).said).toEqual(['Here it is.']);
    expect(await marked()).toEqual(['Company 877']);
    expect(await run('typed')).toEqual(['Company 877']);
    expect((await ask('And Company 12?')).said).toEqual(['Here it is.']);
    expect(await marked()).toEqual(['Company 12']);
  }, 30_000);

  it('that is not in the list either is said to be missing, and everything is put back', async () => {
    await open('{ searchable: true }');
    await run('g.scrollTop = 3000');
    await page.waitForTimeout(100);
    const r = await ask('Where is Company 5000?');
    expect(r.said).toEqual(['That deal is not in the list.']);
    expect(await run('seen.at(-1).list')).toContain('no row has those words');
    expect(await run('[q.value, g.scrollTop]')).toEqual(['', 3000]);
    expect(await marked()).toEqual([]);
  }, 60_000);

  it('is not mistaken for one that only has the same letters, and a part of a name is enough when nothing else fits', async () => {
    await open();
    await run('g.scrollTop = 45000');
    await page.waitForTimeout(100);
    expect((await ask('Where is Company 9?')).said).toEqual(['Here it is.']);
    expect(await run('g.scrollTop')).toBeLessThan(400);
    await run(`openidiom.adapter.fill('find_in_list', 'pany 64')`);
    expect(await run('g.textContent')).toContain('Company 64 ');
  }, 30_000);

  it('is found in a list that does not say how long it is', async () => {
    await open('{}', 'window.silent = true; draw()');
    expect((await ask('Where is Company 300?')).said).toEqual(['Here it is.']);
  }, 30_000);
});

describe('when it is offered', () => {
  const offered = (): Promise<boolean> => run(`openidiom.adapter.snapshot().then((s) => s.controls.some((c) => c.id === 'find_in_list'))`);
  it('is not, for a list that is all there', async () => {
    await open('{}', 'rows = ALL.slice(0, 12); draw()');
    expect(await offered()).toBe(false);
  }, 30_000);
  it('is not, for a list the policy puts off limits', async () => {
    await open(`{ policy: { off_limits: ['#g'] } }`);
    expect(await offered()).toBe(false);
  }, 30_000);
  it('does nothing in show-only mode or when the policy rules it out', async () => {
    for (const policy of [`{ mode: 'show' }`, `{ never: ['find_in_list'] }`]) {
      await open(`{ policy: ${policy} }`);
      expect((await ask('Where is Company 640?')).said).toEqual(['That deal is not in the list.']);
      expect(await run('g.scrollTop')).toBe(0);
      await page.close();
    }
  }, 30_000);
});

describe('rows from a tool, on a list that draws only some of its own', () => {
  it('scrolls to the first one, marks what is drawn, and marks the rest as the person scrolls', async () => {
    await open();
    const got = await run(`openidiom.give({ source: 'HubSpot', title: 'Big deals', data: [{ company: 'Company 300', owner: 'Ana' }, { company: 'Company 302', owner: 'Ben' }, { company: 'Company 700', owner: 'Cy' }] })`);
    expect(got).toMatchObject({ shown: true, marked: 2 });
    expect(got.text).toContain('2 of 3 rows');
    expect(await marked()).toEqual(['Company 300', 'Company 302']);
    expect(await run(`[...document.querySelectorAll('[data-openidiom-mark="note"]')].map((n) => n.textContent).join()`)).toContain('Ana');
    // The list uses its rows again for others: no mark may stay on the wrong one.
    await run('g.scrollTop = 0');
    await page.waitForTimeout(500);
    expect(await marked()).toEqual([]);
    await run('g.scrollTop = 698 * 30');
    await page.waitForTimeout(500);
    expect(await marked()).toEqual(['Company 700']);
    expect(await run('g.scrollTop')).toBe(698 * 30);
    // The next ask is a new answer.
    await run(`openidiom.adapter.clearMarks('all')`);
    await run('g.scrollTop = 300 * 30');
    await page.waitForTimeout(500);
    expect(await marked()).toEqual([]);
    expect(await run('typed')).toEqual([]);
  }, 30_000);

  it('leaves the list where it is when the policy rules the look out, or the page may not be read', async () => {
    for (const policy of [`{ never: ['find_in_list'] }`, `{ never_read: ['deals'] }`]) {
      await open();
      await run(`openidiom.setPolicy(${policy})`);
      await run(`window.moves = 0; g.addEventListener('scroll', () => { moves++; })`);
      expect(await run(`openidiom.give({ source: 'HubSpot', data: [{ company: 'Company 300' }] })`), policy).toMatchObject({ shown: false, marked: 0 });
      expect(await run('moves'), policy).toBe(0);
      await page.close();
    }
  }, 30_000);

  it('puts the list back when none of them is in it', async () => {
    await open();
    await run('g.scrollTop = 3000');
    await page.waitForTimeout(100);
    expect(await run(`openidiom.give({ source: 'HubSpot', data: [{ company: 'Nobody Ltd' }] })`)).toMatchObject({ shown: false, marked: 0 });
    expect(await run('g.scrollTop')).toBe(3000);
  }, 30_000);
});
