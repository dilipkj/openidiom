# SDK reference

`OpenIdiom.init`, the handle it returns, its events and the adapter underneath. In an app with a build step, `npm install openidiom` gives the `openidiom` imports below, with their types. With no build step, use this skill's `assets/openidiom.js`: the same names are on `window.OpenIdiom`. The server is `npx openidiom-server`, or `assets/openidiom-server.mjs`.

## Contents

1. Packages and builds
2. `OpenIdiom.init(config)`
3. The handle
4. Events and the ask result
5. Approval cards and outcomes
6. Lines the app speaks
7. Views and findings
8. Instant commands
9. Your own UI or a custom adapter
10. Trail and export helpers
11. Look and feel

## 1. Packages and builds

| Import | What it holds |
|---|---|
| `openidiom` | The engine: policy, gate, planner, runner (`createOpenIdiom`), trail, export. No DOM and no Node APIs, so it runs in a page, a service worker, Node or a Worker |
| `openidiom/web` | The browser layer: page reader, marks, orb, bar, voice, DOM adapter, `init`, `registerWebMCP` |
| `openidiom/providers` | `anthropic`, `openaiCompatible`, `gemini`, `proxy`, `onDevice`, `mock`, `listModels` |
| `openidiom/server` | `createOpenIdiomHandler`, the key proxy that re-runs the gate |

To build them from a checkout of the repository:

- `node scripts/build-sdk.mjs` writes `packages/sdk/dist/openidiom.js` (one script, global `OpenIdiom`: engine, web layer and the fetch-based providers, without the Anthropic SDK), `openidiom.esm.js`, `openidiom-engine.esm.js`, and `openidiom-engine.js` (the engine, the DOM adapter and the orb, not minified, for a page with its own prompt box: [artifact.md](artifact.md), section 8).
- `node scripts/build-server.mjs` writes `packages/server/dist/openidiom-server.mjs`. Run it with `node packages/server/dist/openidiom-server.mjs` (default `127.0.0.1:8787`).

The engine and the browser layer have no runtime dependencies. Only the `anthropic` provider and the server import `@anthropic-ai/sdk`.

## 2. `OpenIdiom.init(config)`

Wires the DOM adapter, the bar, voice, marks and the runner, and returns the handle. In the script build it is `window.OpenIdiom.init`; from a bundler, `import * as OpenIdiom from 'openidiom/web'`. The config has four groups of fields.

**The app.**

| Field | Notes |
|---|---|
| `app` | One line describing the app. It goes into the prompt |
| `pages` | An array, or a function returning one: `{ id, name, about?, url?, aliases?, prefix?, title? }`. Ids use letters, digits and hyphens. `aliases` are lower-case spoken names for "open ...". `prefix` is the passage id prefix for this page's unmarked text (default `P`) |
| `current()` | Id of the page on screen |
| `go(id)` | Navigates with the app's own router. May return a promise. Open Idiom then waits up to 1.5 s for `current()` to match |
| `read(pageId)` | Optional. Passages of a page that is not on screen, `{ id, text, heading? }[]`, so the model can see it without a page move. Without it such pages are "not loaded" |
| `controls` | An array, or a function returning one. See below |
| `root` | Where the current page is read. Default `[data-openidiom-read]`, then `main`, then the body |
| `scroller` | The element that scrolls, when it is not the document |
| `back()` | Optional. The app's own back. Default: the pages Open Idiom visited |
| `showView(view)` | Optional. Draws a saved view. Left out, a small built-in panel shows it |

Passages come from `[data-openidiom-passage]` elements when the page has them (the attribute value is the id; an empty value gets the next free id; a repeated id is read once). Otherwise the reader walks the root: text grouped by block, a table row as one passage (cells joined with ` | `), runs of short list items merged (joined with ` • `), blocks over about 600 characters split at sentence ends, ids `P1, P2, ...` in document order. It skips scripts, styles, hidden elements, field values, anything matching the policy's `off_limits`, and Open Idiom's own UI (`[data-openidiom-ui]`). Each passage keeps the nearest heading above it; `data-openidiom-heading="..."` on an element sets one by hand. Passages on screen rank higher, navigation chrome lower.

