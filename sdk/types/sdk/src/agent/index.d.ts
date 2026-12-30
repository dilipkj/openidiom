import type { SharedData, SharedResult } from '../handoff.js';
import type { Provider } from '../types.js';
import type { LinkedOpenIdiom } from './core.js';
export type { Line } from './core.js';
export { rowsFrom } from '../handoff.js';
export type { DataRows, SharedData, SharedResult } from '../handoff.js';
export interface AgentMessage {
    /** The person's ask, with what they pointed at and any notes, as one message in their name. */
    text: string;
    /** What the assistant needs to answer it: the rules and the page text the policy lets it read. Give it to the model beside the message, not in the chat. */
    context: string;
}
export interface AgentTool {
    name: string;
    description: string;
    /** JSON Schema of the arguments. */
    parameters: Record<string, unknown>;
    /** Never throws. The text is for the model. */
    run(args: unknown): Promise<string>;
}
export interface AgentConnectOptions {
    /** Where the assistant's model gets the page text: your own API's host. The policy's model_hosts has to allow it. */
    host: string;
    /** What the person calls this app. It starts their messages: "In Northbeam: ...". */
    name?: string;
    /** What the bar calls the assistant. Default "Your assistant". */
    label?: string;
    /**
     * Puts an ask made on the page into the assistant's chat. Return the promise of the whole turn, and the page stops
     * waiting when it ends without an answer. Return nothing when there is no such promise. Leave it out when people only ask in the chat.
     */
    send?(message: AgentMessage): void | Promise<unknown>;
    /** The person answered a card. A sentence for the assistant to know about, such as 'the person approved "Save changes?".' */
    onDecision?(text: string): void;
    /** For tests. */
    window?: Window;
}
/** What a person should read about the rows of one tool. */
export interface ToolAbout extends Omit<SharedData, 'data' | 'id' | 'again'> {
    /** The part of the result that holds the rows, or the rows made ready. Default: found in the result. */
    pick?(result: any): unknown;
    /**
     * What wrap() gives back to the assistant. 'short' (the default): the first rows with their ids, the count, and what is on screen, as text.
     * 'own': the tool's own result, untouched, for a framework or a chat card that needs its shape.
     */
    returns?: 'short' | 'own';
}
/** An AG-UI event, as CopilotKit, LangGraph, CrewAI, Mastra, Pydantic AI and others send them. */
export interface AguiEvent {
    type: string;
    toolCallId?: string;
    toolCallName?: string;
    content?: unknown;
    error?: unknown;
}
export interface AgentLink {
    /** Give this to OpenIdiom.init. */
    readonly provider: Provider;
    /** Give these to the assistant. */
    readonly tools: AgentTool[];
    /** True while an answer from the assistant is being shown. With no `send`, use it to pick the provider: provider: () => (assistant.answering ? assistant.provider : mine). */
    readonly answering: boolean;
    attach(openidiom: LinkedOpenIdiom): void;
    /**
     * Marks the rows one of the assistant's own tools brought back in the app's own list, at once and with no model in between.
     * For a tool that runs on a server: call it where the chat hears of the result. Never throws.
     */
    share(data: SharedData): Promise<SharedResult>;
    /**
     * Your tool's function, with its rows marked on the page on the way back to the assistant. For a tool that runs in the
     * browser, in any framework: the arguments, `this` and errors go through as they are. A result with no rows comes back untouched.
     */
    wrap<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>, about: ToolAbout | ((...args: A) => ToolAbout)): (...args: A) => Promise<R | string>;
    /**
     * Marks the rows of the named tools as an AG-UI stream brings them: agent.subscribe(assistant.follow({ search_deals: { source: 'HubSpot' } })).
     * Tools that are not named are left alone.
     */
    follow(tools: Record<string, ToolAbout>): {
        onEvent(params: {
            event: AguiEvent;
        }): void;
    };
}
export declare const LOOK = "look_at_page";
export declare const SHOW = "show_on_page";
export declare function connect(opts: AgentConnectOptions): AgentLink;
