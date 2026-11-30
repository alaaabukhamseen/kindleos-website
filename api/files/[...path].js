import { guard } from '../../lib/auth.js';
import { disposition } from '../../lib/http.js';
import { parsePathname } from '../../lib/config.js';
import { read, stat } from '../../lib/store.js';

function target(request) {
  const raw = new URL(request.url).pathname.replace(/^\/api\/files\//, '');
  let decoded;
  try {
    decoded = raw.split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
  return parsePathname(decoded);
}

function headers(file, name) {
  return {
    'Content-Type': file.contentType,
    'Content-Length': String(file.size),
    'Content-Disposition': disposition(name),
    'Cache-Control': 'private, no-store',
  };
}

export async function GET(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const t = target(request);
  if (!t) return new Response('Bad path', { status: 400 });
  const file = await read(t.pathname);
  if (!file) return new Response('Not found', { status: 404 });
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
