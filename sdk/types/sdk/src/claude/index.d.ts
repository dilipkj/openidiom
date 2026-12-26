import type { Provider } from '../types.js';
import type { LinkedOpenIdiom } from '../agent/core.js';
import type { HostContext } from './bridge.js';
export type { HostContext } from './bridge.js';
/** What a policy's model_hosts has to allow. */
export declare const CLAUDE_HOST = "claude.ai";
export interface ClaudeDocument {
    title: string;
    text: string;
}
export interface ClaudeConnectOptions {
    /** What the person calls this app. It starts the messages that go to the chat: "In Northbeam: ...". */
    name?: string;
    version?: string;
    /** Height in the chat, in pixels. Full screen fills the window. Default 660. */
    height?: number;
    /** The text Claude opened, when the screen is for reading one. */
    onDocument?(doc: ClaudeDocument): void;
    /** For tests. */
    window?: Window;
    fetch?: typeof fetch;
}
/** The part of the Open Idiom handle this needs. */
export type ClaudeOpenIdiom = LinkedOpenIdiom;
export interface ClaudeLink {
    /** The page is in a frame, so a chat may be holding it. False on an ordinary web page. */
    readonly inside: boolean;
    /** The chat answered. */
    readonly connected: boolean;
    readonly context: HostContext;
    readonly provider: Provider;
    attach(openidiom: ClaudeOpenIdiom): void;
    readonly canFullscreen: boolean;
    readonly fullscreen: boolean;
    toggleFullscreen(): Promise<void>;
    /** Called when the theme, the size or the connection changes. Returns what stops it. */
    onChange(fn: () => void): () => void;
    close(): void;
}
export declare function connect(opts?: ClaudeConnectOptions): ClaudeLink;
