# Providers: where the model call goes

Open Idiom never decides where your data goes. You pick a provider, and the model call goes there and nowhere else. Every provider returns the same `Provider` object, so the rest of Open Idiom does not change when you switch.

Short version:

- A page that many people use: run the Open Idiom server and use `proxy`. The model key stays on your server.
- A person's own key on their own device (the extension, a desktop tool): `anthropic`, `openaiCompatible` or `gemini`.
- Nothing may leave the device: `onDevice`, or `openaiCompatible` pointed at a model on the same machine.
- Tests and demos: `mock`.

## Choosing

| Provider | Where the key lives | Use it when |
|---|---|---|
| `anthropic` | The person's device (their own key), or your server code | You want Claude directly. The default, `claude-haiku-5-5`, gives the fast first line the pattern needs. |
| `openaiCompatible` | The person's device, or nowhere for a local server | OpenAI, OpenRouter, LiteLLM, vLLM, or a local Ollama or LM Studio. |
| `gemini` | The person's device | You want Gemini with the person's own key. |
| `proxy` to your own server | Your server's environment (`ANTHROPIC_API_KEY`) | A web app used by many people. No key ever reaches a browser. |
| `proxy` to the free allowance | The hosted demo server | Trying Open Idiom from its own site, and later the extension's zero-setup start: a few free asks a day, then the person adds their own key. |
| `onDevice` | No key | Chrome's built-in model. Experimental, small, nothing leaves the device. |
| `claude-chat`, from `openidiom/claude` | No key | The page runs inside a Claude chat. Claude answers on the person's own plan. See [CONNECTOR.md](CONNECTOR.md). |
| `assistant`, from `openidiom/agent` | Wherever your assistant keeps it | Your app has an assistant already, and its model should answer on the page. See [ASSISTANTS.md](ASSISTANTS.md). |
| `mock` | No key | Tests, evals and demos. |

Whichever you pick, the policy's `model_hosts` list is checked against the provider's `host` before anything is sent. A host that is not on the list stops the ask.

## Model ids

The Claude default is `claude-haiku-5-5`. Open Idiom streams one action per line and the highlight lands while the model is still writing, so the first line has to come fast: Haiku is the fastest tier that keeps the format, and Open Idiom turns its thinking off so there is no pause before the first line. Any Claude model id works, for example `claude-sonnet-5-5` or `claude-opus-5-5`. A date suffix is cut off before the call.

Model ids from every other vendor change often. Do not hard-code them. Ask the vendor for its current list with `listModels` and let the person pick one:

```ts
import { listModels } from 'openidiom/providers';

const openai = await listModels('openai', { baseURL: 'https://api.openai.com/v1', apiKey });
const local = await listModels('openai', { baseURL: 'http://localhost:11434/v1' });
const google = await listModels('gemini', { apiKey });
const claude = await listModels('anthropic', { apiKey, browser: true });
// Each is [{ id, name? }]. Show them and store the id the person chose.
```

`openaiCompatible` and `gemini` have no default model for this reason.

## anthropic

Claude through the official `@anthropic-ai/sdk`. The stable half of the prompt is marked with `cache_control`, so repeat asks reuse it from the cache once it is long enough for the model to cache (the minimum differs by model, and a short system prompt is simply sent in full).

```ts
import { anthropic } from 'openidiom/providers';

// On a server, or in Node: the SDK reads ANTHROPIC_API_KEY from the environment.
const provider = anthropic();

// In the person's own browser or extension, with their own key:
const provider = anthropic({ apiKey: keyThePersonEntered, browser: true });

// Another Claude model:
const provider = anthropic({ model: 'claude-sonnet-5-5' });
```

`browser: true` is only for a key that belongs to the person using the page, on their own device. A page that serves many people must use `proxy`, because any key in a page can be read by anyone who opens it.

This is the only provider that imports `@anthropic-ai/sdk`. Bundles that leave it out never carry the SDK.

## openaiCompatible

Anything that speaks the OpenAI chat completions format, over plain `fetch`.

