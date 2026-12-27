/**
 * Asks a vendor for its model list, so nobody has to guess ids. Ids other than Claude's change
 * often: show this list and let the person pick.
 */
import { ProviderError } from '../types';
import { geminiError, GEMINI_BASE_URL } from './gemini';
import { hostOf, httpError, isRecord, readFailure, send, trimSlash } from './sse';

export type ModelKind = 'anthropic' | 'openai' | 'gemini';

export interface ModelInfo {
  id: string;
  name?: string;
}

export interface ListModelsOptions {
  apiKey?: string;
  /** Needed for 'openai'. Optional for the others. */
  baseURL?: string;
  /** 'anthropic' only: a ready SDK client to use instead of making one. */
  client?: unknown;
  /** 'anthropic' only: set in a page that holds the person's own key. */
  browser?: boolean;
}

async function getJSON(url: string, headers: Record<string, string>): Promise<{ res: Response; body: unknown }> {
  const res = await send(url, { method: 'GET', headers });
  if (res === 'aborted') throw new ProviderError('network', `Could not reach ${hostOf(url)}.`);
  if (!res.ok) return { res, body: null };
  return { res, body: await res.json().catch(() => null) };
}

async function listOpenAI(opts: ListModelsOptions): Promise<ModelInfo[]> {
  if (!opts.baseURL) throw new ProviderError('bad_request', 'A base URL is needed to list models.');
  const url = `${trimSlash(opts.baseURL)}/models`;
  const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
  const { res, body } = await getJSON(url, headers);
  if (!res.ok) throw httpError(await readFailure(res), hostOf(url), opts.apiKey);
  const rows = isRecord(body) && Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : [];
  const models: ModelInfo[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id) continue;
    models.push(typeof row.name === 'string' && row.name ? { id: row.id, name: row.name } : { id: row.id });
  }
  return models;
}

async function listGemini(opts: ListModelsOptions): Promise<ModelInfo[]> {
  const base = `${trimSlash(opts.baseURL ?? GEMINI_BASE_URL)}/v1beta/models`;
  const host = hostOf(base);
  // The key goes in a header here too, never in the URL.
  const headers: Record<string, string> = opts.apiKey ? { 'x-goog-api-key': opts.apiKey } : {};
  const models: ModelInfo[] = [];
  let pageToken = '';
  for (let page = 0; page < 20; page++) {
    const url = `${base}?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const { res, body } = await getJSON(url, headers);
    if (!res.ok) throw geminiError(await readFailure(res), host, opts.apiKey);
    const rows = isRecord(body) && Array.isArray(body.models) ? body.models : [];
    for (const row of rows) {
      if (!isRecord(row) || typeof row.name !== 'string') continue;
      const methods = Array.isArray(row.supportedGenerationMethods) ? row.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      const id = row.name.replace(/^models\//, '');
      models.push(typeof row.displayName === 'string' && row.displayName ? { id, name: row.displayName } : { id });
    }
    pageToken = isRecord(body) && typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
    if (!pageToken) break;
  }
  return models;
}

export async function listModels(kind: ModelKind, opts: ListModelsOptions = {}): Promise<ModelInfo[]> {
  if (kind === 'openai') return listOpenAI(opts);
  if (kind === 'gemini') return listGemini(opts);
  if (kind === 'anthropic') {
    // Loaded on demand so this file never pulls the Claude SDK into a bundle by itself.
    const { listAnthropicModels } = await import('./anthropic');
    return listAnthropicModels(opts);
  }
  throw new ProviderError('bad_request', `Unknown model list: ${String(kind)}.`);
}
