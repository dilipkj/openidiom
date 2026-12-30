# Open Idiom policy

One policy decides what Open Idiom may read, what it masks, what needs a person's say-so, what it never does, where page text may go, and whether it runs at all. Any key you leave out keeps its default, so a short file is a complete policy. A policy that fails to parse is never half applied: Open Idiom keeps the last good policy, or stays off.

## A complete example

This file sets every key. Most values are the defaults; the rest show what a real team might change.

```yaml
# openidiom.policy.yaml for a CRM used by a sales team.
version: 1
enabled: true
mode: act
verbs: [go, fill, press, highlight, say, finding, ink, view]

# What may be read, and what never is.
may_read: ['*']
never_read: [billing, '/admin/*']
off_limits:
  - 'input[type=password]'
  - '[autocomplete^="cc-"]'
  - '[data-openidiom="off"]'
  - '[data-private]'
  - '.salary'
  - payroll-*
redact: [card, ssn, secret, email, '/ACCT-\d{6}/']

# Controls: what asks first, what needs a click, what is never done.
needs_say_so: [send, delete, pay, submit, share, change, export]
click_only: [pay, delete, send, share]
spoken_approval: push_to_talk
never: [bulk-email, export-contacts]

# Links Open Idiom may open.
navigation:
  same_origin: true
  needs_say_so: [log out, logout, sign out, delete, remove, unsubscribe, checkout, buy, pay, cancel]
  never: ['javascript:*', 'data:*', 'blob:*', 'file:*']

# The only places page text may be sent.
model_hosts: [api.anthropic.com, on-device]

# Extension only: the sites Open Idiom runs on.
sites:
  allow: []
  block: ['*.bank.example']

say_max_words: 24
limits:
  highlights: 3
  findings: 3
  inks: 2
  hops: 2
  prompt_chars: 24000
trail:
  keep_days: 30
  ask_text: true
  quote_text: false

# Profiles that change a few keys for some people.
roles:
  support:
    mode: show
    never_read: [billing, reports]
  manager:
    limits:
      highlights: 5
```

A file to start from is `skills/openidiom/assets/openidiom.policy.yaml`: every key at its default, with a comment on each. `npx openidiom-check-policy <file>` checks yours.

Give the policy to the SDK as text or as an object, with the active role:

```js
import policy from './openidiom.policy.yaml?raw'; // the file's text, loaded however your bundler loads text

const openidiom = OpenIdiom.init({ /* your other options, */ policy, role: 'support' });
openidiom.setPolicy(newText); // returns { ok, errors }; with errors nothing changes
openidiom.setRole('manager');
```

The same text works as JSON: a policy that starts with `{` is read as JSON, with the same keys and the same rules.

## Every key

Patterns in lists are case-insensitive globs: `*` matches any run of characters, and anything else must match whole.

### `version`
Default `1`. The file format version. It must be `1`.

### `enabled`
Default `true`. The kill switch. With `false`, every ask stops before anything is read, and Open Idiom says it is switched off.
```yaml
enabled: false
```

### `mode`
Default `act`. With `show`, Open Idiom points, speaks, opens pages and builds views, and never fills a field or presses a control: no control is even shown to the model. With `act` it may also fill and press, and still stops for approval wherever the control rules say so.
```yaml
mode: show
```

### `verbs`
Default all eight: `go`, `fill`, `press`, `highlight`, `say`, `finding`, `ink`, `view`. The actions the model may use. The gate blocks any other (rule `policy.verb`). A list narrower than the mode allows is fine; `fill` and `press` also need `mode: act`. `view` also covers custom views, the pages a person asks for.
```yaml
verbs: [go, highlight, say]
```

### `may_read`
Default `['*']`. The pages whose text may be read. Each pattern is tried against the page id, its full URL and its URL path. A page in the app's map that may not be read stays in the map as a page Open Idiom can open but cannot see.
```yaml
may_read: [home, deals, '/docs/*']
```
In an app whose addresses change after the `#`, write the `#` here: `'*#/docs/*'`. A plain `/docs/*` lets nothing in by the part after the `#`, because a link to any page can end in `#/docs/`.