```ts
import { openaiCompatible } from 'openidiom/providers';

const provider = openaiCompatible({
  baseURL: 'https://api.openai.com/v1',
  apiKey: keyThePersonEntered,
  model: idPickedFromListModels,
});

// A model on the same machine: no key, nothing leaves the device.
const local = openaiCompatible({ baseURL: 'http://localhost:11434/v1', model: idPickedFromListModels });
```

`baseURL` goes up to and including the version part. Extra request fields, such as a reasoning setting, go in `body`.

## gemini

Gemini through the Generative Language API, over plain `fetch`. The key travels in the `x-goog-api-key` header, never in the URL.

```ts
import { gemini } from 'openidiom/providers';

const provider = gemini({ apiKey: keyThePersonEntered, model: idPickedFromListModels });
```

## proxy

An Open Idiom server (see [SERVER.md](SERVER.md)). The page sends the structured ask, never a prompt and never a model key. The server rebuilds the prompt itself, calls the model with its own key, runs the gate again on every line, and streams the lines back. The client then runs its own gate on them too.

```ts
import { proxy } from 'openidiom/providers';

// Your own server. Add a token if your server's authorize hook or OPENIDIOM_AUTH_TOKENS asks for one.
const provider = proxy({ url: 'https://openidiom.example.com' });
const withToken = proxy({ url: 'https://openidiom.example.com', token: sessionToken });
```

The free allowance needs an install token first:

```ts
import { getAllowance, proxy, registerInstall } from 'openidiom/providers';

const url = 'https://allowance.example.com';
// A random id the install makes once and keeps. 16 to 64 letters, digits, - or _.
const install = crypto.randomUUID().replaceAll('-', '');
const { token } = await registerInstall(url, install);

const provider = proxy({ url, token });
const left = await getAllowance(url, token); // { remaining: 20, limit: 20, reset: '2026-12-19T00:00:00.000Z' }
```

Or let the provider do it: `proxy({ url, install })` asks for a token before the first ask and gets a new one if the server stops accepting it. A server with the allowance switched off, or with no register path, is called without a token.


When the allowance runs out, `plan()` throws `ProviderError` with code `allowance` and `error.allowance.reset`, and the runner speaks `lines.allowanceOut`. That is the moment to offer the person their own key.

`provider.model` is `'server'`: the server picks the model, and its name comes back in `PlanResult.model`.

## onDevice

Chrome's built-in model through the Prompt API, in web pages from Chrome 148 on a desktop. Experimental: the model is small, Chrome must download it first, and it is not exposed in Web Workers or on plain http pages.

```ts
import { onDevice } from 'openidiom/providers';

const provider = onDevice();
```

Two helpers go with it. `onDeviceState()` returns `available`, `downloadable`, `downloading`, `unavailable` or `missing`, and starts nothing. `prepareOnDevice({ onProgress })` makes the browser get the model ready. Call it from a click or a key press, or the browser refuses.

The model reads far less text than a hosted one. Give it a shorter prompt and the plain verbs:

```yaml
verbs: [go, fill, press, highlight, say]
limits: { highlights: 1, findings: 0, inks: 0, hops: 1, prompt_chars: 6000 }
```

Its host is `on-device`, so the policy must list `on-device` in `model_hosts` (the default `*` allows it).

## mock

A scripted provider. No model, no network.

```ts
import { mock } from 'openidiom/providers';

const provider = mock([
  '{"do":"highlight","chunk":"D2","quote":"renews on January 15","note":"renewal"}',
  '{"do":"say","text":"Acme renews on January 15."}',
]);
// Or a function of the request: mock((req) => [...]). provider.requests keeps every request.
```

## What leaves the device

