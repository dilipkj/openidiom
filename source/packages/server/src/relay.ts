/**
 * Carries a message from Claude's tool call to the Open Idiom screen open in that person's chat, and the
 * screen's answer back. The screen holds one streaming GET open and posts its answers. Everything is in
 * memory and nothing is kept: a message lives until it is answered or its time is up.
 *
 * One process holds the screens it serves, so run one instance, or send each screen's calls to the same one.
 */

export interface RelayMessage {
  type: 'look' | 'show';
  ask?: string;
  lines?: Record<string, unknown>[];
}

export type RelayAnswer = { ok: true; text: string } | { ok: false; why: 'closed' | 'timeout' };

export interface RelayOptions {
  /** Screens open at once. Default 500. */
  maxScreens?: number;
  /** How long a tool call waits for the screen to answer. Default 40 seconds. */
  answerMs?: number;
  /** How long it waits for a screen that is not connected, such as one that is just loading. Default 5 seconds. */
  connectMs?: number;
  /** How often an idle stream gets a comment, so proxies keep it open. Default 20 seconds. */
  pingMs?: number;
}

interface Screen {
  send(text: string): void;
  close(): void;
}

export interface Relay {
  /** The stream for a screen, or null when the server is full. A newer screen with the same id takes the place of an older one. */
  connect(id: string, signal?: AbortSignal): ReadableStream<Uint8Array> | null;
  /** The screen's answer to a message. False when nobody waits for it. */
  answer(id: string, call: string, text: string): boolean;
  /** Hands a message to the screen and waits for its answer. */
  deliver(id: string, message: RelayMessage): Promise<RelayAnswer>;
  readonly size: number;
  close(): void;
}

export function createRelay(opts: RelayOptions = {}): Relay {
  const max = opts.maxScreens ?? 500;
  const answerMs = opts.answerMs ?? 40_000;
  const connectMs = opts.connectMs ?? 5_000;
  const pingMs = opts.pingMs ?? 20_000;
  const screens = new Map<string, Screen>();
  const arrivals = new Map<string, Set<() => void>>();
  const calls = new Map<string, { screen: string; done(a: RelayAnswer): void }>();
  const encoder = new TextEncoder();

  function arrival(id: string): Promise<Screen | undefined> {
    const here = screens.get(id);
    if (here) return Promise.resolve(here);
    return new Promise((resolve) => {
      const waiting = arrivals.get(id) ?? new Set();
      arrivals.set(id, waiting);
      const finish = (): void => {
        clearTimeout(timer);
        waiting.delete(finish);
        if (!waiting.size) arrivals.delete(id);
        resolve(screens.get(id));
      };
      const timer = setTimeout(finish, connectMs);
      waiting.add(finish);
    });
  }

  return {
    connect(id, signal) {
      if (!screens.has(id) && screens.size >= max) return null;
      screens.get(id)?.close();
      let end = (): void => undefined;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          let open = true;
          const send = (text: string): void => {
            if (!open) return;
            try {
              controller.enqueue(encoder.encode(text));
            } catch {
              end();
            }
          };
          const ping = setInterval(() => send(': still here\n\n'), pingMs);
          const screen: Screen = { send, close: () => end() };
          end = () => {
            if (!open) return;
            open = false;
            clearInterval(ping);
            signal?.removeEventListener('abort', end);
            if (screens.get(id) === screen) screens.delete(id);
            try {
              controller.close();
            } catch {
              // Already closed from the other side.
            }
          };
          if (signal?.aborted) return end();
          signal?.addEventListener('abort', end, { once: true });
          screens.set(id, screen);
          send(': open\n\n');
          for (const arrived of [...(arrivals.get(id) ?? [])]) arrived();
        },
        cancel() {
          end();
        },
      });
    },

    answer(id, call, text) {
      const waiting = calls.get(call);
      if (!waiting || waiting.screen !== id) return false;
      waiting.done({ ok: true, text });
      return true;
    },

    async deliver(id, message) {
      const screen = await arrival(id);
      if (!screen) return { ok: false, why: 'closed' };
      const call = crypto.randomUUID();
      return new Promise<RelayAnswer>((resolve) => {
        const done = (a: RelayAnswer): void => {
          clearTimeout(timer);
          calls.delete(call);
          resolve(a);
        };
        const timer = setTimeout(() => done({ ok: false, why: 'timeout' }), answerMs);
        calls.set(call, { screen: id, done });
        screen.send(`data: ${JSON.stringify({ call, ...message })}\n\n`);
      });
    },

    get size() {
      return screens.size;
    },

    close() {
      for (const screen of [...screens.values()]) screen.close();
      for (const call of [...calls.values()]) call.done({ ok: false, why: 'closed' });
    },
  };
}
