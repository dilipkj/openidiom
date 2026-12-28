# Glossary

The words the guides use, in plain terms.

## The words

| Word | What it means |
|---|---|
| Ask | One thing a person asks, by typing, talking or pointing. |
| Orb | The small dotted circle at the bottom of the page. A click on it opens the bar. |
| Bar | The ask field with its suggestions, microphone, pointing button and settings. |
| Passage | A piece of the app's text that Open Idiom can quote and mark. It has an id such as `D2`. |
| Highlight | Words marked on the page as the answer. They are always words that are really on the page. |
| Ink | A circle or an underline drawn on a quote. |
| Margin note | A few words written beside a highlight. |
| Page | A place in the app that Open Idiom may open. Each has an id, a name and one line about what it holds. |
| Not loaded | A page Open Idiom can open but cannot see yet. |
| Hop | Opening a page to read it and asking again there. One ask may take a small number of hops. |
| Control | A field, a choice, a switch or a button that Open Idiom may use. |
| Risk | How careful Open Idiom is with a control: `runs`, `asks` or `clickOnly`. |
| Intent | One word for what a control does, such as `edit`, `send`, `delete` or `pay`. The policy names intents. |
| Say-so | The person's approval. "Needs your say-so" is the phrase on the approval card. |
| Approval card | The card that stops a save, a send, a payment or a delete until the person answers. |
| Click only | A card that only a click can approve. A spoken or typed yes is refused. |
| Receipt | A line kept after an approved change, such as "Saved the Acme Corp renewal." |
| Finding | A claim Open Idiom kept, tied to the passage that supports it. |
| View | A table, timeline, list or set of figures built only from passages. |
| Custom view | A page a person asked for, made from the app's own pages. The option is `customViews`. Older code calls it a slate. |
| Plan | The model's reply to one ask: a few lines, each one action. |
| Verb | The kind of action in a line: `go`, `fill`, `press`, `highlight`, `say`, `finding`, `ink` or `view`. |
| Gate | The code that checks every line a model writes before it runs. |
| Policy | The file that says what may be read, masked, done and never done. |
| Role | A named set of changes to the policy for some people. |
| Kill switch | `enabled: false` in the policy. Every ask stops before anything is read. |
| Masking | Replacing card numbers, ID numbers and secrets with dots before text leaves the page. |
| Off limits | Parts of a page that are never read and never touched. |
| Trail | The record of every ask, read, action and approval, chained with hashes. |
| Replay | Going through the last ask again, step by step, with no model call. |
| Provider | Where the model call goes: your server, a key in the browser, a local model, the built-in model or none. |
| Proxy | The provider that sends the ask to your own Open Idiom server, which holds the key. |
| Keyword matcher | What answers when there is no model. It finds the closest words on the page. |
| Instant command | An ask that runs on the device with no model call, such as "open deals" or "scroll down". |
| Free allowance | A few free asks a day from an Open Idiom server, counted per install and per network. |
| Install id | A random value made in the browser to count free asks. It says nothing about the person. |
| Bookmarklet | A bookmark that puts Open Idiom on a page you did not build, to try it once. |
| Connector | The way to use Open Idiom inside a Claude chat, with no key. |
| Skill | The folder an agent such as Claude, ChatGPT or Codex reads to add Open Idiom to an app. |
| Eval kit | A set of asks with pass or fail, to measure Open Idiom on an app. |
| Browser check | `npx openidiom-check`. It opens your app, asks, and checks that an answer lands. |
