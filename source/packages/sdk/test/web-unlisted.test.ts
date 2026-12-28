/**
 * What the first apps that built Open Idiom in ran into, on a small page in headless Chromium: buttons the app never
 * listed, its own light and dark switch, a store of views that fails to load, and a highlight that must land on the
 * passage it was read from.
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

const APP = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Marking</title><body>
<main></main><script src="/openidiom.js"></script><script>
const PAGES = {
  papers: '<h1>Papers</h1><p>There are 987 papers left to mark.</p><button id="start">Start next paper</button><button id="wipe">Delete all marks</button><button id="out">Export marks</button><button id="save">Save</button><button id="hid" data-openidiom="off">Secret</button>',
  team: '<h1>Team</h1><p id="t1">Room 15 is open.</p><p id="t2">Dr. Rao has 15 papers.</p>',
};
const at = () => location.hash.slice(1) || 'papers';
window.pressed = [];
const draw = () => { document.querySelector('main').innerHTML = PAGES[at()]; for (const b of document.querySelectorAll('button')) b.onclick = () => pressed.push(b.id); };
addEventListener('hashchange', draw); draw();
const read = (page) => { const d = document.createElement('div'); d.innerHTML = PAGES[page]; return [...d.querySelectorAll('p')].map((p, i) => ({ id: page[0].toUpperCase() + (i + 1), text: p.textContent, heading: page })); };
window.prompts = []; window.seen = [];
window.start = (lines, init = {}) => {
  const provider = { id: 'fake', host: 'fake', model: 'fake', plan: async (req, h) => {
    prompts.push(req.prompt.user); seen.push(req.input.snapshot.controls);
    for (const l of typeof lines === 'function' ? lines(req) : lines) h.onText(JSON.stringify(l) + '\\n');
    return { stop: 'end', usage: { input: 1, output: 1 }, model: 'fake' };
  } };
  window.openidiom = OpenIdiom.init({
    pages: [{ id: 'papers', name: 'Papers' }, { id: 'team', name: 'Team' }], current: at, read, go: (p) => { location.hash = p; },
    controls: [{ id: 'save', page: 'papers', kind: 'button', label: 'Save', risk: 'asks', el: '#save' }],
    welcome: false, voice: { speak: false }, provider, ...init,
  });
};
/** A press of the button with this name, as the model would write it. */
window.pressOf = (label) => (req) => { const c = req.input.snapshot.controls.find((x) => x.label === label); return [{ do: 'press', control: c ? c.id : 'nothing' }, { do: 'say', text: 'Done.' }]; };
</script></body></html>`;

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = any;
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

async function open(colorScheme: 'light' | 'dark' = 'light'): Promise<Page> {
  page = await browser.newPage({ colorScheme });
  page.setDefaultTimeout(4000);
  await page.goto(url);
  return page;
}

describe('a button the app never listed', () => {
  it('asks the person first, and presses it only after a yes', async () => {
    await open();
    const r = await page.evaluate(async () => {
      const w = window as W;
      w.start(w.pressOf('Start next paper'));
      const r = await w.openidiom.ask('Start the next paper');
      return { asked: r.asked, said: r.said, card: w.openidiom.pending, before: [...w.pressed] };
    });
    expect(r.asked).toBe(1);
    expect(r.card.title).toBe('Press "Start next paper"?');
    expect(r.card.detail).toContain('Are you sure?');
    expect(r.said.join(' ')).not.toContain('Done');
    expect(r.before).toEqual([]);
    await page.locator('[data-openidiom-ui]').getByRole('button', { name: r.card.confirmLabel, exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as W).pressed)).toEqual(['start']);
  });

  it('asks for a click, not a word, when the button deletes', async () => {
    await open();
    const card = await page.evaluate(async () => {
      const w = window as W;
      w.start(w.pressOf('Delete all marks'));
      await w.openidiom.ask('Delete all the marks');
      return w.openidiom.pending;
    });
    expect(card).toMatchObject({ clickOnly: true, title: 'Press "Delete all marks"?' });
  });

  it('is not offered when the policy says never, when the page marks it off, or when the app listed it', async () => {
    await open();
    const labels = await page.evaluate(async () => {
      const w = window as W;
      w.start([{ do: 'say', text: 'Hello.' }], { policy: { mode: 'act', never: ['export-marks'] } });
      await w.openidiom.ask('Anything');
      return w.seen[0].map((c: { label: string }) => c.label);
    });
    expect(labels.sort()).toEqual(['Delete all marks', 'Save', 'Start next paper']);
  });

  it("is not offered with unlisted: 'off' or in show mode, and the person hears whose press it is", async () => {
    for (const init of [{ unlisted: 'off' }, { policy: { mode: 'show' } }]) {
      await open();
      const r = await page.evaluate(async (o) => {
        const w = window as W;
        w.start(w.pressOf('Start next paper'), o);
        const r = await w.openidiom.ask('Start the next paper');
        return { said: r.said, pending: w.openidiom.pending, pressed: w.pressed, prompt: w.prompts[0] };
      }, init);
      expect(r.said).toEqual(['I can\u2019t press that for you. It is yours to press.']);
      expect(r.pending).toBeNull();
      expect(r.pressed).toEqual([]);
      expect(r.prompt).not.toContain('button "Start next paper"');
      await page.close();
    }
  });
});

describe('light and dark', () => {
  const ink = (): Promise<string> =>
    page.evaluate(() => {
      const host = [...document.querySelectorAll('[data-openidiom-ui]')].find((h) => h.shadowRoot?.querySelector('.dock'))!;
      return getComputedStyle(host.shadowRoot!.querySelector('.dock')!).getPropertyValue('--sur').trim();
    });

  it('follows the computer until the app says which', async () => {
    for (const [computer, app, want] of [['dark', undefined, '#21211E'], ['light', undefined, '#FFFFFF'], ['light', 'dark', '#21211E'], ['dark', 'light', '#FFFFFF']] as const) {
      await open(computer);
      await page.evaluate((colorScheme) => (window as W).start([], { colorScheme }), app);
      expect(await ink()).toBe(want);
      await page.close();
    }
  });

  it('changes while the page is open', async () => {
    await open('light');
    await page.evaluate(() => (window as W).start([]));
    await page.evaluate(() => (window as W).openidiom.setColorScheme('dark'));
    expect(await ink()).toBe('#21211E');
    await page.evaluate(() => (window as W).openidiom.setColorScheme('auto'));
    expect(await ink()).toBe('#FFFFFF');
  });

  it('draws the orb in the color for dark when the app says dark, on a computer set to light', async () => {
    const red = (): Promise<number> =>
      page.evaluate(() => {
        const host = [...document.querySelectorAll('[data-openidiom-ui]')].find((h) => h.shadowRoot?.querySelector('.dock'))!;
        const c = host.shadowRoot!.querySelector<HTMLCanvasElement>('.orb canvas')!;
        const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i + 3]! > 240) { sum += px[i]!; n++; }
        return n ? Math.round(sum / n) : -1;
      });
    await open('light');
    await page.evaluate(() => (window as W).start([]));
    // Cobalt is #3157EC on light and #95B1FF on dark.
    await expect.poll(red).toBeLessThan(90);
    await page.evaluate(() => (window as W).openidiom.setColorScheme('dark'));
    await expect.poll(red).toBeGreaterThan(120);
  });
});

describe('the color', () => {
  const accent = (): Promise<string> =>
    page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-openidiom-ui]')].map((h) => h.style.getPropertyValue('--openidiom-accent')).find(Boolean)!.trim());
  const start = (init: object = {}): Promise<void> => page.evaluate((init) => (window as W).start([], init), init);
  const settings = async (): Promise<void> => {
    await page.getByRole('button', { name: /^Ask / }).click();
    await page.getByRole('button', { name: 'Settings' }).click();
  };

  it('is cobalt until the app sets one, and a person\'s own pick wins and stays', async () => {
    await open();
    await start();
    expect(await accent()).toBe('#2846C6');
    await page.reload();
    await start({ theme: 'petrol' });
    expect(await accent()).toBe('#194A54');
    await settings();
    await page.getByRole('button', { name: 'Color and ink' }).click();
    await page.getByRole('button', { name: 'Olive theme' }).click();
    expect(await accent()).toBe('#47552A');
    await page.reload();
    await start({ theme: 'petrol' });
    expect(await accent()).toBe('#47552A');
    // Locked: the app's color, whatever was picked before, and nothing to pick.
    await page.reload();
    await start({ theme: 'petrol', features: { themes: false } });
    expect(await accent()).toBe('#194A54');
    await settings();
    await page.getByRole('button', { name: 'Voice options' }).or(page.getByRole('button', { name: 'Trail' })).first().waitFor();
    expect(await page.getByRole('button', { name: 'On-screen ink' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: /^Color/ }).count()).toBe(0);
  });
});

describe('saved views', () => {
  /** Makes and saves a view on a store whose first loads fail, and tells what the store was given. */
  const run = (fails: number, slow = 0): Promise<{ saves: string[][]; loads: number; text: string }> =>
    page.evaluate(async ({ fails, slow }) => {
      const w = window as W;
      const old = { id: 'old1', title: 'Older view', ask: 'x', at: '2026-12-01T00:00:00.000Z', blocks: [{ id: 'b1', kind: 'list', title: 'Papers', columns: ['What'], rows: [{ chunk: 'P1', page: 'papers', lead: 'Papers', print: '', cells: [{ text: 'Papers left' }] }] }] };
      const saves: string[][] = [];
      let loads = 0;
      const store = {
        load: async () => { loads++; if (slow) await new Promise((r) => setTimeout(r, slow)); if (loads <= fails) throw new Error('offline'); return [old]; },
        save: async (list: { title: string }[]) => { saves.push(list.map((s) => s.title)); },
      };
      w.start([{ do: 'slate', title: 'New view', blocks: [{ kind: 'list', title: 'Papers', columns: ['What'], rows: [{ chunk: 'P2', cells: ['987 papers left'] }] }] }], { customViews: { store } });
      await w.openidiom.ask('Put the papers on one page');
      w.openidiom.customViews.save();
      await new Promise((r) => setTimeout(r, slow + 150));
      const text = [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot?.textContent ?? '').join(' ');
      return { saves, loads, text };
    }, { fails, slow });

  it('waits for the older ones before saving a new one', async () => {
    await open();
    const r = await run(0, 400);
    expect(r.saves.length).toBeGreaterThan(0);
    for (const s of r.saves) expect(s).toEqual(['Older view', 'New view']);
  });

  it('loads again when the first load failed, and then saves them all', async () => {
    await open();
    const r = await run(1);
    expect(r.loads).toBe(2);
    expect(r.saves.at(-1)).toEqual(['Older view', 'New view']);
  });

  it('saves nothing over the store when it cannot be read, and says so', async () => {
    await open();
    const r = await run(99);
    expect(r.saves).toEqual([]);
    expect(r.text).toContain('That view could not be saved');
  });

  it('waits for a page that is still drawing before it builds a view, and never shows an empty one', async () => {
    await open();
    const shown = (blankFor: number): Promise<string> =>
      page.evaluate(async (blankFor) => {
        const w = window as W;
        w.openidiom?.destroy();
        const main = document.querySelector('main')!;
        const drawn = main.innerHTML;
        w.start(() => {
          main.innerHTML = '';
          setTimeout(() => { main.innerHTML = drawn; }, blankFor);
          return [{ do: 'slate', title: 'New view', blocks: [{ kind: 'list', title: 'Papers', columns: ['What'], rows: [{ chunk: 'P2', cells: ['987 papers left'] }] }] }];
        }, { customViews: true });
        await w.openidiom.ask('Put the papers on one page');
        return [...document.querySelectorAll('[data-openidiom-ui]')].map((h) => h.shadowRoot?.textContent ?? '').join(' ');
      }, blankFor);
    expect(await shown(250)).toContain('987 papers left');
    const never = await shown(3000);
    expect(never).toContain('came out empty');
    expect(never).not.toContain('Draft view');
  });
});

describe('the right passage', () => {
  it('marks the words where they were read, after going to a page that was only read beforehand', async () => {
    await open();
    const r = await page.evaluate(async () => {
      const w = window as W;
      w.start([{ do: 'highlight', chunk: 'T2', quote: '15' }, { do: 'say', text: 'Dr. Rao has 15 papers.' }]);
      const r = await w.openidiom.ask('How many papers does Dr. Rao have?');
      const marked = [...(CSS as W).highlights.values()].flatMap((h: Iterable<Range>) => [...h]).map((g) => g.startContainer.parentElement?.closest('p')?.id);
      return { said: r.said, marked: [...new Set(marked)] };
    });
    expect(r).toEqual({ said: ['Dr. Rao has 15 papers.'], marked: ['t2'] });
  });

  it('finds the source of a passage on a page that was only read beforehand', async () => {
    await open();
    expect(
      await page.evaluate(async () => {
        const w = window as W;
        w.start([]);
        await w.openidiom.adapter.snapshot();
        await w.openidiom.adapter.go('team');
        return w.openidiom.adapter.reveal('T2');
      }),
    ).toBe(true);
  });
});
