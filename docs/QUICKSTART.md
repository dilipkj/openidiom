# Quickstart: the Open Idiom SDK in about ten minutes

By the end, your web app has the Open Idiom bar. A person asks by typing, talking or pointing. Open Idiom opens the right page, highlights the answer in your app's own words and says one short line, and an approval card guards your save button. The first two steps need no key.

You need Node 20 or later. Use a branch or a test copy of your app with made-up data.

**Would you rather have your agent do it?** Paste `Read https://raw.githubusercontent.com/openidiom/openidiom/main/docs/SETUP.md and add Open Idiom to this app. Then show me it working.` into it.

## 1. Install it

```bash
npm install openidiom
```

This is a preview. Your code imports it as `openidiom`, with its types:

| Import | What it is |
|---|---|
| `openidiom/web` | The SDK for a page: `init`, `auto`, the bar, voice and highlights |
| `openidiom/providers` | The model providers |
| `openidiom/server` | The handler that holds your model key, for your own server |
| `openidiom/agent` | For the assistant your app already has, such as CopilotKit |
| `openidiom/claude` | For a page that runs inside a Claude chat |
| `openidiom` | The engine alone, with no page, for tests |

To get a newer version later, run the same command again.

**No build step?** Download [openidiom.js](https://raw.githubusercontent.com/openidiom/openidiom/main/skills/openidiom/assets/openidiom.js), put it next to your page and load it with `<script src="openidiom.js"></script>`. Everything below is then on the global `OpenIdiom`.

## 2. See it on your app, with no key

```js
import * as OpenIdiom from 'openidiom/web';

OpenIdiom.auto();
```

`auto` reads the page and finds your links, fields and buttons itself. With no model it answers with a simple keyword matcher, so ask with words that are on the page. Type an ask, or hold Alt+S (⌥S on a Mac) and talk, in a browser that has speech recognition.

It runs in the browser only. In React, start it once near the top of the app, and stop it on the way out:

```jsx
import { useEffect } from 'react';
import * as OpenIdiom from 'openidiom/web';

export function OpenIdiomBar() {
  useEffect(() => {
    const openidiom = OpenIdiom.auto();
    return () => openidiom.destroy();
  }, []);
  return null;
}
```

In Next.js, put `'use client'` at the top of that file.

See that it works, with your app running:

```bash
npx openidiom-check http://localhost:5173
```

It opens your app in the Chrome you already have, asks about a sentence on the page and checks that the words are marked and on screen. [More on the check](SDK.md#check-your-app).

## 3. Real answers through a server of your own

The page never holds your model key. It sends the ask to a small server, which builds the prompt, calls the model with its own key and checks every line before passing it on.

On your machine, in a second terminal, with your own key and your app's own address:

```bash
export ANTHROPIC_API_KEY=your-key
OPENIDIOM_ALLOWED_ORIGINS=http://localhost:5173 npx openidiom-server
```

It listens on `127.0.0.1:8787` and uses `claude-haiku-5-5` unless `OPENIDIOM_MODEL` says otherwise. Then, in your app:

```js
OpenIdiom.auto({
  provider: OpenIdiom.proxy({ url: 'http://127.0.0.1:8787' }),
  policy: { model_hosts: ['127.0.0.1:8787'] },   // page text can go here and nowhere else
});
```

For production, mount the handler inside your own app, behind your own sign-in. [SERVER.md](SERVER.md#inside-your-own-app) shows it for Express and for anything that takes a web `Request`. The same page covers Gemini and other models in place of Claude.

## 4. Declare your app

`auto` is a guess at your app. `init` is the full integration: you name the pages and controls, and you decide what waits for a say-so.

Put `data-openidiom-passage` on the elements that hold answers:

```html
<p data-openidiom-passage="D1">The renewal quote is $48,000 for 120 seats on a one year term.</p>
<p data-openidiom-passage="D2">A 5% discount applies if Acme signs before January 15.</p>
```

Ids are a page prefix plus a number (`D1`, `D2` on Deals). Keep them stable: a new passage takes the next unused id, and nothing is renumbered. Pages without marks still work: Open Idiom reads `[data-openidiom-read]` or `main` and numbers the text itself. Anything under `[data-private]` or `[data-openidiom="off"]` is never read.

```js
const openidiom = OpenIdiom.init({
  app: 'a CRM for a small sales team',                 // one line about your app
  pages: [
    { id: 'deals', name: 'Deals', about: 'Open deals with amount, stage and close date.', aliases: ['pipeline'], prefix: 'D' },
    { id: 'reports', name: 'Reports', about: 'Win rate and forecast.', prefix: 'R' },
  ],
  current: () => router.currentPageId(),               // your router: the page on screen
  go: (id) => router.navigate(id),                     // your router: open a page
  controls: [
    { id: 'deal-close-date', page: 'deals', kind: 'field', label: 'Close date',
      about: 'When the deal should close.', risk: 'runs', el: '#close-date' },
    { id: 'deal-save', page: 'deals', kind: 'button', label: 'Save deal',
      about: 'Saves the deal.', intent: 'change', risk: 'asks', el: '#save-deal' },
  ],
  provider: OpenIdiom.proxy({ url: 'http://127.0.0.1:8787' }),
});
```

`risk` is the decision that matters most. `runs` is for reversible, local things: filters, sorting, filling a field. `asks` is for anything that saves, sends or deletes: a press opens an approval card and nothing else. `clickOnly` is for money and anything hard to undo: a spoken or typed yes is refused.

With no key yet, use a scripted model in place of the provider. It answers what you write, and it goes through the same checks:

```js
provider: OpenIdiom.mock((req) => /discount/i.test(req.input.ask)
  ? ['{"do":"go","page":"deals"}',
     '{"do":"highlight","chunk":"D2","quote":"A 5% discount applies if Acme signs before January 15."}',
     '{"do":"say","text":"Acme must sign before January 15 to get the discount."}']
  : ['{"do":"say","text":"This demo script only knows the discount question."}']),
```

## 5. Try it

- Type "when does the discount end". Open Idiom opens Deals, marks the sentence, and says the line.
- Type "open reports" or "scroll down". These run at once, with no model.
- Press the pointing button beside the microphone, or rest the pointer on a figure while you hold the talk key, and ask "what does this mean?"
- Ask it to change the close date and save. It fills the field, then stops at the approval card, and nothing is saved until you click.
- Ask something the pages cannot answer. Open Idiom should say so and highlight nothing.

## 6. Let people make their own pages

Add `customViews: true` and a `read(id)` that gives Open Idiom the text of pages that are not on screen. People can then ask for a custom view, such as "put every payment and date in one place", change it by asking, and save it. This one needs a real model. See [Custom views](SDK.md#custom-views).

They can also write [notes](SDK.md#notes) beside the rows and send them together. To let them [share a view](SDK.md#sharing-a-view) by private link, run the server with `OPENIDIOM_SHARES=true` and name it: `customViews: { share: { endpoint: 'http://127.0.0.1:8787' } }`.

## 7. Set the rules

Copy the policy file into your app. As written it changes nothing: every value is the default, with a comment saying what it does. Edit it (pages never to read, controls never to touch, the model hosts allowed), then check it:

```bash
cp node_modules/openidiom/skills/openidiom/assets/openidiom.policy.yaml .
npx openidiom-check-policy openidiom.policy.yaml
```

Pass the file's text to `OpenIdiom.init` as `policy`, loaded however your bundler imports text (for example `?raw` in Vite). A policy that does not parse is never half applied.

## 8. Measure it

```bash
npx openidiom-eval
```

This runs the kit's 66 sample asks with a stand-in model and no key. To test your own app, copy `my-app.asks.json` and `my-app.fixture.json` from `node_modules/openidiom/skills/openidiom/assets/evals`, fill them in, and pass the asks file with `--asks`. [The testing guide](../skills/openidiom/references/testing.md) explains each field.

## Next

- [FEATURES.md](FEATURES.md): everything Open Idiom does, and how to turn it on.
- [SDK.md](SDK.md): every option, the handle, the events and custom UIs.
- [POLICY.md](POLICY.md): every rule and its default.
- [PROVIDERS.md](PROVIDERS.md): Claude, Gemini, OpenAI-compatible and on-device models.
- [SERVER.md](SERVER.md): running the server, or mounting it in your app.
- [MANAGE.md](MANAGE.md): looking after it: the rules, the settings and what people asked.
- [SECURITY.md](SECURITY.md): what Open Idiom protects against, what it does not, and what leaves the device.
