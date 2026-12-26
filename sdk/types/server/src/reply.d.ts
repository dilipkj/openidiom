/** What every path of the server answers with. */
export declare function json(status: number, body: unknown, headers?: HeadersInit): Response;
export declare const failure: (status: number, error: string, message: string, headers?: HeadersInit) => Response;
export declare function bearer(req: Request): string | null;
export declare function isJson(req: Request): boolean;
