# Open Idiom for Chrome

Open Idiom answers questions about the page you are on by showing you. You ask, by typing or out loud; Open Idiom goes to the right page on the same site, highlights the exact words that answer, says one short line, and keeps the answer as a finding that cites its source. Every step is written to a trail on your computer that you can check and export.

This version only shows and tells. It highlights, draws, speaks, keeps findings, builds saved views and opens links on the same site. It never types into a page, clicks a page's buttons or submits a form.

## Install it unpacked

1. Build it from the repository root:

   ```sh
   node scripts/build-extension.mjs
   ```

   The unpacked extension lands in `apps/extension/dist/`. Add `--zip` to also write `apps/extension/openidiom-extension-<version>.zip`.
2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `apps/extension/dist/`.
3. The options page opens on its own the first time. Pick a model there (see below).

Chrome 116 or later is needed. To point a build at a free allowance server, set `OPENIDIOM_ALLOWANCE_URL` when building, for example `OPENIDIOM_ALLOWANCE_URL=https://allowance.example.com node scripts/build-extension.mjs`. The address can also be set later under Model, Advanced. With no address the options page says plainly that the free allowance is not live yet.

`--e2e` makes a test build with access to every site and a hook for Playwright. It goes to `apps/extension/dist-e2e/` and must never be shipped.

## Use it

- **Start on a tab:** click the Open Idiom button in the toolbar, or press Alt+Shift+S. The pill appears at the bottom of the page. Type a question and press Enter.
- **Side panel:** press Alt+Shift+Y, or use the pill's menu. It has the ask box, the microphone, and three tabs: Trail, Findings and Views.
- **Ask out loud:** hold the talk button in the side panel, or turn on hands-free. The first time, a tab opens to ask Chrome for the microphone, because a side panel cannot show that prompt itself.
- **Risky links wait for you:** links that look like log out, delete, unsubscribe, checkout or pay stop at a card that needs your say-so. Approve or decline it with a real click or key press; a page script cannot press those buttons for you.
- **Always allow a site:** from the pill or the side panel. Open Idiom then opens by itself on that site. Chrome asks you first, once per site.

Shortcuts can be changed at `chrome://extensions/shortcuts`.

## What it can and cannot do

| It can | It cannot |
| --- | --- |
| Read the text of a page after you start it on that tab, or on a site you always allow | Read a tab you have not started it on |
| Open links on the same site, waiting for your say-so on risky ones | Open links to other sites, `javascript:`, `data:`, `file:` or download links |
| Highlight and underline words, speak one line, keep findings and saved views | Type, click a page's buttons, submit forms or change anything on the site |
| Skip parts of a page you mark off-limits, and mask emails, card numbers and other patterns before text leaves the page | Read password fields or card fields, whatever a policy says |

## Permissions, and why each one is there

| Permission | Why |
| --- | --- |
| `activeTab` | Lets Open Idiom read the tab you start it on, and only that tab, after a toolbar click or the shortcut. |
| `scripting` | Puts the pill into that tab when you start it. Nothing is injected into tabs you did not start it on, except sites you chose to always allow. |
| `storage` | Keeps your settings, keys, findings and saved views on this computer, and reads a policy your administrator may set. |
| `sidePanel` | Shows the side panel with the trail, findings, views and the microphone. |
| `tts` | Speaks the one-line answer with Chrome's voices. |
| Optional: access to one site | Asked for only when you choose "always allow" for that site, so Open Idiom can open there by itself. You can take it back in Chrome's extension settings. |
| Optional: access to one model host | Asked for when you save a key or pick the free allowance, for that model's address only, so the call is not blocked by the browser. |

There are no required host permissions, no `tabs`, no `downloads`, no web-accessible resources and no remote code. Exports are saved through a link on an extension page.

## What leaves your computer, and where

The text Open Idiom sends is only what your rules let it read: off-limits parts, password and card fields and pages on blocked sites are never read, and masked patterns are replaced before anything is sent. What is sent with each ask is your question, the readable text of the current page (about 24,000 characters at most by default), the names and addresses of links on the same site, and your last three questions with their answers.

