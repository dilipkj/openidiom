/**
 * Serves the handler with node:http. Response bodies are written as they arrive, and a client that
 * goes away aborts the request's signal, which stops the model call.
 */
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { OpenIdiomHandler } from './handler';

export interface NodeServerOptions {
  /** Default 8787. 0 picks a free port. */
  port?: number;
  /** Default 127.0.0.1. Use 0.0.0.0 in a container. */
  host?: string;
}

export interface NodeServer {
  server: http.Server;
  /** http://host:port */
  url: string;
  /** Stops taking requests, lets running ones finish for up to `graceMs` (default 5000), then closes the rest. */
  close(graceMs?: number): Promise<void>;
}

/** Bytes a refused request may still send before its connection is closed instead of drained. */
const DRAIN_LIMIT = 4 * 1024 * 1024;

interface Body {
  stream: ReadableStream<Uint8Array>;
  /** Stops passing the body on and reads the rest into nothing, so the connection can carry the answer. */
  discard(): void;
}

/**
 * The request body as a web stream. Cancelling it, or answering without reading it (a 413 from the
 * declared length, a 401), drops the rest instead of leaving the connection stuck, so the answer
 * still reaches the client.
 */
function bodyOf(req: http.IncomingMessage): Body {
  let over = false;
  let draining = false;
  let dropped = 0;
  const discard = (): void => {
    over = true;
    if (draining || req.complete) return;
    draining = true;
    req.on('data', (chunk: Buffer) => {
      dropped += chunk.byteLength;
      if (dropped > DRAIN_LIMIT) req.socket.destroy();
    });
    req.resume();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      req.on('data', (chunk: Buffer) => {
        if (over) return;
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        if ((controller.desiredSize ?? 0) <= 0) req.pause();
      });
      req.on('end', () => {
        if (over) return;
        over = true;
        controller.close();
      });
      req.on('error', (err) => {
        if (over) return;
        over = true;
        controller.error(err);
      });
    },
    pull() {
      if (!over) req.resume();
    },
    cancel() {
      discard();
    },
  });
  return { stream, discard };
}

function toRequest(req: http.IncomingMessage, body: Body | null, signal: AbortSignal): Request {
  // Only the path is used for routing, so the Host header never shapes the URL.
  const url = new URL(req.url ?? '/', 'http://localhost');
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    try {
      headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
    } catch {
      // node:http already refuses malformed headers; anything else is skipped.
    }
  }
  const init: RequestInit & { duplex?: 'half' } = { method: (req.method ?? 'GET').toUpperCase(), headers, signal };
  if (body) {
    init.body = body.stream;
    init.duplex = 'half';
  }
  return new Request(url, init);
}

function drained(res: http.ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}

async function respond(handler: OpenIdiomHandler, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const gone = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) gone.abort();
  });

  const method = (req.method ?? 'GET').toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? null : bodyOf(req);
  let answer: Response;
  try {
    answer = await handler(toRequest(req, body, gone.signal), { ip: req.socket.remoteAddress });
  } catch {
    body?.discard();
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'server', message: 'The server had an error.' }));
    }
    return;
  }
  // The handler has read all it needs by the time it answers.
  body?.discard();

  const headers: Record<string, string> = {};
  answer.headers.forEach((value, key) => {
    headers[key] = value;
  });
  if (res.destroyed) {
    await answer.body?.cancel().catch(() => undefined);
    return;
  }
  res.writeHead(answer.status, headers);
  if (!answer.body || method === 'HEAD') {
    res.end();
    return;
  }

  const reader = answer.body.getReader();
  const stop = (): void => {
    reader.cancel().catch(() => undefined);
  };
  gone.signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || gone.signal.aborted) break;
      if (!res.write(value)) await drained(res);
    }
    if (!gone.signal.aborted) res.end();
  } catch {
    res.destroy();
  } finally {
    gone.signal.removeEventListener('abort', stop);
  }
}

/**
 * The handler as a request listener, for an app that already has a server:
 *
 *   app.use('/api/openidiom', requireSignIn, nodeListener(openidiom));
 *
 * Mount it before anything that reads the body, such as express.json(): the handler reads the body
 * itself, with its own size cap.
 */
export function nodeListener(handler: OpenIdiomHandler): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  return (req, res) => {
    if (req.readableEnded) {
      // A body parser got there first. Said plainly, because waiting for the body would hang.
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'server', message: 'The body was already read. Mount Open Idiom before express.json().' }));
      return;
    }
    void respond(handler, req, res);
  };
}

export async function serveNode(handler: OpenIdiomHandler, opts: NodeServerOptions = {}): Promise<NodeServer> {
  // Loaded here, not at the top, so bundles of @openidiom/server for Workers or Deno still build.
  const httpName = 'node:http';
  const { createServer } = (await import(httpName)) as typeof import('node:http');
  const host = opts.host ?? '127.0.0.1';
  const server = createServer(nodeListener(handler));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 8787, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const shown = host.includes(':') ? `[${host}]` : host;
  return {
    server,
    url: `http://${shown}:${port}`,
    close(graceMs = 5000) {
      return new Promise<void>((resolve) => {
        const force = setTimeout(() => server.closeAllConnections(), graceMs);
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        server.closeIdleConnections();
      });
    },
  };
}
