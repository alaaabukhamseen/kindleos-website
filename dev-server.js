// Local test server: node dev-server.js  ->  http://localhost:3000
// Uses the same handlers as Vercel, with files stored in .data/ (set KINDLEOS_LOCAL=1 automatically).
import http from 'node:http';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

process.env.KINDLEOS_LOCAL = '1';
process.env.KINDLEOS_DATA ||= fileURLToPath(new URL('./.data', import.meta.url));
process.env.LIBRARY_PASSWORD ||= 'test-password-123';

const routes = [
  [/^\/$/, '/api/ui.js'],
  [/^\/opds$/, '/api/opds.js'],
  [/^\/opds\/([a-z]+)$/, '/api/opds.js', (m, u) => u.searchParams.set('shelf', m[1])],
  [/^\/api\/files\/([^/]+)\/([^/]+)$/, '/api/file.js', (m, u) => { // same as the rewrite in vercel.json
    try { u.searchParams.set('shelf', decodeURIComponent(m[1])); u.searchParams.set('name', decodeURIComponent(m[2])); } catch { u.searchParams.set('shelf', '%'); }
  }],
  [/^\/api\/file$/, '/api/file.js'],
  [/^\/api\/(ui|opds|catalog|delete|upload|config|rename|notes|wordpacks)$/, null],
  [/^\/api\/sync\/(manifest|report|ping)$/, '/api/sync.js', (m, u) => u.searchParams.set('action', m[1])],
  [/^\/api\/pair\/(start|claim|poll)$/, '/api/sync.js', (m, u) => u.searchParams.set('action', 'pair-' + m[1])],
  [/^\/api\/device$/, '/api/sync.js', (m, u) => u.searchParams.set('action', 'device-name')],
  [/^\/api\/unlink$/, '/api/sync.js', (m, u) => u.searchParams.set('action', 'unlink')],
  [/^\/api\/update\/(info)$/, null, (m) => m],
];

export function start(port = Number(process.env.PORT) || 3000) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (process.env.LOG_REQUESTS) console.log(req.method, url.pathname); // tests: prove what was (not) requested
      if (url.pathname === '/app.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript' });
        return fs.createReadStream(fileURLToPath(new URL('./public/app.js', import.meta.url))).pipe(res);
      }
      let file;
      for (const [re, target, fix] of routes) {
        const m = url.pathname.match(re);
        if (!m) continue;
        fix?.(m, url);
        file = target ?? (url.pathname.startsWith('/api/sync/') ? `/api/sync/${m[1]}.js` : url.pathname.startsWith('/api/update/') ? `/api/update/${m[1]}.js` : `/api/${m[1]}.js`);
        break;
      }
      if (!file) { res.writeHead(404); return res.end('Not found'); }
      const mod = await import(new URL('.' + file, import.meta.url));
      const handler = mod[req.method];
      if (!handler) { res.writeHead(405); return res.end('Method not allowed'); }
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: hasBody ? Readable.toWeb(req) : undefined,
        duplex: 'half',
      });
      const response = await handler(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body || req.method === 'HEAD') return res.end();
      Readable.fromWeb(response.body).pipe(res);
    } catch (e) {
      console.error(e);
      res.writeHead(500); res.end('Server error: ' + e.message);
    }
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await start();
  console.log(`Library on http://localhost:${s.address().port}  user: kindle  password: ${process.env.LIBRARY_PASSWORD}`);
}
