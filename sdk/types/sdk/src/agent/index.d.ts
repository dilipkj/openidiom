import type { Provider } from '../types.js';
import type { LinkedOpenIdiom } from './core.js';
export type { Line } from './core.js';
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
export interface AgentLink {
    /** Give this to OpenIdiom.init. */
    readonly provider: Provider;
    /** Give these to the assistant. */
    readonly tools: AgentTool[];
    /** True while an answer from the assistant is being shown. With no `send`, use it to pick the provider: provider: () => (assistant.answering ? assistant.provider : mine). */
    readonly answering: boolean;
    attach(openidiom: LinkedOpenIdiom): void;
}
export declare const LOOK = "look_at_page";
export declare const SHOW = "show_on_page";
export declare function connect(opts: AgentConnectOptions): AgentLink;
