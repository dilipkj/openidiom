# Sayso skill

A skill that lets Claude, Codex, ChatGPT and other agents put Sayso inside the apps and artifacts they build.

With Sayso, you ask an app by typing or out loud. It opens the right page, highlights the answer where it is written and says one short line. Before anything is sent, saved, paid or deleted, it waits for your say-so.

[Try the sample app](https://sayso-production-13f20cdb.up.railway.app/crm/) · [What Sayso is](https://sayso-production-13f20cdb.up.railway.app/)

## Add it

**Claude Code, Codex, Cursor and other coding agents**

```
npx skills add dilipkj/sayso-skill
```

**Claude and ChatGPT apps**

Download [the zip](https://sayso-production-13f20cdb.up.railway.app/skill/sayso.zip) and upload it under Skills. The steps for each app are on [this page](https://sayso-production-13f20cdb.up.railway.app/skill/).

## Then ask

> Use the sayso skill to build me a small expense tracker with Sayso inside.

> Use the sayso skill to add Sayso to this page. Start with the no-key version so I can try it.

A first look needs no key. For real answers in your own app, your agent sets up a small server that holds your model key, so the key never goes in the page.

## What is in the folder

| Path | What it is |
|---|---|
| `skills/sayso/SKILL.md` | The instructions your agent follows |
| `skills/sayso/references/` | Details on the SDK, the policy file, model providers, Claude artifacts and testing |
| `skills/sayso/assets/sayso.js` | The whole SDK in one file |
| `skills/sayso/assets/sayso-server.mjs` | The server that holds a model key, in one file |
| `skills/sayso/assets/example.html` | A page to open and try, with no key |
| `skills/sayso/scripts/check-policy.mjs` | Checks a policy file |

This is a preview and an open-source design experiment. MIT licensed.
