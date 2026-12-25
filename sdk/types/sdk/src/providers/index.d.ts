/**
 * Model providers: where the model call goes. Each function returns a Provider from ../types.
 * Import a single file (for example './proxy') when a bundle must stay free of the Claude SDK.
 */
export { anthropic, listAnthropicModels, CLAUDE_DEFAULT_MODEL } from './anthropic.js';
export type { AnthropicOptions } from './anthropic.js';
export { openaiCompatible } from './openai.js';
export type { OpenAICompatibleOptions } from './openai.js';
export { gemini } from './gemini.js';
export type { GeminiOptions } from './gemini.js';
export { proxy, registerInstall, getAllowance } from './proxy.js';
export type { ProxyOptions } from './proxy.js';
export { onDevice, onDeviceState, prepareOnDevice } from './ondevice.js';
export type { OnDeviceOptions, OnDeviceState, PrepareOptions, LanguageModelLike } from './ondevice.js';
export { serverVoice } from './speech.js';
export type { ServerVoiceOptions, VoiceSource } from './speech.js';
export { mock } from './mock.js';
export type { MockOptions, MockProvider, MockScript } from './mock.js';
export { listModels } from './models.js';
export type { ListModelsOptions, ModelInfo, ModelKind } from './models.js';
export { hostOf } from './sse.js';
