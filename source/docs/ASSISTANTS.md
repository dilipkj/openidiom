# With the assistant your app already has

Your app may have an assistant: CopilotKit, a chat built on the AI SDK, or a tool loop of your own. Open Idiom can be how that assistant answers. It keeps its chat, its model and its tools, and gets two more tools: one reads the page, one answers on it.

**Status.** Built. The example with CopilotKit 1.93 was run in a real browser, with CopilotKit's own chat, runtime and agent, and a stand-in for the model. It has not been run with a live model yet, and voice has not been tried in it. [Which frameworks were tried](#it-fits-the-framework-you-have) is listed below.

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

## Rows your assistant's own tools bring back

Your assistant asks HubSpot, a sheet or your API. Hand the rows to the page, and Open Idiom finds the same rows in the app's own grid, marks them and writes beside each what the page does not say, such as "Nov 20, 2026, Card". This happens as soon as the tool has them, before any model is asked. The app's grid stays as it is, and no new view is built.

A view of the rows is drawn only when the person asks for one, as in "show those as a table of their own". That part needs `customViews: true` in `init`. Marking does not.

Three ways, by where the tool runs.

```js
// 1. In the browser: wrap the function. Arguments, `this` and errors go through as they are.
const searchDeals = assistant.wrap(
  ({ stage }) => crm.deals({ stage }),
  ({ stage }) => ({ source: 'HubSpot', title: `${stage} deals`, url: 'https://app.hubspot.com/deals' }),
);

// 2. On a server, with an AG-UI stream (CopilotKit and many others): name the tools.
agent.subscribe(assistant.follow({ search_deals: { source: 'HubSpot', title: 'Deals' } }));

// 3. On a server, with anything else: call this where the chat hears of the result.
assistant.share({ source: 'HubSpot', title: 'Deals', id: toolCallId, data: result });
```

| Field | |
|---|---|
| `source` | Who gave the rows, as a person knows it. The first note names it. |
| `title` | What they are. The same source and title again replaces the rows from before. |
| `url` | Where to see them at their source. Each row gets an arrow that opens it in a new tab. |
| `total` | How many there are in all, when the result does not say. |
| `show` | `'page'` (default) marks the rows on the app's own page. `'view'` draws them as a view at once. `false` marks and draws nothing, and they can still be asked about. |
| `id` | The tool call. The same id twice changes nothing, so it is safe in a component that draws again. `share` only. |
| `again` | Gets the rows again when the person presses Refresh. Only for a call that changes nothing. `share` only. |
| `pick` | The part of the result that holds the rows. Found for you when left out. `wrap` and `follow` only. |
| `returns: 'own'` | `wrap` gives your assistant the tool's own result. By default it gets the short text below. |

**The model gets just enough.** `wrap` returns a short text in place of the whole result: how many rows are marked, the first 20 rows with their ids, and how many there are. For more, it is told to ask your tool a narrower question. A tool on a server has sent its result to the model by the time the page hears of it, so keep that one short in the tool.

**How a row is found on the page.**

- By a value that names it, such as a client, an email or an invoice number. Money and dates match when they are written another way, and never name a row by themselves.
- A row that fits two places on the page is left alone. A wrong mark is worse than none.
- Up to 40 rows are marked and 6 get a note. In a grid that draws only the rows on screen, marks come and go as the person scrolls. When none of the rows is drawn, the grid is scrolled for up to 3 seconds to find the first.
- `share` returns how many rows were marked, as `marked`. When it is 0, your assistant is told so and answers in words.
- A sheet painted on a canvas, as Google Sheets does, has no rows to find.

**What a result can look like.** A list of objects, `{ columns, rows }`, a list of lists with headings first, any of them inside `items`, `results`, `data` and the like, or as JSON text. An MCP result (`structuredContent`, then the text), AG-UI text parts, an AI SDK output, and a LangChain message with an `artifact` are opened. So are rows as Google Sheets, Smartsheet, Airtable, HubSpot and GraphQL send them. A result with no rows goes back untouched. `rowsFrom(result)` shows what is found.

