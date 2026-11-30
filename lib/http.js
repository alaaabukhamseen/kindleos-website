export function origin(request) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host || '');
  const proto = request.headers.get('x-forwarded-proto') || (local ? 'http' : 'https');
  return host ? `${proto}://${host}` : new URL(request.url).origin;
}

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** Content-Disposition that works for browsers (filename*) and for KOReader (percent-decoded quoted name). */
export function disposition(name) {
  const enc = encodeURIComponent(name);
  return `attachment; filename="${enc}"; filename*=UTF-8''${enc}`;
}
