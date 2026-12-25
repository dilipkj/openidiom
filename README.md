# Sayso skill

A skill that lets Claude, Codex, ChatGPT and other agents put Sayso inside the apps and artifacts they build.

With Sayso, you ask an app by typing, talking or pointing at something. It opens the right page, highlights the answer where it is written and says one short line. Before anything is sent, saved, paid or deleted, it waits for your say-so. You can also ask for a page the app never had, such as "put every payment and date in one place", and keep it.

[Try the sample app](https://sayso-production-13f20cdb.up.railway.app/crm/) · [What Sayso is](https://sayso-production-13f20cdb.up.railway.app/)

## Add it

**Claude Code, Codex, Cursor and other coding agents**

```
npx skills add dilipkj/sayso-skill
```

If you added it before, run the same command again to get the new version.

**Claude and ChatGPT apps**

Download [the zip](https://sayso-production-13f20cdb.up.railway.app/skill/sayso.zip) and upload it under Skills. The steps for each app are on [this page](https://sayso-production-13f20cdb.up.railway.app/skill/).

## Then ask

> Use the sayso skill to add Sayso to this app. Start with the no-key version so I can try it.

> Use the sayso skill to build me a small expense tracker with Sayso inside.

A first look needs no key: a simple keyword matcher answers. For real answers in your own app, your agent sets up a small server that holds your model key, so the key never goes in the page.

## Test it in your own app

Use a branch or a test copy with made-up data. Steps 1 and 5 work with no key. The others need a model, or a scripted one your agent can write. This is a preview, and it has been tested mostly with stand-in models, so your run with a real one is useful news.

1. **Find something.** Ask for a fact on another page. Sayso should open that page and mark the exact words.
2. **Point at something.** Press the pointing button, or rest the pointer on a figure while you hold the talk key (Alt+S, or ⌥S on a Mac), and ask "what does this mean?"
3. **Change something.** Ask it to fill a field and save. It should stop at a card, and nothing should be saved until you approve.
4. **Ask for a custom view.** "Put every date and amount in one place", then "make these cards". This one needs a model and `slates: true`; ask your agent to turn it on.
5. **Ask for something that is not there.** It should say so and highlight nothing.

Then have your agent measure it:

> Write Sayso evals for this app with made-up data, run them, and tell me what failed.

The eval kit is in this folder, in one file, with nothing to install. This runs its 60 sample asks without a key:

```
node skills/sayso/assets/sayso-eval.mjs
```

**Tell me what happened.** [Open an issue](https://github.com/dilipkj/sayso-skill/issues/new) with what you asked, what you expected, what it did, and your browser and model. Leave out keys and real customer data.

## What is in the folder

| Path | What it is |
|---|---|
| `skills/sayso/SKILL.md` | The instructions your agent follows |
| `skills/sayso/references/` | Details on the SDK, the policy file, model providers, Claude artifacts and testing |
| `skills/sayso/assets/sayso.js` | The whole SDK in one file |
| `skills/sayso/assets/sayso-server.mjs` | The server that holds a model key, in one file |
| `skills/sayso/assets/sayso-eval.mjs` | The eval kit, in one file |
| `skills/sayso/assets/evals/` | Its sample asks, and two small files to copy for your own app |
| `skills/sayso/assets/example.html` | A page to open and try, with no key |
| `skills/sayso/scripts/check-policy.mjs` | Checks a policy file |

This is a preview and an open-source design experiment. MIT licensed.
