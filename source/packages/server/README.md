# @openidiom/server

The Open Idiom server keeps the model key off the page. A page or extension sends the structured ask; the server filters it with its own policy, builds the prompt itself, calls Claude with its own key, checks every line with the gate and streams the result back. The same server can also offer a small, capped free allowance.

The full guide, with every setting, deployment and cost, is [docs/SERVER.md](../../docs/SERVER.md). The wire format is in [docs/PROVIDERS.md](../../docs/PROVIDERS.md#the-proxy-wire-format).

## Run it

```sh
node scripts/build-server.mjs                       # writes packages/server/dist/openidiom-server.mjs
ANTHROPIC_API_KEY=... node packages/server/dist/openidiom-server.mjs
curl http://127.0.0.1:8787/healthz                  # {"ok":true,"model":true}
```

The bundle carries `@anthropic-ai/sdk`, so the one file runs on its own with Node 20 or later.

## In a container

```sh
node scripts/build-server.mjs
docker build -t openidiom-server packages/server
docker run -p 127.0.0.1:8787:8787 -e ANTHROPIC_API_KEY -e OPENIDIOM_OPEN=true openidiom-server
```

In a container the server listens on `0.0.0.0`, so it serves no plan without a token unless told otherwise. `OPENIDIOM_OPEN=true` is for this local run only, with the port published on `127.0.0.1`. On a real host use `OPENIDIOM_AUTH_TOKENS` or the free allowance, which stays off until `OPENIDIOM_ALLOWANCE_ENABLED=true`.

## Inside your own app

The handler takes a web-standard `Request` and returns a streaming `Response`, so it fits a Node, Workers, Deno or Bun route. It answers any path that ends in `/v1/plan`, `/v1/register`, `/v1/allowance` or `/healthz`.

```ts
import { createOpenIdiomHandler } from '@openidiom/server';

const openidiom = createOpenIdiomHandler({
  policy: policyText,                       // your own policy; the client's is never used
  allowedOrigins: ['https://app.example.com'],
  authorize: async (req) => {
    const session = await sessionFrom(req);  // your auth; look at headers only
    return session ? { role: session.role } : false;
  },
});

export const POST = (req: Request) => openidiom(req);
```

## What is in here

| File | What it does |
|---|---|
| `src/handler.ts` | `createOpenIdiomHandler`: routes, CORS, auth, the plan stream, the request log |
| `src/input.ts` | Reads the body with a size cap and rebuilds a clean `PlanInput` |
| `src/allowance.ts` | Install tokens, daily caps, prices and cost |
| `src/store.ts` | `CounterStore`, the memory store and the file store |
| `src/app.ts` | What `dist/openidiom-handler.mjs` exports, for an app that imports the handler as one file |
| `src/node.ts` | `nodeListener` for Express and `node:http`, and `serveNode`: the handler on `node:http`, streaming, client aborts |
| `src/start.ts` | `startFromEnv`: reads the environment and starts |
| `src/main.ts` | The program the bundle runs |
| `src/engine.ts` | The engine modules the server uses |

## Tests

```sh
npx vitest run packages/server/test
```

The tests use scripted providers and servers on 127.0.0.1 only. One of them calls the server through the SDK's own `proxy()` provider, so both sides of the wire format are checked against each other.
