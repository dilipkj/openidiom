# Recipes

Short, copyable answers to "how do I...". Each one links to the guide that explains it in full.

## Put Open Idiom on a plain HTML page

Download `openidiom.js`, put it next to the page and start it. With no model, a keyword matcher answers, so ask with words that are on the page.

```html
<script src="openidiom.js"></script>
<script>OpenIdiom.auto();</script>
```

More in the [Quickstart](QUICKSTART.md).

## Add it to a React or Next.js app

Start it once near the top of the app, and stop it on the way out. In Next.js, put `'use client'` on the first line of the file.

```jsx
import { useEffect } from 'react';
import * as OpenIdiom from 'openidiom/web';

export function OpenIdiomBar() {
  useEffect(() => {
    const openidiom = OpenIdiom.auto();
    return () => openidiom.destroy();
  }, []);
  return null;
}
```

## Get real answers without a key in the page

Run the Open Idiom server with your key in its environment, and point the page at it. The page never holds the key.

```bash
export ANTHROPIC_API_KEY=your-key
OPENIDIOM_ALLOWED_ORIGINS=http://localhost:5173 npx openidiom-server
```

```js
OpenIdiom.auto({
  provider: OpenIdiom.proxy({ url: 'http://127.0.0.1:8787' }),
  policy: { model_hosts: ['127.0.0.1:8787'] },
});
```

