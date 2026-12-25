/** A scripted provider for tests, evals and demos. No model, no network. */
import type { PlanRequest, PlanResult, Provider } from '../types.js';
export interface MockOptions {
    /** Characters per piece. Default 24, small enough that lines arrive split. */
    chunk?: number;
    /** Wait before each piece, in milliseconds. Default 5. Zero streams without timers. */
    delayMs?: number;
    host?: string;
    model?: string;
    /** How the plan ends when it is not aborted. Default 'end'. */
    stop?: Exclude<PlanResult['stop'], 'aborted'>;
    usage?: PlanResult['usage'];
}
export type MockScript = string[] | ((req: PlanRequest) => string[] | Promise<string[]>);
export type MockProvider = Provider & {
    /** Every request this provider was given, oldest first. */
    requests: PlanRequest[];
};
export declare function mock(script: MockScript, opts?: MockOptions): MockProvider;
