# Run and manage it

For the one developer who adds Open Idiom to an app and looks after it. There are four things to know: where the rules are, where the settings are, how to see what people asked, and how to check it before a release.

## 1. Set the rules

What Open Idiom may do is a policy file that lives with your code. Change it, review it and ship it like any other file.

```yaml
version: 1
enabled: true                      # false stops every ask
mode: act                          # show: it points and speaks, and changes nothing
never_read: [billing]              # pages it never reads
needs_say_so: [change, send]       # stops for approval
click_only: [delete, pay]          # only a press on the button approves
never: [bulk-email]                # not possible at all
```

Give the same file to the page (`policy:`) and to the server (`OPENIDIOM_POLICY`). The server's copy decides what the model sees, whatever the page says. Every key is in [the policy file](POLICY.md).

**To stop it in a hurry,** set `enabled: false` in the server's file and restart the server. No new ask reaches the model after that.

## 2. Set the server

The model, the voice, who may call and how much may be spent are settings in the server's environment, not in the page. The ones you will want first:

| Setting | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY` | The model key. It stays on the server. |
| `OPENIDIOM_MODEL` | Which Claude model answers. |
| `OPENIDIOM_POLICY` | The path of your policy file. |
| `OPENIDIOM_ALLOWED_ORIGINS` | The addresses of the apps that may call. |
| `OPENIDIOM_ADMIN_PASSWORD` | Turns on the activity page, below. |

`OPENIDIOM_DAILY_USD_CAP` limits only [free allowance](SERVER.md#the-free-allowance) asks. For your own signed-in people, set a spending limit on the key at the model host. All settings are in [the server guide](SERVER.md#settings).

## 3. See what people ask

The activity page lists what was asked in the last 7 days and how each ask ended: answered, no answer, approved, declined or blocked by a rule. It also shows the settings in force. It is for one person with one password, and it only shows. Nothing can be changed there.

On the server, choose a password of at least 12 characters and keep the data folder on a disk that lasts:

```bash
OPENIDIOM_ADMIN_PASSWORD='a long password of your own' \
OPENIDIOM_ALLOWED_ORIGINS=http://localhost:5173 \
npx openidiom-server
```

In the page, send the activity to the same server:

```js
OpenIdiom.init({
  // ...
  provider: OpenIdiom.proxy({ url: 'http://127.0.0.1:8787' }),
  activity: { url: 'http://127.0.0.1:8787' },   // add token if your server asks for one
});
```

Then open `http://127.0.0.1:8787/admin`. On a public address use HTTPS, because the password travels with each request.

**What to do with it.** Start with the No answer tab. Those are questions your pages could not answer, so the fix is often a missing page in `pages`, a clearer `about`, or words your app does not have yet.

**What it keeps.** The words of the ask, the page, the time, how it ended, and the names of the controls and rules involved. It does not keep who asked, the full address, page text or the answer. People can still type a name or a number into a question. To leave the words out, set `trail.ask_text: false` in the page's policy.

**What people are told.** While `activity` is set, the bar's settings say "The people who run this app can see what you ask here."

Your app has to be on HTTPS or on localhost. On a plain `http://` address the browser switches off what the trail needs, so nothing is recorded.

Its limits: one server process, 20,000 entries (about 3,000 asks), and an ask is lost if the page closes and the last send fails. It is a way to learn, not an audit record. For a record you must keep, send [the trail](SDK.md#trail-and-export) to your own collector.

## 4. Check it before a release

```bash
npx openidiom-check http://localhost:5173
```

It opens your app, asks a question the way a person does, and fails when nothing on the page is marked. It never approves a change. Give it your own questions with `--ask` and run it in CI. The eval kit, `npx openidiom-eval`, measures a model on a longer list of questions.
