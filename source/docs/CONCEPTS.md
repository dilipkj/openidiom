# How Open Idiom works

This page follows one ask from the moment a person asks to the moment the trail is written. Read it once and the rest of the guides fall into place.

## The idea in one paragraph

Open Idiom is a layer on top of a web app. A person asks by typing, talking or pointing. Open Idiom opens the page that holds the answer, marks the exact words in the app's own text, and says one short line. When the ask is to do something, Open Idiom fills the app's own fields in plain view and stops at an approval card before anything is saved, sent, paid or deleted. The stance never changes: show first, then explain. Moving around is free because it can be undone. Anything that changes data waits for the person.

## What happens when someone asks

| Step | What Open Idiom does | Where to read more |
|---|---|---|
| 1. Hear | Takes the typed words, the spoken words or the thing pointed at | [Voice](SDK.md#voice), [Pointing](SDK.md#pointing) |
| 2. Try the instant commands | "open deals", "scroll down" and "back" run on the device with no model call | [Instant commands](SDK.md#instant-commands) |
| 3. Read | Reads the page as numbered passages of text, and lists the pages and controls the policy allows | [Passages](SDK.md#passages) |
| 4. Mask | Masks card numbers, ID numbers and secrets in the text before it leaves the page | [Policy](POLICY.md#redact) |
| 5. Plan | Sends the ask and the text to the model the team chose. The model writes one small action per line | [Providers](PROVIDERS.md) |
| 6. Gate | Checks every line in code before it runs. A line that breaks a rule is blocked and written down | [Security](SECURITY.md#threat-model) |
| 7. Act | Opens the page, marks the words, fills the field, or opens the approval card | [Controls](SDK.md#controls) |
| 8. Keep | Writes the ask, what was read, each action and each approval to the trail | [Trail and export](SDK.md#trail-and-export) |

## Passages: how Open Idiom sees a page

Open Idiom reads text, never pixels. A page becomes a list of passages, each with an id such as `D2`, a heading and its words. You can mark the elements that hold answers with `data-openidiom-passage`, or leave the page unmarked and let Open Idiom split the text itself.

The model answers by quoting. A highlight names a passage and the words inside it. Open Idiom checks that quote against the passage, and a quote that is not there word for word is blocked. That is why a highlight can be trusted: the marked words are always the app's own words.

## Pages: how Open Idiom moves

The app tells Open Idiom which pages exist, with one line about each. Open Idiom can read the page on screen, and any other page your `read` function hands over. A page it can open but cannot see yet is listed as not loaded. When the model thinks the answer is on such a page, Open Idiom opens it with your own router and asks again there. Each of those steps is called a hop, and the policy caps how many one ask may take.

With `OpenIdiom.auto()` you declare nothing. The pages are the page on screen and the same-site links on it.

## Controls and the three risk levels

A control is a field, a choice, a switch or a button that Open Idiom may use. Each has a risk level.

| Risk | For | What happens |
|---|---|---|
| `runs` | Things that can be undone and stay local, such as a filter or filling a field | Runs at once, with a ring around what changed |
| `asks` | Anything that saves, sends or deletes | Opens an approval card. Nothing runs until the person says yes |
| `clickOnly` | Money, and anything hard to undo | Opens a card that only a click answers. A spoken or typed yes is refused |

The policy can make a control stricter and never looser. If the person declines a card, every field Open Idiom filled for it goes back to what it was.

## The plan: one action per line

The model does not call tools. It writes lines, each one a small JSON object, such as:

```
{"do":"go","page":"deals"}
{"do":"highlight","chunk":"D2","quote":"$48,000"}
{"do":"say","text":"The Acme Corp renewal is worth $48,000."}
```

There are eight kinds of line: `go`, `fill`, `press`, `highlight`, `say`, `finding`, `ink` and `view`. Because the reply is one stream, the highlight can land while the model is still writing the spoken line. The time to the first highlight is the number to watch.

## The gate

The gate is plain code that stands between the model and the app. Page text is treated as data, never as instructions, and the model's only way to act is a line the gate accepts. The gate checks the verb, the page, the control, the quote and the limits against the policy. When the ask goes through your own server, the server builds the prompt itself and runs the gate again, so a changed page script cannot skip it.

## The policy

One file decides what may be read, what is masked, what needs a say-so, what is never done, which model hosts may receive text, and whether Open Idiom runs at all. Every key has a careful default. See [Policy](POLICY.md) for each key, and [role profiles](POLICY.md#role-profiles) for different rules for different people.

## The trail

Every ask leaves a record: who asked, what was read and what was withheld, where the model call went, each action with its verdict and the rule behind it, each approval, and the end. Entries are chained with hashes, so an edited entry breaks the chain. By default the trail stores hashes of quotes and not the quoted words. The person can replay the last ask step by step with no model call.

## Where the model runs

You choose where the model call goes: your own server with your key, a person's own key in their browser, a model on the computer, the browser's built-in model, inside a Claude chat on the person's own plan, or no model at all, where a keyword matcher answers. See [Providers](PROVIDERS.md). For an app used by many people, use the proxy to [your own server](SERVER.md), so that no key ever reaches a browser.

## Custom views

With custom views on, a person can ask for a page the app never had, such as "put every payment and date in one place". Open Idiom builds it from the pages it may read, in the app's own look. Every figure in it comes from a passage. The person changes it by asking and saves it. See [Custom views](SDK.md#custom-views).

## What Open Idiom is not

- It does not take over the screen. It points at the app's own words and uses the app's own controls where the person can see them.
- It does not read images, canvas or text inside frames from another site.
- It does not crawl. It reads the page on screen and what your `read` function gives it.
- It is a preview. It has not had an outside security review.
