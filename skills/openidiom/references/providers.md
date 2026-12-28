# Providers reference

Bring your own key: the model call goes where the team says. Two names are used throughout: **your proxy** is the server you run with your key, and the **hosted demo server** is the one behind Open Idiom's own site, which gives visitors a few free asks a day to try it. Never point an app at the hosted demo server.

## Contents

1. Choosing a provider
2. Where each key lives and what leaves the device
3. Each provider
4. Claude specifics
5. The proxy server
6. The proxy wire format
7. The free allowance
8. Errors and what the person hears
9. Writing your own provider

## 1. Choosing a provider

| Situation | Provider |
|---|---|
| An app used by many people, with a team key | `proxy({ url })` to your own server running `createOpenIdiomHandler` |
| A person's own key in their own browser | `anthropic({ apiKey, browser: true })`, `openaiCompatible(...)` or `gemini(...)` |
| A local model | `openaiCompatible({ baseURL: 'http://localhost:11434/v1', model })` for Ollama; LM Studio, LiteLLM and vLLM work the same way |
| No network at all | `onDevice()`, Chrome's built-in model, experimental |
| A Claude artifact | A wrapper around the artifact's own model ([artifact.md](artifact.md)) |
| Tests, evals, demos | `mock(script)`, or `provider: null` for the offline keyword matcher |

`provider` may also be a function that picks one per ask (or returns a promise of one), for example the person's own key when set, else the proxy.

## 2. Where each key lives and what leaves the device

| Provider | Key | What leaves the device, and to where |
|---|---|---|
| `proxy` | On your server, in its environment. The page holds at most a session or allowance token | The structured ask (`PlanInput`): the ask, the filtered and masked snapshot (page map, passages, controls with current values, on-screen ids, selection), the last three turns, hop, role, date. It goes to your server, which sends a prompt rebuilt from it to its model vendor |
| `anthropic` in a browser | The person's own key, on their own device | The prompt, to `api.anthropic.com` (or the base URL given) |
| `openaiCompatible` | The person's key, or none for a local server | The prompt, to the base URL's host |
| `gemini` | The person's key, sent in the `x-goog-api-key` header, never in the URL | The prompt, to `generativelanguage.googleapis.com` |
| `onDevice` | None | Nothing |
| Claude artifact | None; the viewer's own Claude plan | The prompt, to Claude through the artifact |
| `mock`, offline matcher | None | Nothing |