More in [The Open Idiom server](SERVER.md) and [Providers](PROVIDERS.md#proxy).

## Tell Open Idiom about your pages

Declare the pages, and give Open Idiom your router. `about` is the line the model uses to pick a page it cannot see yet.

```js
OpenIdiom.init({
  app: 'Northbeam, a small CRM used by a sales team',
  pages: [
    { id: 'home', name: 'Home', about: 'Pipeline totals, tasks due today and recent activity.', prefix: 'H' },
    { id: 'deals', name: 'Deals', about: 'Open deals with amount, stage, owner and close date.', aliases: ['pipeline'], prefix: 'D' },
  ],
  current: () => router.page,
  go: (id) => router.open(id),
  read: (id) => store.passagesFor(id),
  provider: OpenIdiom.proxy({ url: '/api/openidiom' }),
});
```

More in [Pages](SDK.md#pages).

## Mark the text that holds answers

Give each element that holds an answer a passage id. Table cells sit side by side with nothing between them, so add a hidden space or full stop.

```html
<tr data-openidiom-passage="D2">
  <td>Acme Corp renewal<span class="visually-hidden">. </span></td>
  <td>$48,000<span class="visually-hidden">. </span></td>
</tr>
```

More in [Passages](SDK.md#passages).

## Guard a save button with an approval card

Give the button the risk `asks`. Build the card from the values on the page, and do the work in `run`, which is called only after the person approves.

```js
{ id: 'acme-save', page: 'deals', kind: 'button', label: 'Save changes to Acme Corp renewal',
  intent: 'change', risk: 'asks', el: '#acme-save',
  describe: () => ({
    title: 'Save changes to the Acme Corp renewal?',
    detail: changes().join(' '),
    snap: JSON.stringify(form),
    confirmLabel: 'Save changes',
  }),
  run: () => {
    saveAcme();
    return { say: 'Saved.', receipt: 'Saved the Acme Corp renewal.' };
  } }
```

Send the person's own click through the same card:

```js
saveButton.addEventListener('click', () => openidiom.personPress('acme-save'));
```

More in [The approval card](SDK.md#the-approval-card).

## Make a delete or a payment need a click

Give the control the risk `clickOnly`, or name its intent in the policy. A spoken or typed yes is then refused.

```yaml
click_only: [delete, pay, send, share]
```

More in [Risk levels](SDK.md#risk-levels).

## Only show, never fill or press

```yaml
mode: show
```

Open Idiom then points, speaks and opens pages. No control is even shown to the model. With `OpenIdiom.auto()`, `act: false` does the same for that page.

## Keep a page or a region from ever being read

```yaml
never_read: [billing]
off_limits: ['input[type=password]', '[data-private]', '.salary']
```

Or mark a region in your markup:

```html
<section data-openidiom="off">...</section>
```

More in [Policy](POLICY.md#never_read).

## Send page text to your own server and nowhere else

```yaml
model_hosts: [app.example.com]
```

A provider whose host is not on the list is never called.

## Give different people different rules

```yaml
roles:
  viewer:
    mode: show
  support:
    never_read: [billing, reports]
    click_only: [pay, delete, refund]
```

Pick the role with the `role` option or `openidiom.setRole(name)`. On your own server, return `{ role }` from `authorize`, because a role the browser sends is ignored. More in [Role profiles](POLICY.md#role-profiles).

## Switch Open Idiom off at once

```yaml
enabled: false
```

Every ask stops before anything is read. At run time, `openidiom.setPolicy({ enabled: false })` does the same.

## Put the server inside your own app

```ts
import { createOpenIdiomHandler } from 'openidiom/server';

const openidiom = createOpenIdiomHandler({
  policy: policyText,
  allowedOrigins: ['https://app.example.com'],
  authorize: async (req) => {
    const session = await sessionFrom(req);
    return session ? { role: session.role } : false;
  },
});

export const POST = (req: Request) => openidiom(req);
```

More in [Inside your own app](SERVER.md#inside-your-own-app).

## Give Open Idiom a natural voice

Put the voice key in the server's environment (`ELEVENLABS_API_KEY` and `OPENIDIOM_VOICE_ID`), then:

```js
OpenIdiom.init({ /* ... */ voice: { source: OpenIdiom.serverVoice({ url: 'https://openidiom.example.com' }) } });
```

When the server has no voice or is slow, the browser's voice says the line. More in [Voice](SDK.md#voice).

## Keep the sound of a voice on the device

```js
OpenIdiom.init({ /* ... */ voice: { onDevice: true, localOnly: true } });
```

Where the browser cannot listen on the device, the microphone is refused with a sentence that says so, and nothing is recorded.

## Let people make their own pages

```js
OpenIdiom.init({ /* ... */ customViews: true });
```

To keep saved views with the person's account and not in the browser:

```js
customViews: { nav: '#my-views', store: { load: () => api.loadViews(), save: (views) => api.saveViews(views) } }
```

More in [Custom views](SDK.md#custom-views).

## Change the colors, the place and the talk key

```js
OpenIdiom.init({ /* ... */ theme: 'cobalt', position: 'right', hotkey: 'Ctrl+Shift+K', markStyle: 'underline' });
```

Themes are `cobalt`, `vermilion`, `oxide`, `olive`, `petrol` and `juniper`. The first names (`honey`, `aurora`, `ocean`, `blossom`, `moss`, `graphite`) still work and give the closest new one.

## Suggest asks on each page

```js
chips: {
  deals: ['What is the Acme renewal worth?', 'Push Acme to the 30th'],
  '*': ['Open deals'],
}
```

## Listen to what Open Idiom does

```js
const off = openidiom.on('done', (result) => console.log(result.said, result.decisions));
openidiom.on('approval', ({ card }) => console.log(card ? 'A card opened' : 'The card closed'));
```

More in [Events](SDK.md#events).

## Take the trail somewhere you keep

```js
const entries = await openidiom.trail.entries();
const check = await openidiom.trail.verify();                        // { ok, count, brokenAt? }
await OpenIdiom.postOTLP('https://collector.example.com', entries);  // OpenTelemetry traces
const file = OpenIdiom.toJSONL(entries);                             // a file to download
```

More in [Trail and export](SDK.md#trail-and-export).

## Test an ask in Node, with no browser and no model

```ts
import { createMemoryAdapter, createOpenIdiom, scriptedProvider } from 'openidiom';
import type { PolicyInput } from 'openidiom';

const adapter = createMemoryAdapter(fixture, { page: 'home' });
const provider = scriptedProvider([
  '{"do":"go","page":"deals"}',
  '{"do":"highlight","chunk":"D2","quote":"$48,000"}',
  '{"do":"say","text":"The Acme Corp renewal is worth $48,000."}',
]);
const openidiom = createOpenIdiom({ adapter, provider, policy: fixture.policy as PolicyInput });
const result = await openidiom.ask('What is the Acme renewal worth?');
```

More in [Testing](SDK.md#testing) and [Evals](EVALS.md).

## Check a running app in a real browser

```bash
npx openidiom-check http://localhost:5173 --ask "What is the Acme renewal worth?" --expect "48,000"
```

It exits 0 when the answer landed, 1 when it did not and 2 when it could not run.
