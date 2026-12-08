import { scoped } from '../lib/scope.js';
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

function headers(file, name, total, range) {
  const h = {
    'Content-Type': file.contentType,
    'Content-Length': String(file.size),
    'Content-Disposition': disposition(name),
    'Cache-Control': 'private, no-store',
    'Accept-Ranges': 'bytes',
    ...SECURITY_HEADERS,
    'Content-Security-Policy': "default-src 'none'; sandbox", // a downloaded file never runs as part of this site
  };
  if (range) h['Content-Range'] = `bytes ${range.start}-${range.end}/${total}`;
  return h;
}

/**
 * "bytes=2-5", "bytes=5-", "bytes=-3". Returns null (no Range), { invalid } or { unsatisfiable } or { start, end }.
 * Only one range is supported; that is all a resume needs.
 */
export function parseRange(header, size) {
  if (typeof header !== 'string' || header === '') return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { invalid: true };
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return { invalid: true };
  if (start === null) {
    if (end <= 0) return { invalid: true };
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === null || end >= size) {
    end = size - 1;
  }
  if (start >= size || start > end) return { unsatisfiable: true };
  return { start, end };
}

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const t = target(request);
  if (!t) return new Response('Bad path', { status: 400 });
  const info = await stat(t.pathname);
  if (!info) return new Response(`Not found: ${t.pathname}`, { status: 404 });
  const wanted = parseRange(request.headers.get('range'), info.size);
  if (wanted?.invalid) return new Response('Bad range', { status: 400, headers: SECURITY_HEADERS });
  if (wanted?.unsatisfiable) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}`, ...SECURITY_HEADERS } });
  }
  const file = await read(t.pathname, wanted || undefined);
  if (!file) return new Response(`Not found: ${t.pathname}`, { status: 404 });
  const partial = Boolean(wanted && file.partial);
  const range = partial ? { start: file.start, end: file.end } : null;
  return new Response(file.stream, { status: partial ? 206 : 200, headers: headers(file, t.name, info.size, range) });
}

// KOReader sends HEAD first to learn the file name.
async function HEAD_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const t = target(request);
  if (!t) return new Response(null, { status: 400 });
  const file = await stat(t.pathname);
  if (!file) return new Response(null, { status: 404 });
  return new Response(null, { headers: headers(file, t.name, file.size, null) });
}

export const GET = scoped(GET_handler);
export const HEAD = scoped(HEAD_handler);