| Model choice | Where page text goes | What else is sent |
| --- | --- | --- |
| Free allowance | The allowance server you see in the options page, which calls the model for you | A random install id once, to get a token; the token with each ask |
| Claude, with your key | `api.anthropic.com` | Your Claude key, to that host only |
| OpenAI-compatible, with your key | The server address you enter | Your key, to that host only. A saved key is tied to the address it was saved for and is not sent if the address changes |
| Gemini, with your key | `generativelanguage.googleapis.com` | Your Gemini key, to that host only |
| On this computer (experimental) | Nowhere. Chrome's built-in model runs on your computer | Nothing |
| No model | Nowhere. Open Idiom matches words on the page | Nothing |

Two Chrome features can also send data, and only when you use them:

- **Asking out loud:** Chrome's speech recognition turns your voice into text, and Chrome may send the sound to Google to do that. Open Idiom gets the text only.
- **Spoken replies:** a voice marked "online" in the Voice list sends the line to the company that runs that voice. A voice "on this computer" does not. Turning off Speak replies stops all speech.

What stays on your computer: settings, keys, findings and saved views in `chrome.storage.local`; the trail in the extension's own IndexedDB. Keys are never sent to a page, never logged and never put in the trail, but they are stored as plain values in your Chrome profile, so anyone with access to your profile can read them. There are no analytics and no remote fonts or scripts.

## The trail

Each ask writes entries: what was asked (or only a hash of it, if you turn that off), what was read and how much was withheld or masked, how many characters went to which host, every action with the rule that allowed or blocked it, your say-so decisions, and timings. Quotes are kept as a hash and a length, not as text. Each entry is chained to the one before by a SHA-256 hash, so a changed or missing entry shows when you press **Verify chain**. Entries are pruned after the policy's `keep_days` (30 by default) after each ask. Export as JSON Lines, or as OTLP JSON for tracing tools.

## For administrators: push a policy

A policy set through Chrome's managed storage wins over the person's own. The options page shows it as locked and its editor is read-only. Set the string key `policy` for this extension to the policy text, in JSON or YAML. The schema is in `managed_schema.json`.

Example policy:

```yaml
version: 1
enabled: true
sites:
  block: ["*.bank.example", "hr.example.com"]
off_limits: ["[data-private]", ".account-number"]
redact: [email, phone, card, ssn, secret]
navigation:
  needs_say_so: ["log out", "delete", "unsubscribe", "checkout", "pay", "cancel"]
model_hosts: ["api.anthropic.com"]
trail:
  keep_days: 90
  ask_text: false
```

- `model_hosts` limits where page text may go. With the example above, only Claude with a key works; other choices stop before anything is sent. Use `on-device` to allow Chrome's built-in model.
- `enabled: false` is a kill switch for everyone on the policy.
- The extension is show-only, so `mode: act` and verbs like `press` or `fill` are turned into show mode, and the page says so.
- A policy that does not parse turns Open Idiom off until it is fixed. It is never half applied.
- Until Chrome has answered whether a managed policy exists, Open Idiom stays off. On a slow start this can take a few seconds.

Where to set it:

- **Google Admin console:** in the extension's settings, under Policy for extensions:

  ```json
  { "policy": { "Value": "version: 1\nenabled: true\nmodel_hosts: [\"api.anthropic.com\"]\n" } }
  ```

- **Linux:** a JSON file in `/etc/opt/chrome/policies/managed/` (`/etc/chromium/policies/managed/` for Chromium):

  ```json
  { "3rdparty": { "extensions": { "<extension id>": { "policy": "version: 1\nenabled: true\n" } } } }
  ```

- **Windows:** a string value named `policy` under the registry key `Software\Policies\Google\Chrome\3rdparty\extensions\<extension id>\policy`.
- **macOS:** a configuration profile for `com.google.Chrome.extensions.<extension id>` with a string key `policy`.

## Develop

```sh
npx vitest run apps/extension/test/
```

`shared.test.ts` checks the message checks, the show-only policy rules and the trail wording. `extension-e2e.test.ts` builds the test build, loads it in Chromium with Playwright, and runs it against a small site and a fake model server, both on 127.0.0.1. Screenshots go to `.e2e/extension/`.

Source layout: `src/background/` is the service worker (policy, keys, model calls, the gate, the trail), `src/content/` is the pill and the page side, `src/sidepanel/`, `src/options/` and `src/permission/` are the extension pages, `src/shared/` holds what they share.
