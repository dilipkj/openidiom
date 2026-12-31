# Everything Open Idiom does

Each feature, whether it is on, and where its guide is. All of it is a preview.

## Asking

| Feature | What the person gets | On by default | Guide |
|---|---|---|---|
| Typing | Click the orb, or press `/`, and type | Yes | [SDK](SDK.md#the-bar) |
| Talking | Hold Alt+S (⌥S on a Mac) or the microphone button, and let go to send | Yes, where the browser can listen | [Voice](SDK.md#voice) |
| Hands-free | The microphone stays open, and each pause sends the ask | Off until the person turns it on | [Voice](SDK.md#voice) |
| Listen on device | The sound of a voice never leaves the computer, or the microphone is refused | A switch, where the browser has it | [Voice](SDK.md#voice) |
| TinyASR | Talk on the device even when the browser has no speech recognizer | Off until the app hosts the files and sets `voice.tinyASR` | [TinyASR](SDK.md#tinyasr) |
| Pointing | Point at a figure, a line or a button and ask "what is this?" | Yes | [Pointing](SDK.md#pointing) |
| Suggestions | A few asks to try on each page | When you give `chips` | [SDK](SDK.md#every-field) |
| Instant commands | "open deals", "scroll down", "go back", "say that again", "show me again", with no model call | Yes | [Instant commands](SDK.md#instant-commands) |
| First steps | One short try on the first visit | When the page has a suggestion | [SDK](SDK.md#every-field) |

## Answering

| Feature | What the person gets | On by default | Guide |
|---|---|---|---|
| Going to the page | Open Idiom opens the page that holds the answer, with your router | Yes | [Pages](SDK.md#pages) |
| Reading ahead | Menu pages are read when the person reaches for the bar, so an answer on another page comes sooner | With `auto()` | [Reading pages ahead](SDK.md#reading-pages-ahead) |
| Highlights | The app's own words, marked. A quote that is not on the page is never marked | Yes | [Passages](SDK.md#passages) |
| Mark styles and margin notes | Highlighter, underline, circle, bracket or spotlight, picked in the settings | Yes | [The bar](SDK.md#the-bar) |
| One spoken line | The answer and the one thing that matters most, 24 words at most, spoken and shown | Yes | [Voice](SDK.md#voice) |
| A natural voice | Your server speaks the line with a voice service | When the server has a voice key | [Voice](SDK.md#voice), [Server](SERVER.md#settings) |
| Findings | What Open Idiom found, kept with its source | Yes | [Findings and views](SDK.md#findings-and-views) |

## Doing things

| Feature | What the person gets | On by default | Guide |
|---|---|---|---|
| Filling fields | Open Idiom types into the app's own field, in plain view | In `mode: act` | [Controls](SDK.md#controls) |
| The approval card | Nothing is saved, sent or deleted before a yes. Money and deletes need a click | Yes | [The approval card](SDK.md#the-approval-card) |
| Declining | Every field Open Idiom filled goes back to what it was | Yes | [Declining](SDK.md#declining-puts-the-form-back) |
| Receipts | A line kept after an approved change | When your `run()` returns one | [Findings and views](SDK.md#findings-and-views) |

## Custom views

| Feature | What the person gets | On by default | Guide |
|---|---|---|---|
| Custom views | A page the app never had, made from its own pages and in its own look | `customViews: true` | [Custom views](SDK.md#custom-views) |
| Building on it | "add the contact for each one", "only the January ones": the next ask changes the view they have, even after a look at another page | With custom views | [Custom views](SDK.md#custom-views) |
| One row from several pages | A deal, its contact and its plan, from three pages, in one row. Each value is checked where it came from | With custom views | [What keeps it honest](SDK.md#what-keeps-it-honest) |
| Saving | Saved views are in the app's menu, and read their values again when opened | With custom views | [Options](SDK.md#options) |
| Notes | Point at rows, write beside them and send them together. The answers come back beside each note | With custom views | [Notes](SDK.md#notes) |
| Activity page | The developer sees what people asked, what had no answer, and how many visits joined two ways of working, behind one password | `activity` in the page and `OPENIDIOM_ADMIN_PASSWORD` on the server | [Run and manage it](MANAGE.md) |
| Sharing | A private link to a copy. The other person can write notes, and they come back | `customViews: { share }` and a server with sharing on | [Sharing](SDK.md#sharing-a-view), [Server](SERVER.md#shared-views) |

## Control and proof

| Feature | What you get | On by default | Guide |
|---|---|---|---|
| The policy file | What may be read, masked, done and never done, and a kill switch | Yes, with careful defaults | [Policy](POLICY.md) |
| Roles | Different rules for different people | When you name them | [Role profiles](POLICY.md#role-profiles) |
| The gate | Every line a model writes is checked before it runs | Always | [Security](SECURITY.md#threat-model) |
| The trail | Every ask, read, action and approval, hash chained | Yes | [Trail and export](SDK.md#trail-and-export) |
| Replay | The last ask again, step by step, with no model call | Yes, in the Trail panel | [The bar](SDK.md#the-bar) |
| The eval kit | 74 asks with pass or fail, and your own | `npx openidiom-eval` | [Testing](../skills/openidiom/references/testing.md) |
| The list of controls | What Open Idiom can use on a page and what needs a name, with a picture | `npx openidiom-check --map` | [See what it can use](SDK.md#see-what-it-can-use) |
| The browser check | Opens your app and checks that an answer lands | `npx openidiom-check` | [Checking in a browser](SDK.md#check-your-app) |

## Ways to add it

| Way | For | Guide |
|---|---|---|
| One sentence for your agent | Any coding agent. It installs Open Idiom, connects it and checks it in a browser | [Setup](SETUP.md) |
| The SDK | You write the code | [Quickstart](QUICKSTART.md) |
| Zero setup, `OpenIdiom.auto()` | An app that has declared nothing | [Zero setup](SDK.md#zero-setup-openidiomauto) |
| The skill | Claude, ChatGPT, Codex and other agents that take skills | [The skill](../skills/openidiom/SKILL.md) |
| With your assistant | An app that has one already: CopilotKit, or your own. Its model answers on the page, with two tools | [Assistants](ASSISTANTS.md) |
| Rows from your assistant's tools | What HubSpot, a sheet or an MCP server gives your assistant is marked in the app's own grid at once, with a note for what the grid does not say | [Assistants](ASSISTANTS.md#rows-your-assistants-own-tools-bring-back) |
| Long grids | A row the grid has not drawn is looked for, with its search box or by scrolling | [SDK](SDK.md#grids-that-draw-only-the-rows-on-screen) |
| Inside Claude | Your app, or a document, in a Claude chat, with no key | [Connector](CONNECTOR.md) |
| The bookmarklet | Any page, to try it once | [The bookmarklet](SDK.md#the-bookmarklet) |
| WebMCP | An agent in the browser that uses your app through Open Idiom's gate | [WebMCP](SDK.md#webmcp) |

## Where the model runs

Your own server with your key, a person's own key in their browser, a model on the computer, the browser's built-in model, or no model at all: a keyword matcher answers. See [Providers](PROVIDERS.md).
