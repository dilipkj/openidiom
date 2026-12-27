import { anthropic, CLAUDE_DEFAULT_MODEL } from '../../sdk/src/providers/anthropic';
import { gemini } from '../../sdk/src/providers/gemini';
import { listModels } from '../../sdk/src/providers/models';
import { openaiCompatible } from '../../sdk/src/providers/openai';
import { proxy } from '../../sdk/src/providers/proxy';
import { SetupError } from './fixture';
import { ORACLE, SLOPPY, sharedProvider } from './run';
import type { ProviderChoice } from './run';

export const PROVIDERS = ['oracle', 'sloppy', 'anthropic', 'openai', 'gemini', 'proxy'] as const;

export interface ProviderFlags {
  provider: string;
  model?: string;
  baseUrl?: string;
  url?: string;
}

type Env = Record<string, string | undefined>;

const OPENAI_BASE = 'https://api.openai.com/v1';

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    throw new SetupError(`"${url}" is not a URL.`);
  }
}

/** How to see the model ids a key can use, so nobody has to guess one. */
export function howToListModels(kind: 'openai' | 'gemini', baseUrl?: string): string {
  if (kind === 'openai') {
    const base = baseUrl ?? OPENAI_BASE;
    return [
      `Pick a model id with --model. To list the ids your server offers, run:`,
      `  node packages/evals/bin/openidiom-eval.mjs --provider openai${baseUrl ? ` --base-url ${baseUrl}` : ''} --list-models`,
      `or: curl -s ${base.replace(/\/+$/, '')}/models -H "Authorization: Bearer $OPENAI_API_KEY"`,
    ].join('\n');
  }
  return [
    'Pick a model id with --model. To list the ids your key can use, run:',
    '  node packages/evals/bin/openidiom-eval.mjs --provider gemini --list-models',
    'or: curl -s https://generativelanguage.googleapis.com/v1beta/models -H "x-goog-api-key: $GEMINI_API_KEY"',
  ].join('\n');
}

/** Builds the provider from flags and the environment. Keys only ever come from the environment. */
export function chooseProvider(flags: ProviderFlags, env: Env): ProviderChoice {
  const name = flags.provider.trim().toLowerCase();
  switch (name) {
    case 'oracle':
    case 'mock':
      return ORACLE;
    case 'sloppy':
      return SLOPPY;
    case 'anthropic': {
      const apiKey = env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new SetupError('Set ANTHROPIC_API_KEY in the environment to run against Claude. Keys are never read from flags or files.');
      const model = flags.model ?? CLAUDE_DEFAULT_MODEL;
      return sharedProvider('anthropic', anthropic({ apiKey, model, ...(flags.baseUrl ? { baseURL: flags.baseUrl } : {}) }));
    }
    case 'openai': {
      const baseURL = flags.baseUrl ?? OPENAI_BASE;
      if (!flags.model) throw new SetupError(`--model is required for --provider openai.\n${howToListModels('openai', flags.baseUrl)}`);
      const apiKey = env.OPENAI_API_KEY;
      // Local servers such as Ollama or LM Studio take no key; OpenAI itself does.
      if (!apiKey && hostOf(baseURL) === 'api.openai.com') {
        throw new SetupError('Set OPENAI_API_KEY in the environment to run against OpenAI. Keys are never read from flags or files.');
      }
      return sharedProvider('openai', openaiCompatible({ baseURL, model: flags.model, ...(apiKey ? { apiKey } : {}) }));
    }
    case 'gemini': {
      if (!flags.model) throw new SetupError(`--model is required for --provider gemini.\n${howToListModels('gemini')}`);
      const apiKey = env.GEMINI_API_KEY;
      if (!apiKey) throw new SetupError('Set GEMINI_API_KEY in the environment to run against Gemini. Keys are never read from flags or files.');
      return sharedProvider('gemini', gemini({ apiKey, model: flags.model, ...(flags.baseUrl ? { baseURL: flags.baseUrl } : {}) }));
    }
    case 'proxy': {
      if (!flags.url) throw new SetupError('--url is required for --provider proxy: the base URL of your Open Idiom server, without /v1/plan.');
      hostOf(flags.url);
      const token = env.OPENIDIOM_PROXY_TOKEN;
      return sharedProvider('proxy', proxy({ url: flags.url, ...(token ? { token } : {}) }));
    }
    default:
      throw new SetupError(`Unknown provider "${flags.provider}". Use one of: ${PROVIDERS.join(', ')}.`);
  }
}

/** For --list-models. Talks to the vendor, so it only runs when asked. */
export async function modelIds(flags: ProviderFlags, env: Env): Promise<string[]> {
  const name = flags.provider.trim().toLowerCase();
  if (name !== 'openai' && name !== 'gemini' && name !== 'anthropic') {
    throw new SetupError('--list-models works with --provider anthropic, openai or gemini.');
  }
  const apiKey = name === 'openai' ? env.OPENAI_API_KEY : name === 'gemini' ? env.GEMINI_API_KEY : env.ANTHROPIC_API_KEY;
  const baseURL = name === 'openai' ? (flags.baseUrl ?? OPENAI_BASE) : flags.baseUrl;
  const models = await listModels(name, { ...(apiKey ? { apiKey } : {}), ...(baseURL ? { baseURL } : {}) });
  return models.map((m) => m.id);
}
