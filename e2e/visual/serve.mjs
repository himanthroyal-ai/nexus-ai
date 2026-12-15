// Serves the web app's static export (apps/web/out) for the screenshot tests, as Cloudflare's
// asset handling does: `/usage` is usage.html, `/` is index.html, anything else missing is the
// 404 page. The API is not here: the tests answer every API request themselves (fake-api.ts).
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const ROOT = resolve(process.argv[2] ?? 'apps/web/out');
const PORT = Number(process.argv[3] ?? 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
};

/** The file for a path, or undefined; never outside ROOT. */
function fileFor(pathname) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/u, '');
  const candidates = relative === '' ? ['index.html'] : [relative, `${relative}.html`];
  for (const candidate of candidates) {
    const path = join(ROOT, candidate);
    if (path !== ROOT && !path.startsWith(ROOT + sep)) return undefined;
    try {
      if (statSync(path).isFile()) return path;
    } catch {
      // Not this one.
    }
  }
  return undefined;
}

createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', 'http://localhost');
  if (pathname === '/healthz') {
    response.writeHead(200).end('ok');
    return;
  }
  const path = fileFor(pathname);
  const status = path === undefined ? 404 : 200;
  const file = path ?? join(ROOT, '404.html');
  response.writeHead(status, {
    'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  createReadStream(file).pipe(response);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Serving ${ROOT} on http://127.0.0.1:${String(PORT)}`);
});
