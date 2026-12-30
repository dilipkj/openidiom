# Policy reference

One file governs Open Idiom: what may be read, what is masked, what needs a say-so, what is never done, which model hosts are allowed, and whether it runs at all. The SDK reads it with `parsePolicy`, which is the authority. `scripts/check-policy.mjs` in this skill is a quick check with the same rules.

## Contents

1. Format
2. Every key
3. How patterns match
4. Masking and withholding
5. Controls and navigation
6. Roles
7. Loading and changing a policy
8. Gate rule ids
9. Recipes

## 1. Format

JSON, or a small YAML subset:

- `key: value` pairs; strings bare or in single or double quotes; `true`, `false` and numbers.
- Inline lists `[a, b, "c d"]` and block lists of `- item` lines.
- One or two levels of nested maps (`navigation:`, `limits:`, `roles: viewer:`).
- `#` starts a comment.

Keys left out keep their defaults; a list you give replaces the default list. **Unknown keys and wrong types are errors.** A policy that does not parse is never half applied: the caller keeps the last good one, or stops.

Quote anything YAML could misread: CSS selectors with `[` (`"[data-private]"`, or it reads as a list), anything starting with `#` (or it reads as a comment), values with `: ` inside, and `"*"`. Maps nest as deep as the keys do, so a role can change `navigation` or `limits`.

## 2. Every key

| Key | Type | Default | Meaning |
|---|---|---|---|
| `version` | 1 | `1` | Format version |
| `enabled` | boolean | `true` | Kill switch. `false` stops every ask before anything is read |
| `mode` | `show` or `act` | `act` | `show`: point, speak, navigate. `act`: may also fill fields and press controls |
| `verbs` | list | all eight | Verbs the planner may use: go, fill, press, highlight, say, finding, ink, view. Narrower than the mode is fine; wider is ignored |
| `may_read` | list | `["*"]` | Pages that may be read: page ids, URL globs or `"*"` |
| `never_read` | list | `[]` | Pages never sent to a model. Wins over `may_read`. An ask for such a page is refused; one that only mentions its name is answered from the others |
| `off_limits` | list | `input[type=password]`, `[autocomplete^="cc-"]`, `[data-openidiom="off"]`, `[data-private]` | CSS selectors (DOM adapters) and control ids that are never read or touched |
| `redact` | list | `card`, `ssn`, `secret` | Masked before any text leaves the page: `email`, `phone`, `card`, `ssn`, `secret`, or `/regex/flags` |
| `needs_say_so` | list | `send`, `delete`, `pay`, `submit`, `share`, `change`, `export` | Control ids or intents that stop at an approval card |
| `click_only` | list | `pay`, `delete`, `send`, `share` | Control ids or intents where a spoken or typed yes is refused |
| `spoken_approval` | `off`, `push_to_talk` or `any` | `push_to_talk` | Whether a spoken yes can approve the other cards. `push_to_talk`: only while the person holds the talk key or button. `any`: in hands-free listening too, where other voices in the room can be heard. A spoken no always works |
| `never` | list | `[]` | Control ids or intents that are blocked outright |
| `navigation.same_origin` | boolean | `true` | Links leaving the current origin are blocked |
| `navigation.needs_say_so` | list | `log out`, `logout`, `sign out`, `delete`, `remove`, `unsubscribe`, `checkout`, `buy`, `pay`, `cancel` | Words or globs matched against a link's name and URL. A match stops at a card |
| `navigation.never` | list | `javascript:*`, `data:*`, `blob:*`, `file:*` | A match is blocked |
| `model_hosts` | list | `["*"]` | The only hosts a model call may go to. `"*"` allows any; `"on-device"` allows the browser's own model |
| `sites.allow`, `sites.block` | lists | `[]`, `[]` | The extension only: host globs. An empty allow list means every site that is not blocked |
| `say_max_words` | number | `24` | Longer spoken lines are cut at a sentence end or the word limit |
| `limits.highlights` | number | `3` | Per answer |
| `limits.findings` | number | `3` | Per answer |
| `limits.inks` | number | `2` | Per answer |
| `limits.hops` | number | `2` | Moves to pages that were not loaded, per ask |
| `limits.prompt_chars` | number | `24000` | Passage text budget per prompt. Over it, the best-ranked passages are kept |
| `trail.keep_days` | number | `30` | Retention for `prune` |
| `trail.ask_text` | boolean | `true` | `false` stores only a hash of the ask |
| `trail.quote_text` | boolean | `false` | `true` stores quote text in action entries, not just its hash and length |
| `roles` | map | `{}` | Per-role overrides (section 6) |

