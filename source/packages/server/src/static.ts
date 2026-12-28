/**
 * Serves a folder of built pages next to the API, so one address can carry the landing page, the
 * sample app, the try page with the bookmarklet, and /v1/plan. start.ts turns it on when
 * OPENIDIOM_STATIC_DIR is set. Not exported from index.ts, because it needs Node.
 *
 * Only GET and HEAD for paths the API does not own are answered here. Files are public by nature:
 * the bookmarklet is loaded as a script by pages on other origins, so every file may be read from
 * anywhere. Nothing outside the folder, and no file or folder whose name starts with a dot, is served.
 */
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import type { OpenIdiomHandler } from './handler';

export interface StaticOptions {
  /** The folder to serve. A request for a folder gets its index.html. */
  dir: string;
  /** Ask search engines not to list these pages. */
  noindex?: boolean;
  /** Called with one line per request: time, method, path, status, ms. */
  log?: (line: string) => void;
  now?: () => Date;
}

/** Paths the API answers, wherever a proxy mounts it. */
const API = /(^|\/)(healthz(\/model)?|admin|v1\/(plan|speak|register|allowance|activity|admin|shares(\/[^/]+(\/notes)?)?)|view\/[^/]+)\/*$/;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.zip': 'application/zip',
};

export function withStatic(api: OpenIdiomHandler, opts: StaticOptions): OpenIdiomHandler {
  const root = resolve(opts.dir);
  const now = opts.now ?? (() => new Date());

  const shared = (): Headers => {
    const headers = new Headers({
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
    });
    if (opts.noindex) headers.set('x-robots-tag', 'noindex, nofollow');
    return headers;
  };
  const plain = (status: number, text: string): Response => {
    const headers = shared();
    headers.set('content-type', 'text/plain; charset=utf-8');
    headers.set('cache-control', 'no-store');
    return new Response(text, { status, headers });
  };

  async function file(path: string, search: string): Promise<Response> {
    let rel: string;
    try {
      rel = decodeURIComponent(path);
    } catch {
      return plain(400, 'Bad request');
    }
    const parts = rel.split('/').filter(Boolean);
    if (rel.includes('\0') || rel.includes('\\') || parts.some((part, i) => part.startsWith('.') && !(i === 0 && part === '.well-known'))) return plain(404, 'Not found');
    let target = join(root, ...parts);
    if (target !== root && !target.startsWith(root + sep)) return plain(404, 'Not found');

    let info = await stat(target).catch(() => null);
    if (info?.isDirectory()) {
      if (!path.endsWith('/')) {
        // Pages use relative links, so a folder is always opened with its closing slash.
        const headers = shared();
        headers.set('location', `${path}/${search}`);
        return new Response(null, { status: 308, headers });
      }
      target = join(target, 'index.html');
      info = await stat(target).catch(() => null);
    }
    if (!info?.isFile()) return plain(404, 'Not found');

    const bytes = await readFile(target);
    const type = TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
    const headers = shared();
    headers.set('content-type', type);
    headers.set('content-length', String(bytes.byteLength));
    // Pages are checked again on every visit; scripts, styles and fonts may be kept for five minutes.
    headers.set('cache-control', type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300');
    return new Response(new Uint8Array(bytes), { status: 200, headers });
  }

  return async (req, info) => {
    const method = req.method.toUpperCase();
    let path = '/';
    let search = '';
    try {
      const url = new URL(req.url);
      path = url.pathname;
      search = url.search;
    } catch {
      return api(req, info);
    }
    if ((method !== 'GET' && method !== 'HEAD') || API.test(path)) return api(req, info);

    const started = Date.now();
    let res: Response;
    try {
      res = await file(path, search);
    } catch {
      res = plain(500, 'The server had an error.');
    }
    try {
      opts.log?.(`${now().toISOString()} ${method} ${path.slice(0, 60)} ${res.status} ${Date.now() - started}ms`);
    } catch {
      // A broken logger must not break a request.
    }
    return res;
  };
}