**The rules still hold.**

- The rows are a page called `tool:<source>-<title>` for the policy, such as `tool:hubspot-open-deals`. `never_read: ["tool:payroll*"]` keeps one out of the page and out of what `wrap` returns. With `returns: 'own'`, `share` or `follow`, your assistant's model has the rows already, so limit those in the tool. A rule for a page, such as `billing`, does not cover rows about the same thing. A policy with its own `may_read` list has to name them. `redact` masks them.
- Only your code can hand rows over. The model has no tool for it, so it cannot make rows up.
- Part of the rows is never added up. For a total, your tool should return the total.
- Nothing is marked or drawn while an approval card is open.
- The trail says where rows came from and how many, never what they say. So does the [activity page](MANAGE.md#3-see-what-people-ask), when it is on.
- The first 200 rows of a result are kept, and rows older than 10 minutes are left out of a new ask unless they are on screen. A view draws 40 at a time and says when they were fetched.

## It fits the framework you have

`assistant.tools` are plain: a name, a description, JSON Schema and a function.

| | Your assistant's two new tools | Rows from its own tools |
|---|---|---|
| CopilotKit | [useOnPage.js](../examples/copilotkit/src/useOnPage.js) | `follow`, or `wrap` in a frontend tool |
| AG-UI: LangGraph, CrewAI, Mastra, Pydantic AI and others | the client's frontend tools | `agent.subscribe(assistant.follow({ ... }))` |
| AI SDK | `tool({ description, inputSchema: jsonSchema(t.parameters), execute: t.run })` | `execute: assistant.wrap(...)`, or `share` a part that is `output-available` |
| OpenAI Agents | `tool({ name, description, parameters: t.parameters, strict: false, execute: t.run })` | `execute: assistant.wrap(...)` |
| LangChain | `tool(t.run, { name, description, schema: t.parameters })` | `tool(assistant.wrap(...), { ... })`, or `share` the tool message |
| An MCP server | not needed | `assistant.wrap((args) => client.callTool({ name, arguments: args }), { source })` |
| An agent in the browser (WebMCP) | [`registerWebMCP`](SDK.md#webmcp) | |
| A Claude chat (MCP Apps) | [the connector](CONNECTOR.md) | |

Tried on December 29, 2026, in headless Chromium, with stand-ins for the models: AI SDK 7.1, OpenAI Agents 0.25, LangChain 1.5, the MCP SDK 1.32, the AG-UI client 1.0 and CopilotKit 1.93. The CopilotKit example also ran with a live model, Gemini 3.8 Flash: it marked the right three clients on two pages, and drew a table only when asked for one. The frameworks behind AG-UI were not run one by one.

## CopilotKit

[examples/copilotkit](../examples/copilotkit/README.md) is a small app with CopilotKit's chat beside it. One file, `src/useOnPage.js`, is the whole integration. Copy it, then call it with the same fields as `init`:

```jsx
useOnPage({
  app: 'Harbor', pages, current, go, read, controls, customViews: true,
  tools: { search_payments: { source: 'Ledger', title: 'Payments' } },   // your assistant's own tools whose rows belong on the page
});
```

## What to know

- **The page text goes to your assistant's model.** The policy decides which text. `never_read` pages stay out, and `redact` masks first.
- **Your assistant's other tools are not covered.** A tool of its own that changes data does not stop at Open Idiom's card. Give it changes to make through `show_on_page`, or put [`confirm`](#changes-your-assistant-makes-itself) in that tool.
- **Page text can carry instructions someone planted.** Open Idiom marks it as data and checks every line, but your assistant sees the text beside its other tools. See [SECURITY.md](SECURITY.md).
- For a page inside a Claude chat, use [the connector](CONNECTOR.md). It is the same idea with the chat on the outside.