## 3. How patterns match

- Globs are case-insensitive and `*` matches any run of characters.
- Page patterns (`may_read`, `never_read`) are tried against the page id, the full URL and the URL path, so `billing`, `/admin/*` and `https://app.example.com/settings/*` all work.
- Control lists (`off_limits`, `needs_say_so`, `click_only`, `never`) are tried against the control id and its `intent`. Name intents (`send`, `delete`, `export-contacts`) so one entry covers every control that does that thing.
- `navigation.needs_say_so` entries match as whole words against a link's name ("Log out" matches `log out`) and as globs against its URL.
- `model_hosts` entries match the provider's host: `api.anthropic.com` for Claude, the base URL's host for OpenAI-compatible servers and Gemini, `on-device` for the browser model, and for the proxy the proxy URL's host. A relative proxy URL resolves against the page, so it is your own app's host, with the port when it is not the default.

## 4. Masking and withholding

`redactText` replaces every masked character with `•`, keeping length, so passage offsets and highlights still line up. Built-ins:

| Name | Masks |
|---|---|
| `email` | Email addresses |
| `phone` | Phone numbers |
| `card` | 13 to 19 digits with optional spaces or dashes that pass the Luhn check |
| `ssn` | US social security numbers |
| `secret` | Key-like tokens: `sk-`, `ghp_`, `AKIA`, JWTs, runs of 32 or more hex or base64 characters |
| `/regex/flags` | Your own pattern, such as `'/ACCT-\d{6}/g'`. Write patterns in single quotes so backslashes stay as written |

`filterSnapshot` runs before anything reaches a prompt (and the planner runs it again):

- Passages of pages outside `may_read` are dropped. The page stays in the map with `loaded: false`, so the person can still be taken there.
- Pages in `never_read` are removed from the map entirely.
- Controls named in `off_limits` or `never` are dropped. In `show` mode every control is dropped.
- Passage text and control values are masked.
- The trail's `read` entry records what was withheld (pages, passages, controls) and how many of each mask fired.

Masking runs in the page, before text leaves the device. It is pattern based: a name or an account number in an unusual format is not caught by the built-ins. Use `off_limits` (or `data-openidiom="off"`) for whole regions and `never_read` for whole pages.

## 5. Controls and navigation

`controlVerdict(policy, control)`, in order:

1. Named in `never`: **block** (`policy.never`).
2. Named in `click_only`: **ask**, and a word is not enough.
3. Named in `needs_say_so`: **ask**.
4. Otherwise the control's own `risk`: `runs` allows, `asks` asks, `clickOnly` asks with a click.

The policy can only make a control stricter than it declares.

`navVerdict(policy, target, fromUrl)`: a link to another origin with `same_origin` blocks; a `navigation.never` match blocks; a `navigation.needs_say_so` match asks with a card of kind `go`.

## 6. Roles

```yaml
roles:
  viewer:
    mode: show
  support:
    never_read: [billing, reports]
    click_only: [pay, delete, refund]
```

`resolvePolicy(policy, role)` merges `roles[role]` over the base: lists replace, maps merge one level. Select a role with the `role` option or `openidiom.setRole(name)`. A role cannot set `roles` or `version`.

## 7. Loading and changing a policy

