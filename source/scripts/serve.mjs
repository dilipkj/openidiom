#!/usr/bin/env node
/**
 * Serves the built landing page and sample CRM on this machine only, for a look in a browser.
 *
 *   node scripts/serve.mjs                 site on http://127.0.0.1:4173, sample on http://127.0.0.1:4174,
 *                                          try page and bookmarklet on http://127.0.0.1:4175
 *   node scripts/serve.mjs --server        also starts the Open Idiom server (packages/server/dist/openidiom-server.mjs)
 *
 * Build first with `npm run build`. The Open Idiom server reads its settings and your own key from the
 * environment (see docs/SERVER.md); this script never asks for, reads or prints a key.
 */
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function serveDir(dir, port, name) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${HOST}`);
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = normalize(join(dir, rel));
      if (file !== dir && !file.startsWith(dir + sep)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const info = await stat(file).catch(() => null);
      if (!info || !info.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
        return;
      }
      // The bookmarklet is loaded as a script by pages on other origins.
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(400).end('Bad request');
    }
  });
  server.listen(port, HOST, () => console.log(`${name}: http://${HOST}:${port}/`));
  return server;
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

const site = join(root, 'apps/site/dist');
const sample = join(root, 'apps/sample-crm/dist');
const tryDir = join(root, 'apps/try/dist');
for (const [dir, what] of [[site, 'site'], [sample, 'sample'], [tryDir, 'try']]) {
  if (!(await exists(join(dir, 'index.html')))) {
    console.error(`The ${what} is not built yet. Run: node scripts/build.mjs ${what}`);
    process.exit(1);
  }
}
serveDir(site, Number(process.env.SITE_PORT) || 4173, 'Landing page');
serveDir(sample, Number(process.env.SAMPLE_PORT) || 4174, 'Sample CRM (Northbeam)');
serveDir(tryDir, Number(process.env.TRY_PORT) || 4175, 'Try page and bookmarklet');

if (process.argv.includes('--server')) {
  const bundle = join(root, 'packages/server/dist/openidiom-server.mjs');
  if (!(await exists(bundle))) {
    console.error('The server is not built yet. Run: node scripts/build.mjs server');
    process.exit(1);
  }
  const child = spawn(process.execPath, [bundle], { cwd: root, stdio: 'inherit', env: process.env });
  const stop = () => child.kill('SIGTERM');
  process.on('SIGINT', () => { stop(); process.exit(0); });
  process.on('SIGTERM', () => { stop(); process.exit(0); });
}
