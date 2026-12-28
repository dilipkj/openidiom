# With the assistant your app already has

Your app may have an assistant: CopilotKit, a chat built on the AI SDK, or a tool loop of your own. Open Idiom can be how that assistant answers. It keeps its chat, its model and its tools, and gets two more tools: one reads the page, one answers on it.

**Status.** Built. The example with CopilotKit 1.93 was run in a real browser, with CopilotKit's own chat, runtime and agent, and a stand-in for the model. It has not been run with a live model yet, and voice has not been tried in it.

## Two ways to put them together

| | Your assistant points | Open Idiom answers first |
|---|---|---|
| Who writes the lines | Your assistant's own model, with two tools | A small, fast model of Open Idiom's own |
| Best when | People mostly ask in the chat, and you want one model and one bill | Most asks are "where" or "how much", and your assistant is slow or costly |
| First highlight | As fast as your assistant starts to write | Usually under a second |
| What the pages do not answer | Your assistant already has the ask | [Handed to your assistant](#open-idiom-answers-first), and nothing is said in between |
| You write | `connect()` from `openidiom/agent` | `onUnanswered`, one function |

The first is the rest of this page. The second is short, so it comes first.

## Open Idiom answers first

```js
const openidiom = OpenIdiom.init({
  pages, current, go, read, controls,
  provider: OpenIdiom.proxy({ url: '/api/openidiom' }),
  name: 'Harbor',                                  // one name for both, so people meet one assistant
  onUnanswered(ask) {
    chat.ask(ask);
    return true;
  },
});
```

[When the pages do not answer](SDK.md#when-the-pages-do-not-answer) says when it is called. A page that already has a prompt box can leave the bar out and put the engine behind that box: the skill has [a whole page to copy](../skills/openidiom/references/artifact.md#8-a-page-that-already-has-a-prompt-box).

## Changes your assistant makes itself

A tool of your assistant's own does not stop at Open Idiom's card, unless you ask it to. `confirm` shows the card and waits:

```js
async run(letter) {
  const answer = await openidiom.confirm({
    id: 'send-letter', intent: 'send',
    title: 'Send the grant letter?',
    rows: [{ label: 'To', value: letter.to }, { label: 'Amount', value: letter.amount }],
    confirmLabel: 'Send letter',
    run: () => mail.send(letter),
  });
  return answer.outcome === 'approved' ? 'Sent.' : `Not sent: ${answer.outcome}.`;
}
```

[Ask before your own code acts](SDK.md#ask-before-your-own-code-acts) lists the outcomes.

## What changes for the person

- **They ask in the chat, and see it in the app.** "Who still owes us money?" opens Invoices and marks the line, instead of a paragraph in the chat.
- **They ask on the page, and the assistant answers.** Voice, typing, pointing and notes on a custom view go into the chat as their own message.
- **Changes wait for them.** "Move Fennel to February 5" fills the field and stops at the approval card. The assistant has no tool that approves. It is told what the person decided.
- **They can ask for a page the app does not have.** The assistant builds a custom view, from what the app says, and changes it when they ask.

The rest of this page is the first way, where your assistant points. There is no second model call. Your assistant's own model writes the lines, and each one goes through the policy and the gate, and into the trail, like any other.

## Connect it

```js
import { init } from 'openidiom/web';
import { connect } from 'openidiom/agent';

const assistant = connect({
  host: location.host,                     // where your assistant's model gets the page text
  name: 'Harbor',                          // starts their messages: "In Harbor: ..."
  send: ({ text, context }) => chat.ask(text, { context }),
  onDecision: (text) => chat.remember(text),
});

const openidiom = init({ pages, current, go, read, controls, customViews: true, provider: () => assistant.provider });
assistant.attach(openidiom);

for (const tool of assistant.tools) chat.addTool(tool);   // { name, description, parameters, run }
```

`chat` stands for your own assistant. With script tags, load `openidiom.js` and then `openidiom-agent.js`, and use `OpenIdiomAgent.connect`.

| Option | What it does |
|---|---|
| `host` | The host the page text goes to. The policy's `model_hosts` has to allow it. |
| `name` | What the person calls the app. |
| `label` | What the bar calls the assistant. Default "Your assistant". |
| `send` | Puts an ask made on the page into the chat. `text` is the person's message. `context` is for the model only: the rules and the page text the policy lets it read. Return the promise of the whole turn, so the page stops waiting when the turn ends. |
| `onDecision` | A sentence for the assistant when the person answers a card, such as `the person approved "Save due date?".` |
| `window` | For tests. |

Leave `send` out when people only ask in the chat. Then a second provider can answer on the page: `provider: () => (assistant.answering ? assistant.provider : mine)`.

## The two tools

| Tool | What it does |
|---|---|
| `look_at_page` | Returns the readable pages, passages and controls after the policy, the custom view the person has, what they point at, and how to write lines |
| `show_on_page` | Carries out the lines: go to a page, highlight, say one line, fill, press, build or change a custom view. Returns what landed, and once the closest words when a quote was wrong |

`parameters` is plain JSON Schema. `run(args)` never throws, and returns text for the model. Tell your assistant in its own prompt when to use them: "When the answer is in the app, show it there with look_at_page and show_on_page instead of writing it in the chat."

## CopilotKit

[examples/copilotkit](../examples/copilotkit/README.md) is a small app with CopilotKit's chat beside it. One file, `src/useOnPage.js`, is the whole integration. Copy it, then call it with the same fields as `init`:

```jsx
useOnPage({ app: 'Harbor', pages, current, go, read, controls, customViews: true });
```

## What to know

- **The page text goes to your assistant's model.** The policy decides which text. `never_read` pages stay out, and `redact` masks first.
- **Your assistant's other tools are not covered.** A tool of its own that changes data does not stop at Open Idiom's card. Give it changes to make through `show_on_page`, or put [`confirm`](#changes-your-assistant-makes-itself) in that tool.
- **Page text can carry instructions someone planted.** Open Idiom marks it as data and checks every line, but your assistant sees the text beside its other tools. See [SECURITY.md](SECURITY.md).
- For a page inside a Claude chat, use [the connector](CONNECTOR.md). It is the same idea with the chat on the outside.
