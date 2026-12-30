// Connects CopilotKit's assistant to the page. This file is the whole integration: copy it into your app.
import { useEffect, useRef } from 'react';
import { useAgent, useCopilotKit, useFrontendTools } from '@copilotkit/react-core/v2';
import { connect } from 'openidiom/agent';
import { init } from 'openidiom/web';

/** CopilotKit reads a tool's arguments from a schema object. These tools bring plain JSON Schema. */
const schema = (json) => ({ '~standard': { version: 1, vendor: 'openidiom', validate: (value) => ({ value }), jsonSchema: { input: () => json, output: () => json } } });

/** `tools` names the assistant's own tools whose rows belong on the page: { search_payments: { source: 'Ledger' } }. */
export function useOnPage({ tools = {}, ...config }) {
  const { copilotkit } = useCopilotKit();
  const { agent } = useAgent();
  const chat = useRef();
  chat.current = { copilotkit, agent };

  const told = useRef();

  const link = useRef();
  link.current ??= connect({
    host: location.host, // the page text goes to your own server, which calls the model
    name: config.app,
    // Someone asked on the page, by voice, by typing, by pointing or with notes: it becomes their message in the chat.
    async send({ text, context }) {
      const { copilotkit: kit, agent: to } = chat.current;
      const beside = kit.addContext({ description: 'The page the person asked on, and how to answer there', value: context });
      try {
        to.addMessage({ id: crypto.randomUUID(), role: 'user', content: text });
        await kit.runAgent({ agent: to });
      } finally {
        kit.removeContext(beside);
      }
    },
    // The person approved or declined a card: the assistant should know the next time it runs.
    onDecision(text) {
      const kit = chat.current.copilotkit;
      if (told.current) kit.removeContext(told.current);
      told.current = kit.addContext({ description: 'What the person last did on the page', value: text });
    },
  });

  useFrontendTools(link.current.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: schema(tool.parameters), handler: (args) => tool.run(args) })));

  useEffect(() => {
    const onPage = init({ ...config, provider: () => link.current.provider });
    link.current.attach(onPage);
    return () => onPage.destroy();
  }, []);

  // What those tools bring back is marked in the app's own lists as soon as CopilotKit hears of it, before the assistant writes a word.
  useEffect(() => agent.subscribe(link.current.follow(tools)).unsubscribe, [agent]);
}
