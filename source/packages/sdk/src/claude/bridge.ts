/**
 * The page's side of MCP Apps: JSON-RPC over postMessage with the chat that shows this page in a frame.
 * Written out here because the official client is several hundred kilobytes and Open Idiom needs seven
 * messages. The shapes follow the 2026-01-26 protocol.
 */

export interface HostContext {
  theme?: 'light' | 'dark';
  displayMode?: string;
  availableDisplayModes?: string[];
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
  [key: string]: unknown;
}

export interface HostCapabilities {
  message?: Record<string, unknown>;
  updateModelContext?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ToolResult {
  content?: { type: string; text?: string }[];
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
  connect(): Promise<{ capabilities: HostCapabilities; context: HostContext }>;
  /** Puts words in the chat as the person's. The host asks them first. False when it was refused. */
  message(text: string): Promise<boolean>;
  /** Text the model reads with the person's next message. It replaces the last one. */
  context(text: string): Promise<boolean>;
  displayMode(mode: 'inline' | 'fullscreen'): Promise<string>;
  height(px: number): void;
  close(): void;
}

const PROTOCOL = '2026-01-26';
const HELLO_MS = 15_000;
/** The person may take a while to say yes to a message, so this is long. */
const REPLY_MS = 5 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function createBridge(opts: BridgeOptions): Bridge {
  const { win } = opts;
  const host = win.parent;
  const waiting = new Map<number, { done(v: unknown): void; fail(e: Error): void; timer: number }>();
  let next = 1;
  let context: HostContext = {};

  const post = (message: Record<string, unknown>): void => host.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const notify = (method: string, params: Record<string, unknown> = {}): void => post({ method, params });
  const request = (method: string, params: Record<string, unknown>, ms = REPLY_MS): Promise<unknown> =>
    new Promise((done, fail) => {
      const id = next++;
      const timer = win.setTimeout(() => {
        waiting.delete(id);
        fail(new Error(`${method} got no answer.`));
      }, ms);
      waiting.set(id, { done, fail, timer });
      post({ id, method, params });
    });

  const onMessage = (ev: MessageEvent): void => {
    // Only the frame's own parent is the chat. Anything else on the page that posts messages is not.
    if (ev.source !== host || !isRecord(ev.data) || ev.data.jsonrpc !== '2.0') return;
    const m = ev.data;
    if (typeof m.method !== 'string') {
      const entry = typeof m.id === 'number' ? waiting.get(m.id) : undefined;
      if (!entry) return;
      waiting.delete(m.id as number);
      win.clearTimeout(entry.timer);
      if (isRecord(m.error)) entry.fail(new Error(String(m.error.message ?? 'The chat refused.')));
      else entry.done(m.result);
      return;
    }
    const params = isRecord(m.params) ? m.params : {};
    if (m.id !== undefined) {
      if (m.method === 'ui/resource-teardown') opts.onTeardown?.();
      if (m.method === 'ping' || m.method === 'ui/resource-teardown') post({ id: m.id, result: {} });
      else post({ id: m.id, error: { code: -32601, message: 'This page does not have that method.' } });
      return;
    }
    if (m.method === 'ui/notifications/tool-input') opts.onInput?.(isRecord(params.arguments) ? params.arguments : {});
    else if (m.method === 'ui/notifications/tool-result') opts.onResult?.(params as ToolResult);
    else if (m.method === 'ui/notifications/host-context-changed') {
      context = { ...context, ...(params as HostContext) };
      opts.onContext?.(context);
    }
  };

  const accepted = async (sent: Promise<unknown>): Promise<boolean> => {
    try {
      const r = await sent;
      return !(isRecord(r) && r.isError === true);
    } catch {
      return false;
    }
  };

  return {
    async connect() {
      win.addEventListener('message', onMessage);
      const r = await request(
        'ui/initialize',
        { appInfo: { name: opts.name, version: opts.version }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }, protocolVersion: PROTOCOL },
        HELLO_MS,
      );
      const got = isRecord(r) ? r : {};
      context = { ...(isRecord(got.hostContext) ? got.hostContext : {}), ...context };
      notify('ui/notifications/initialized');
      return { capabilities: isRecord(got.hostCapabilities) ? got.hostCapabilities : {}, context };
    },
    message: (text) => accepted(request('ui/message', { role: 'user', content: [{ type: 'text', text }] })),
    context: (text) => accepted(request('ui/update-model-context', { content: [{ type: 'text', text }] }, HELLO_MS)),
    async displayMode(mode) {
      const r = await request('ui/request-display-mode', { mode }, HELLO_MS).catch(() => null);
      const got = isRecord(r) && typeof r.mode === 'string' ? r.mode : (context.displayMode ?? 'inline');
      context = { ...context, displayMode: got };
      return got;
    },
    height: (px) => notify('ui/notifications/size-changed', { height: Math.round(px) }),
    close() {
      win.removeEventListener('message', onMessage);
      for (const { timer } of waiting.values()) win.clearTimeout(timer);
      waiting.clear();
    },
  };
}
