/**
 * The page's side of MCP Apps: JSON-RPC over postMessage with the chat that shows this page in a frame.
 * Written out here because the official client is several hundred kilobytes and Open Idiom needs seven
 * messages. The shapes follow the 2026-01-26 protocol.
 */
export interface HostContext {
    theme?: 'light' | 'dark';
    displayMode?: string;
    availableDisplayModes?: string[];
    safeAreaInsets?: {
        top: number;
        right: number;
        bottom: number;
        left: number;
    };
    [key: string]: unknown;
}
export interface HostCapabilities {
    message?: Record<string, unknown>;
    updateModelContext?: Record<string, unknown>;
    [key: string]: unknown;
}
export interface ToolResult {
    content?: {
        type: string;
        text?: string;
    }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export interface BridgeOptions {
    name: string;
    version: string;
    win: Window;
    /** The arguments of the tool call that opened this page. */
    onInput?(args: Record<string, unknown>): void;
    onResult?(result: ToolResult): void;
    onContext?(context: HostContext): void;
    onTeardown?(): void;
}
export interface Bridge {
    /** Says hello and resolves with what the host can do. */
    connect(): Promise<{
        capabilities: HostCapabilities;
        context: HostContext;
    }>;
    /** Puts words in the chat as the person's. The host asks them first. False when it was refused. */
    message(text: string): Promise<boolean>;
    /** Text the model reads with the person's next message. It replaces the last one. */
    context(text: string): Promise<boolean>;
    displayMode(mode: 'inline' | 'fullscreen'): Promise<string>;
    height(px: number): void;
    close(): void;
}
export declare function createBridge(opts: BridgeOptions): Bridge;