**Controls.** `{ id, page, kind, label, about?, intent?, options?, risk }` plus `el` (a CSS selector, an element, or a function that finds it), an optional `ring` (where the outline goes when Open Idiom fills it), and functions where the plain behavior is not enough. With only `el`, fill sets the value and sends `input` and `change`, a toggle sets `checked` (or clicks a switch), and run clicks it.

| Function | Kinds | Does |
|---|---|---|
| `get()` | field, choice, toggle | Current value: text, or `true` / `"on"` for a toggle that is on |
| `set(value)` | field, choice, toggle | Sets it, visibly. Text for a field or choice, a boolean for a toggle |
| `ready()` | button | When the control cannot run now, the reason as a sentence; empty when it can. It becomes `notReady`, goes into the prompt, and is spoken when a press is blocked. It is read with the snapshot, before the answer's own fills, so do not make it depend on a field the same answer fills |
| `describe()` | `asks`, `clickOnly` | What would run, with real values: part or all of an `ApprovalInfo`. Default: title "`<label>`?", detail from `about` and the other values on the page, snap from those values |
| `target` | any that asks | A selector or element: what the card is about, marked on the page while it is open, such as the row a delete removes. Default: the control |
| `run()` | button | Does it, only after approval for a control that asks. May return a `RunOutcome`. Default: clicks `el` |

`intent` is one word the policy can name (`change`, `send`, `delete`, `pay`, `filter`, `export`). `risk` is `runs`, `asks` or `clickOnly`; the policy can make it stricter, never looser. `options` lists a choice's values (read from a `select` when left out). While `run()` is working, `openidiom.adapter.running(id)` is true, so the app can tell Open Idiom's click from the person's.

**The runner.**

| Field | Default | Notes |
|---|---|---|
| `provider` | required | A `Provider`, `null`, or a function returning one (or a promise of one) per ask. `null` means the offline matcher |
| `policy` | built-in defaults | A policy object or the text of a policy file |
| `role` | none | Selects `roles.<name>` in the policy |
| `actor` | `"local"` | Who is asking, written to the trail |
| `trail` | this browser's `localStorage`, else memory | A `TrailStore` (`localStorageStore(key)`, `memoryStore()` or your own) |
| `name` | `"Open Idiom"` | What the assistant is called: in the prompt, the bar, its lines and the trail |
| `onUnanswered(ask, { id, via, page, said })` | none | Called when nothing on the pages answered, before anything is said. Return `true` to hand the ask to the app's own assistant. While it is set, a spoken line waits until something has been shown |
| `lines` | built-in | Override any line the app speaks (section 6) |

`createOpenIdiom` (section 9) also takes `offlineFallback` (default on), `maxTokens` and `now`.

**The bar and voice.**

| Field | Notes |
|---|---|
| `voice` | `{ speak?, handsFree?, lang? }`. `speak: false` starts with spoken replies off; `handsFree: false` hides the hands-free toggle; `lang` defaults to the page's `lang` |
| `voice.tinyASR` | Optional local recognition. Set `{ model: '/speech/en-ru-uk.tzf.gz', hints: ['Acme'] }` with a matching `voice.lang`. Serve the two `assets/tinyasr-*.js` scripts next to the model, TinyASR v10 WASM and Silero VAD on the app's origin. See the [setup guide](https://github.com/openidiom/openidiom/blob/main/docs/SDK.md#tinyasr) |
| `features` | `{ mic, handsFree, voice, themes, trail, point }`, each on unless set to false. `mic` covers the button and the talk key. `themes` is the choice of color in Settings: the person's pick wins over `theme`, and `themes: false` keeps everyone on yours |
| `hotkey` | The talk key, held to speak. Default `'Alt+S'` (⌥S on a Mac). `false` turns it off; `'Space'` is opt-in |
| `mode` | What the bar says is answering, such as `'Live model'`. Default: the provider's label |
| `reserve` | Leaves room at the end of the page so the pill never covers the last line. Default true |
| `chips` | Suggested asks per page id; the key `"*"` covers pages with none |
| `theme` | `cobalt` (default), `vermilion`, `oxide`, `olive`, `petrol` or `juniper` |
| `placeholder`, `position` | Input hint; `'center'` or `'right'` |
| `mount` | The bar's host element. Default: a new element at the end of the body |
| `storageKey` | Prefix for what the layer keeps in `localStorage` (theme, voice choice, recent asks). Default `openidiom` |

