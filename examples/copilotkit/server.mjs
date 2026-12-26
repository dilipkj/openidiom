// The assistant: CopilotKit's own runtime with one agent. The model key stays here, in ANTHROPIC_API_KEY.
import { createServer } from 'node:http';
import { BuiltInAgent, CopilotRuntime } from '@copilotkit/runtime/v2';
import { createCopilotNodeListener } from '@copilotkit/runtime/v2/node';

const agent = new BuiltInAgent({
  model: process.env.MODEL ?? 'anthropic/claude-haiku-5-5',
  prompt:
    'You help people in Harbor, an app for a small design studio. When the answer is in the app, show it there with look_at_page and show_on_page instead of writing it in the chat. ' +
    'After show_on_page, reply with a few words at most.',
});

const port = Number(process.env.CHAT_PORT ?? 8788);
createServer(createCopilotNodeListener({ runtime: new CopilotRuntime({ agents: { default: agent } }), basePath: '/api/copilotkit' })).listen(port, '127.0.0.1', () => {
  console.log(`The assistant is on http://127.0.0.1:${port}${process.env.ANTHROPIC_API_KEY ? '' : '. Set ANTHROPIC_API_KEY, or it cannot answer.'}`);
});
