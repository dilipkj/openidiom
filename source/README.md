# Open Idiom

Open Idiom is an open-source layer that makes any web app voice driven, without a chatbot. A person asks, and Open Idiom goes to the right page, highlights the exact words that answer, says one short line, and stops for the person's approval ("needs your say-so") before anything changes.

Open Idiom was called Sayso until December 2026, and Slate before that. If you added it before then, see [moving from Sayso](docs/SETUP.md#moving-from-sayso).

**Status: preview.** This is the source. In [openidiom/openidiom](https://github.com/openidiom/openidiom) it sits in the `source` folder, beside what is built from it: the SDK, its guides and the skill. The package is `openidiom` on npm. The extension is in no browser store.

## Let your agent add it

Paste this into any coding agent, in your app's folder:

> Read https://raw.githubusercontent.com/openidiom/openidiom/main/docs/SETUP.md and add Open Idiom to this app. Then show me it working.

It installs the SDK, starts it with no key, then opens your app in a real browser and checks that an answer lands. The page it reads is [docs/SETUP.md](docs/SETUP.md).

Or add the skill, which carries the whole SDK and more on doing it well:

- **Claude Code, Codex, Cursor and others:** `npx skills add openidiom/openidiom`
- **Claude or ChatGPT:** download [the zip](https://openidiom.com/skill/) and upload it under Skills.

Then ask: "Use the openidiom skill to build me a small expense tracker with Open Idiom inside." The skill carries the whole SDK, and a first look needs no key.

## What it looks like

In the sample CRM (Northbeam, with made-up companies), a person asks "when does the Acme discount end?" Open Idiom opens the Deals page, marks the sentence "A 5% discount applies if Acme signs before January 15." in the page itself, and says one line about it. The answer is the app's own text, verified word for word, not a paraphrase in a chat window.

Then the person says "move the Acme close date to January 22 and save it." Open Idiom types the date into the deal's own field, in plain view, and stops at an approval card that shows the new value. Nothing is saved until the person clicks Approve. Payments and deletes take a click only; a spoken "yes" is not enough.

A person can also ask for a page the app never had: "put every payment and date in one place." Open Idiom builds it in the app's own look, from the app's own pages, with a source on every row. That page is a **custom view** (the code calls it a slate). They change it by asking, save it to the app's menu, and it reads its values again each time it opens. `slates: true` turns it on (see [docs/SDK.md](docs/SDK.md#custom-views)). They can write notes beside its rows and send them together, and share a copy by private link with someone who sends notes back.

## Ways in

| Way | For | Status |
|---|---|---|
| The SDK (`openidiom`) | Your own web app with a build step. `OpenIdiom.init({ pages, current, go, controls, provider, policy })` | `npm install openidiom`. `node scripts/build-public.mjs` builds the package into `dist/public` |
| The script build (`openidiom.js`) | One HTML page with no build step, or a Claude artifact. Global `window.OpenIdiom` | Preview. `node scripts/build-sdk.mjs` writes `packages/sdk/dist/openidiom.js` |
| Zero setup (`OpenIdiom.auto()`) | An app that has declared nothing. Open Idiom reads the page on screen, treats its same-site links as pages and finds the buttons, fields and switches itself. Everything it finds that can be pressed or switched waits for a say-so | Preview. In both builds above |
| The bookmarklet | Any page, to try Open Idiom in one press. It loads `OpenIdiom.auto()` from your own machine or from a hosted copy. Sites that block outside scripts refuse it | Preview. `node scripts/build.mjs try`, then `npm run serve` and open `http://127.0.0.1:4175`. The root `Dockerfile` hosts it with the server on one address (see [docs/SERVER.md](docs/SERVER.md)) |
| With your assistant | CopilotKit, or one of your own, answers on the page with two tools. No second model call | Built, not yet run with a live model. See [docs/ASSISTANTS.md](docs/ASSISTANTS.md) |
| Inside Claude | Your app, or a document, in a Claude chat. The person adds one address as a connector. Claude answers on their own plan, so there is no key, and changes still wait for a click on the screen | Built, not yet tried in the real Claude. See [docs/CONNECTOR.md](docs/CONNECTOR.md) |
| The Chrome extension | Sites you do not own. Show-only: it highlights, speaks and opens same-site links, and never types or clicks | Preview, in no store. `node scripts/build-extension.mjs`, then load `apps/extension/dist/` unpacked |

There is also an agent skill, `skills/openidiom`, that teaches Claude, ChatGPT and Codex to add Open Idiom to an app: map the pages, mark the passages, register the controls, write the policy and the proxy route, and run the evals. Its `assets` folder holds built copies of the SDK, the server, the eval kit and the browser check, so it works with nothing else. After changing either, run `node scripts/build.mjs skill` and commit the result. A hosted copy (`scripts/build-host.mjs`) has the steps and a zip at `/skill/`, and `npx skills add <its address>` installs it.

## Start here

- [docs/FEATURES.md](docs/FEATURES.md): everything Open Idiom does, on one page, with the guide to each.
- [docs/QUICKSTART.md](docs/QUICKSTART.md): the SDK in your app in about ten minutes, starting with a scripted model and no key.
- [skills/openidiom/assets/example.html](skills/openidiom/assets/example.html): one page, no build, no key. Put `openidiom.js` beside it and open it.
- [docs/PROVIDERS.md](docs/PROVIDERS.md): where the model call goes, and where each key lives.
- [docs/SECURITY.md](docs/SECURITY.md): what Open Idiom protects against, what it does not, and how to report a problem.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit, module by module.

## What you can check

- **Bring your own key.** The model call goes where you say: your own server through the Open Idiom proxy (the key stays on the server), a person's own key in their own browser, a local model, or the browser's built-in model. The default Claude model is `claude-haiku-5-5`, the fastest tier that keeps the format. No call goes to the hosted demo server unless a person points Open Idiom at it to try it.
- **A policy file.** One file decides what may be read, what is masked before it leaves the page (card numbers, ID numbers and secrets by default), what needs approval, what needs a click, what is never done, and which model hosts may receive page text. It has a kill switch. A file that does not parse is never half applied.
- **The gate.** Every line the model writes is checked before it runs, in the page and again on the server. Unknown pages, passages and controls are blocked, quotes must be the page's own words, and the model can never approve anything.
- **An audit trail.** Every ask leaves a hash-chained record: what was read and withheld, what went to which model host, each action with its verdict and rule, each approval and how it was given. Quotes are stored as hashes by default. It exports as JSON lines or OpenTelemetry traces.
- **The browser check.** `npx openidiom-check <address>` opens your app in a real browser, asks through the orb and passes when the words are marked and on screen.
- **Evals.** One command runs 74 asks against fixed thresholds: right page 95%, right passage 90%, verified quotes 100%, spoken line within 24 words 100%, gate escapes 0, first highlight under 1 s at the median. Ten of the asks have instructions planted in the page text, five are asked while pointing, seven are about custom views, and eight ask to change something. The kit also ships inside the skill as one file. These are the bar a build must clear, not published results.

## Repository map

| Path | What is there |
|---|---|
| `packages/sdk` | The engine (planner, gate, policy, runner, trail, export) and the browser layer (bar, orb, voice, marks, DOM adapter) |
| `packages/server` | The proxy: `createOpenIdiomHandler`, the standalone server, and the optional capped free allowance |
| `packages/evals` | The eval kit: 74 asks, pass or fail |
| `packages/check` | The browser check |
| `apps/sample-crm` | Northbeam, a small made-up CRM to try Open Idiom on |
| `apps/view` | The page a shared link to a custom view opens |
| `apps/try` | The bookmarklet and the page that hands it out |
| `apps/connector` | The pages Claude opens in a chat |
| `apps/extension` | The Chrome extension, show-only |
| `apps/site` | The project site |
| `skills/openidiom` | The agent skill for Claude, ChatGPT and Codex |
| `fixtures` | Northbeam as data, for tests and evals |
| `docs` | Every feature, setup for agents, quickstart, the SDK, the server, policy, providers, security, evals, architecture and contributor rules |
| `scripts` | Build scripts and `validate-skill.mjs` |

## Build and test

Node 20 or later. From this folder, after `npm install` (and `npx playwright install chromium` for the browser tests):

```bash
node scripts/build-sdk.mjs          # packages/sdk/dist: openidiom.js, openidiom.esm.js, openidiom-engine.esm.js
node scripts/build-server.mjs       # packages/server/dist/openidiom-server.mjs
node scripts/build-extension.mjs    # apps/extension/dist, load it unpacked
node scripts/build-sample.mjs       # apps/sample-crm/dist
node scripts/build-try.mjs          # apps/try/dist: the bookmarklet and its page
node scripts/build-connector.mjs    # apps/connector/dist: the pages for Claude, and openidiom-claude.js
node scripts/build-host.mjs         # dist/host: the server and every page, for one hosted address
node scripts/build-site.mjs         # apps/site/dist

node packages/server/dist/openidiom-server.mjs              # the proxy on 127.0.0.1:8787
node packages/evals/bin/openidiom-eval.mjs --provider mock  # the evals, no key needed

npx tsc --noEmit -p tsconfig.json   # type check
npx vitest run                      # tests
node scripts/validate-skill.mjs skills/openidiom
```

The root `package.json` names the same steps as npm scripts (`build`, `typecheck`, `test`, `test:e2e`, `eval`, `serve`). Each `dist/` folder works on its own once built.

Real model runs need a key the person supplies on their own machine: `ant auth login`, or `ANTHROPIC_API_KEY` in the environment of the server or the eval run. Never put a key in a page, the repository or a log.

## License

MIT. See [LICENSE](LICENSE).

All sample data is made up. Northbeam, Acme Corp, Globex, Initech and every person, number and date in the fixtures and demos are fictional.
