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
export declare function listModels(kind: ModelKind, opts?: ListModelsOptions): Promise<ModelInfo[]>;
