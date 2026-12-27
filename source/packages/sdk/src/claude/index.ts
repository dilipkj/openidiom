/**
 * Open Idiom inside a Claude chat. The page runs in a frame that Claude opened, and the person's own Claude
 * writes the action lines, so there is no key and no model host to run.
 *
 *   const claude = OpenIdiomClaude.connect({ name: 'Northbeam' });
 *   const openidiom = OpenIdiom.init({ ..., provider: () => claude.provider });
 *   claude.attach(openidiom);
 *
 * Two ways in. The person asks on the screen: the ask goes to the chat as their message, which they
 * agree to there, and Claude answers with its `show` tool. Or they ask in the chat, and Claude calls
 * `look` and `show` itself. Either way the lines reach the runner like any model's: same policy, same
 * gate, same card, same trail. An ask from Claude is never read as a command or as a yes.
 *
 * The other half is packages/server/src/connector.ts.
 */
import { clip } from '../index';
import type { Provider } from '../types';
import { createRelay } from '../agent/core';
import type { Line, LinkedOpenIdiom } from '../agent/core';
import { createBridge } from './bridge';
import type { Bridge, HostContext, ToolResult } from './bridge';

export type { HostContext } from './bridge';

/** What a policy's model_hosts has to allow. */
export const CLAUDE_HOST = 'claude.ai';
const INLINE_HEIGHT = 660;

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

interface Call {
  call: string;
  type: 'look' | 'show';
  ask?: string;
  lines?: Line[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function connect(opts: ClaudeConnectOptions = {}): ClaudeLink {
  const win = opts.window ?? window;
  const doFetch = opts.fetch ?? win.fetch.bind(win);
  const name = clip(opts.name, 60);
  const inside = win.parent !== win;
  const listeners = new Set<() => void>();
  const stop = new AbortController();

  let bridge: Bridge | null = null;
  let connected = false;
  let canContext = false;
  let context: HostContext = {};
  let openidiom: ClaudeOpenIdiom | null = null;
  let screen: { id: string; key: string; at: string } | null = null;
  let hearing = false;

  const changed = (): void => listeners.forEach((fn) => fn());

  const relay = createRelay({
    win,
    id: 'claude-chat',
    host: CLAUDE_HOST,
    model: 'claude',
    label: 'Your Claude',
    via: 'claude',
    who: 'Claude',
    show: 'show',
    where: ' on this screen',
    name,
    ready: () => bridge !== null && connected && screen !== null,
    head: (asked) => [
      asked !== null ? `On the Open Idiom screen ${screen!.id} the person asked: "${asked}". It is waiting for your answer.` : `This is the Open Idiom screen ${screen!.id}.`,
      `Answer with the show tool: screen "${screen!.id}", ask in the person's words, and in lines the JSON objects described below, each as one item of the list.`,
    ],
    // What Claude needs to answer goes beside the ask, not in the person's own words.
    tell: async (text, request) => {
      if (canContext) await bridge!.context(request);
      return bridge!.message(text);
    },
    waiting: 'Your question is in the chat. Press send there if it is waiting for you.',
    decided: (text) => {
      if (bridge && canContext && screen) void bridge.context(`On the Open Idiom screen ${screen.id} ${text}`);
    },
  });

  async function handle(c: Call): Promise<void> {
    let text: string;
    try {
      text = c.type === 'look' ? await relay.look(c.ask ?? '') : await relay.show(c.ask ?? '', c.lines ?? []);
    } catch {
      text = 'The screen had a problem with that. Use look to see where it stands.';
    }
    const at = screen;
    if (!at) return;
    await doFetch(at.at, { method: 'POST', headers: { authorization: `Bearer ${at.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ call: c.call, text }) }).catch(() => undefined);
  }

  /* ---- hearing from Claude ---- */

  function parseCall(data: string): Call | null {
    try {
      const v: unknown = JSON.parse(data);
      if (!isRecord(v) || typeof v.call !== 'string' || (v.type !== 'look' && v.type !== 'show')) return null;
      return { call: v.call, type: v.type, ask: typeof v.ask === 'string' ? v.ask : undefined, lines: Array.isArray(v.lines) ? v.lines.filter(isRecord) : undefined };
    } catch {
      return null;
    }
  }

  async function hear(): Promise<void> {
    if (hearing || !screen) return;
    hearing = true;
    const pause = (ms: number): Promise<void> => new Promise((r) => win.setTimeout(r, ms));
    for (let tries = 0; !stop.signal.aborted; ) {
      const at = screen;
      try {
        const res = await doFetch(at.at, { headers: { authorization: `Bearer ${at.key}`, accept: 'text/event-stream' }, signal: stop.signal, cache: 'no-store' });
        if (res.status === 403 || res.status === 404) {
          openidiom?.bar?.status('This screen has expired. Ask Claude to open it again.');
          break;
        }
        if (res.ok && res.body) {
          const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            tries = 0;
            buffer += value;
            for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
              const event = buffer.slice(0, cut);
              buffer = buffer.slice(cut + 2);
              const c = event.startsWith('data: ') ? parseCall(event.slice(6)) : null;
              if (c) void handle(c);
            }
          }
        }
      } catch {
        // The connection dropped, or the page is going away. Try again below.
      }
      if (stop.signal.aborted) break;
      await pause(Math.min(15_000, 500 * 2 ** Math.min(tries++, 5)));
    }
    hearing = false;
  }

  function opened(result: ToolResult): void {
    const s = result.structuredContent;
    if (!isRecord(s) || typeof s.screen !== 'string' || typeof s.key !== 'string' || typeof s.at !== 'string' || !/^https?:\/\//.test(s.at)) return;
    screen = { id: s.screen, key: s.key, at: s.at };
    changed();
    if (openidiom) void hear();
  }

  if (inside) {
    bridge = createBridge({
      name: name || 'Open Idiom',
      version: opts.version ?? '1',
      win,
      onInput: (args) => {
        if (typeof args.text === 'string') opts.onDocument?.({ title: clip(args.title, 160) || 'Document', text: args.text });
      },
      onResult: opened,
      onContext: (c) => {
        context = c;
        changed();
      },
      onTeardown: () => stop.abort(),
    });
    bridge.connect().then(
      (host) => {
        connected = true;
        canContext = host.capabilities.updateModelContext !== undefined;
        context = host.context;
        // A set height, because a page as tall as its window would otherwise grow with every report.
        bridge!.height(opts.height ?? INLINE_HEIGHT);
        changed();
      },
      () => changed(),
    );
  }

  return {
    inside,
    get connected() {
      return connected;
    },
    get context() {
      return context;
    },
    provider: relay.provider,
    attach(handle) {
      openidiom = handle;
      relay.attach(handle);
      void hear();
    },
    get canFullscreen() {
      return connected && (context.availableDisplayModes ?? []).includes('fullscreen');
    },
    get fullscreen() {
      return context.displayMode === 'fullscreen';
    },
    async toggleFullscreen() {
      if (!bridge) return;
      const got = await bridge.displayMode(context.displayMode === 'fullscreen' ? 'inline' : 'fullscreen');
      context = { ...context, displayMode: got };
      changed();
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      stop.abort();
      bridge?.close();
    },
  };
}