## 3. The handle

| Member | Does |
|---|---|
| `ask(text, { via? })` | Runs one ask, typed or voice. Always resolves with an `AskResult`; nothing throws out of it. A new ask stops the running one and drops any open approval card |
| `perform(action, { via? })` | Runs one action from outside the planner under the same gate and trail, for example from a WebMCP tool. Resolves with the `Decision` |
| `confirm({ title, rows, confirmLabel, run, id?, intent?, detail?, askLine?, noLine?, clickOnly?, signal? })` | Puts something the app does itself behind the same card. Resolves with `{ outcome }`: `approved` (with `result`), `declined`, `dropped`, `blocked` (with `rule`, `reason`) or `failed` (with `error`). Never throws. `run` is called only after the person approved |
| `personPress(controlId)` | The person pressed an `asks` control by hand: the same card, marked "Please confirm" |
| `decide(approve, how)` | `how` is `'click'` or `'word'`. On the handle from `init` it only declines: `decide(true)` returns `false`, and so does a yes sent through `ask()`. With `createOpenIdiom` and your own card, call it only from the person's own click or word. A word on a `clickOnly` card is refused |
| `stop()` | Stops the running ask and hushes speech |
| `on(event, fn)` | Subscribes. Returns an unsubscribe function |
| `setPolicy(policy)` | Returns `{ ok, errors }`. A policy with errors is not applied |
| `setRole(role)` | Switches role, or clears it with `undefined` |
| `policy`, `pending`, `history`, `findings`, `views`, `trail`, `busy` | Read-only state: the resolved policy, the open card, the last turns, kept findings, saved views, the trail, whether an ask is running |
| `bar`, `adapter`, `destroy()` | `OpenIdiom.init` only: the bar, the DOM adapter, and a teardown that removes the bar, marks and listeners |

## 4. Events and the ask result

| Event | Payload |
|---|---|
| `state` | `{ state, ask?, box?, label? }`. States: idle, listening, thinking, going, landed, speaking, ask, done, cant |
| `heard` | `{ text, final }` from the microphone |
| `say` | `{ id, ask, text, source: 'model' \| 'app' }`. `app` when the app replaced the model's line |
| `hush` | Speech stopped |
| `action` | `{ ask, ms, decision }` for every gated line |
| `approval` | `{ card }`, or `{ card: null, closed: { id, target, outcome } }` when it closes: `approved`, `declined` or `dropped`. `Decision.card` has the same id |
| `finding` | A `Finding` |
| `view` | A `SavedView` |
| `trail` | Each `TrailEntry` as it is written |
| `status` | `{ text }` for the status line |
| `done` | The `AskResult` |
| `error` | `{ message, code? }` |

`AskResult` fields: `id, ask, via, instant?, said[], pointed[]` (passage ids), `pages[]` (visited, starting where the ask began), `verified, blocked, went, acted, asked, views, firstHighlightMs, ms, hops, engine, stop, usage?, allowance?, handedOff?, decisions[]`. `stop` is `end`, `max_tokens`, `refusal`, `aborted`, `instant`, `policy`, `offline`, `error` or `stopped`.

## 5. Approval cards and outcomes

`ApprovalInfo` (from `describe()`): `{ title, detail, snap, askLine?, noLine?, confirmLabel? }`. `confirmLabel` is the verb on the button ("Save changes", "Delete deal"). `snap` is any string that changes whenever what would run changes; on approve it is compared again and a change asks again. `askLine` is spoken when the card appears ("Ready to save the Acme renewal. Approve?"), `noLine` on decline.

`ApprovalCard` (the `approval` event): `{ id, kind: 'control' | 'go' | 'confirm', target, by: 'openidiom' | 'you', title, detail, note, clickOnly, confirmLabel? }`. `kind: 'go'` is a navigation that needs a say-so, such as a log out link.

**Declining puts the form back.** Every field Open Idiom filled for the card returns to the value it had, on decline, on a new ask and on stop. A value the person changed meanwhile stays, and Open Idiom says so. A control with its own `get` and `set` must round trip: `set(get())` changes nothing.

`RunOutcome` (from `run()`): `{ say?, receipt?, passage? }`. The app speaks `say` itself, keeps `receipt` as a finding, and `passage` names where the result now shows.

