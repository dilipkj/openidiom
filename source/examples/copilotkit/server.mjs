// The assistant: CopilotKit's own runtime with one agent. The model key stays here, in ANTHROPIC_API_KEY.
import { createServer } from 'node:http';
import { BuiltInAgent, CopilotRuntime, defineTool } from '@copilotkit/runtime/v2';
import { createCopilotNodeListener } from '@copilotkit/runtime/v2/node';

// A tool the assistant already had. useOnPage.js marks its rows in the app's own tables, with what the tables do not say beside them.
const SCHEMA = { type: 'object', properties: { client: { type: 'string' } }, additionalProperties: false };
const PAYMENTS = [
  { paid: 'December 4, 2026', from: 'Tidewater Museum', amount: '$16,000', by: 'Transfer' },
  { paid: 'November 20, 2026', from: 'Lindqvist Bakery', amount: '$9,200', by: 'Card' },
  { paid: 'October 9, 2026', from: 'Fennel & Co', amount: '$4,875', by: 'Transfer' },
];
const searchPayments = defineTool({
  name: 'search_payments',
  description: 'Payments received, newest first. client narrows it to one client.',
  parameters: { '~standard': { version: 1, vendor: 'example', validate: (value) => ({ value }), jsonSchema: { input: () => SCHEMA, output: () => SCHEMA } } },
  execute: async ({ client = '' }) => {
    const rows = PAYMENTS.filter((p) => p.from.toLowerCase().includes(client.toLowerCase()));
    return { rows, total: rows.length };
  },
});

const agent = new BuiltInAgent({
  model: process.env.MODEL ?? 'anthropic/claude-haiku-5-5',
  tools: [searchPayments],
  maxSteps: 6,
  prompt:
    'You help people in Harbor, an app for a small design studio. When the answer is in the app, show it there with look_at_page and show_on_page instead of writing it in the chat. ' +
    'Rows from search_payments are marked in the app as soon as you have them, so do not repeat them. Build a table or a view of your own only when the person asks for one. ' +
    'After show_on_page, reply with a few words at most.',
});

const port = Number(process.env.CHAT_PORT ?? 8788);
createServer(createCopilotNodeListener({ runtime: new CopilotRuntime({ agents: { default: agent } }), basePath: '/api/copilotkit' })).listen(port, '127.0.0.1', () => {
  console.log(`The assistant is on http://127.0.0.1:${port}${process.env.ANTHROPIC_API_KEY ? '' : '. Set ANTHROPIC_API_KEY, or it cannot answer.'}`);
});
