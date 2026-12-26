/**
 * What an app imports from the one-file build, openidiom-handler.mjs: the handler, a listener for
 * Express or node:http, and the providers a server may call. Importing it starts nothing.
 */
export * from './index.js';
export { anthropic } from '../../sdk/src/providers/anthropic.js';
export { gemini } from '../../sdk/src/providers/gemini.js';
export { openaiCompatible } from '../../sdk/src/providers/openai.js';
export { scriptedProvider } from '../../sdk/src/testing.js';