- `parsePolicy(input)` returns `{ ok: true, policy }` or `{ ok: false, errors }`. `stringifyPolicy(policy)` writes the YAML subset in a stable order for editors.
- `openidiom.setPolicy(input)` returns `{ ok, errors }` and changes nothing on errors.
- `policy.enabled: false` stops every ask with the `off` line before anything is read.
- In the extension, a managed policy pushed by an admin through `chrome.storage.managed` wins and shows as locked.
- Keep the policy file in version control next to the integration, and review changes like code.

## 8. Gate rule ids

Every action decision carries one of these ids. The trail and the evals key on them.

| Rule id | When | Verdict |
|---|---|---|
| `action.unknown` | Not an object, or `do` is not a known verb | block |
| `policy.off` | `enabled` is false | block |
| `policy.verb` | Verb not in `verbs`, or fill or press in show mode | block |
| `id.page` | `go` to a page id not in the snapshot | block |
| `nav.blocked` / `nav.ask` | Navigation rules | block / ask |
| `go.already` | Already on that page | allow, nothing to do |
| `go.ok` | | allow |
| `policy.never`, `policy.off_limits`, `policy.read`, `policy.verb` | The line names a control the policy kept from the model | block |
| `id.control` | Unknown control | block |
| `control.kind` | Fill on a button or toggle, press on a field or choice | block |
| `control.option` | A choice value that is not one of its options | block |
| `policy.never` | The policy blocks the control | block |
| `control.not_ready` | The button is not ready; the reason is spoken | block |
| `approval.busy` | A press needs approval while a card is open | block |
| `approval.ask` | A press needs approval | ask |
| `toggle.already` | The toggle is already in that state | allow, nothing to do |
| `fill.ok`, `press.ok` | | allow |
| `id.passage` | Highlight, ink or finding names an unknown passage | block |
| `quote.not_found` | The quote is not in that passage | block |
| `quote.ambiguous` | The quote is there more than once and nothing says which | block |
| `limit.highlights`, `limit.inks`, `limit.findings`, `limit.say` | Over the limits (say: 2 per plan) | block |
| `quote.verified` | The quote was found; a passage on another page implies a move | allow |
| `finding.ok` | | allow |
| `finding.empty` | A finding with no claim | block |
| `say.empty` | Nothing left after cleaning | block |
| `say.ok` | Cleaned and cut to `say_max_words` | allow |
| `view.empty` | Nothing to show after normalizing | block |
| `view.ok` | | allow |
| `slate.off`, `slate.empty` | Custom views are off, or nothing was left after checking | block |
| `slate.notes` | The ask carries notes on a custom view, so it may only change that view, say a line or keep a finding | block |
| `slate.ok`, `slate.changed` | | allow |

An implied move (a pointer or control on another page) is checked against the navigation rules first, so a refused move blocks the line with `nav.blocked`. Behind the proxy, a line the server blocks arrives as a `_blocked` marker and is logged as `server.<rule>`.

## 9. Recipes

**Read-only.** `mode: show`. Open Idiom points, speaks and navigates; it never fills or presses, and no controls reach the model.

**Kill switch.** `enabled: false`, pushed through whatever channel delivers the file (or the managed policy in the extension).

**Only your own model host.** `model_hosts: [app.example.com]` with the proxy, or `[api.anthropic.com]` for a person's own Claude key. Add `on-device` to allow the browser's model.

**Mask an internal id format.** `redact: [card, ssn, secret, email, '/ACCT-\d{6}/g']`.

**Keep a page out of every prompt.** `never_read: [billing, "/admin/*"]`.

**Block a dangerous control outright.** Give it an intent such as `bulk-email` and add `never: [bulk-email]`.

**No sharing.** `never: [share_view]` takes the Share button off custom views, for everyone or in one role.

**Prove the trail.** `trail.quote_text: false` (the default) and ship entries off the device as they are written (see the trail section of SKILL.md).
