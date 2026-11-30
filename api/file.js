// Serves one file. Reached as /api/files/<shelf>/<name> (vercel.json rewrites that to this plain function, which is
// more dependable on Vercel than a "catch-all" file name) or directly as /api/file?shelf=...&name=...
import { guard } from '../lib/auth.js';
import { disposition, SECURITY_HEADERS } from '../lib/http.js';
import { parsePathname } from '../lib/config.js';
import { read, stat } from '../lib/store.js';

function target(request) {
  const q = new URL(request.url).searchParams;
  const shelf = q.get('shelf');
  const name = q.get('name');
  if (shelf === null || name === null) return null;
  return parsePathname(`${shelf}/${name}`);
}

function headers(file, name) {
  return {
    'Content-Type': file.contentType,
    'Content-Length': String(file.size),
    'Content-Disposition': disposition(name),
    'Cache-Control': 'private, no-store',
    ...SECURITY_HEADERS,
    'Content-Security-Policy': "default-src 'none'; sandbox", // a downloaded file never runs as part of this site
  };
}

export async function GET(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const t = target(request);
  if (!t) return new Response('Bad path', { status: 400 });
  const file = await read(t.pathname);
  if (!file) return new Response(`Not found: ${t.pathname}`, { status: 404 });
  return new Response(file.stream, { headers: headers(file, t.name) });
}

// KOReader sends HEAD first to learn the file name.
export async function HEAD(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const t = target(request);
  if (!t) return new Response(null, { status: 400 });
  const file = await stat(t.pathname);
  if (!file) return new Response(null, { status: 404 });
  return new Response(null, { headers: headers(file, t.name) });
}
