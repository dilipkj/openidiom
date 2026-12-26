# Set up Sayso in this app: steps for a coding agent

A person pasted one sentence that sent you here. This page tells you how to add Sayso to their web app, connect it, and prove in a real browser that an answer lands. It works for any agent that can edit files and run commands. If you are a person, the [quickstart](QUICKSTART.md) is written for you.

Sayso puts a small orb at the bottom of a web app. Someone asks by typing, talking or pointing. Sayso opens the right page, highlights the answer in the app's own words and says one short line. Before anything is saved, sent, paid or deleted, it stops and waits for that person.

## Rules for you

- **Never ask for a model key, and never read, print or write one.** The person puts their key in their own terminal or their host's settings. A key must not be in a page, a file in the repository or a log.
- **Never approve a card**, and never lower a control's risk to get past one.
- Work on a branch, on a copy with made-up data. Do not deploy, publish or push unless the person asks.
- Add what these steps name and leave the rest of the app alone.
- Say what you did not test.

## 1. Look before you add

Find out how the app is built (framework, bundler, package manager), which command starts it, which address it opens at, and whether it needs a sign-in. You need Node 20 or later. If the app is not a web page, stop and say so.

## 2. Install

Use the package manager the app already uses:

```bash
npm install github:dilipkj/sayso-skill
# or: pnpm add github:dilipkj/sayso-skill
# or: yarn add @sayso/sdk@github:dilipkj/sayso-skill
# or: bun add github:dilipkj/sayso-skill
```

The code imports it as `@sayso/sdk`. It installs from GitHub, because this is a preview.

With no build step, save [sayso.js](https://raw.githubusercontent.com/dilipkj/sayso-skill/main/skills/sayso/assets/sayso.js) next to the page. Everything is then on the global `Sayso`.

## 3. Start it once, in the browser

This first version needs no key and no other code. It finds the app's links, fields and buttons itself, and every button waits for a say-so.

**React (Vite and others).** Put `<SaysoBar />` once, near the top of the app:

```jsx
import { useEffect } from 'react';
import * as Sayso from '@sayso/sdk/web';

export function SaysoBar() {
  useEffect(() => {
    const sayso = Sayso.auto();
    return () => sayso.destroy();
  }, []);
  return null;
}
```

**Next.js.** The same file with `'use client'` on its first line, used in the root layout.

**Vue.** In the root component: `onMounted(() => { sayso = Sayso.auto(); })` and `onUnmounted(() => sayso?.destroy())`.

**Svelte.** In the root layout: `onMount(() => { const sayso = Sayso.auto(); return () => sayso.destroy(); })`.

**Anything else with a bundler.** Call `Sayso.auto()` once, after the page has loaded.

**No build step.**

```html
<script src="sayso.js"></script>
<script>Sayso.auto();</script>
```

If the app sends a Content Security Policy, `sayso.js` has to be allowed as a script. Later, the server's address has to be in `connect-src`.

## 4. Check that an answer lands

Start the app, then run this with its address:

```bash
npx sayso-check http://localhost:5173
```

It opens the app in the Chrome, Edge or Chromium that is already on the machine, at a desktop and a phone size. It clicks the orb, asks about a sentence it finds on the page, and passes only when the words are marked and on screen. It never approves anything, and it downloads nothing. With no build step, use `npx -y -p github:dilipkj/sayso-skill sayso-check <address>`.

Then **open the pictures** it lists in `.sayso-check/`. Look for an orb that covers one of the app's own buttons, and for a mark on the wrong words. The check cannot tell.

| It says | What to do |
|---|---|
| Nothing answered at that address | Start the app first, and use the address it prints |
| The page or the words it names are not from this app | Another program has that port. Use the address that this app's own start command printed |
| Sayso is not on this page | The component is not mounted on this route, or it ran on the server. It must run in the browser. Open the console for an error |
| This is a sign-in page | Run it again with `--sign-in`. A window opens and the person signs in. Never type their password yourself |
| It marked nothing on the page | The text may be in an image or a canvas, which Sayso cannot read. Try `--ask` with words that are on the page |
| Something shaped like a model key is in a file | Stop. Tell the person which file. The key has to move to their server and be replaced |
| No Chrome was found | Set `CHROME_PATH` to a browser on the machine, or ask the person to run the check on theirs |

Do not go on until it passes. If you cannot make it pass, say what it printed and what you tried.

## 5. Show the person

Tell them the address, that this version matches keywords and has no model yet, and three things to ask that you know are on their pages. Then ask whether they want real answers. If they only wanted a look, stop here.

## 6. Real answers

The page never holds the key. It sends the ask to a small server that does. While developing, that is one command, which **the person** runs in their own terminal, because it needs their key:

```bash
export ANTHROPIC_API_KEY=...        # the person types this
SAYSO_ALLOWED_ORIGINS=http://localhost:5173 npx sayso-server
```

Then point the page at it:

```js
Sayso.auto({
  provider: Sayso.proxy({ url: 'http://127.0.0.1:8787' }),
  policy: { model_hosts: ['127.0.0.1:8787'] },   // page text can go here and nowhere else
});
```

`curl http://127.0.0.1:8787/healthz` answers `"model":true` when a key is in place. For an app that real people use, mount the handler inside the app's own server, behind its sign-in: see [SERVER.md](SERVER.md#inside-your-own-app). Other models are in [PROVIDERS.md](PROVIDERS.md). Never point an app at Sayso's own demo server.

## 7. Declare the app

`auto` guesses. When the person wants to keep Sayso, change it to `Sayso.init` and name things, as in [the quickstart](QUICKSTART.md#4-declare-your-app):

1. The pages, with the app's own router for `current` and `go`.
2. The passages that hold answers, with `data-sayso-passage`, and `data-private` on what must never be read.
3. The controls. `runs` for what can be undone at once, `asks` for what saves or sends, `clickOnly` for money and deletes. When you are not sure, choose the stricter one, and tell the person what you chose.
4. A policy file: copy `sayso.policy.yaml`, change what the app needs, and run `npx sayso-check-policy`.
5. `slates: true` when people would like to see things from several pages in one place. This needs a model and a `read(id)`.

Then check the things that matter in this app, with your own asks:

```bash
npx sayso-check http://localhost:5173 \
  --ask "When does the Acme discount end?" --expect "January 15" \
  --ask "Move the close date to January 22 and save it" --expect-approval \
  --ask "What is the weather on Mars?" --expect-nothing
```

`--expect` wants those words marked or said. `--expect-approval` wants it to stop at a card, which the check then declines. `--expect-nothing` wants it to say that it cannot find an answer; use it only with a real model, because the keyword matcher always shows the closest words it has. These asks go to the person's model and cost what an ask costs.

## 8. Hand over

Tell the person, in plain words:

- What you added, and in which files.
- What the check printed, and what you saw in the pictures.
- Three asks to try, and the talk key: hold Alt+S, or ⌥S on a Mac.
- Which controls run at once, which ask first and which need a click.
- Where the key lives, and which address the page's text goes to.
- What you did not test. The microphone is always on that list.

Every feature, with how to turn it on, is in [FEATURES.md](FEATURES.md).
