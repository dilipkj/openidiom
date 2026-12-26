import type { Decision, TextRange } from '../types.js';
import type { OpenIdiomBarReplay, OpenIdiomBarReplayEvent } from './bar.js';
interface Step {
    name: string;
    text: string;
    page: string;
    mark?: {
        chunk: string;
        range: TextRange;
        note?: string;
        ink?: 'circle' | 'underline';
    };
}
export interface ReplayParts {
    win: Window;
    current(): string;
    pageName(id: string): string;
    /** The policy as it is now. A page that has been closed off since is not opened again. */
    canRead(page: string): boolean;
    go(page: string): Promise<void>;
    mark(step: NonNullable<Step['mark']>): Promise<void>;
    clear(): Promise<void>;
    show(replay: OpenIdiomBarReplay | null): void;
}
export interface Replay {
    begin(): void;
    action(d: Decision): void;
    say(text: string): void;
    done(): void;
    event(e: OpenIdiomBarReplayEvent): void;
    destroy(): void;
}
export declare function createReplay(parts: ReplayParts): Replay;
export {};
