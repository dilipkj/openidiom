/** The recipes in the skill's artifact guide, run as written: the page with its own prompt box, and the provider wrapper. */
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Provider } from '../src/types';

const at = (path: string) => new URL(`../../../${path}`, import.meta.url);
let guide = '';
let browser: Browser;

beforeAll(async () => {
  guide = await readFile(at('skills/openidiom/references/artifact.md'), 'utf8');
  browser = await chromium.launch();
});
afterAll(() => browser?.close());

describe('a page with a prompt box of its own', () => {
  async function open(): Promise<Page> {
    const recipe = /```html\n([\s\S]*?)```/.exec(guide.slice(guide.indexOf('## 8.')))![1]!;
    const engine = await readFile(at('packages/sdk/dist/openidiom-engine.js'), 'utf8');
    const app = `
      const passage = (p) => ({ id: p.dataset.openidiomPassage, text: p.textContent });
      const pages = [{ id: 'deals', name: 'Deals' }, { id: 'reports', name: 'Reports' }];
      const show = (id) => document.querySelectorAll('section').forEach((s) => { s.hidden = s.id !== id; });
      const current = () => document.querySelector('section:not([hidden])').id;
      const go = show;
      const read = (id) => [...document.querySelectorAll('#' + id + ' p')].map(passage);
      const controls = [];
      const POLICY_TEXT = 'version: 1\\nnever_read: [reports]';
      const asked = [], sent = [];
      const sendLetter = (l) => { sent.push(l.to); return 'sent to ' + l.to; };
      const myAssistant = { ask: (q) => { asked.push(q); } };
      const provider = { id: 'test', host: 'test.example', model: 'test', async plan(req, call) {
        call.onText(req.input.ask.includes('Acme')
          ? '{"do":"highlight","chunk":"D1","quote":"$48,000"}\\n{"do":"say","text":"Acme is worth $48,000."}\\n'
          : '{"do":"say","text":"The pages do not say."}\\n');
        return { stop: 'end' };
      } };`;
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(`<!doctype html><main><section id="deals"><p data-openidiom-passage="D1">Acme renewal. $48,000.</p></section>
      <section id="reports" hidden><p data-openidiom-passage="R1">Win rate 40%.</p></section></main>
      <script>${app}</script>${recipe.replace('<script src="openidiom-engine.js"></script>', () => `<script>${engine}</script>`)}`);
    expect(errors).toEqual([]);
    return page;
  }
  const ask = async (page: Page, text: string) => {
    await page.fill('input[name=q]', text);
    await page.keyboard.press('Enter');
  };

  it('points at an answer, and hands over what the pages do not answer without a word', async () => {
    const page = await open();
    await ask(page, 'What is Acme worth?');
    await expect.poll(() => page.textContent('#line')).toBe('Acme is worth $48,000.');
    await ask(page, 'Who should I call first?');
    await expect.poll(() => page.evaluate('asked')).toEqual(['Who should I call first?']);
    expect(await page.textContent('#line')).toBe('Acme is worth $48,000.');
    await ask(page, 'Open reports');
    await expect.poll(() => page.textContent('#line')).toBe('Reports is off limits here.');
    await page.close();
  });

  it('holds the assistant\'s own tool until the person presses the button', async () => {
    const page = await open();
    const call = 'window.answer = null; myAssistant.sendLetter({ to: "Dana", amount: "$48,000" }).then((a) => { window.answer = a; }); 0';
    await page.evaluate(call);
    // Focus is on Decline. A yes sent through the form does not approve.
    await page.evaluate('document.querySelector("input[name=q]").value = "yes"; document.getElementById("ask").requestSubmit(); 0');
    await page.waitForTimeout(100);
    expect(await page.evaluate('sent')).toEqual([]);
    expect(await page.evaluate('window.answer')).toBeNull();
    await page.locator('input[name=q]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.answer')).toBe('sent to Dana');

    await page.evaluate(call);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.answer')).toBe('Not sent: declined.');
    expect(await page.evaluate('sent')).toEqual(['Dana']);
    await page.close();
  });
});

describe('the provider wrapper', () => {
  type Sample = (input: string, opts: { onText(u: { text?: string; delta?: string }): void }) => Promise<{ text: string; truncated: boolean }>;
  const A = '{"do":"go","page":"deals"}\n';
  const B = '{"do":"say","text":"Here."}';

  async function run(sample: Sample): Promise<string> {
    const code = /```js\n([\s\S]*?)```/.exec(guide.slice(guide.indexOf('## 2.')))![1]!;
    const make = new Function('OpenIdiom', `${code}\nreturn claudeArtifact;`)({}) as (s: Sample) => Provider;
    let got = '';
    const result = await make(sample).plan({ prompt: { system: 's', user: 'u' } } as never, { signal: new AbortController().signal, onText: (t: string) => { got += t; } } as never);
    expect(result.stop).toBe('end');
    return got;
  }
  const answers = (got: string) => got.split('\n').filter((l) => l.startsWith('{'));

  it('sends the end of an answer that was not streamed', async () => {
    expect(await run(async (_, o) => (o.onText({ delta: A }), { text: A + B, truncated: false }))).toBe(A + B);
    expect(await run(async () => ({ text: A + B, truncated: false }))).toBe(`\n${A}${B}`);
  });
  it('sends nothing twice, and gets past a word that comes before the answer', async () => {
    expect(await run(async (_, o) => (o.onText({ delta: A }), o.onText({ delta: B }), { text: A + B, truncated: false }))).toBe(A + B);
    expect(answers(await run(async (_, o) => (o.onText({ text: 'Thinking...' }), o.onText({ text: A }), { text: A + B, truncated: false })))).toEqual([A.trim(), B]);
  });
});