| Choice | What is sent | Where it goes | What stays behind |
|---|---|---|---|
| `anthropic`, `openaiCompatible`, `gemini` | The prompt: page map, the text of the readable passages after masking, control labels and current values (act mode), the selection, what the person points at, the last five turns, the ask | The model host shown beside the key, and nowhere else | The key never leaves except to that host. Withheld pages, off-limits controls and masked text are never sent. |
| `proxy` to your server | The structured ask: the ask, the snapshot after the policy filter (page map, passages, controls), the last turns, the hop, today's date | Your Open Idiom server, which sends a prompt it builds itself to its model host | No model key on the device. The server keeps counts only, never the content. |
| `proxy` to the free allowance | The same structured ask, plus an anonymous install token | The Open Idiom-run allowance server, then Claude | No account, no email. The server keeps a count per install, a count per salted IP hash that rotates daily, and a daily cost total. |
| `onDevice` | Nothing | The browser's own model | Everything. |
| `openaiCompatible` on `localhost` | The prompt, to a process on the same machine | That process | Everything stays on the machine. |
| `claude-chat` | The ask as a message in the chat, and beside it the same prompt any model would get | The person's own Claude chat, where it stays in the conversation | The Open Idiom server passes messages on and keeps none. Withheld and masked text is never sent. |
| `mock` | Nothing | Nowhere | Everything. |

The trail on the device records which provider, host and model each ask used, the prompt's size and its hash, never the prompt text.

## The proxy wire format

The `proxy` provider and the Open Idiom server speak this format. Anything else that speaks it can stand in for the server.

### POST /v1/plan

Request:

```http
POST /v1/plan
content-type: application/json
authorization: Bearer <token>        (when there is one)

{"ask":"When does Acme renew?","snapshot":{...},"history":[...],"hop":0,"today":"December 18, 2026"}
```

- `retry` (optional, at most 3) lists highlights of the last answer that could not be placed, as `{ "chunk", "quote" }`. The server then asks the model for only those lines.
- `snapshot.point` (optional) is what the person points at: `{ passage?, control?, text, loose? }`.

- The body is a `PlanInput` (a type `openidiom` exports), at most 256 KB.
- The server keeps at most 60 pages (always the current one), 200 controls and 800 passages. The prompt describes 40 controls, the ones closest to the ask. An ask longer than 400 characters is refused.
- Fields that are not part of `PlanInput`, such as a `prompt`, are ignored. The server builds the prompt itself from the input and its own policy, so the endpoint cannot be used as a general model proxy.
- The server ignores the client's `role`. A role comes only from the server's own auth.

Response: status 200, then one JSON object per line, each ending in `\n`:

```http
HTTP/1.1 200 OK
content-type: text/plain; charset=utf-8
cache-control: no-store
x-accel-buffering: no
x-openidiom-allowance-remaining: 12          (free allowance only)
x-openidiom-allowance-limit: 20
x-openidiom-allowance-reset: 2026-12-19T00:00:00.000Z

{"do":"highlight","chunk":"D2","quote":"renews on January 15","note":"renewal"}
{"do":"_blocked","rule":"quote.not_found","reason":"The quote is not in D4."}
{"do":"say","text":"Acme renews on January 15."}
{"do":"_end","stop":"end","usage":{"input":812,"output":37},"model":"claude-haiku-5-5"}
```

- An action line is the action as the server's gate cleaned it: ids normalized, strings clamped. Lines the gate allows and lines that need the person's say-so (an approval card, a navigation that asks) are passed on.
- `{"do":"_blocked","rule":"<rule id>","reason":"<sentence>"}` stands in for a line the server's gate refused. The rule ids are the gate's own (see ARCHITECTURE.md, `gate.ts`). For a highlight that missed, `chunk` and `quote` come along, for the retry. The client passes it to the runner, which records it in the trail as a blocked action with rule `server.<rule id>` and never treats it as an unknown action.
- `{"do":"_end", ...}` is always the last line. `stop` is `end`, `max_tokens` or `refusal`. `usage` counts the model's input and output tokens. `model` is the model that answered. An optional `note` says more, for example a refusal category. The client consumes this line and passes every other line on.
- When the model call fails after the stream has started, the end line carries the error instead: `{"do":"_end","stop":"error","error":"rate_limited","message":"The model host is busy. Try again shortly."}`. Error names: `rate_limited`, `server`, `unavailable`.
- A stream that closes without an end line was cut short. The client reports it as a network failure.
- The model cannot forge an end line: a `{"do":"_end"}` written by the model is not a known action, so the gate replaces it with a `_blocked` line.

