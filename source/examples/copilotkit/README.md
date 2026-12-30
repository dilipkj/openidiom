# Open Idiom with CopilotKit

Harbor, a small studio app, with CopilotKit's chat beside it. The assistant opens the right page, marks the words, builds custom views and stops for approval. What people ask on the page goes into the chat.

`src/useOnPage.js` is the whole integration. Copy it into your app.

## Run it

From the root of the repository, once:

```sh
npm install && node scripts/build-public.mjs
```

Then here, with your own key in the environment of the server. It is never in the page:

```sh
npm install
ANTHROPIC_API_KEY=... npm start
```

Open http://localhost:5173 and try:

- "Who still owes us money?"
- "Move Fennel to February 5." It waits for you.
- "Put every fee and due date in one place," then "add who leads each one."
- "Which payments came in?" The assistant's own `search_payments` tool answers, and each payment is marked in the app's own table, with a note for what the table does not say.
- Press `/` on the page and ask "Who leads the museum work?"

`MODEL` picks another model, such as `openai/...`, with that provider's key. CopilotKit's telemetry is off in the start script.

How it works: [docs/ASSISTANTS.md](../../docs/ASSISTANTS.md).
