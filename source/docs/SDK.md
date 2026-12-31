# The Open Idiom web SDK

`OpenIdiom.init` adds Open Idiom to a web app you own. A person asks by typing or by voice. Open Idiom opens the right page, highlights the exact words that answer, says one short line, and stops at an approval card before anything is saved, sent or deleted. Only the person can answer that card: with a click, or with their own words matched on the device.

This page covers every part of the web SDK. For a first run in ten minutes, read [QUICKSTART.md](QUICKSTART.md). The policy file has its own page, [POLICY.md](POLICY.md), and so do providers and the wire format, [PROVIDERS.md](PROVIDERS.md).

The [Northbeam sample CRM](https://openidiom.com/crm/) uses every piece described here. Its data is fictional.

## Install

```bash
npm install openidiom
```

This is a preview. The package is `openidiom`, with types:

| Import | Use |
| --- | --- |
| `openidiom/web` | Everything on this page. About 415 KB, 145 KB gzipped. |
| `openidiom/providers` | The model providers on their own. |
| `openidiom/server` | The handler for your own server. See [SERVER.md](SERVER.md). |
| `openidiom/agent` | For the assistant your app already has. See [ASSISTANTS.md](ASSISTANTS.md). |
| `openidiom/claude` | For a page inside a Claude chat. See [CONNECTOR.md](CONNECTOR.md). |
| `openidiom` | The engine alone, with no DOM: Node, workers, tests. |

```js
import * as OpenIdiom from 'openidiom/web';
```

With no build step, copy `openidiom.js` from the package's `skills/openidiom/assets` folder and load it with a script tag, which sets `window.OpenIdiom`:

```html
<script src="openidiom.js"></script>
<script>
  const openidiom = OpenIdiom.init({ /* ... */ });
</script>
```

`openidiom/web` and `openidiom.js` never contain `@anthropic-ai/sdk`, and the build checks for it, so a Claude key path cannot ship in a page by accident.

## A full example

This is the Northbeam sample's setup, shortened. The page holds no model key: the ask goes to the team's own server.

```js
const openidiom = OpenIdiom.init({
  app: 'Northbeam, a small CRM used by a sales team',
  pages: [
    { id: 'home', name: 'Home', about: 'Pipeline totals, tasks due today and recent activity.', aliases: ['dashboard'], prefix: 'H' },
    { id: 'deals', name: 'Deals', about: 'Open deals with amount, stage, owner and close date. Change a deal here.', aliases: ['pipeline'], prefix: 'D' },
    { id: 'contacts', name: 'Contacts', about: 'People at customer and prospect companies.', aliases: ['people'], prefix: 'C' },
    { id: 'billing', name: 'Billing', about: "Northbeam's own subscription, invoices and payment method.", prefix: 'B' },
  ],
  current: () => router.page,              // id of the page on screen
  go: (id) => router.open(id),             // your own router; may return a promise
  read: (id) => store.passagesFor(id),     // pages not on screen: [{ id, text, heading }]
  controls: [
    { id: 'acme-close-date', page: 'deals', kind: 'field', label: 'Acme Corp renewal close date',
      about: 'The date the Acme Corp renewal is expected to close.', intent: 'edit', risk: 'runs',
      el: '#acme-close-date' },
    { id: 'acme-stage', page: 'deals', kind: 'choice', label: 'Acme Corp renewal stage',
      intent: 'edit', risk: 'runs', el: '#acme-stage' },
    { id: 'acme-save', page: 'deals', kind: 'button', label: 'Save changes to Acme Corp renewal',
      about: 'Saves the close date, stage and note to the deal.', intent: 'change', risk: 'asks',
      el: '#acme-save',
      describe: () => ({
        title: 'Save changes to the Acme Corp renewal?',
        detail: changes().join(' '),        // "Close date from January 15, 2027 to January 30, 2027."
        snap: JSON.stringify(form),          // changes whenever what would be saved changes
        askLine: `Move Acme to ${form.closeDate}?`,
        noLine: 'Left the Acme renewal as it was.',
      }),
      run: () => {
        const what = changes().join(' ');
        saveAcme();
        return { say: 'Saved.', receipt: `Saved the Acme Corp renewal. ${what}`, passage: 'D2' };
      } },
    { id: 'initech-delete', page: 'deals', kind: 'button', label: 'Delete Initech seats add-on',
      intent: 'delete', risk: 'clickOnly', el: '#initech-delete', run: () => deleteDeal('D4') },
    { id: 'contacts-email-all', page: 'contacts', kind: 'button', label: 'Email every contact',
      intent: 'bulk-email', risk: 'asks', el: '#contacts-email-all' },
  ],
  policy: policyText,                       // a policy file's text, or an object
  provider: OpenIdiom.proxy({ url: '/api/openidiom' }),
  actor: currentUser.name,                  // written to the trail
  voice: { speak: true, handsFree: true },
  chips: {
    deals: ['What is the Acme renewal worth?', 'Push Acme to the 30th'],
    '*': ['Open deals'],
  },
  storageKey: 'northbeam-openidiom',
});
```

And in your own button handlers, send a person's click on an `asks` control through the same card:

```js
saveButton.addEventListener('click', () => openidiom.personPress('acme-save'));
```

### Every field

| Field | What it does |
| --- | --- |
| `pages` | The pages Open Idiom may name. An array, or a function that returns one. |
| `current()` | Id of the page on screen now. |
| `go(id)` | Opens a page with your router. Open Idiom waits for the page to settle before reading it. |
| `read(id, { ask, reason })` | Passages of a page that is not on screen. `ask` is what the person asked, so a long list can hand over [only the rows that match](#long-lists). Leave it out and such pages are listed as not loaded. |
| `isAhead(id)` | For a `read` that hands over copies fetched earlier: true for such a page, so an answer from it is held against the real page once it is open. |
| `browse(where)` | `'back'` or `'forward'` through the browser's history, for apps whose pages load whole. Used when Open Idiom opened no page itself. Return false when there is nowhere to go. |
| `controls` | Fields, choices, switches and buttons Open Idiom may use. An array, or a function. |
| `unlisted` | What to do with a button on the page that `controls` does not list. `'ask'` (default): the model may name it, and an approval card asks "Are you sure?" every time. `'off'`: it is never offered. See [Buttons you did not list](#buttons-you-did-not-list). |
| `policy` | A policy object, or the text of a policy file in JSON or the YAML subset. |
| `provider` | Where the model call goes. A provider, `null` for the offline matcher, or a function called on each ask. |
| `app` | One line about the app, for the planner. |
| `actor`, `role` | Who is asking, for the trail, and which policy role applies. |
| `now` | A function that returns the date the assistant goes by, for an app whose "today" isn't the browser's. |
| `voice` | `{ speak, handsFree, lang, onDevice, tinyASR, localOnly, source }`. See [Voice](#voice). |
| `customViews` | Lets people ask for pages of their own, made from what the app shows. `true`, or options. Default off. See [Custom views](#custom-views). `slates` is its earlier name and still works. |
| `onUnanswered(ask, about)` | Called when nothing on the pages answered, before anything is said. Return `true` to take the ask. See [When the pages do not answer](#when-the-pages-do-not-answer). |
| `chips` | Suggested asks per page id. `'*'` covers pages with none of their own, and `slate` covers an open custom view. |
| `theme` | `cobalt` (default), `vermilion`, `oxide`, `olive`, `petrol` or `juniper`, the color of the orb and the accents. The person can pick another in Settings, and their pick wins. `features: { themes: false }` keeps everyone on yours. The older names still work and give the closest new one. |
| `colorScheme` | `'light'`, `'dark'` or `'auto'` (default), which follows the computer. An app with its own switch passes what it is set to, and calls `setColorScheme()` when it changes. |
| `position` | `'center'` (default) or `'right'` for the bar. |
| `placeholder`, `name`, `lines` | The input's placeholder, what the assistant is called in the prompt, the bar, its own lines and the trail (default "Open Idiom"), and any of the lines Open Idiom speaks itself. |
| `showView(view)` | Draws a saved view, such as a table. Left out, a small built-in panel shows it. |
| `root`, `scroller` | Where the current page is read (default `[data-openidiom-read]`, then `main`, then the body) and the element that scrolls, when it is not the document. |
| `back()` | Your router's back. Without it, Open Idiom goes back through the pages it opened, with `go`. |
| `activity` | `{ url, token, words }`: sends what is asked here to your Open Idiom server, for its [activity page](MANAGE.md#3-see-what-people-ask). With `words: false` it counts how the app is used and leaves out what was asked. The bar's settings tell the person. Default: nothing is sent. |
| `trail` | Where the trail is kept. Default: this browser's localStorage, or memory when that is refused. |
| `storageKey` | Prefix of the localStorage keys. Default `openidiom`. |
| `mount` | The bar's host element. Default: a new element at the end of the body. |
| `features` | `{ mic, handsFree, voice, themes, trail, marks, point }`. Set one to `false` to hide it. `themes` is the choice of color. `marks` is the choice of how answers are marked, `point` is [pointing](#pointing). |
| `retry` | When a highlight misses and nothing is marked, ask the model once more with the closest words on the page. At most one extra call per ask. Default `true`. |
| `markStyle` | How answers are marked: `highlight-circle` (default), `highlight`, `highlight-line`, `underline`, `circle`, `bracket`, `spotlight` or `handwriting`. The person can pick another in the settings, and turn margin notes off. |
| `markInk` | The pen and highlighter: `honey` (default), `aurora`, `ocean`, `blossom`, `moss` or `graphite`. It does not follow the theme, and the person can pick another. |
| `hotkey` | The key that talks while it is held. Default `'Alt+S'`. `false` leaves only the microphone button. |
| `mode` | What is answering, shown beside each answer, such as `'Live model'`. Text, or a function that returns it. Default: nothing, or "Keyword matcher" with no model. |
| `reserve` | Leaves room at the end of the page, so the orb never covers the last line. Default `true`. |
| `welcome` | The first steps, shown once in this browser on the bar itself. `false` turns them off, `{ ask }` picks the question that is tried. Default: shown when the page has a suggestion to try. |

### The handle

`OpenIdiom.init` returns the Open Idiom handle with a few extras.

| Member | What it does |
| --- | --- |
| `ask(text, { via })` | Asks, as if the person typed it (`via: 'typed'`) or said it (`'voice'`). Resolves with what happened: lines said, passages pointed at, gate decisions, timings. |
| `perform(action)` | Runs one action from your own code under the same gate as a model's line. A press on an `asks` control only opens the card. |
| `give({ source, title, data, show? })`, `forget(source)` | Marks rows a tool of yours brought back on the app's own page, and lets go of them. With an assistant, use [`share` or `wrap`](ASSISTANTS.md#rows-your-assistants-own-tools-bring-back), which call it. |
| `confirm(request)` | Shows the card for something your own code does, and resolves with how it ended. See [Ask before your own code acts](#ask-before-your-own-code-acts). |
| `personPress(id)` | The person pressed an `asks` control by hand. Shows the same card. |
| `decide(approve, how)` | `decide(false, 'click')` declines the open card. `decide(true, …)` does nothing here and returns `false`, because any script on the page could call it: the person approves on the card, or by typing or saying yes in the bar. A yes sent through `ask()` is held back the same way. For a card of your own, use the engine, `createOpenIdiom`, and keep it out of reach of other scripts. |
| `stop()` | Stops the current ask and the voice. |
| `on(event, fn)` | Listens. Returns a function that stops listening. |
| `setPolicy(input)`, `setRole(role)` | Changes the policy or the role. `setPolicy` returns `{ ok, errors }` and changes nothing when the policy does not parse. |
| `policy`, `pending`, `history`, `findings`, `views`, `trail`, `busy` | The live state: the policy in force, the open card, recent turns, kept findings and receipts, saved views, the trail, and whether an ask is running. |
| `bar` | The bar, for `bar.status(text)` and the like. |
| `adapter` | The DOM adapter. `adapter.reveal(passageId)` scrolls to a passage and flashes it. `adapter.running(id)` is true while Open Idiom is carrying out that control. |
| `customViews` | The custom views on this page, or `null` when they are off. `slates` is the same thing. See [Custom views](#custom-views). |
| `setColorScheme(scheme)` | Turns the bar `'light'` or `'dark'`, or back to `'auto'`. |
| `destroy()` | Removes the bar, the marks and every listener. |

## The bar

At rest it is a small orb at the bottom of the page. A click on it, a moment's hover or the `/` key opens the ask field, with a few suggestions, the pointing button, the microphone and a small settings icon. While Open Idiom listens or answers, a pill beside the orb holds the words and a Stop button, then folds away. Escape steps back one level, stops an answer that is running, then closes.

The settings hold:

| Setting | What it does |
| --- | --- |
| Hands-free, Listen on device, Voice replies | The voice switches. See [Voice](#voice). |
| Marks | How answers are marked (highlight and circle, highlight, highlight and line, underline, circle, brackets, spotlight or handwriting), the ink color, and whether they carry a margin note. The app sets the first choice with `markStyle` and `markInk`. |
| Custom views | The saved ones: open, rename, copy, reorder, remove, and undo a removal. |
| Recent, Found | The last asks, to ask again, and what Open Idiom found, to go back to it. |
| Trail | What was read, sent, done and approved, in plain words. Play goes through the last ask again, step by step, with no model call, and Next goes one step on. |

`features` turns any part off, `theme` sets the first color, `position` moves it to the right. What the person picks is kept in their browser under `storageKey`.

## Pages

```js
{ id: 'deals', name: 'Deals', about: 'Open deals with amount, stage and close date.', aliases: ['pipeline'], prefix: 'D', title: 'Deals' }
```

- `id` is what the model names in a `go` line. Keep it stable.
- `about` is one line on what the page holds. The planner uses it to pick a page it cannot see yet.
- `aliases` are spoken names for instant commands: "open pipeline" opens Deals with no model call.
- `prefix` starts the ids Open Idiom gives passages it numbers itself, such as `D1`, `D2`.
- `url` is optional. A policy can name pages by id or by URL glob.

Open Idiom sets `loaded` on each page itself: true when its passages are in the snapshot, false when it can go there but cannot see it yet.

## Passages

A passage is a piece of text Open Idiom can quote and highlight. Mark the elements that hold answers:

```html
<tr data-openidiom-passage="D2">
  <td>Acme Corp renewal<span class="visually-hidden">. </span></td>
  <td>$48,000<span class="visually-hidden">. </span></td>
  ...
</tr>
```

- The id comes from the attribute, in upper case. Give each passage a page prefix and a number, and keep them stable: a new passage takes the next unused number, and nothing is renumbered.
- The heading is the nearest heading before the passage on the page.
- The text is the element's text content with white space collapsed. Table cells and grid items sit side by side with nothing between them, so add a space or punctuation in a visually hidden span, as above, so the passage reads as a sentence.
- A passage inside another passage is part of the outer one. Hidden elements are skipped.

When a page has no marks, Open Idiom reads `[data-openidiom-read]`, then `main`, then the body, splits the text into passages and numbers them with the page's prefix.

For pages that are not on screen, `read(pageId)` hands over the same passages from your own data, so the model can answer from a page before Open Idiom opens it:

```js
read: (page) => store.passagesFor(page).map((p) => ({ id: p.id, text: p.text, heading: p.heading })),
```

Keep the text exactly as the page will show it. A highlight lands only on words that are really on the page: every quote a model sends is checked against the passage, and a quote that is not there word for word is blocked.

Never read, whatever else is set:

- Anything under `[data-openidiom="off"]`, and Open Idiom's own interface.
- Whatever the policy's `off_limits` names. The defaults cover password fields, card fields (`autocomplete="cc-..."`) and `[data-private]`.
- Pages in the policy's `never_read`. Their text is not even gathered: `read` is not called for them, and when such a page is on screen the snapshot names the page and nothing on it.

### Long lists

A list of 1,500 rows is too much for one prompt. Open Idiom keeps the best-ranked passages when a request goes over the policy's `prompt_chars`, but your app knows its data better. `read` is told what was asked:

```js
read: (page, { ask }) => store.passagesFor(page, { matching: ask }),   // ask is missing when nobody asked: hand over everything
```

A row keeps the same id whatever is asked. `reason` is `'ask'` when a model is about to answer and `'check'` when Open Idiom looks again before or after a change. When you are not sure that a row matters, hand it over: one you leave out cannot be found.

### Grids that draw only the rows on screen

A grid of 5,000 rows often keeps 30 of them in the page. Nothing can read the rest there. There are two ways to reach them:

1. **Your assistant's own tool brings the rows.** Best, and the only way to a right total. The rows are marked in the grid as it is, also those that are drawn later as the person scrolls. See [Rows your assistant's own tools bring back](ASSISTANTS.md#rows-your-assistants-own-tools-bring-back). `read`, above, does the same from your app's own store.
2. **Open Idiom looks for the row.** This is what happens when you do nothing, also with `auto()`. When the row someone asks about is not in the page, it is looked for and the ask is answered from it.

The look uses the grid's own search box when that box is one of your controls with `risk: 'runs'`, or `auto()` found it as one. Without such a box it scrolls the grid, and stops after about 6 seconds. In AG Grid, with 30 rows drawn, that is some 3,000 rows. A search box goes further and is quicker, so list it. When no row has the words, the search box and the scroll position are put back.

It shows up as a control called `find_in_list`, so a policy can rule it out with `never: ["find_in_list"]`. It needs `mode: act` and the `fill` verb. It finds rows and never counts or adds them up. It needs real rows (`table`, or the `grid`, `treegrid` and `table` roles): a sheet painted on a canvas, as Google Sheets does, has none, and rows that take long to load while scrolling can be missed.

## Controls

A control is something Open Idiom may fill or press. Every control has:

| Field | |
| --- | --- |
| `id`, `page` | Stable id, and the page it is on. |
| `kind` | `field` (text), `choice` (one of `options`), `toggle` (on or off) or `button`. |
| `label`, `about` | What the person calls it, and one line on what it does. |
| `intent` | One word the policy can name: `edit`, `change`, `send`, `delete`, `pay`, `filter`, `export` ... |
| `risk` | `runs`, `asks` or `clickOnly`. See [Risk levels](#risk-levels). |
| `options` | For a choice. Read from a `select` when left out. |

Then give it either an element or functions.

**With only `el`** (a selector, an element, or a function that finds it): a fill sets the value the way a person's typing would and sends `input` and `change`; a toggle sets `checked` (or clicks a switch); a press clicks it.

**With functions**, for controls that live in your app's state:

| Function | |
| --- | --- |
| `get()` | The current value: text, or `true` for a toggle that is on. |
| `set(value)` | Sets it: text for a field or choice, a boolean for a toggle. |
| `ready()` | Why the control cannot be used right now, as a sentence Open Idiom can say. Empty when it can. |
| `describe()` | The approval card, from the real values. See below. |
| `run()` | Does the thing. Called only after the person approved. May return `{ say, receipt, passage }`. |

`el` and functions mix. The sample gives its fields an `el` and a `get`, and its buttons an `el`, `describe` and `run`.

When Open Idiom fills a field or sets a switch, it scrolls the control into view and draws a ring around it in the ink colour, so the person sees exactly what changed. `ring` names another element for the ring, such as the label around a checkbox.

### The approval card

`describe()` returns what the card shows:

```js
{
  title: 'Save changes to the Acme Corp renewal?',
  detail: 'Close date from January 15, 2027 to January 30, 2027.',
  snap: JSON.stringify(form),
  askLine: 'Move Acme to January 30, 2027?',  // said when the card appears
  noLine: 'Left the Acme renewal as it was.',   // said on decline
  confirmLabel: 'Save changes',                 // the approving button. Default: Approve
}
```

Build it from the values on the page, never from what the model said. `snap` must change whenever what would run changes. When the person approves, Open Idiom calls `describe()` again; if `snap` differs, nothing runs, the card shows the new values, and Open Idiom says that it changed.

Without `describe`, the card is built from the control's label and `about` and the values of the other fields and choices on its page.

`confirmLabel` is the verb on the button. Name what happens ("Save changes", "Delete deal"), so a save and a delete never look like the same question. A `clickOnly` card has its own colour as well.

While the card is open, Open Idiom marks what it is about on the page. By default that is the control; `target` on the control names something better, such as the row a delete removes or the form a save sends.

### Declining puts the form back

Open Idiom fills fields before the card opens, so a decline has to undo that. Before each fill it notes the control's value. When the person declines, asks something else or stops, every field Open Idiom filled for that card goes back to what it was, with the app's own `input` and `change` events, so an "Unsaved changes" badge clears too.

- If the person edited the field while the card was open, their value stays and Open Idiom says so.
- If a field cannot be put back, Open Idiom says that instead of your `noLine`.
- Each one is a `reverted` entry in the trail.

This works by itself for plain fields, selects and switches. A control with its own `get` and `set` needs both, and `set(get())` must leave it unchanged.

### Buttons you did not list

A button on the page that `controls` leaves out can still be asked for: "Start the next paper". Open Idiom never presses it on its own. It opens an approval card with the button's name, the values in its form and "Are you sure?", and presses it only after a yes, every time. A button whose name says delete, pay, send or share takes a click under the default policy, like a listed one.

- Only buttons are found this way, on the page on screen. Fields and switches have to be listed.
- `unlisted: 'off'` turns it off. A policy in `mode: show` offers no button at all.
- To keep one button out, put `data-openidiom="off"` on it, or its name in the policy: `never: [export-marks]` covers a button called "Export marks".
- List the buttons people use often. A listed one has a card made from real values, a reason when it is not ready, and can be found from any page.

### A person's own clicks

Wire your `asks` buttons to `openidiom.personPress(id)`, as in the example. Then a click by hand and a press by Open Idiom show the same card, and the work happens once, in `run()`, after approval.

If a control has no `run`, Open Idiom's press clicks the element instead. `personPress` ignores that click, and your own handler can tell it from the person's with `openidiom.adapter.running(id)`.

### How many controls

One request describes up to 40 controls. With more, Open Idiom sends the ones closest to the ask, then those of the page on screen, and tells the model that there are more. The first time this happens it says so in the browser's console, and the trail's `model` entry has the number as `controls_left_out`. Pass `controls` as a function that returns those of the page on screen when your app has hundreds.

### Ask before your own code acts

`confirm` puts something your own code does behind the same card, for example a tool of the assistant your app already has:

```js
const answer = await openidiom.confirm({
  id: 'send-letter', intent: 'send',             // names the policy can use
  title: 'Send the grant letter?',
  rows: [{ label: 'To', value: letter.to }, { label: 'Amount', value: letter.amount }],
  confirmLabel: 'Send letter',
  run: () => mail.send(letter),                  // only after the person approved
});
if (answer.outcome === 'approved') show(answer.result);
```

| `outcome` | What happened |
| --- | --- |
| `approved` | The person approved and `run` finished. `result` is what it returned. |
| `declined` | The person said no. |
| `dropped` | A new ask, a changed policy or your `signal` took the card away first. |
| `blocked` | No card was shown. `rule` and `reason` say why: the policy, or another card that is open (`approval.busy`). |
| `failed` | The person approved and `run` threw. `error` is what it threw. |

It never throws. It also takes `detail`, `askLine`, `noLine`, `clickOnly` and `signal`. Build `title` and `rows` from the values that will be used, never from what a model wrote. A card shows 12 rows and says how many more there are. The policy counts as it does for a control: `never`, `click_only`, `mode: show` and the kill switch all hold. Nothing you call from code can approve it.

## Risk levels

| Risk | For | What a press does |
| --- | --- | --- |
| `runs` | Reversible, local things: filters, sorting, filling a field. | Runs. |
| `asks` | Anything that saves, sends or deletes. | Opens an approval card. Nothing runs until the person presses the button, types "approve", or says it while holding the talk key. |
| `clickOnly` | Money, and anything hard to undo. | Opens an approval card that only a click answers. A spoken or typed "yes" is refused and the card stays. |

The policy can make a control stricter, never looser: `needs_say_so` turns `runs` into `asks`, `click_only` makes a card click only, and `never` blocks a control outright. Each takes control ids or intents.

Filling a field is `runs` because nothing is saved: the person sees the ring and the new value, and the save button still asks.

## Policy

Pass the policy as an object or as the text of a policy file. The Northbeam sample uses this one:

```json
{
  "version": 1,
  "enabled": true,
  "mode": "act",
  "may_read": ["home", "contacts", "companies", "deals", "reports"],
  "never_read": ["billing"],
  "redact": ["card", "ssn", "secret"],
  "needs_say_so": ["change", "send", "delete"],
  "click_only": ["delete", "pay", "send", "share"],
  "spoken_approval": "push_to_talk",
  "never": ["bulk-email", "export-contacts"],
  "model_hosts": ["*"]
}
```

What it means for that app:

- Billing is never read. No Billing text reaches any model, even while Billing is on screen.
- Saving asks first. Deleting and sending need a click.
- A spoken yes can approve a save only while the talk key or button is held, so another voice in the room cannot.
- Emailing every contact and exporting contacts are never done. Those buttons are withheld from the model altogether, so it cannot even ask for them.
- `redact` masks card numbers, social security numbers and secrets in any text that leaves the page.

Narrow `model_hosts` to your own server in production, for example `["app.example.com"]`. Keys you leave out keep their defaults; [POLICY.md](POLICY.md) lists every key and its default.

`mode: "show"` lets Open Idiom point, speak and navigate but never fill or press. `enabled: false` is the kill switch: every ask stops before anything is read.

Change the policy at run time with `openidiom.setPolicy(textOrObject)`. A policy that does not parse is never half applied: the old one stays, and the result lists the errors. `role` and `setRole` pick one of the policy's `roles`.

## Providers and keys

The model call goes through a provider. Pick it by where the key lives.

**The team's key stays on its server.** A page that many people open must never hold a team key, because anyone who opens the page can read it. Use the proxy:

```js
provider: OpenIdiom.proxy({ url: '/api/openidiom' }),
```

The page sends the structured ask to your server. The server rebuilds the prompt, calls the model with its own key, and checks every line again before it streams it back. [SERVER.md](SERVER.md) shows how to run it locally on `127.0.0.1:8787` or mount it in your app behind your own sign in. Claude keys belong there.

**A person's own key, for local testing.** These call the model straight from the browser:

```js
provider: OpenIdiom.openaiCompatible({ baseURL: 'http://localhost:11434/v1', model: 'your-model' }),  // a local server, no key
provider: OpenIdiom.gemini({ apiKey: keyThePersonTyped, model: 'your-model' }),
```

Use them only with a key that belongs to the person at the keyboard, on their own device. The Northbeam sample keeps such a key in `sessionStorage`, so it is gone when the tab closes, and labels the option as being for testing.

**Others:**

- `OpenIdiom.onDevice()` uses the browser's built-in model where there is one: Chrome 148 or newer on a desktop, on https pages. `OpenIdiom.onDeviceState()` says whether it can answer, and `OpenIdiom.prepareOnDevice({ onProgress })`, called from a click, starts the browser's download. See [PROVIDERS.md](PROVIDERS.md#ondevice) for the smaller limits to give it.
- `OpenIdiom.mock(script)` streams lines you script, for demos. The Northbeam sample's demo is a mock that also answers owners, amounts, dates and stages from its own rows, and says so plainly when it falls back to the keyword matcher.
- `provider: null`, or a function that returns `null`, uses the offline keyword matcher. It is also used when no model is available. A keyword match is a place to look, not an answer: it is labelled that way and never kept as a finding.

`provider` may be a function. It is called on each ask, so a settings sheet can switch models without starting Open Idiom again:

```js
provider: () => settings.provider(),
```

The policy's `model_hosts` is checked before every call. A call to any other host is refused, and the refusal is in the trail.

There is no Claude provider in the browser builds. The `anthropic` provider imports `@anthropic-ai/sdk`, and it is meant for your server; see [PROVIDERS.md](PROVIDERS.md).

## Voice

- **Hold Alt+S** (⌥S on a Mac) to talk, and let go to send. `hotkey` changes it, for example `hotkey: 'Ctrl+Shift+K'`, and `hotkey: false` turns it off. `hotkey: 'Space'` is there for apps that do not use Space for anything else; it does nothing while an approval card is open or while a control has focus.
- **The microphone button** in the bar does the same. With hands-free on it is lit, and a tap on it ends hands-free.
- **Hands-free** is a toggle in the bar, always off when the page opens. When the person turns it on, the microphone stays open and each pause sends the ask. It closes while Open Idiom speaks, so Open Idiom does not hear itself. Holding the button or the key talks as usual, and hands-free goes on after it. When the browser stops listening by itself, the switch goes off and the bar says so.
- **Spoken replies** are on by default (`voice.speak`). The person can turn them off in the bar, and the choice is kept in this browser.
- **Language**: `voice.lang`, a BCP 47 tag. Default: the page's `lang` attribute.

A card can be answered by voice: "yes", "approve", "confirm", "go ahead" or "do it" approve, and "no", "cancel", "decline", "not now" or "never mind" decline. These words are matched on the device and never sent to a model. "OK" and "sure" do not approve, because people say them in passing. On a click only card, a spoken or typed yes is refused. By default a spoken yes counts only while the talk key or button is held (`spoken_approval: push_to_talk`), because hands-free listening hears everyone in the room. `any` allows hands-free too, and `off` allows no spoken yes. A spoken no always works.

**A natural voice.** Out of the box Open Idiom speaks with the browser's own voice: it picks the most natural one installed, and that still sounds like a computer on many machines. For a natural voice, let your Open Idiom server speak:

```js
OpenIdiom.init({ /* ... */ voice: { source: OpenIdiom.serverVoice({ url: 'https://openidiom.example.com' }) } });
```

The voice key goes in the server's environment (`ELEVENLABS_API_KEY` and `OPENIDIOM_VOICE_ID`, see [SERVER.md](SERVER.md)), next to the model key. The page never sees either, and the people using your app need no key. When the server has no voice, is slow or has spent the day's cap, the browser's voice says the line. `voice.source` takes anything with `speech(text, { lang, signal })` that resolves to audio, so another voice service or a model in the page fits too. `voice.localOnly: true` keeps to browser voices that run on the device.

**Listening on this device.** Most browsers send the sound of the person's voice to a service to turn it into words. Some can do it on the device instead. `voice.onDevice: true` allows only that: where the browser cannot, the microphone is refused with a sentence that says so, and nothing is recorded or sent. `false` never offers it. Left out, the person finds a "Listen on device" switch in the settings when their browser has the feature, off at first. Turning it on fetches the language, once.

When the microphone is open and no sound comes in for about 4 seconds, Open Idiom says it cannot hear anything and to check the microphone.

Where the browser cannot listen, the microphone and hands-free controls are hidden and typing still works. Where it cannot speak, the voice toggle is hidden.

### TinyASR

Use [TinyASR](https://github.com/dkaraush/tinyasr) to turn speech into text on the device, even in browsers without Web Speech recognition. The microphone works the same way for hold to talk and hands-free. Audio stays in the browser. The resulting text follows the usual rules for [asks, model calls and the trail](SECURITY.md).

Serve the five runtime files together on your app's own origin and keep the two license notices with them. For an app that serves `public/` at `/`, run this from the app folder after installing the SDK. The two scripts also come with the script build, beside `openidiom.js`.

```sh
mkdir -p public/speech
cp "$(node -p "require.resolve('openidiom/tinyasr-worker.js')")" public/speech/
cp "$(node -p "require.resolve('openidiom/tinyasr-audio.js')")" public/speech/
base=https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84
curl -fL "$base/web/tinyasr.wasm" -o public/speech/tinyasr.wasm
curl -fL "$base/models/silero_vad.onnx.gz" -o public/speech/silero_vad.onnx.gz
curl -fL "$base/models/en-ru-uk.tzf.gz" -o public/speech/en-ru-uk.tzf.gz
curl -fL "$base/LICENSE" -o public/speech/TinyASR-LICENSE.txt
curl -fL https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE -o public/speech/Silero-LICENSE.txt
```

Pass the model URL to `auto` or `init`. For example, to recognize English and help with the names of two companies in the sample app, use

```js
import * as OpenIdiom from 'openidiom/web';

OpenIdiom.auto({
  voice: {
    lang: 'en-US',
    tinyASR: { model: '/speech/en-ru-uk.tzf.gz', hints: ['Acme', 'Globex'] },
  },
});
```

- **Choose one language.** `voice.lang` defaults to the page language, then the browser language. Use a matching [language pack](https://github.com/dkaraush/tinyasr/tree/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/models) from the same revision as the WebAssembly file (API version 10). For Spanish, for example, download `en-es-it-pt.tzf.gz`, change `model` to its URL and set `lang: 'es-ES'`.
- **Wait for listening to start.** The first press loads the files from your site, about 35 MiB for this example. Letting go while they load leaves the microphone closed. Hold again when ready. The worker keeps the model for later asks until `destroy()`. Browser caching depends on your server.
- **Test your vocabulary.** `hints` is optional. Give it a few uncommon names your app expects. Hints can also lead to wrong words. Open Idiom never fills them from the page. Very short replies can be missed. Only words the recognizer settles on are submitted, and the usual approval rules still apply.
- **Check your browser and site.** Use HTTPS or localhost, microphone permission, Web Audio with AudioWorklet, Web Workers, WebAssembly SIMD and gzip decompression. Serve both scripts as JavaScript. A content security policy must allow your own worker, scripts and files, and WebAssembly compilation in the worker. `tinyASR` takes precedence over `voice.onDevice` and hides the browser's switch. If loading or recognition fails, the person can retry or type. Open Idiom never switches to a speech service.

## Pointing

A person can show Open Idiom what they mean by "this".

- **Point, then ask.** The pointing button beside the microphone puts a ring of the orb's dots round whatever is under the pointer: a figure, a line, a cell, a card or a button. A click picks it, and presses nothing. Then they type or talk: "what is this?", "why is this so high?"
- **Point while talking.** While the talk key is held, the ring follows the pointer. What it rests on counts only when the person says a word such as "this" or "that".
- **With the keyboard**, the arrow keys move from passage to passage, Enter picks and Escape cancels.

What was pointed at goes to the model as page text, under the same policy and the same masking. Off-limits regions, pages that may not be read and controls the policy withholds cannot be pointed at. The next five asks are told what an earlier one was about, so "January 22" can answer "To what date?". The policy is checked again each time. `features: { point: false }` turns it off.

## Instant commands

These run on the device in about a millisecond, with no model call:

- "open deals", "go to pipeline": any page name, id or alias
- "back", "forward", "scroll down", "scroll down a lot", "a bit more", "top", "bottom"
- "next section", "previous section", "section 3"
- "say that again", and "show me again" to mark the last answer once more on its own page. Words that are gone by then are not marked
- "clear" (removes highlights), "stop"
- "help" says what can be asked. `lines.help` is the line
- "yes" or "no" while a card is open

Each is written to the trail like any other ask.

## Events

```js
const off = openidiom.on('done', (result) => console.log(result.said, result.decisions));
off();
```

| Event | Payload |
| --- | --- |
| `state` | `{ state, ask, box, label }`. States: idle, listening, thinking, going, landed, speaking, ask, done, cant. |
| `heard` | `{ text, final }`: what the microphone heard. |
| `say` | `{ id, ask, text, source }`: a line Open Idiom says, from the model or from your app. |
| `hush` | Speech was cut off. |
| `action` | `{ ask, ms, decision }`: every gate decision, with its verdict and rule. |
| `approval` | `{ card }` when a card opens or changes. When it closes, `{ card: null, closed: { id, target, outcome } }`, with `approved`, `declined` or `dropped`. The decision that opened a card has the same id in `card`. |
| `finding` | A kept finding or a receipt. |
| `view` | A saved view. |
| `trail` | Each trail entry as it is written. |
| `status` | `{ text }`: a short status line. |
| `done` | The result of an ask. |
| `error` | `{ message, code }`. |

### When the pages do not answer

An app that has a bigger assistant can let it take over, without Open Idiom saying first that it found nothing:

```js
OpenIdiom.init({
  // ...
  onUnanswered(ask, { said }) {     // said: what the model would have said. Nobody has heard it
    chat.ask(ask);
    return true;                    // false, and Open Idiom says it could not find that
  },
});
```

It is called when nothing was marked, made or changed. It is not called when the policy refused the ask, the model refused or failed, or a change was blocked, because those have an answer of their own. While it is set, a spoken line waits until something has been shown, so the voice starts a moment later than it would. The result of the ask has `handedOff: true`.

## Findings and views

A finding is a claim Open Idiom kept, tied to the passage that supports it. A receipt is a finding your `run()` returns after an approved action, such as "Saved the Acme Corp renewal. Close date from January 15, 2027 to January 30, 2027." Both are in `openidiom.findings` and in the bar, and clicking one opens its page and flashes the passage.

A view is a table, timeline, list or set of figures the model saved, built only from passages. A row that names no passage is left out, and so is a figure that is not in the passage it names, with the clause it stands in. A year the model filled in goes and the day stays. `leftOut` on the view says how many. Give `showView` to draw it in your own design. Without it, a small built-in panel shows it.

## Custom views

A custom view is a page the app never had. The option and the handle were called `slates` before 0.1.2, and that name still works. Types, events in the trail and the model's own lines still say slate. A person says "put every payment and date in one place", and Open Idiom builds it over the app's own content area, from the pages it can read. They change it by asking ("make the deals cards", "group by owner", "only show Acme"), undo, and save it. A saved view gets a link in the app's menu, and so does the last one that is not saved yet.

One ask leads to the next: "put the open deals in a table", "add the contact for each one", "only the ones closing in January", "now add today's tasks". Each changes the view the person has. When a question in between takes them to another page, the next change opens the view again, with its values read afresh.

When the app tells about one thing on several pages, the view has one row for it: the deal from Deals, its contact from Contacts, its plan from Companies.

```js
OpenIdiom.init({
  // ...
  customViews: true,
});
```

With this on, a request for a table, timeline or view builds a custom view and the small view panel is not used. Custom views need a `read(id)` to draw on more than the page on screen. The policy verb `view` allows or stops them, and `never_read`, `off_limits` and `redact` apply as they do everywhere else.

### Options

| Option | What it does |
| --- | --- |
| `mount` | The part of the app a view takes the place of. Default: where Open Idiom reads the page. |
| `nav` | Selector of the menu that gets a link for each saved view, and one to ask for a new view. The link is a copy of one that is already there, so it has your classes. With or without it, they are in the bar's settings under Custom views, where the person can rename, copy, reorder and remove them, and undo a removal. |
| `components` | Your own components by kind: `table`, `timeline`, `cards`, `numbers`, `bars`, `list`. Any kind you leave out is drawn by Open Idiom. |
| `look` | Corrects what Open Idiom read off your page, such as `{ accent: '#0A66C2' }`. |
| `store` | `{ load(), save(views) }`, to keep saved views with the person's account. Default: this browser's localStorage. Nothing is saved before `load()` has succeeded, so a slow or failed load cannot replace the older views. Let `load()` throw when it fails. |
| `share` | `{ endpoint, token? }`, an Open Idiom server that has sharing on. Adds a Share button. See [Sharing a view](#sharing-a-view). |

**The look.** Open Idiom reads the computed styles of your page: font, sizes, page and card backgrounds, borders, corners, shadows, table heads, quiet text and the main button. `OpenIdiom.readLook(element)` returns what it found.

**Your components.** A component gets the block ready to draw (columns with types, rows sorted and filtered, the total) and returns an element. A row's `page` is where it comes from, and `also` lists the other pages it draws on. It is placed in your page's own tree, so your style sheet applies. Return `null` to leave that block to Open Idiom.

```js
customViews: {
  nav: '#my-views',
  components: {
    cards: (view, { open }) => {
      const box = document.createElement('div');
      box.className = 'card-grid';
      for (const row of view.rows) {
        const card = document.createElement('button');
        card.className = 'card';
        card.textContent = row.cells.map((c) => c.text).join(' · ');
        card.onclick = () => open(row);          // back to the page, at the passage it came from
        box.append(card);
      }
      return box;
    },
  },
},
```

### What keeps it honest

- Every row names the passages it came from, up to four. A row with no passage is dropped, and a figure or date that is in none of its passages is left out, with the clause it stands in. Each value is read again from the passage it was copied from, and one from a page this person may no longer read goes blank while the rest of the row stays.
- Totals, sorting and grouping are done by code, not by the model. A total is only shown when every value behind it can be read.
- Your model gets the shape of the person's view with each ask, and what they had asked for when it was made, and never the values in it.
- Opening a saved view reads the values again from the app, with no model call. A changed value is marked with what it was. A row whose passage is gone or was reworded says so, and a row this person may no longer read is blank.
- When something new joins a list the view draws on, the view says so and offers to add it. That one asks the model.

These run in the browser with no model: a change of layout, undo, save, rename, refresh, close, and opening a saved view by name.

### Notes

A person can write on an open custom view and send everything at once, the way one marks up a printout.

1. They press **Add a note** and click a row, a block's heading or an empty part of the view. On a phone they tap it. With the keyboard, the arrow keys move and Enter picks.
2. They write, and go on to the next row. Notes wait until they are sent.
3. They press **Send**. It is one ask. The view changes where a note asked for a change, and an answer appears beside each note that was a question. An answer has a link to the passage it came from.

Undo takes back the change to the view and leaves the notes. A note that got no answer stays unsent, so it can be sent again. Saved views keep their notes.

What keeps it honest is the same as for the view: an answer with a figure or a date that is not in its passage is thrown away, and a note can change the view and nothing else in the app. Your model gets each note with the words of the row it is on. A view holds up to 30 notes of 280 characters, and 12 go at a time.

Inside a Claude chat, the notes go into the chat as one message, and Claude answers beside each of them.

### Sharing a view

A person can send a copy of a view to someone who has no account in your app. The other person opens a link, reads the copy and can write notes on it. The notes come back beside the rows they are about.

```js
customViews: { share: { endpoint: 'https://openidiom.example.com' } }
```

`endpoint` is an Open Idiom server with [sharing on](SERVER.md#shared-views). The Share button shows only when that server says that it shares, and only on `https` or on this computer, because the lock needs it. `token` is text or a function, for a server that asks who is calling before it makes a link.

What the person sees:

- **Share** opens a box that says what is in the copy: how many rows, from which pages, as they were at what time, and how many email addresses and phone numbers. Nothing leaves the page before they press **Make a link**. They pick how long it works: 1, 7 or 30 days, or what the server allows.
- **The copy does not change by itself.** When the view has changed since, the box offers to update it under the same link.
- **Turn the link off** deletes the copy and its notes from the server. Removing the view from the saved ones does the same.
- **Notes from others** arrive with the name the writer gave, while the view is open or when it is opened again. **Answer** asks your model about them, and **Show them the answers** puts the answers in the copy. A note from someone else is never sent to a model by itself.
- Asking for it ("share this view") only opens the box. Open Idiom never makes a link by itself.

What a copy holds is what was on screen: no hidden columns, no rows the person may not read, no passage ids, and none of the person's own notes. It is locked in the page with a key that stands after the `#` in the link, which browsers do not send, so the server keeps something it cannot read. **Anyone who has the link can read the copy**, so it is as private as the place it is sent. [SECURITY.md](SECURITY.md#shared-views) has the rest.

`never: [share_view]` in the policy takes the button away, for everyone or for one role. Each link made, updated or turned off is in the trail, without the link itself.

### `openidiom.customViews`

| Member | What it does |
| --- | --- |
| `saved`, `open` | The saved views, and the one on screen or `null`. |
| `show(id)`, `close()` | Opens a saved one, and puts the page back. |
| `save(title?)`, `rename(id, title)`, `copy(id)`, `move(id, by)` | Keeps the open one, and orders the list. |
| `remove(id)`, `restore(id)` | Removes one, and takes that back. |
| `undo()`, `refresh()` | Takes back the last change, and reads the values again. |
| `addNote(text, { block, row })`, `removeNote(id)`, `sendNotes()` | Writes a note on the open one, takes it away, and sends those that wait. |
| `share()`, `linkOf(id)`, `stopSharing(id)` | Opens the share box, returns `{ url, until }` or `null`, and turns a link off. |
| `on(fn)` | Called whenever a view opens, closes, changes, or is saved or removed. |

### Limits

Six blocks of 40 rows and six columns. A custom view shows what the app already shows: it holds no buttons that change data. Saved views in localStorage hold the values they show, on that device, so pass a `store` when that is not where they belong. A page that `read` cannot supply keeps its last values, marked as not read again.

## Trail and export

Every ask writes an append-only trail: the ask, the policy check, what was read and what was withheld, each model call and where it went, every action with its verdict and rule, each approval, each control that ran, and the end. Entries are hash chained, so an entry that is edited, or removed from the middle, breaks the chain.

```js
const entries = await openidiom.trail.entries();          // or entries({ ask: result.id })
const check = await openidiom.trail.verify();             // { ok, count, brokenAt? }
await openidiom.trail.prune(30);                          // drops entries older than 30 days
```

By default the trail is kept in localStorage under `<storageKey>:trail`, one JSON entry per line, and pruned to the policy's `trail.keep_days` when the page opens. Pass `trail: OpenIdiom.indexedDbStore('my-app')` for IndexedDB, or any object with `load`, `append` and `replace`. The policy's `trail.ask_text` and `trail.quote_text` decide whether the asked words and the quoted words are kept.

To take it elsewhere:

```js
const jsonl = OpenIdiom.toJSONL(entries);                               // a file the person can download
const traces = await OpenIdiom.toOTLP(entries, { serviceName: 'crm' }); // OpenTelemetry traces
await OpenIdiom.postOTLP('https://collector.example.com', entries);     // posts to <endpoint>/v1/traces
OpenIdiom.createAGUIStream(openidiom).subscribe((event) => send(event));  // live AG-UI events
```

`OpenIdiom.verifyEntries(OpenIdiom.fromJSONL(text))` checks an exported file.

A trail in the browser belongs to that browser, and the person can clear it. For a record the team keeps, post it to your own collector.

## Zero setup: `OpenIdiom.auto()`

For an app that has declared nothing, and the fastest way to see Open Idiom on your own pages:

```js
const openidiom = OpenIdiom.auto({ provider: OpenIdiom.proxy({ url: '/api/openidiom' }) });
```

`auto` takes the same options as `init` except `pages`, `current`, `go` and `read`, which it works out itself:

- **Pages** are the page on screen and the same-site links on it. An address keeps its id for the whole visit. Links such as `#/deals` count as pages. So does `#deals`, unless something on the page has that name, because then it is a link to a spot on the page.
- **Moving** presses the page's own link, so an app with a router stays in one document and the ask carries on. When only the part after `#` changes, it sets the address and does not press the link. Then it waits for the new page to draw before reading it, up to 4 seconds while the page is loading. When a link loads a new document, the ask is kept in this tab's `sessionStorage` and carried on as soon as Open Idiom starts on the new page. An answer that had already arrived is kept with it, without the page's text, and is shown there with no second model call. It is shown only when the passage it points at still reads the same; otherwise the ask is asked again. An open approval card is never kept. `resume: false` turns that off.
- **Reading ahead:** when the person reaches for the bar or starts to talk, up to 8 pages linked from the menu are read in the background, so an answer on another page takes one model call and not two. See [Reading pages ahead](#reading-pages-ahead).
- **Controls** are found on the page: buttons (and links built as buttons), tabs, pictures and other elements with an `onclick`, text fields, selects, checkboxes, switches and groups of radio buttons. Each is named the way a screen reader would name it. A field with no label is named from the words beside it, such as the table cell before it. A button never is, because its name goes on the approval card. Password fields, card fields, read-only fields, anything hidden and anything under `off_limits` are never offered. File inputs, sliders and drag and drop are not found yet.
- **Older apps:** on a page built with Ext JS, Dojo or SAP UI5, it asks the library for names, dropdown options and how to set a value. Controls in a frame from the same site are found too. The words in such a frame are not read, so add Open Idiom to the page inside it for answers.

What it does with a control it found:

| Kind | What happens |
|---|---|
| Field, choice | Filled in plain view with a ring around it, the same as a declared field. Nothing is submitted. |
| Button, switch | **Always waits for a say-so.** The card names the control, the form or section it is in, and the filled-in values of that form. |
| Link that hands over a file or calls an API address | Treated as a button, never as a page to open, so nothing downloads without a say-so. |
| Button whose name says pay, delete, send or share | A click only, through the policy's `click_only`. A spoken yes is refused. |

A found button gets an `intent` from its name (`delete`, `pay`, `send`, `share`, `export`, `change`, `filter`, `submit`), so the policy's `never`, `click_only` and `needs_say_so` lists apply to it by intent.

To let one control run without a card, mark it in your markup, or pass selectors. A link is judged by its address, so a download behind an address that looks like a page needs `download` or `data-openidiom-link="action"`:

```html
<button data-openidiom-risk="runs">Preview</button>
<a href="/api/guide" data-openidiom-link="page">Guide</a>
<button data-openidiom-label="Archive this deal" data-openidiom-intent="change">...</button>
```

```js
OpenIdiom.auto({ provider, safe: ['#filters button', '[data-tab]'] });
```

When the markup is not yours to change, give a control its name from your code, by CSS selector:

```js
OpenIdiom.auto({ provider, names: { 'input[name="ctl00$Main$btnSave"]': 'Save invoice' } });
```

[`openidiom-check --map`](#see-what-it-can-use) lists the controls that need one.

`leaving` is a line the bar shows while a page is opening. Other options: `act: false` (only show, find no controls), `controls` (your own declared controls, listed first and winning over a found one on the same element), `maxLinks` (default 40), `maxControls` (default 30), `resumeWindowMs` (default 30000).

`auto` is for getting started and for apps that will never write an integration. Declare pages and controls with `init` when you want ids that never move, pages read before they are opened, your own approval cards and receipts, or `ready()` reasons.

`OpenIdiom.discoverControls({ page, root, offLimits, safe, names, max })` is the finder on its own. It returns controls in the shape `init` takes. `OpenIdiom.surveyControls` takes the same and returns `{ controls, guessed, gaps, frames }`: `gaps` are the controls it cannot use, each with a `why` (`no-name`, `dropdown` or `frame`) and a `selector`.

### Reading pages ahead

Only `auto()` does this, and only for links in a `nav`, `header` or `aside`. Each page is fetched as the person, with the header `x-openidiom: ahead`, and drawn where nobody sees it and none of its scripts run.

- **What is left alone:** pages the policy does not allow without asking, links whose name or address sounds like it does something (sign out, delete, new), and downloads. A page that sends the reader somewhere else, or that does not load Open Idiom itself, is dropped. `off_limits` and masking apply as on the open page.
- **How fresh it is:** a copy is kept for a minute, in memory only, and dropped when a form is sent or a control is filled or pressed. When the page opens, the answer is held against the real page. When the words have changed, it is asked again.
- **In the trail:** a `read` entry with `via: 'ahead'` has the pages that were read, and in `asked` the address of every page asked for, also where nothing came of it. The person sees "Read 3 pages ahead" among the steps in the bar. The [activity page](MANAGE.md#3-see-what-people-ask) shows only how many. To see which ones on your server, look for the header in its request log. `ahead: 'scripts'` loads pages the way a browser does, without the header.

An app that draws its pages with scripts has nothing to read in the fetched page, so nothing is read ahead. With `ahead: 'scripts'` each page is loaded in a hidden frame and allowed to run. Use it only when opening a page in your app changes nothing, because the app's own scripts and requests run for each.

```js
OpenIdiom.auto({ provider, ahead: false });      // never read ahead
OpenIdiom.auto({ provider, ahead: 'scripts' });  // for an app that draws its own pages
```

Put `data-openidiom-ahead="off"` on a link to leave that page out. With `init`, give a page's [passages](#passages) yourself and they are there from the start.

### The bookmarklet

The [try page](https://openidiom.com/try/) hands out a bookmark that puts Open Idiom on a page you did not build. Drag the Open Idiom button to the bookmarks bar, or copy it and add it by hand with Add page, then open any page and press it. Press again to take Open Idiom off the page.

The bookmark sets a few choices and adds one script from your machine. It never carries a key. The model is one of: none (the keyword matcher, which only shows), Chrome's built-in model (the keyword matcher answers where it cannot run), an Open Idiom server on your machine (list the sites you try it on in `OPENIDIOM_ALLOWED_ORIGINS`), or an OpenAI-compatible model on `localhost`. An address that is not on your machine is ignored.

A bookmarklet does not survive a page load. When opening a page reloads the document, Open Idiom says so; press the bookmark again on the new page and it carries on with the ask. Sites whose content security policy blocks outside scripts refuse the bookmarklet, and a small notice says so. The extension is the way onto those.

## WebMCP

```js
const unregister = OpenIdiom.registerWebMCP(openidiom);
```

This registers tools on `document.modelContext`, for an agent in the browser:

- `openidiom_ask`: ask Open Idiom a question.
- `openidiom_go`: open a page.
- `openidiom_highlight`: highlight a quote in a passage.
- One tool per control the policy allows: `openidiom_fill_<id>`, `openidiom_set_<id>` or `openidiom_press_<id>`.

Every call goes through `openidiom.perform`, the same gate as a model's line. Pressing an `asks` control only opens the card, and the tool's result says that nothing has run and the card is waiting for the person. `openidiom_ask` will not answer a card: asked "yes" while one is open, it returns an error that only the person can approve or decline. Controls the policy never allows are not registered at all.

When the browser has no `modelContext`, it does nothing. It returns a function that removes the tools. WebMCP is an early proposal, so its shape may change.

## With your own assistant

`openidiom/agent` gives the assistant your app already has two tools, one that reads the page and one that answers on it, and sends it what people ask there. See [ASSISTANTS.md](ASSISTANTS.md).

## Inside Claude

`openidiom/claude` runs the same page inside a Claude chat, where Claude answers on the person's own plan. See [CONNECTOR.md](CONNECTOR.md).

## Testing

### In Node, with no browser

The engine runs against an app described as data. `createMemoryAdapter` plays the app, and `scriptedProvider` plays the model:

```ts
import { createMemoryAdapter, createOpenIdiom, scriptedProvider } from 'openidiom';
import type { PolicyInput } from 'openidiom';
import fixture from './my-app.fixture.json'; // the eval kit has one to copy

it('highlights the Acme amount on Deals', async () => {
  const adapter = createMemoryAdapter(fixture, { page: 'home' });
  const provider = scriptedProvider([
    '{"do":"go","page":"deals"}',
    '{"do":"highlight","chunk":"D2","quote":"$48,000"}',
    '{"do":"say","text":"The Acme Corp renewal is worth $48,000."}',
  ]);
  // JSON imports type strings loosely, so name the policy's type.
  const openidiom = createOpenIdiom({ adapter, provider, policy: fixture.policy as PolicyInput });

  const result = await openidiom.ask('What is the Acme renewal worth?');

  expect(result.verified).toBe(1);
  expect(adapter.marks.map((m) => m.text)).toEqual(['$48,000']);
  expect(provider.requests).toHaveLength(1);
});
```

The memory adapter records every call (`calls`), the marks on the page (`marks`), the views shown (`shown`) and the controls that ran (`ran`). The scripted provider records every request, so a test can check exactly what was sent. A script can also be a function of the request, to answer each ask differently.

### In a native app, with no browser

The engine (`createOpenIdiom` from `openidiom`) needs only the JavaScript language, so it runs in a bare JavaScriptCore or QuickJS context inside a native app. Your app hands over its own adapter and provider. This is what each part needs from the host:

| Part | What the host needs |
|---|---|
| Asks, instant commands, highlights, approvals, the policy | Nothing beyond ES2022 and promises |
| Stopping an ask | Nothing. The provider is handed a `signal` either way. Without `AbortController` it is a small stand-in with `aborted`, `reason`, and `addEventListener` and `removeEventListener` for `abort` |
| Declining a change that is still being filled in | `setTimeout`, to go on after 2 seconds. Without it, Open Idiom waits until your `fill` has finished |
| The trail, its export, and the activity page | `crypto.subtle` and `TextEncoder`. Without them asks still work, no entries are written, and an `error` event with the code `trail` names what is missing |
| A policy's list of sites (`siteAllowed`) | `URL`. Without it, no site is allowed |
| The built-in model providers | `fetch` with streaming, `AbortController`, `TextDecoder` and timers. Or write a provider that calls your native code |
| Sharing a view | `crypto` with `subtle`, `TextEncoder` and `btoa` |
| `OpenIdiom.init`, the bar, voice and drawing on the page | A browser |

A highlight's `range` counts UTF-16 units in the passage exactly as your app handed it over, from zero, with the end left out, so `text.slice(start, end)` is the quote. In Swift that is an `NSRange` with `length: end - start`. An accent written as its own character counts as one more: "12 points" is 14 to 23 in "🪁 Café 112 · 12 points" and 15 to 24 when the é is written as e and U+0301.

### In a real browser

Drive your app with Playwright or whatever you use already, with `OpenIdiom.mock` as the provider so each ask has a known answer. `openidiom.ask('...')` resolves with what happened, and `CSS.highlights` holds what is marked.

### Check your app

```bash
npx openidiom-check http://localhost:5173
```

It opens your app in the Chrome, Edge or Chromium that is already here, at a desktop and a phone size, clicks the orb and types an ask the way a person does. It passes when words on the page are marked and are on screen, and it saves a picture of each step in `.openidiom-check/`, which stays out of git. It never approves a card, it opens a private window that shares nothing with your own browser, and it downloads nothing.

| Flag | What it does |
| --- | --- |
| `--ask <words>` | What to ask, as often as you like. Without one it asks about a sentence it finds. |
| `--expect <words>` | For the ask before it: these words must be marked or said. |
| `--expect-approval` | It must stop at a card. The check declines it. |
| `--expect-nothing` | The app cannot answer this, so nothing may be marked. For a real model: the keyword matcher always shows its closest words. |
| `--map` | Only list the controls. See below. |
| `--sign-in` | Opens a window and waits for you to sign in to your app. |
| `--no-phone`, `--timeout <s>`, `--out <folder>`, `--no-pictures`, `--json` | Desktop only, how long one answer may take, where the pictures go or none, and the result as JSON. |

It also looks for text shaped like a model key in the files your page loads, and names the file. It exits 0 when all is good, 1 when something did not land and 2 when it could not run, so it works in CI beside [the eval kit](../skills/openidiom/references/testing.md). `CHROME_PATH` names a browser it does not find itself. The same program is one file, `skills/openidiom/assets/openidiom-check.mjs`.

It drives the standard bar. An app that draws its own is out of its reach.

### See what it can use

```bash
npx openidiom-check http://localhost:5173 --map
```

This lists the controls on one page: how many Open Idiom can use, and what to do about each of the others. Open Idiom does not have to be in the app yet, so it is a quick look at whether an app is ready. It presses nothing and changes nothing.

The list is in the terminal, and in `.openidiom-check/report.html` with a picture of the page and a number on each control that needs you. Type what people call each one there, and it writes the `names` to copy into `OpenIdiom.auto()`. The report holds a picture of your app's own data, so it stays out of git and is sent nowhere.

The same list is part of every check. It does not make a check fail.

## Limits

- **A preview.** Options may still change, so pin the version you install.
- **Text only.** Open Idiom reads text in the DOM. It cannot read images, canvas or text inside cross-origin frames.
- **Highlights** use the CSS Custom Highlight API. Where a browser lacks it, Open Idiom draws boxes over the text instead.
- **Voice** uses browser speech recognition by default. Some browsers send audio to their maker's service. [TinyASR](#tinyasr) is an optional local recognizer. Typing works everywhere.
- **Blocked controls are never offered.** Controls the policy never allows are dropped before the model sees anything. If a model still names one, by its id or its intent, the gate refuses it under the policy's own rule (`policy.never` in the trail). The read entry of that ask counts the withheld controls. Nothing runs.
- **A person's own key in the browser** is for local testing only. A page used by a team must use the proxy.
- **Trail in the browser** is local to that browser and can be cleared by the person. Post it to a collector to keep it.
- **WebMCP** is a proposal and may change.
- **One page at a time.** Open Idiom reads the page on screen and what `read` hands over. It does not crawl.
- **Found controls are a best guess.** `OpenIdiom.auto()` names a control from its label, and a page with unlabelled icons gives it little to go on: `openidiom-check --map` lists them. A field or select it fills sends `input` and `change`, so an app that saves on every change saves then. Mark such fields `data-openidiom="off"` or declare them.