In every case the policy filter and masks run first, in the page. Voice is separate from the model: a browser's speech recognizer may send audio to the browser maker's service (Chrome's default recognizer does), and a browser may use an online voice to speak. Say which applies when it matters.

The extension keeps keys in `chrome.storage.local`, sends each key only to the host shown beside it, and never lets a content script see one.

## 3. Each provider

Every provider returns a `Provider`: `{ id, host, model, plan(req, { signal, onText }) }`. `plan` streams text through `onText`, resolves with `{ stop, usage?, model?, note?, allowance? }`, throws `ProviderError` for everything else, and honors `signal`. `host` is checked against the policy's `model_hosts` before any call.

**`anthropic({ apiKey?, model?, baseURL?, client?, browser? })`.** Claude through the official `@anthropic-ai/sdk`, never raw fetch. Default model `claude-haiku-5-5`. Left without `apiKey`, the SDK finds credentials itself (the environment, or a profile from `ant auth login` on a developer's machine). `browser: true` is only for a page or service worker that holds the person's own key on their own device. Not in the script build.

**`openaiCompatible({ apiKey?, baseURL, model, headers?, body? })`.** `POST {baseURL}/chat/completions` with `stream: true`, read as server-sent events. Covers OpenAI, OpenRouter, Ollama, LM Studio, LiteLLM and vLLM. `baseURL` includes the version part (`http://localhost:11434/v1`). No default model. `body` adds fields such as a reasoning setting.

**`gemini({ apiKey, model, baseURL?, generationConfig? })`.** `POST .../v1beta/models/{model}:streamGenerateContent?alt=sse`. No default model.

**`proxy({ url, token?, headers? })`.** Your proxy (sections 5 and 6). `url` is the base, without `/v1/plan`; a relative URL resolves against the page. Also exports `registerInstall(url, installId)` and `getAllowance(url, token)` for the free allowance.

**`onDevice({ create? })`.** Chrome's built-in `LanguageModel` (the Prompt API). Experimental: the model is small and may need a download first. Host `on-device`, so the policy needs `on-device` in `model_hosts` unless it allows `"*"`.

**`mock(script, opts?)`.** For tests, evals and demos. `script` is a list of lines or a function `(req) => lines`; the text streams in small pieces with small delays (`chunk`, `delayMs`), so lines arrive split the way real ones do. `requests` keeps every request it was given.

**`listModels(kind, { apiKey?, baseURL? })`.** `kind` is `anthropic`, `openai` or `gemini`. Asks the vendor for its model list so nobody guesses ids. Ids other than Claude's change often: show the list and let the person pick.

**Model choice.** Use the fastest tier that follows the line format. A thinking pause before the first line delays the first highlight, which is the number that makes Open Idiom feel fast. On Claude that is `claude-haiku-5-5`; `claude-sonnet-5-5` and `claude-opus-5-5` work and start slower.

## 4. Claude specifics

What the `anthropic` provider sends, for anyone reviewing or hand-building it:

- `client.messages.stream({ model, max_tokens, system, messages })`, deltas through `stream.on('text', ...)`, then `await stream.finalMessage()`.
- `system` is `[{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }]`: the stable half of the prompt is cached. Everything that changes is in the user message.
- Never `temperature`, `top_p`, `top_k`, an assistant prefill, or a date-suffixed model id (a dated id is cut back to its base id).
- `claude-haiku-5-5`: `thinking: { type: 'disabled' }` with `output_config: { effort: 'low' }`, and no `fallbacks` parameter.
- Other Claude models: no `thinking` field, `output_config: { effort: 'low' }`. For `claude-opus-5-5`, `claude-opus-5`, `claude-sonnet-5-5`, `claude-fable-5-2` and `claude-fable-5-1`: `client.beta.messages.stream` with `betas: ['server-side-fallback-2026-07-01']` and `fallbacks: 'default'`.
- `stop_reason: 'refusal'` resolves with `stop: 'refusal'`.
- `AuthenticationError` is `auth`, `RateLimitError` is `rate_limit`, `BadRequestError` is `bad_request`, other API errors are `server`, connection errors are `network`. An echoed key is scrubbed from messages.

## 5. The proxy server

`createOpenIdiomHandler(opts)` from `openidiom/server` returns `(req: Request, info?) => Promise<Response>` on web-standard `Request` and `Response`, so it runs on Node, Workers, Deno, Bun and inside a framework route. Routes match on the end of the path (`/v1/plan`, `/v1/register`, `/v1/allowance`, `/healthz`), so it can sit under any prefix. It:

- Takes the structured ask, never a prompt. It **rebuilds the prompt itself** with the SDK's `buildPrompt`, so the endpoint cannot be used as a general model proxy.
- Calls the model with the server's key. The official SDK reads it from the environment (`new Anthropic()`): `ANTHROPIC_API_KEY` in production, or a profile from `ant auth login` on a developer's machine. The key is never in the repo, a config file or a log.
- **Re-runs the gate** on every line before passing it on. The page runs its own gate again.
- Caps each request: ask 400 characters, passage text `limits.prompt_chars`, 60 pages, 40 controls (the ones closest to the ask), 700 output tokens, or 2400 when the app has custom views on.
- With `OPENIDIOM_SHARES=true` it also keeps the locked copies of custom views that people share by link. That needs no model key.
- Logs and stores nothing about the content. Counts only.

Options, all optional:

| Option | Default | Notes |
|---|---|---|
| `provider` | `anthropic()` | Where the model call goes |
| `model` | `claude-haiku-5-5` | For the default provider |
| `policy` | the default policy | The server's own policy (object, JSON or the YAML subset). The page's policy does not loosen it |
| `name` | `"Open Idiom"` | The assistant's name in the prompt |
| `authorize(req)` | none | The team's own sign-in. Return `true`, `false`, a `Response` to send back, or `{ role }` to pick a policy role |
| `allowedOrigins` | none | Browser origins that may call it, such as `http://localhost:5173` or `chrome-extension://<id>`; `"*"` allows any. Other origins get 403 |
| `maxTokens` | 700 | Output cap for one plan. Large views need more, and custom views raise it to 2400 on their own |
| `log(line)` | none | One line per request: time, method, path, status, ms, tokens, allowance left. Never content |
| `allowance`, `trustProxy` | off | The capped free allowance (section 7) and trusting `x-forwarded-for` behind your own proxy |

This skill's `assets/openidiom-server.mjs` is the whole server in one file. Copy it into the project and run `node openidiom-server.mjs` (Node 20 or later); it answers on `127.0.0.1:8787`. It is set up from the environment:

| Variable | Default | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | | Read by the Claude SDK itself. On a developer machine, `ant auth login` works instead |
| `OPENIDIOM_ALLOWED_ORIGINS` | none | Comma-separated page origins, such as `http://localhost:5173`. A browser request from any other origin gets 403 |
| `OPENIDIOM_HOST`, `OPENIDIOM_PORT` | `127.0.0.1`, `8787` | On a loopback address the server answers anyone who can reach it |
| `OPENIDIOM_AUTH_TOKENS` | none | Comma-separated team tokens, 24 characters or more. When set, a plan needs one as a bearer token. A server on a public address with no tokens answers nobody |
| `OPENIDIOM_POLICY` | defaults | Path to the server's own policy file |
| `OPENIDIOM_MODEL` | `claude-haiku-5-5` | |
| `ELEVENLABS_API_KEY`, `OPENIDIOM_VOICE_ID` | off | Both together turn on a natural voice at `/v1/speak`. In the page: `voice: { source: OpenIdiom.serverVoice({ url }) }` |
| `OPENIDIOM_ALLOWANCE_ENABLED` and the `OPENIDIOM_DAILY_*` limits | off | The free allowance (section 7) |

Point the page at it with `proxy({ url: 'http://127.0.0.1:8787' })`, allow the page's origin, and put `"127.0.0.1:8787"` (host and port) in `model_hosts`.

With the package installed (`npm install openidiom`) you can also mount the handler from `openidiom/server` inside your own app, so that `<url>/v1/plan` reaches it, behind the same sign-in as the rest of the app. The shape, for any framework with web-standard routes:

```js
import { createOpenIdiomHandler } from 'openidiom/server';

const handle = createOpenIdiomHandler({
  authorize: async (req) => Boolean(await currentUser(req)), // your own sign-in check
});

export const POST = (req) => handle(req);
```

Keep the key in the platform's secret store, scoped to this server, and rotate it like any other credential.

## 6. The proxy wire format

**Request.** `POST {url}/v1/plan`, `content-type: application/json`, `authorization: Bearer <token>` when there is a token. The body is a `PlanInput`: `{ ask, snapshot, history, hop, role?, today? }`.

**Response.** Plain text, one JSON object per line, streamed as the model writes:

```
{"do":"go","page":"deals"}
{"do":"highlight","chunk":"D5","quote":"A 5% discount applies if Acme signs before January 15.","note":"discount deadline"}
{"do":"_blocked","rule":"quote.not_found","reason":"The quote is not in that passage."}
{"do":"say","text":"Acme gets 5% off if they sign before January 15."}
{"do":"_end","stop":"end","usage":{"input":0,"output":0},"model":"claude-haiku-5-5"}
```

- A line that fails the server's gate is replaced by `{"do":"_blocked","rule":"...","reason":"..."}`, with `chunk` and `quote` for a highlight that missed. The page logs it as a blocked action with rule `server.<rule>` and never treats it as an unknown verb.
- The stream ends with `{"do":"_end","stop":"end" | "max_tokens" | "refusal","usage":{...},"model":"..."}`. The `proxy` provider consumes it and passes every other line to the planner. No end line means the stream was cut: a `network` error.
- If the model call fails after the stream has started (the status is already 200), the end line carries `error` and `message` instead.

**Errors before the stream.** JSON `{ error, message, scope?, reset? }`. 401 is `auth`; 429 with `error: "allowance_exhausted"` is `allowance`; any other 429 is `rate_limit`; 400 is `bad_request`; 5xx is `server`.

**Allowance headers** on every response: `x-openidiom-allowance-remaining`, `x-openidiom-allowance-limit`, `x-openidiom-allowance-reset`.

**Other routes.** `POST {url}/v1/register` with `{ install }` returns `{ token }`; `GET {url}/v1/allowance` returns `{ remaining, limit, reset? }` without using an ask up.

## 7. The free allowance

What the hosted demo server runs, on top of the same handler, and what the extension will start with. Anyone who runs it pays for the model calls.

- `POST /v1/register` gives an anonymous install an HMAC-signed token. No account, no email.
- Caps: `OPENIDIOM_DAILY_ASKS` per install per day (default 20); `OPENIDIOM_DAILY_ASKS_PER_IP` (default 60, counted by a salted hash, never the address); `OPENIDIOM_DAILY_USD_CAP` for the whole service (default 5, from real token usage). The standalone server keeps it off unless `OPENIDIOM_ALLOWANCE_ENABLED=true`; `false` is the kill switch.
- Over any cap: HTTP 429 `{ "error": "allowance_exhausted", "scope": "install" | "ip" | "service", "message": "At capacity. Add your own key to keep going.", "reset": "<ISO time>" }`.

## 8. Errors and what the person hears

Nothing throws out of `ask`; it always resolves. `allowance` speaks the `allowanceOut` line; `auth`, `network` and `server` speak the `failed` line with a short reason; a refusal speaks the `refused` line; no provider speaks `noModel`, or the offline matcher answers when `offlineFallback` is on. A provider whose host is not in `model_hosts` is never called: the `hostBlocked` line is spoken and the trail records the policy stop.

## 9. Writing your own provider

```js
const myProvider = {
  id: 'my-gateway',
  host: 'llm.example.internal',   // checked against model_hosts
  model: 'whatever-the-gateway-runs',
  async plan(req, { signal, onText }) {
    // req.prompt.system is byte-stable (cache it); req.prompt.user changes every ask.
    // Stream the model's text into onText as it arrives. Honour signal.
    // Resolve { stop: 'end' | 'max_tokens' | 'refusal' | 'aborted', usage, model }.
    // Throw ProviderError(code, message) with code auth, rate_limit, bad_request, network, server or unavailable.
  },
};
```

Keep thinking off or low, send `req.prompt.system` as the cached system prompt and `req.prompt.user` as the user message, and never add text of your own to either.
