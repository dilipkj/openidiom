# Open Idiom inside Claude

An Open Idiom server can also be a custom connector. A person adds one web address to Claude, and Claude can then open your app inside the chat, show answers on it, and prepare changes the person approves on the screen. There is no zip to install and no model key anywhere: Claude itself does the thinking, on the person's own plan.

**Status.** Built and tested with the official MCP client and the official MCP Apps host code in Chromium. It has not been run inside the real Claude yet, because that needs a public address. The microphone has not been tried in Claude's frame either.

## What the person sees

- **Ask in the chat.** "Open Northbeam. When does the Acme discount end?" Claude opens the app in the conversation, and Open Idiom goes to the page, highlights the words and says one line.
- **Ask on the screen.** The orb is there, with typing, voice and pointing. The ask goes into the chat as the person's own message. Claude asks the person to allow that, or puts the text in the message box for them to send.
- **Write notes on a custom view.** They point at rows, write beside them and press Send. The notes go into the chat as one message, and Claude changes the view or answers beside each note.
- **Approve on the screen.** A change stops at the same approval card as anywhere else. Claude has no tool that answers it.
- **Open a document.** "Open this contract in Open Idiom and show me the notice period." Claude hands over the text, and it opens in a reading page that can only be read and pointed at.

## The tools

| Tool | What it does |
|---|---|
| `open_app` | Opens the app in the chat |
| `open_document` | Opens a text of up to 120,000 characters in the reading page |
| `look` | Gives Claude what Open Idiom would send any model: the readable pages and controls after the policy, and the rules for answering |
| `show` | Carries out the lines Claude wrote, each one through the gate, and says what landed. When a quote was wrong it returns the closest words once, so Claude can put it right |

## Try it

It needs a public `https` address, because Claude calls it from its own servers. Build your page as described below, then:

```sh
OPENIDIOM_CONNECTOR_DIR=./connector npx openidiom-server    # answers at /mcp
```

Once it is public, open [claude.ai/customize/connectors](https://claude.ai/customize/connectors), press **Add**, then **Add custom connector**, and enter `https://<your address>/mcp`. Choose **No sign-in**. In a new chat, press **+**, then **Connectors**, and switch it on: that is per chat. A free plan can hold one custom connector.

## Your own app

1. Build your app as **one HTML file** with its scripts, styles and pictures inside it. The frame in the chat loads nothing from other addresses.
2. Load `openidiom.js`, then `openidiom-claude.js` (both are in the package: `openidiom/openidiom.js` and `openidiom/openidiom-claude.js`), and hand Open Idiom over:

```html
<script>
  const claude = OpenIdiomClaude.connect();
  const openidiom = OpenIdiom.init({
    pages, current, go, controls,
    policy: { model_hosts: ['claude.ai'] },
    provider: () => (claude.connected ? claude.provider : myProvider),
  });
  claude.attach(openidiom);
</script>
```

3. Put it in a folder as `app.html`, with a `connector.json`, and start the server with `OPENIDIOM_CONNECTOR_DIR` set to that folder:

```json
{ "name": "Northbeam", "about": "A small CRM: deals, contacts and billing.", "connectDomains": ["https://api.example.com"] }
```

`connectDomains` lists the hosts your page calls. Everything else is blocked by the frame. `reader.html` in the same folder adds `open_document`; leave it out and the tool is gone.

With a bundler, import `connect` from `openidiom/claude`. The link also has `inside`, true when the page is in a frame that a chat may be holding, `context`, what the chat says about itself, such as its theme, and `canFullscreen`, `fullscreen`, `toggleFullscreen()` and `onChange(fn)`; an app draws its own full screen button. On an ordinary web page `connected` stays false and nothing else changes.

In your own server, `openidiom/server` has the pieces: `createOpenIdiomConnector({ app, reader, name, about, publicUrl, secret })` returns a handler, and `withConnector(rest, connector)` puts it in front of another one.

## What keeps it safe

- **The gate and the policy are the same.** `look` returns only what the policy lets a model read, masked, and only when `model_hosts` allows `claude.ai`. Each line of `show` is checked. The trail records each read and action.
- **Claude cannot approve.** While a card is open, `show` is refused. An ask that Claude passes on never counts as the person's word, so "approve" from Claude does nothing. Declining puts the fields back.
- **Each screen has an id and a key.** Claude knows the id, which names the screen. The key goes only to the page, and without it nobody can listen to that screen or answer for it.
- **The server keeps nothing.** It passes messages between Claude and an open screen, in memory. The log has a time, a path and a status, never ids or content.

## Limits

- **No sign-in.** Anyone who has the address can use the connector and open the app page. That is fine for a demo with made-up data. Put your own sign-in in front before the page or its API holds real data.
- **One instance.** The screen and Claude have to reach the same process. After a restart, open the app again in the chat.
- **Waits.** Claude waits up to 40 seconds for a screen. A person's ask on the screen waits 3 minutes for Claude.
- **A screen Claude has closed is gone.** Claude is told to open the app again.
- **Full screen, voice and app frames depend on the client.** Typing works where the microphone does not.
