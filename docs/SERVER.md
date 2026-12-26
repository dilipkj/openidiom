# The Sayso server

The Sayso server keeps the model key off the page. A page or the extension sends the structured ask; the server filters it with its own policy, builds the prompt itself, calls Claude with its own key, checks every line with the gate and streams the lines back. It stores nothing about the content, unless you turn on [shared views](#shared-views), and those it cannot read.

It does one of these jobs, or several:

- **A team's key proxy.** Your app's pages call your server instead of holding a key. Nothing is counted.
- **A capped free allowance.** Anonymous installs (the extension's zero-setup path) get a few asks a day, with a hard daily dollar cap for the whole service.
- **Links to custom views.** It keeps locked copies that people share, and the notes that come back.

The wire format both sides speak is in [PROVIDERS.md](PROVIDERS.md#the-proxy-wire-format).

## Run it locally

```sh
npm install github:dilipkj/sayso-skill
export ANTHROPIC_API_KEY=<your key>
npx sayso-server
```

It listens on `127.0.0.1:8787` and prints one line with its settings. Check it:

```sh
curl http://127.0.0.1:8787/healthz          # {"ok":true,"model":true}
```

Point a page at it with `proxy({ url: 'http://127.0.0.1:8787' })`, and add the page's origin to `SAYSO_ALLOWED_ORIGINS` (for example `http://localhost:5173`).

The same program is one file, `skills/sayso/assets/sayso-server.mjs`, with `@anthropic-ai/sdk` inside, so you can also copy that file and run it with `node`, with no `node_modules`. It needs Node 20 or later.

## Settings

Everything is read from the environment at start. A setting with a bad value stops the server with a sentence that names it.

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | The Claude key. The official SDK reads it; the server only checks that it is there and never prints it. `ANTHROPIC_AUTH_TOKEN` works in its place, and so do the other variables the SDK reads, such as `ANTHROPIC_BASE_URL`. |
| `SAYSO_MODEL` | `claude-haiku-5-5` | Any Claude model id. Haiku is the default because the pattern needs a fast first line. |
| `SAYSO_HOST` | `127.0.0.1` | Address to listen on. The Dockerfile sets `0.0.0.0`. |
| `SAYSO_PORT` | `PORT`, else `8787` | Port. Hosts that set `PORT` work without it. |
| `SAYSO_ALLOWED_ORIGINS` | none | Comma list of browser origins that may call the server, such as `chrome-extension://<id>`, `http://localhost:5173` or `https://app.example.com`. No origin is allowed unless listed. An entry of `*` allows every origin. |
| `SAYSO_POLICY` | the default policy | Path to the server's policy file (the YAML subset or JSON). This policy, never the client's, decides what the model may read and which lines pass. |
| `SAYSO_AUTH_TOKENS` | none | Comma list of team tokens, each at least 24 characters. When set, a plan without an install token must carry one of these as `authorization: Bearer <token>`. |
| `SAYSO_OPEN` | `false` | `true` serves plans without any token. Always on when `SAYSO_HOST` is a loopback address. On a public address, use it only behind a gateway that already checks who is calling. |
| `SAYSO_TRUST_PROXY` | `false` | Read the client address from the first `X-Forwarded-For` hop. See "Behind a proxy". |
| `SAYSO_ALLOWANCE_ENABLED` | `false` | Turns the free allowance on. `false` is the kill switch. |
| `SAYSO_TOKEN_SECRET` | generated | Signs install tokens. At least 32 characters. When unset, the server makes 32 random bytes at first start and keeps them in `SAYSO_DATA_DIR/secret`, readable by its own user only. |
| `SAYSO_DATA_DIR` | `./data` | Where `counters.json`, the generated secret and shared views live. The Dockerfile sets `/data`. |
| `SAYSO_DAILY_ASKS` | `20` | Plans a day for one install. |
| `SAYSO_DAILY_ASKS_PER_IP` | `60` | Plans a day from one network address. |
| `SAYSO_DAILY_USD_CAP` | `5` | Dollars a day for the whole service, from real token usage. |
| `ELEVENLABS_API_KEY` | none | The voice key. With `SAYSO_VOICE_ID` it turns on `/v1/speak`, a natural voice for the spoken line. It is never printed or sent to a page. |
| `SAYSO_VOICE_ID` | none | The ElevenLabs voice that speaks. Not a secret. Voices from their shared library may need a paid ElevenLabs plan. |
| `SAYSO_VOICE_MODEL` | `eleven_flash_v2_5` | The ElevenLabs model. Flash is the low latency one. |
| `SAYSO_DAILY_VOICE_USD_CAP` | `1` | Dollars a day for spoken lines asked for with a free allowance token. Kept apart from `SAYSO_DAILY_USD_CAP`, so a voice never uses up the answers. Each install and network also gets three lines for every ask it has a day. |
| `SAYSO_SHARES` | `false` | `true` lets people share custom views by link. See [Shared views](#shared-views). It needs no model key. |
| `SAYSO_SHARE_MAX_DAYS` | `30` | The longest a link may work, in days. |
| `SAYSO_DAILY_SHARES_PER_IP` | `20` | New links a day from one network address, and for one install. |
| `SAYSO_STATIC_DIR` | none | A folder of built pages to serve from the same address. See "One address for everything". |
| `SAYSO_CONNECTOR_DIR` | none | A folder with `app.html`, `reader.html` or both, and `connector.json`. Turns on the Claude connector at `/mcp`. It needs no model key. See [CONNECTOR.md](CONNECTOR.md). |
| `SAYSO_PUBLIC_URL` | the request's `Host` | This server's public address, such as `https://sayso.example.com`, for the connector. Set it when a proxy changes the `Host` header. |
| `SAYSO_STATIC_NOINDEX` | `false` | `true` asks search engines not to list those pages. |

Flags take `true` or `false` (also `1`/`0`, `yes`/`no`, `on`/`off`).

## Who may plan

| The request carries | Allowance on | Allowance off |
|---|---|---|
| An install token (`sayso1.…`) | Served and counted against the caps | 503 `allowance_off` |
| A team token from `SAYSO_AUTH_TOKENS` | Served, not counted | Served |
| No token, server open (loopback, or `SAYSO_OPEN=true`) | Served, not counted | Served |
| No token, anything else | 401 | 401 |

A server on a public address is never open by accident: without team tokens or `SAYSO_OPEN=true` it serves install tokens only. Switching the allowance off never makes it open either.

A team token in a public web page is public. For a public app, mount the handler inside your app and check your own session instead (see "Inside your own app"). Team tokens suit internal tools and configured installs.

## The free allowance

It is off until `SAYSO_ALLOWANCE_ENABLED=true`, so a server deployed only as a team's key proxy never gives asks away on its owner's key.

1. The install makes a random id for itself and calls `POST /v1/register` with it. The server answers with a token signed with its secret. It stores nothing at this point.
2. Each `POST /v1/plan` with that token counts one ask for the install and one for its network address, after checking the daily dollar total. A plan over any cap gets 429 with `"scope": "install"`, `"ip"` or `"service"` and the message "At capacity. Add your own key to keep going."
3. When the plan ends, its real token usage is priced and added to the day's dollar total.
4. At midnight UTC every count starts again, and yesterday's counters are deleted.

Each plan counts, so an ask that opens another page to read it (a hop) uses one more. A plan refused before the model is called (a bad body, a full cap) is not counted, and one the model never answered is given back.

`GET /v1/allowance` tells an install what it has left without using an ask. Every answer to a known install carries `x-sayso-allowance-remaining`, `x-sayso-allowance-limit` and `x-sayso-allowance-reset`.

**Kill switch.** Set `SAYSO_ALLOWANCE_ENABLED=false` and restart (on most hosts, changing a variable restarts the service). Register and install-token plans then answer 503 `allowance_off`, and the client tells the person to add their own key. Team tokens keep working.

**Rotating the secret.** A new `SAYSO_TOKEN_SECRET`, or a deleted `secret` file, makes every token invalid. Installs get 401 and register again. Counts are kept, because they are keyed by install id, not by token.

## Shared views

Off until `SAYSO_SHARES=true`. Then a page with `slates: { share: { endpoint } }` can put a copy of a custom view here and hand out a link to it ([how it looks to people](SDK.md#sharing-a-view)).

**Set it up:**

1. `SAYSO_SHARES=true`.
2. Put `SAYSO_DATA_DIR` on a volume. Copies are files in `SAYSO_DATA_DIR/shares`, and without a volume every link stops working at the next deploy.
3. List your app's address in `SAYSO_ALLOWED_ORIGINS`, also when the app and the server share one address: a browser sends the page's origin with every POST. The page behind a link needs no entry.
4. Use `https`. The lock does not work without it, except on your own computer.

Who may make a link is decided the way it is for a plan: a team token, your own `authorize`, an allowance token, or an open server. Reading a copy and writing a note take only the link.

| Path | Who | What it does |
|---|---|---|
| `GET /v1/shares` | Anyone | `{ "on": true, "days": [1, 7, 30] }`, or 503 `sharing_off` |
| `POST /v1/shares` | Whoever may plan | Keeps a copy. Body: `{ pass, owner, body, days }`, the first two as SHA-256 hashes, the third locked. Returns `{ id, until }` |
| `GET /v1/shares/<id>` | The link's pass | The locked copy |
| `PUT /v1/shares/<id>` | The owner's word | Puts a newer copy under the same link |
| `DELETE /v1/shares/<id>` | The owner's word | Deletes the copy and its notes |
| `POST /v1/shares/<id>/notes` | The link's pass | Adds a locked note |
| `GET /v1/shares/<id>/notes?after=<n>` | The owner's word | The notes after number `n` |
| `GET /view/<id>` | Anyone | The page a link opens. It is the same page for every id, also for one that does not exist |

The pass and the owner's word go in `Authorization: Bearer`. A wrong word, a link that is off and one that never was all get the same 404. A copy is at most 200 KB, a note 6 KB, a copy takes 200 notes, and the server holds 2,000 copies. A copy past its day is no longer served, and is deleted when the next link is made.

In your own server, pass `shares: createShares({ store: await shareFiles('./data/shares') })` to `createSaysoHandler`. `createShares` also takes `days`, `most` and `perDay`, and a `store` with `get`, `put`, `remove` and `list` when files on one machine are not enough. `shareFiles` is for one instance.

## Cost

Claude prices per million tokens, as the server counts them:

| Model | Input | Output |
|---|---|---|
| `claude-haiku-5-5` | $0.10 | $0.50 |
| `claude-sonnet-5-5` | $2 | $10 |
| `claude-opus-5-5` | $4 | $20 |
| Any other id | $4 | $20 |

An unknown model is priced like the dearest one, so the cap errs on the safe side. Every input token counts at the input price, cached or not.

What one plan costs with the defaults (Haiku), measured from the prompts the planner builds:

| Page | Input tokens | Output tokens | Cost |
|---|---|---|---|
| Typical page (30 passages) | about 4,000 | under 100 | about $0.0004 |
| Worst case (the policy's full 24,000-character budget, and all 700 output tokens) | about 7,600 | 700 | about $0.0011 |
| Worst case in an app with custom views on (the output cap is 2,400) | about 7,600 | 2,400 | about $0.0020 |

So with the defaults:

- One install at its 20 plans costs between $0.009 (typical) and $0.022 (worst case) a day.
- The $5 daily cap covers about 11,500 typical plans or 4,500 worst-case ones, which is 225 to 575 installs using all of their 20.
- The most the allowance can spend is the cap: $5 a day, about $155 a month, whatever the traffic.

The cap is checked when a plan starts and the cost is added when it ends, so plans already running when the cap is crossed still finish. The overshoot is at most the plans in flight at that moment times $0.0011.

The same $5 covers about 580 typical plans a day on Sonnet, or 290 on Opus.

## What is logged and stored

One line per request, and nothing else:

```
2026-12-18T09:00:00.000Z POST /v1/plan 200 840ms in=812 out=37 left=19
```

Time, method, path, status, milliseconds, token counts for plans, and the asks left for allowance requests. At start it prints one line with its settings and, when the key is missing, a warning.

Never logged: request bodies, asks, page text, model output, client addresses, tokens, install ids, the key or the secret. Errors from the model host are not logged or passed on, because their text can echo configuration.

Stored, only with the allowance on:

- `counters.json`: for the current UTC day, a count per install id, a count per network, and the dollar total. Install ids are random ids an install made for itself. A network is stored as an HMAC of the address with a salt that is random, kept in memory only and replaced every UTC day, so a stored count cannot be traced back to an address. The file is written to a temporary file and renamed, so a crash leaves the old file or the new one, never half of one.
- `secret`: the generated token secret, when `SAYSO_TOKEN_SECRET` is not set.

Stored, only with sharing on:

- `shares/<id>.json`: one file for each link, readable by the server's own user only. It holds the locked copy, the locked notes and when they came, two hashes, when it was made and when it ends. The key that opens it is never sent to the server. In the log, the id is a `*`.

## Deploy on a container host

The program is one file, so the image is short. Put `sayso-server.mjs` from `skills/sayso/assets` next to this `Dockerfile`:

```dockerfile
FROM node:22-slim
ENV NODE_ENV=production SAYSO_HOST=0.0.0.0 SAYSO_DATA_DIR=/data
WORKDIR /app
COPY --chown=node:node sayso-server.mjs .
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
CMD ["node", "sayso-server.mjs"]
```

On any host:

1. **The owner enters the key.** Paste `ANTHROPIC_API_KEY` into the host's secret settings yourself. It never goes in the repo, the image, a config file or a chat.
2. Set `SAYSO_ALLOWED_ORIGINS` to the origins that call you, and either `SAYSO_AUTH_TOKENS`, or `SAYSO_ALLOWANCE_ENABLED=true` with the cap settings, or both.
3. For the free allowance, mount a volume at `/data` so counts and the secret survive a redeploy, or set `SAYSO_TOKEN_SECRET` as a secret too. Some hosts mount volumes owned by root; the `node` user must be able to write to `/data`, or the server will not start with the allowance on.
4. Point the host's health check at `GET /healthz`.
5. Run one instance. Counts live in that instance (see "More than one instance").

Notes for common hosts:

- **Railway**: add the variables in the service's Variables settings and attach a volume at `/data`. Railway sets `PORT`, which the server uses.
- **Fly.io**: `fly secrets set ANTHROPIC_API_KEY=...` from your own terminal, a volume mounted at `/data` in `fly.toml`, and `internal_port = 8787`.
- **Render**: add the key in the service's environment settings, a disk mounted at `/data`, and leave the port to Render's `PORT`.

## One address for everything

Set `SAYSO_STATIC_DIR` to a folder of built pages and the server hands them out too, so one address is enough to show your app to someone. Only `GET` and `HEAD` for paths the server does not own are answered from the folder. Nothing outside it is served, and no file or folder whose name starts with a dot.

## Behind a proxy

Hosts put a proxy in front of the container, so every request seems to come from the proxy's address and the per-network cap would count everyone together. `SAYSO_TRUST_PROXY=true` reads the first `X-Forwarded-For` hop instead.

Check what your host's proxy does with that header. If it adds to a header the client sent instead of replacing it, the first hop is whatever the client wrote, and the per-network cap can be dodged. The per-install and service caps still hold.

## More than one instance

The file store and the network salt live in one process. Two instances count separately, so each cap doubles, and a restart forgets the per-network counts (the salt is new). For more than one instance, give every instance the same `SAYSO_TOKEN_SECRET` and a shared `CounterStore` (below).

## Inside your own app

The handler takes a web-standard `Request` and returns a streaming `Response`. It answers any path that ends in `/v1/plan`, `/v1/register`, `/v1/allowance`, `/v1/speak`, `/v1/shares`, `/view/<id>` or `/healthz`, so it can sit under a prefix.

```ts
import { createSaysoHandler } from '@sayso/sdk/server';

const sayso = createSaysoHandler({
  policy: policyText,
  allowedOrigins: ['https://app.example.com'],
  // Your own auth. It sees the request before the body is read, so look at headers only.
  authorize: async (req) => {
    const session = await sessionFrom(req);
    return session ? { role: session.role } : false;
  },
});

export const POST = (req: Request) => sayso(req, { ip: clientAddress(req) });
```

`authorize` returns `true`, `false` (401), a `Response` of your own (sent as it is) or `{ role }`, which picks a role from the server's policy. A role the client sends is ignored. The second argument tells the handler the client address for the per-network cap; leave it out when there is no allowance.

### Express or `node:http`

`@sayso/sdk/server` has the handler, `nodeListener` and the providers. Importing it starts nothing.

```js
import { createSaysoHandler, gemini, nodeListener } from '@sayso/sdk/server';

const sayso = createSaysoHandler({
  provider: gemini({ apiKey: process.env.GEMINI_API_KEY, model: 'your-model' }),  // left out: Claude, with ANTHROPIC_API_KEY
  policy: policyText,
  allowedOrigins: ['https://app.example.com'],  // the page's own address too: a browser sends it with every POST
  authorize: async (req) => {
    const session = await sessionFrom(req.headers.get('cookie'));
    return session ? { role: session.role } : false;
  },
});

// Before express.json(): the handler reads the body itself.
app.use('/api/sayso', nodeListener(sayso));
app.use(express.json());
```

In the page, the provider is `Sayso.proxy({ url: location.origin + '/api/sayso' })`. A 403 with "This origin is not allowed" means the page's address is missing from `allowedOrigins`. If the app uses `compression()`, leave this path out of it, or the answer arrives all at once instead of line by line.

### Every option

| Option of `createSaysoHandler` | What it does |
|---|---|
| `provider`, `model` | Where the model call goes. Default: Claude, with `ANTHROPIC_API_KEY` and `claude-haiku-5-5` |
| `policy`, `name` | The server's own policy, and the assistant's name in the prompt |
| `allowedOrigins`, `authorize` | Which pages may call, and your own sign-in |
| `allowance` | The free allowance, from `createAllowance({ secret, store, perInstall, perIp, usdPerDay })` |
| `speech`, `speechUsdPerDay` | The voice behind `/v1/speak`, and its daily cap in dollars |
| `shares` | [Shared views](#shared-views), from `createShares()` |
| `trustProxy` | Reads the client address from the first `X-Forwarded-For` hop. See [Behind a proxy](#behind-a-proxy) |
| `maxTokens` | The most one answer may write. Default 700, or 2,400 with custom views on |
| `modelReady` | What `/healthz` says as `model` |
| `log`, `now` | Called with one line per request, never with content, and a clock for tests |

## Cloudflare Workers

The handler runs on Workers as it is: `fetch: (req, env) => handler(req, { ip: req.headers.get('cf-connecting-ip') ?? undefined })`. Two things change:

- **Counters.** There is no file system, and KV has no atomic add, so two asks at the same moment could both take the last place. Keep the counters in one Durable Object, which handles one request at a time, behind the `CounterStore` interface.
- **The secret.** Set `SAYSO_TOKEN_SECRET` as a Worker secret and pass it to `createAllowance`.

A sketch:

```ts
import { anthropic } from '@sayso/sdk/providers';
import { createAllowance, createSaysoHandler } from '@sayso/sdk/server';
import type { CounterStore, SaysoHandler } from '@sayso/sdk/server';

// One object holds every counter, so each add is atomic.
export class SaysoCounters {
  constructor(private state: DurableObjectState) {}
  async fetch(req: Request): Promise<Response> {
    const { op, key, by, prefix } = (await req.json()) as { op: string; key: string; by: number; prefix: string };
    const storage = this.state.storage;
    if (op === 'add') {
      const next = ((await storage.get<number>(key)) ?? 0) + by;
      if (next === 0) await storage.delete(key);
      else await storage.put(key, next);
      return Response.json(next);
    }
    if (op === 'get') return Response.json((await storage.get<number>(key)) ?? 0);
    if (op === 'keepOnly') {
      const old = [...(await storage.list<number>()).keys()].filter((k) => !k.startsWith(prefix));
      for (let i = 0; i < old.length; i += 128) await storage.delete(old.slice(i, i + 128));
      return Response.json(true);
    }
    return new Response('Unknown operation.', { status: 400 });
  }
}

function durableStore(ns: DurableObjectNamespace): CounterStore {
  const counters = ns.get(ns.idFromName('sayso'));
  const call = async (body: object) => (await counters.fetch('https://counters/', { method: 'POST', body: JSON.stringify(body) })).json();
  return {
    add: (key, by) => call({ op: 'add', key, by }) as Promise<number>,
    get: (key) => call({ op: 'get', key }) as Promise<number>,
    keepOnly: async (prefix) => void (await call({ op: 'keepOnly', prefix })),
    flush: async () => {},
  };
}

interface Env {
  COUNTERS: DurableObjectNamespace;
  SAYSO_TOKEN_SECRET: string;
  ANTHROPIC_API_KEY: string;
}

let handler: SaysoHandler | undefined;

export default {
  fetch(req: Request, env: Env) {
    handler ??= createSaysoHandler({
      provider: anthropic({ apiKey: env.ANTHROPIC_API_KEY }),
      allowedOrigins: ['chrome-extension://<id>'],
      allowance: createAllowance({ secret: env.SAYSO_TOKEN_SECRET, store: durableStore(env.COUNTERS) }),
    });
    return handler(req, { ip: req.headers.get('cf-connecting-ip') ?? undefined });
  },
};
```

On Workers the key comes from `env`, not `process.env`, so pass it to `anthropic()` yourself. The network salt lives in each isolate, so the per-network cap is looser on Workers than on one Node process; the per-install and service caps are exact.
