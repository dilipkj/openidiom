/**
 * Model providers: where the model call goes. Each function returns a Provider from ../types.
 * Import a single file (for example './proxy') when a bundle must stay free of the Claude SDK.
 */
export { anthropic, listAnthropicModels, CLAUDE_DEFAULT_MODEL } from './anthropic';
export type { AnthropicOptions } from './anthropic';
export { openaiCompatible } from './openai';
export type { OpenAICompatibleOptions } from './openai';
export { gemini } from './gemini';
export type { GeminiOptions } from './gemini';
export { proxy, registerInstall, getAllowance } from './proxy';
export type { ProxyOptions } from './proxy';
export { onDevice, onDeviceState, prepareOnDevice } from './ondevice';
export type { OnDeviceOptions, OnDeviceState, PrepareOptions, LanguageModelLike } from './ondevice';
export { serverVoice } from './speech';
export type { ServerVoiceOptions, VoiceSource } from './speech';
export { mock } from './mock';
export type { MockOptions, MockProvider, MockScript } from './mock';
export { listModels } from './models';
export type { ListModelsOptions, ModelInfo, ModelKind } from './models';
export { hostOf } from './sse';
