import type { PlanInput } from './engine.js';
export declare const CAPS: {
    readonly ask: 400;
    readonly pages: 60;
    readonly controls: 30;
    readonly passages: 800;
    readonly history: 10;
    readonly hop: 10;
};
export type BodyRead = {
    ok: true;
    text: string;
} | {
    ok: false;
    status: 400 | 413;
    message: string;
};
export declare function readBody(req: Request, limit: number): Promise<BodyRead>;
/** A clean PlanInput, or the first thing wrong with the body, in one sentence. */
export declare function parsePlanInput(body: unknown): {
    ok: true;
    input: PlanInput;
} | {
    ok: false;
    message: string;
};