### `never_read`
Default `[]`. Pages that are never sent to a model. They leave the page map entirely, so the model cannot name them, and their controls go with them. Wins over `may_read`. An ask for such a page ("open billing", "what is in billing") is answered with "Billing is off limits here." and no model call. An ask that only has the name in it ("which deal is missing its billing address?") is answered from the pages that may be read. When they do not answer, Open Idiom says that and names the page.
```yaml
never_read: [billing, 'https://app.example.com/settings/*']
```
- **Addresses after a `#` count.** `'/billing*'` also keeps out `#/billing`, `#!/billing` and `#billing`. With `OpenIdiom.auto()`, write addresses: it finds the pages itself, so they have no ids you know.
- **Rows from your own assistant are pages of their own**, called `tool:<source>-<title>`. `billing` does not cover the same figures brought by a tool. Name those too: `[billing, 'tool:stripe*']`. See [Rows your assistant's own tools bring back](ASSISTANTS.md#rows-your-assistants-own-tools-bring-back).

### `off_limits`
Default `['input[type=password]', '[autocomplete^="cc-"]', '[data-openidiom="off"]', '[data-private]']`. CSS selectors the page reader skips (never read, never touched), and control id globs: a matching control is never shown to the model. Mark a region in your own markup with `data-openidiom="off"` and it is covered by the defaults.
```yaml
off_limits: ['input[type=password]', '[data-private]', '.salary', payroll-*]
```

### `redact`
Default `[card, ssn, secret]`. What is masked before any text leaves the page. Every masked character becomes `•`, so the text keeps its length and highlights still line up. The trail counts how many of each fired.

| Name | Masks |
|---|---|
| `email` | Email addresses. |
| `phone` | Phone numbers written the usual ways: with a leading `+`, with a bracketed area code, or as 10 to 15 digits in phone-like groups such as `555-010-0199` or `555 010 0199`. Dates and prices are left alone. |
| `card` | 13 to 19 digits, alone or in groups split by spaces or dashes, that pass the Luhn check. Other long numbers are left alone. |
| `ssn` | US social security numbers written `123-45-6789` or `123 45 6789`. |
| `secret` | Key-like tokens: `sk-...`, `ghp_...`, `github_pat_...`, `AKIA...`, JWTs, and random-looking runs of 32 or more hex or base64 characters. Prices, dates, ordinary long words and code identifiers are left alone. |
| `/pattern/flags` | Your own regular expression. Write it in single quotes so backslashes stay as written. |

```yaml
redact: [card, ssn, secret, email, '/ACCT-\d{6}/']
```
Masking is pattern based, so a name or an account number in an unusual format can slip through. Use `off_limits` for whole regions and `never_read` for whole pages.

### `needs_say_so`
Default `[send, delete, pay, submit, share, change, export]`. Control ids or intents that stop at an approval card before they run. It only adds strictness: a control that declares it asks still asks when the list leaves it out. A list you write replaces the default list.
```yaml
needs_say_so: [send, delete, pay, change, refund]
```

### `click_only`
Default `[pay, delete, send, share]`: what cannot be taken back, or leaves the building. Control ids or intents where a spoken or typed yes is refused: the person has to press the button on the card. For something that cannot be undone, such as a deletion, the button has to be held for a moment.
```yaml
click_only: [pay, delete, send, share, refund]
```

### `spoken_approval`
Default `push_to_talk`. Whether a yes said aloud can approve a card that is not click-only.

- `push_to_talk`: only while the person holds the talk key or the microphone button. In hands-free mode the card stays open and Open Idiom says how to approve, because a voice in the room is not proof of who spoke.
- `off`: never. The person clicks, or types "approve".
- `any`: hands-free counts too.

A held yes goes on the trail as `held` with the rule `policy.spoken_approval`. Declining by voice always works.
```yaml
spoken_approval: off
```

### `never`
Default `[]`. Control ids or intents that are blocked outright. They are never shown to the model, and the gate blocks them even if a line names them anyway (rule `policy.never`). Give a dangerous control an intent such as `bulk-email` and one entry covers it. One entry is Open Idiom's own: `share_view` takes away the Share button on custom views.
```yaml
never: [bulk-email, export-contacts]
```

### `navigation`
Rules for the pages Open Idiom opens: stay on the same site, ask before links such as log out or checkout, never run script links. Keys and defaults are in [Keys for the browser extension](#keys-for-the-browser-extension).

### `model_hosts`
Default `['*']`. The only hosts a model call may go to. `'*'` allows any host, `on-device` allows the browser's built-in model, `claude.ai` allows the person's own Claude chat when the page runs [inside Claude](CONNECTOR.md), and a glob such as `'*.example.com'` allows a family of hosts. A port is optional. When the chosen model's host is not on the list, the ask stops before any page text is sent.
```yaml
model_hosts: [api.anthropic.com, '127.0.0.1:8787', on-device]
```

### `sites`
Default `{ allow: [], block: [] }`, which means every site. Which sites Open Idiom runs on; see [Keys for the browser extension](#keys-for-the-browser-extension).

### `say_max_words`
Default `24`: a short answer and one more short sentence. The longest spoken line, in words. The model is asked for two words fewer, because models run over. A longer line is cut at the last sentence end inside the limit when there is one, otherwise where its last phrase starts, or at the limit, and always ends with a full stop. It must be 1 or more. Before the word cut, a line is also held to 600 characters.
```yaml
say_max_words: 20
```

### `limits`
Whole numbers, 0 or more. Setting `highlights`, `findings` or `inks` to `0` turns that action off, and `hops: 0` keeps Open Idiom on the page it started on.

| Key | Default | What it limits |
|---|---|---|
| `highlights` | `3` | Highlights for one ask. |
| `findings` | `3` | Findings kept for one ask. |
| `inks` | `2` | Circles and underlines for one ask. |
| `hops` | `2` | Times Open Idiom may open another page and look again for one ask. |
| `prompt_chars` | `24000` | Characters of page text in one prompt. Over it, the passages that best match the ask are kept. |

```yaml
limits:
  highlights: 5
  hops: 1
```
Two spoken lines per answer is fixed and not a setting.

### `trail`

| Key | Default | What it does |
|---|---|---|
| `keep_days` | `30` | Days of audit trail to keep. Older entries are deleted when the trail is pruned. |
| `ask_text` | `true` | Keep the words of each ask. With `false` the trail keeps only a hash. |
| `quote_text` | `false` | Keep the quoted words of each highlight and ink mark. With `false` the trail keeps only a hash and a length. |

```yaml
trail:
  keep_days: 90
  ask_text: false
```

### `roles`
Default `{}`. Named profiles that change some keys for some people. See [Role profiles](#role-profiles).

## Role profiles

A role holds settings in the same form as the top level, checked by the same rules, except that it cannot set `version` or `roles`.

```yaml
roles:
  viewer:
    mode: show
  support:
    never_read: [billing, reports]
    click_only: [pay, delete, refund]
  manager:
    limits:
      highlights: 5
```

The active role comes from the `role` option or `openidiom.setRole(name)`. Its settings are merged over the base policy:

- A list replaces the base list. `support` above reads neither billing nor reports, whatever the base said about billing.
- A map (`navigation`, `sites`, `limits`, `trail`) merges one level, so `manager` changes only `limits.highlights` and keeps the other limits.
- A role name the policy does not define leaves the base policy as it is.
- A role name is at most 64 characters, with no space at either end, and cannot be a built-in name such as `constructor` or `toString`.

In code, `resolvePolicy(policy, role)` does this merge and returns the result with `roles` emptied.

## The YAML subset

Policies are written in a small, strict part of YAML. Anything outside it is an error with a line number, never a guess.

- One document per file. A `---` line is allowed only at the very top.
- Indent with spaces, never tabs. A nested key is indented more than the key it belongs to.
- Write `key: value` with a space after the colon.
- `true` and `false` are booleans. Whole numbers are numbers. Everything else is text.
- Text can be bare, in 'single quotes' or in "double quotes". In single quotes a backslash stays as written and `''` stands for one quote. Double quotes take escapes such as `\"`, `\\` and `\n`.
- Quote text that starts with `*`, `[`, `{`, `&`, `!`, `%`, `@`, a backtick, `|` or `>`, and text that holds `: ` or ` #`. Quote a list item that holds `[`, `]`, `{` or `}`. So: `model_hosts: ['*']` and `- '[data-private]'`.
- Lists are inline, `[a, b, 'c d']` on one line, or one `- item` per line under the key. Lists inside lists are not supported.
- Maps are one `key: value` per line, nested by indentation, as deep as the keys need (`roles`, then a role, then `limits`). `{}` is an empty map and `[]` an empty list; other maps in braces are not supported.
- `#` starts a comment at the start of a line or after a space.
- Multi-line text (`|`, `>`), anchors and tags are not supported.

The rules for what goes in a key are the same for YAML, JSON and objects: **unknown keys and wrong types are errors** at every level, including inside roles. Each error names the key path:

```text
limts: unknown key (did you mean limits?)
never_read: expected a list, found billing
roles.support.limits.highlights: expected a whole number of 0 or more, found "five"
line 3: put a space after the colon, as in mode: act
line 7: quote values that start with *, for example '*' or '*.example.com'
```

`stringifyPolicy(policy)` writes any policy back in this subset, in a stable key order, so an editor can round-trip it.

## Keys for the browser extension

`sites` and `navigation` matter most in the extension, which can be used on any site and opens links it did not build. The SDK honours them too: the gate checks `navigation` before Open Idiom opens any page, including a page it would open on the way to a highlight or a control, and the runner checks `sites` against the page address when either list is set.

| Key | Default | What it does |
|---|---|---|
| `sites.allow` | `[]` | Host globs where Open Idiom may run. Empty means every site that is not blocked. |
| `sites.block` | `[]` | Host globs where Open Idiom never runs. Wins over `allow`. |
| `navigation.same_origin` | `true` | A link to another origin is blocked. |
| `navigation.needs_say_so` | `[log out, logout, sign out, delete, remove, unsubscribe, checkout, buy, pay, cancel]` | A link that matches stops at an approval card before it opens. |
| `navigation.never` | `['javascript:*', 'data:*', 'blob:*', 'file:*']` | A link that matches is blocked. |

Site patterns match the host name, with or without its port. The extension never runs on pages that are not `http` or `https`. Navigation words match whole words in a link's name or in the words of its address, so `log out` matches a link named "Log out" and `cancel` matches `/subscription/cancel`; a pattern with `*` is a glob against the address. The part after a `#` counts as an address too, so `/admin/*` matches `#/admin/users`. `javascript:` links are blocked even if `navigation.never` is emptied.

```yaml
sites:
  allow: [app.example.com, '*.example.org']
  block: [admin.example.com]
navigation:
  needs_say_so: [log out, delete, checkout, refund]
```

The extension is show-only in this version. It runs every policy in `show` mode with the show verbs (`go`, `highlight`, `say`, `finding`, `ink`, `view`), always keeps password and card fields off limits, and refuses a personal policy that asks for `mode: act`, `fill`, `press` or `navigation.same_origin: false`.

In the extension, a policy an administrator pushes through `chrome.storage.managed` wins over the person's own, and the options page shows it as locked. A managed policy that does not parse turns Open Idiom off until it is fixed.

## A policy that fails to parse

A policy is applied whole or not at all. One error anywhere, even in a role nobody uses, rejects the entire file, and `parsePolicy` returns the errors instead of a policy.

- Given to `OpenIdiom.init` or `createOpenIdiom`: Open Idiom starts switched off, and the trail gives the errors when someone asks.
- Given to `openidiom.setPolicy`: the call returns the errors, and the policy in force does not change.
- In the extension: a personal policy with errors is not saved, and the editor lists them. A managed one turns Open Idiom off.