## 6. Lines the app speaks

Override any of them with `lines`: `off`, `siteBlocked`, `nothingToRead`, `hostBlocked`, `noModel`, `allowanceOut`, `refused`, `failed`, `notFound`, `declined`, `approveAsk`, `clickOnlyNote`, `approveNote`, `byCodeNote`, `approveNoteHold`, `approveNoteTyped`, `spokenHeld`, `spokenOff`, `offLimits`, `keptEdit`, `notRestored`, `changedNote`, `notReady`, `offline`, `goAsk`. Keep them short and plain; they are spoken.

## 7. Views and findings

A finding is `{ id, ask, passage, page, claim, at, receipt? }`, always tied to a passage.

A view is text only, never markup, in one of seven kinds:

| Kind | Body |
|---|---|
| table | `columns`, `rows: [{ cells, chunk }]` |
| timeline | `items: [{ when, what, chunk }]` in date order |
| steps | `items: [{ title, detail, chunk }]` |
| checklist | `items: [{ text, chunk }]` |
| numbers | `items: [{ label, value, note, chunk }]` |
| bars | `items: [{ label, value, display, chunk }]` |
| cards | `items: [{ title, detail, chunk }]` |

Caps: 40 rows, 8 columns, 200 characters a cell. A row that names no known passage is left out (`leftOut` counts them), and a figure that is not in its passage is emptied. A saved view adds `id, ask, at`. Draw views from these shapes with `textContent`, give each row a link back to its passage, and store them where the app stores user data. Views saved in shared storage are visible to everyone who can read it: say so.

### Custom views

`customViews: true`, or `{ mount, nav, components, look, store, share }`. `slates` is the earlier name and still works. The handle's `customViews` has `saved`, `open`, `show(id)`, `close()`, `save(title?)`, `rename(id, title)`, `copy(id)`, `move(id, by)`, `remove(id)`, `restore(id)`, `undo()`, `refresh()`, `addNote(text, { block, row })`, `removeNote(id)`, `sendNotes()`, `share()`, `linkOf(id)`, `stopSharing(id)`, `on(fn)`, and is `null` when they are off. `showView` is not called while they are on.

A component is `(view, { open }) => Element | null`. `view` has `kind`, `title`, `columns` (`{ name, type: 'date' | 'amount' | 'text' }`), `rows` (`{ chunk, page, state?, cells: [{ text, was? }] }`), `groups` (`{ name, rows }`), `total?` (`{ column, text }`) and `roles` (`when`, `title`, `value`: column indexes, or -1). `open(row)` closes the view and shows the row's source. Draw `was` beside a changed value, and return `null` for a block with a `state` or groups you do not draw. Set text with `textContent`.

**Notes.** The person presses Add a note, clicks rows or headings, writes, and sends them as one ask. The answers come back beside each note, with a link to the source. Up to 30 notes a view, 280 characters each, 12 at a time.

**Sharing.** `share: { endpoint, token? }` names an Open Idiom server started with `OPENIDIOM_SHARES=true`, its data folder on a volume, and the app's address in `OPENIDIOM_ALLOWED_ORIGINS`. The person makes the link, picks how long it works and can turn it off; notes from whoever has it come back into the view. The copy is locked with a key that stays in the link, so the server cannot read it, and everyone who has the link can.

Row states: `gone` (its passage is no longer there), `check` (it was reworded), `old` (its page could not be read), `hidden` (the policy keeps it from this person; its cells are empty).

## 8. Instant commands

Matched locally, no model, about a millisecond, logged as `instant`: scroll down or up (a bit), page down or up, again or more, top, bottom, next or previous section, section N, clear, stop or quiet, go back, and open, go to or show a page by name or alias. While a card is open: yes, approve, confirm, go ahead, do it approve; no, cancel, not now, never mind decline. "ok" and "sure" are left out on purpose. `open` still goes through the gate.

## 9. Your own UI or a custom adapter

`OpenIdiom.init` gives the standard bar. For your own UI, or an app that is not a DOM page, use the engine directly:

```js
import { createOpenIdiom } from 'openidiom';
const openidiom = createOpenIdiom({ adapter, provider, policy });
openidiom.on('say', ({ text }) => caption(text));
openidiom.on('approval', ({ card }) => showCard(card)); // your buttons call openidiom.decide(true, 'click')
```