### Errors

Every error before the stream starts is JSON `{ "error": "<name>", "message": "<sentence>" }`:

| Status | `error` | When | Client sees |
|---|---|---|---|
| 400 | `bad_request` | The body is not a valid `PlanInput`, or the ask is too long | `bad_request` |
| 401 | `unauthorized` | No token, a token that does not verify, or the server's auth said no | `auth` |
| 403 | `forbidden` | The `Origin` is not on the server's allow-list | `auth` |
| 404 | `not_found` | No such path | `bad_request` |
| 405 | `method_not_allowed` | Wrong method for the path | `bad_request` |
| 413 | `too_large` | The body is over 256 KB | `bad_request` |
| 415 | `unsupported_media_type` | The body is not sent as `application/json` | `bad_request` |
| 429 | `allowance_exhausted` | A free allowance cap is reached (body below) | `allowance` |
| 429 | `rate_limited` | The model host is rate limiting the server's key | `rate_limit` |
| 502 | `upstream_auth` | The model host refused the server's key. The message never contains the key. | `server` |
| 502 | `upstream_error` | The model host failed in another way | `server` |
| 503 | `allowance_off` | The free allowance is switched off | `server` |
| 503 | `unavailable` | The model client could not start, or the server's policy switches Open Idiom off | `server` |
| 500 | `server` | Anything else | `server` |

The allowance body adds which cap was hit and when it resets:

```json
{ "error": "allowance_exhausted", "scope": "install", "message": "At capacity. Add your own key to keep going.", "reset": "2026-12-19T00:00:00.000Z" }
```

`scope` is `install` (this install's daily asks), `ip` (asks from one network) or `service` (the server's daily spending cap). The client turns it into `ProviderError('allowance')` with `allowance: { remaining: 0, limit, reset }`.

### Allowance headers

Every free allowance response that knows the install carries these, refusals included (a 400 or a 429 as well as a 200):

| Header | Value |
|---|---|
| `x-openidiom-allowance-remaining` | Asks left today, as a whole number |
| `x-openidiom-allowance-limit` | Asks a day for one install |
| `x-openidiom-allowance-reset` | When the counts reset: the next midnight UTC, as an ISO time |

The server lists them in `access-control-expose-headers`, so a page or extension can read them across origins.

### POST /v1/register

```http
POST /v1/register
content-type: application/json

{"install":"6f1c0e2a9b8d4c7e8f0a1b2c3d4e5f60"}
```

`install` is a random id the install made for itself: 16 to 64 characters from `A-Z a-z 0-9 - _`. The answer is `200 {"token":"openidiom1.<install>.<signature>"}` with the allowance headers. The signature is an HMAC-SHA256 made with the server's secret, so the server stores nothing at registration. A bad id gets 400; a server with the allowance switched off answers 503 `allowance_off`.

### GET /v1/allowance

```http
GET /v1/allowance
authorization: Bearer openidiom1.<install>.<signature>
```

Answers `200 {"remaining":12,"limit":20,"reset":"2026-12-19T00:00:00.000Z"}` with the same values in the headers. It does not use up an ask. A token that does not verify gets 401.

### GET /healthz

`200 {"ok":true}`, or `200 {"ok":true,"model":true}` from the standalone server, where `model` says whether a model key is in place. No auth, no counts.

### CORS

Only origins on the server's allow-list get CORS headers: `access-control-allow-origin` set to that origin, `vary: origin`, and the allowance headers exposed. A preflight (`OPTIONS`) from a listed origin gets 204 with `access-control-allow-methods: GET, POST, OPTIONS`, `access-control-allow-headers: authorization, content-type` and `access-control-max-age: 600`. A request whose `Origin` is not listed gets 403. Requests with no `Origin` (servers, command line tools) are not affected by this check; auth still applies. No origin is allowed unless the owner lists it; an entry of `*` allows every origin, and only an owner who writes it gets it.
