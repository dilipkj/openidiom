# Open Idiom: the SDK and the skill

With Open Idiom, you ask an app by typing, talking or pointing at something. It opens the right page, highlights the answer where it is written and says one short line. Before anything is sent, saved, paid or deleted, it waits for your say-so. You can also ask for a page the app never had, such as "put every payment and date in one place", and keep it.

Open Idiom was called Sayso until December 2026, and Slate before that. If you added it before then, see [moving from Sayso](docs/SETUP.md#moving-from-sayso).

[Try the sample app](https://openidiom.com/crm/) · [What Open Idiom is](https://openidiom.com/)

**The shortest way:** paste this into your coding agent, in your app's folder.

```
Read https://raw.githubusercontent.com/openidiom/openidiom/main/docs/SETUP.md and add Open Idiom to this app. Then show me it working.
```

It installs Open Idiom, starts it with no key, then opens your app in a real browser and checks that an answer lands. [This is the page it reads.](docs/SETUP.md)

Or do it one of these two ways. Both use the same SDK.

| | Good for |
|---|---|
| [**The SDK**](#the-sdk) | You write the code. One install, then one line to see it on your app |
| [**The skill**](#the-skill) | Claude, Codex, ChatGPT or another agent writes it for you |

## The SDK

```
npm install openidiom
```

```js
import * as OpenIdiom from 'openidiom/web';

OpenIdiom.auto();
```

That puts the Open Idiom bar on your app. It finds your links, fields and buttons itself, and needs no key: a simple keyword matcher answers. Every button it finds waits for a say-so.

For real answers, run the small server that comes with it, with your own key, and point the page at it. The key never goes in the page:

```
export ANTHROPIC_API_KEY=your-key
OPENIDIOM_ALLOWED_ORIGINS=http://localhost:5173 npx openidiom-server
```

```js
OpenIdiom.auto({
  provider: OpenIdiom.proxy({ url: 'http://127.0.0.1:8787' }),
  policy: { model_hosts: ['127.0.0.1:8787'] },
});
```

**[The quickstart](docs/QUICKSTART.md)** goes on from there in about ten minutes: React and Next.js, a page with no build step, naming your own pages and controls, custom views and the rules. **[Every feature](docs/FEATURES.md)** is on one page, with how to turn it on. Then:
[every option](docs/SDK.md) ·
[the policy](docs/POLICY.md) ·
[models](docs/PROVIDERS.md) ·
[the server](docs/SERVER.md) ·
[security](docs/SECURITY.md) ·
[with your own assistant](docs/ASSISTANTS.md) ·
[inside Claude](docs/CONNECTOR.md)

## The skill

**Claude Code, Codex, Cursor and other coding agents**

```
npx skills add openidiom/openidiom
```

If you added it before, run the same command again to get the new version.

**Claude and ChatGPT apps**

Download [the zip](https://openidiom.com/skill/openidiom.zip) and upload it under Skills. The steps for each app are on [this page](https://openidiom.com/skill/).

**Then ask**

> Use the openidiom skill to add Open Idiom to this app. Start with the no-key version so I can try it.

> Use the openidiom skill to build me a small expense tracker with Open Idiom inside.

## Test it in your own app

Use a branch or a test copy with made-up data. Steps 1 and 5 work with no key. The others need a model, or a scripted one you or your agent can write. This is a preview, and it has been tested mostly with stand-in models, so your run with a real one is useful news.

1. **Find something.** Ask for a fact on another page. Open Idiom should open that page and mark the exact words.
2. **Point at something.** Press the pointing button, or rest the pointer on a figure while you hold the talk key (Alt+S, or ⌥S on a Mac), and ask "what does this mean?"
3. **Change something.** Ask it to fill a field and save. It should stop at a card, and nothing should be saved until you approve.
4. **Ask for a custom view.** "Put every date and amount in one place", then "make these cards". Press Add a note, click a row, write on it and send. These need a model and `customViews: true` in the options.
5. **Ask for something that is not there.** It should say so and highlight nothing.

See that it lands, in a real browser, with pictures. No key, and nothing to download:

```
npx openidiom-check http://localhost:5173
```

Then measure it. The eval kit runs its 74 sample asks with a stand-in model and no key:

```
npx openidiom-eval                               # with the SDK installed
node skills/openidiom/assets/openidiom-eval.mjs      # or from the skill's folder
```

To test your own app, [write a few asks for it](skills/openidiom/references/testing.md), or tell your agent:

> Write Open Idiom evals for this app with made-up data, run them, and tell me what failed.

**Tell me what happened.** [Open an issue](https://github.com/openidiom/openidiom/issues/new) with what you asked, what you expected, what it did, and your browser and model. Leave out keys and real customer data.

## Change it, or check it yourself

Everything here is built from the code in [`source/`](source/README.md). To build it and run the tests:

```
cd source
npm install
npx playwright install chromium
node scripts/build.mjs
npx vitest run
```

The tests and the evals need no key. Start with [how the pieces fit](source/docs/ARCHITECTURE.md), then [how to build it](source/docs/BUILDING.md).

## What is here

| Path | What it is |
|---|---|
| `sdk/` | The SDK as `openidiom`, with its types |
| `docs/` | The guides |
| [`source/`](source/README.md) | All the source: the SDK, the server, the evals, the browser check, the sample app, the Chrome extension, the site and the tests |
| `skills/openidiom/SKILL.md` | The instructions your agent follows |
| `skills/openidiom/references/` | Details on the SDK, the policy file, model providers, Claude artifacts and testing |
| `skills/openidiom/assets/openidiom.js` | The whole SDK in one file, for a page with no build step |
| `skills/openidiom/assets/openidiom-server.mjs` | The server that holds a model key, in one file |
| `skills/openidiom/assets/openidiom-check.mjs` | The browser check, in one file |
| `skills/openidiom/assets/openidiom-eval.mjs` | The eval kit, in one file |
| `skills/openidiom/assets/evals/` | Its sample asks, and two small files to copy for your own app |
| `skills/openidiom/assets/example.html` | A page to open and try, with no key |
| `skills/openidiom/scripts/check-policy.mjs` | Checks a policy file |

This is a preview and an open-source design experiment. MIT licensed.