An `AppAdapter` is Open Idiom's eyes and hands:

| Method | Required | Does |
|---|---|---|
| `snapshot({ ask?, reason })` | yes | Everything the planner may see: `{ app?, page, title?, url?, lang?, pages, passages, controls, inView?, selection? }`. Called at the start of each plan and after a move. `ask` lets a big app hand over only what matters; a passage keeps its id |
| `go(pageId)` | yes | Navigate; resolve once the page can be read |
| `highlight(passageId, range, note?)` | yes | Mark the verified range and bring it into view. Return its box for the orb |
| `ink(passageId, range, shape)` | yes | Circle or underline the range |
| `clearMarks(scope)` | yes | `'highlights'` on a new ask, `'all'` on "clear" |
| `fill`, `setToggle` | for act mode | Set a control visibly |
| `capture`, `restore` | for act mode | Read a control's value before a fill, and put it back on decline. Without them a decline says the form is still changed |
| `target` | optional | Mark what an open card is about |
| `describe`, `run` | for `asks` controls | The approval card, then the action |
| `scroll`, `back` | for instant commands | Return false when there was nothing to do |
| `showView` | for views | Draw a saved view |

`range` is `{ start, end }`, character offsets into the passage text, end exclusive. The browser layer's `Marks` class draws highlights with the CSS Custom Highlight API, so the page's DOM is never changed.

**WebMCP.** `registerWebMCP(openidiom)` exposes the same pages and controls as WebMCP tools with read-only and consequential hints, and routes every call through `openidiom.perform`, so an outside agent meets the same gate.

## 10. Trail and export helpers

From `openidiom`: `createTrail({ store?, now? })`, stores `memoryStore()`, `localStorageStore(key)`, `indexedDbStore(dbName)`; `verifyEntries(entries)`, `toJSONL(entries)`, `fromJSONL(text)`; `toOTLP(entries, { serviceName?, resource? })` and `postOTLP(endpoint, entries, opts?)` (one trace per ask, a span per model call with GenAI attributes, actions and approvals as span events); `createAGUIStream(openidiom, { threadId? })` maps live events to AG-UI events. The trail itself: `append`, `entries({ ask? })`, `verify()` (`{ ok, count, brokenAt? }`), `prune(keepDays)`, `clear()`, `on(fn)`.

## 11. Look and feel

- At rest it is the orb alone. While Open Idiom listens or answers, a pill beside the orb holds the words (at most three lines) and Stop, then folds away. Hover (140 ms), a click on the orb or `/` opens the ask field: up to four suggestions, the microphone, Send once there is text, and a small settings icon. Settings hold Hands-free, Voice replies, Marks (or Color), Custom views, Recent, Found and Trail, and each opens in the same panel. The bar closes 650 ms after the pointer leaves, never while the ask field has focus or text. Esc steps back one level, stops a running answer, then closes. After an ask it collapses so the highlight and the caption both show.
- The approval card pours out of the pill: a small picture of what is about to happen, title, detail, note, Decline and the approving button with the card's `confirmLabel`. The approving button is never focused. A `clickOnly` card for something that cannot be undone has to be held for 0.9 seconds, by pointer or by key; a click sent by a screen reader is taken as it is. The page scrolls so the thing the card is about stays in sight.
- `markStyle` sets how answers are marked: `highlight-circle` (default), `highlight`, `highlight-line`, `underline`, `circle`, `bracket`, `spotlight` or `handwriting`. `markInk` sets the pen: `honey` (default), `aurora`, `ocean`, `blossom`, `moss` or `graphite`. The person can pick another in the settings. The Trail panel plays the last ask again, step by step, with no model call.
- Themes, one solid orb color each: `cobalt` (default), `vermilion`, `oxide`, `olive`, `petrol` or `juniper`. Light surfaces, WCAG AA contrast, visible focus rings, 44 px touch targets, `aria-live="polite"` on the caption, no layout shift, no sideways scroll at 360 px.
- Every UI piece is a plain class mounted into a shadow root, so no custom element is required. `<openidiom-bar>` and `<openidiom-orb>` are optional wrappers. Under reduced motion the orb holds still shapes and marks do not animate.
