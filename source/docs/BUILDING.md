# Building Open Idiom

Read docs/ARCHITECTURE.md and packages/sdk/src/types.ts first. They are the contract.

## Set up
You need Node 20 or later. Run `npm ci`, then `npx playwright install chromium` for the browser tests.

## Ground rules
- Tests make no calls to outside services. They talk to servers started on 127.0.0.1 with port 0. No remote fonts, scripts or images anywhere.
- Never write a real API key, token, person's name or email. Tests use obviously fake values such as `test-key`.
- TypeScript strict. Zero runtime dependencies in the engine and the browser layer (only `providers/anthropic.ts` and the server may import `@anthropic-ai/sdk`). Relative imports carry no file extension. Comments only where the reason is not obvious.
- Everything a person reads: plain words, lead with the conclusion, no em dashes. Model and page text is always set with `textContent`, never `innerHTML`.

## Checks
- Type check: `npx tsc --noEmit -p tsconfig.json`.
- Tests: `npx vitest run`, or name the files you changed. Browser tests drive headless Chromium through Playwright from a vitest test.
- Evals: `npm run eval`.
- `packages/sdk/test/docs.test.ts` fails when an option, a member, a setting, a policy key or a flag is in the code and in no guide. Write the guide, and add a new feature to [FEATURES.md](FEATURES.md).

## Build outputs and ports
- `node scripts/build-sdk.mjs` writes `packages/sdk/dist/openidiom.js` (IIFE, global `OpenIdiom`, engine + web layer + fetch-based providers, no Anthropic SDK), `openidiom.esm.js` and `openidiom-engine.esm.js`.
- The same build writes `tinyasr-worker.js` and `tinyasr-audio.js`. The skill build copies both into its assets. Models stay out of the package. To try real speech, follow [TinyASR](SDK.md#tinyasr) and copy the two scripts from `packages/sdk/dist/`.
- `node scripts/build-server.mjs` writes `packages/server/dist/openidiom-server.mjs`; run it with `node packages/server/dist/openidiom-server.mjs` (default `127.0.0.1:8787`).
- `node scripts/build-extension.mjs` writes the unpacked extension to `apps/extension/dist/`.
- `node scripts/build-try.mjs` writes `apps/try/dist/` (the bookmarklet and its page); `npm run serve` serves it on `127.0.0.1:4175`.
- `node scripts/build-host.mjs` writes `dist/host/` (the server plus the landing page, sample CRM, try page and skill page under one folder); the root `Dockerfile` runs it. See "The hosted demo image" below.
- `node scripts/build-site.mjs` writes `apps/site/dist/`: the Home page (`home.html`, `home.css`, `home/`) as `index.html`, and the earlier, longer landing page as `classic.html`. The Home page shows the sample app from `crm/` in a frame, so that part is empty unless a server also serves the sample app there, as the host build does. `node scripts/build-sample.mjs` writes `apps/sample-crm/dist/`.
- `node scripts/build.mjs skill` copies the built SDK and server into `skills/openidiom/assets` and builds the eval kit and the browser check there. Those copies are committed.
- `node scripts/build-public.mjs` writes `dist/public/`, everything the public repository `openidiom/openidiom` holds: the skill, the SDK as an installable package with its types, the guides from `docs/`, and every committed file of this source in `source/`. It stops if one of those looks like a key or a private link. Its README and `package.json` live in `public/`. After a change, copy `dist/public` over a clone and push.
- Each `dist/` is git-ignored and must work when opened on its own.

## The hosted demo image

The root `Dockerfile` builds a second image that carries the server and the pages together, so one address is enough to show Open Idiom to someone:

| Path | What is there |
|---|---|
| `/` | The landing page |
| `/crm/` | The sample CRM (Northbeam) |
| `/try/` | The try page, and `openidiom-bookmarklet.js`, which the bookmark loads onto other sites |
| `/mcp` | The Claude connector, with Northbeam and the reading page |
| `/v1/plan`, `/v1/register`, `/v1/allowance`, `/healthz` | The server |
| `/v1/shares`, `/view/<id>` | Links to custom views, once `OPENIDIOM_SHARES=true` is set |

```sh
node scripts/build-host.mjs                                               # dist/host
OPENIDIOM_STATIC_DIR=dist/host/public node dist/host/openidiom-server.mjs         # on this machine
docker build -t openidiom-host .                                              # or as an image
```

The host builds this image straight from the repo, so nothing has to be built first. `railway.json` points Railway at the Dockerfile and at `GET /healthz`.

What this image sets, because the address is public and the bookmarklet runs on other sites:

- `OPENIDIOM_ALLOWED_ORIGINS=*`: any page may call.
- `OPENIDIOM_ALLOWANCE_ENABLED=true`: a model call needs a free allowance token, so nobody gets plans on the owner's key without being counted. The bookmark and the sample CRM register for a token by themselves, with a random id.
- `OPENIDIOM_DAILY_USD_CAP=2`: the whole service stops at 2 US dollars a day. Change it in the host's settings.

Add `OPENIDIOM_TRUST_PROXY=true` in the host's settings when the host puts a proxy in front (Railway does). The pages work with no key: the sample CRM has its scripted demo and the bookmarklet its keyword matcher. `GET /healthz` answers `{"ok":true,"model":false}`, and asks get a 503 `not_configured`, until the owner adds `ANTHROPIC_API_KEY`, and the try page picks the model only once that says `true`.

Sharing is off in this image. Turn it on in the host's settings with `OPENIDIOM_SHARES=true`, after a volume is attached at `/data`: without one, every link stops working at the next deploy.

Without a volume at `/data`, counts and the token secret start again on each deploy. Pages get a new token by themselves when that happens.

Only `GET` and `HEAD` for paths the server does not own are answered from the folder. Nothing outside it is served, and no file or folder whose name starts with a dot.
