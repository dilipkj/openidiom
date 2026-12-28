# Troubleshooting

What to check when something does not work, by what you see.

## Answers

### The bar says a keyword matcher is answering

No model is connected. Give `provider` a value, such as `OpenIdiom.proxy({ url })` for your own server. With no model, Open Idiom finds the closest words on the page and cannot reason about them. See [Providers](PROVIDERS.md).

### Open Idiom says a line but nothing is marked

A highlight lands only on words that are really on the page. The model's quote is checked against the passage, and a quote that is not there word for word is blocked. Check these:

- Table cells and grid items sit side by side with nothing between them. Add a space or a full stop in a visually hidden span, so the passage reads as a sentence. See [Passages](SDK.md#passages).
- The text your `read` function hands over must be exactly what the page will show.
- The answer may be in an image, a canvas or a frame from another site. Open Idiom reads text in the page only.

With `retry` left on, Open Idiom asks the model once more with the closest words when a highlight misses.

### The ask stops before any model call

The policy's `model_hosts` list is checked first. A provider whose host is not on the list is never called. Add your server's host, for example `model_hosts: ['app.example.com']`. See [Policy](POLICY.md).

### Open Idiom says it is switched off

The policy has `enabled: false`, which is the kill switch.

### Open Idiom says a page is off limits

The page is in the policy's `never_read`, and the ask was for that page. Its text is never gathered or sent. An ask that only mentions the name is answered from the other pages.

### Open Idiom does not use one of many controls

One request describes up to 40 controls, the ones closest to the ask. The console says when some were left out. See [How many controls](SDK.md#how-many-controls).

### The answer is on another page and Open Idiom does not go there

Give each page an `about` line that says what it holds, so the model can pick it. Give Open Idiom a `read` function to let it see pages that are not on screen. One ask may take only a small number of hops, set by the policy's `limits.hops`.

## Doing things

### Open Idiom will not fill or press anything

The policy has `mode: show`, or `OpenIdiom.auto()` was started with `act: false`. In show mode no control is even offered to the model.

### A button is never offered

It is under the policy's `never` or `off_limits`, or it is a password or card field. Such controls are dropped before the model sees anything.

### Open Idiom asks "Are you sure?" about a button I never listed

A button on the page that `controls` leaves out is offered behind an approval card. List it to give it a card of its own, put `data-openidiom="off"` on it to keep it out, or set `unlisted: 'off'`. See [Buttons you did not list](SDK.md#buttons-you-did-not-list).

### Open Idiom says it left out an answer

The model said a number that is in none of the text it was given, so the line was not spoken (`say.figure` in the trail). Often the number is one the model worked out. Put the total on the page, or let the person ask for the rows.

### A spoken "yes" does not approve the card

- By default a spoken yes counts only while the talk key or button is held, because hands-free listening hears everyone in the room. This is `spoken_approval: push_to_talk`.
- "OK" and "sure" do not approve, because people say them in passing. Say "yes", "approve", "confirm", "go ahead" or "do it".
- A click only card takes a click and nothing else.

### The card says the values changed and nothing ran

When the person approves, Open Idiom calls `describe()` again. If `snap` differs from when the card opened, nothing runs and the card shows the new values. Make sure `snap` changes only when what would run changes.

### Declining did not put a field back

A control with its own `get` and `set` needs both, and `set(get())` must leave it unchanged. If the person edited the field while the card was open, their value stays, and Open Idiom says so.

### A field saved as soon as Open Idiom filled it

A field Open Idiom fills sends `input` and `change`, so an app that saves on every change saves then. Mark such fields `data-openidiom="off"`, or declare them as controls with the risk `asks`.

### With `OpenIdiom.auto()`, every button asks first

That is on purpose: a found button always waits for a say-so. To let one run without a card, mark it `data-openidiom-risk="runs"` or pass its selector in `safe`. See [Zero setup](SDK.md#zero-setup-openidiomauto).

## Voice

### There is no microphone button

The browser cannot listen. Typing still works. Where the browser cannot speak, the voice switch is hidden too.

### Open Idiom says it cannot hear anything

No sound came in for about four seconds. Check the microphone and the browser's permission for the site.

### The voice sounds like a computer

Out of the box Open Idiom uses the browser's own voice. For a natural one, let your Open Idiom server speak. See [Voice](SDK.md#voice).

## The server

### The page cannot reach the server

Add the page's origin to `OPENIDIOM_ALLOWED_ORIGINS`, for example `http://localhost:5173`. No origin is allowed unless it is listed. Check the server with `curl http://127.0.0.1:8787/healthz`, which answers `{"ok":true,"model":true}` when a key is set.

### `/healthz` says `"model": false`

The server has no model key. Set `ANTHROPIC_API_KEY` in its environment and restart it. On most hosts a changed variable has to be deployed before it counts.

### The server answers 401

On a public address a plan needs a token: an install token from the free allowance, or one of your team tokens in `OPENIDIOM_AUTH_TOKENS`. A new `OPENIDIOM_TOKEN_SECRET` makes old install tokens invalid, and installs then register again by themselves.

### The server answers 429, "At capacity"

A daily cap is full. The answer says which: `install`, `ip` or `service`. Every count starts again at midnight UTC. Raise `OPENIDIOM_DAILY_ASKS`, `OPENIDIOM_DAILY_ASKS_PER_IP` or `OPENIDIOM_DAILY_USD_CAP`, or let people add their own key.

### The server answers 503, `allowance_off`

The free allowance is off. Set `OPENIDIOM_ALLOWANCE_ENABLED=true` to turn it on. Team tokens keep working either way.

See [The Open Idiom server](SERVER.md) for every setting.

## The bookmark

### Nothing happens when I press the bookmark

Some sites refuse outside scripts through their content security policy, and a small notice says so. The bookmark cannot work there.

### The page reloaded and Open Idiom is gone

A bookmark does not survive a page load. Press it again on the new page and Open Idiom carries on with the ask.

## Checking

### `setPolicy` changed nothing

A policy that does not parse is never half applied. The old one stays, and the result lists the errors: `const { ok, errors } = openidiom.setPolicy(text)`.

### `npx openidiom-check` fails

It exits 1 when words were not marked or were not on screen, and 2 when it could not run. It saves a picture of each step in `.openidiom-check/`. `CHROME_PATH` names a browser it does not find itself. It drives the standard bar, so an app that draws its own bar is out of its reach.

### The orb covers the last line of the page

`reserve` leaves room at the end of the page and is on by default. If you turned it off, turn it back on, or move the bar with `position: 'right'`.

## Still stuck

Read [How Open Idiom works](CONCEPTS.md) to see which step your ask stops at, then open the Trail in the bar's settings. It lists what was read, what was sent, every action and the rule behind each verdict.
