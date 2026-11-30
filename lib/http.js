export function origin(request) {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host || '');
  const proto = request.headers.get('x-forwarded-proto') || (local ? 'http' : 'https');
  return host ? `${proto}://${host}` : new URL(request.url).origin;
}

/** Headers for every page and answer: no content sniffing, no framing, no referrer leak. */
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

/**
 * What the web page may load and do. No inline scripts (the page has none), only its own app.js, no framing, no <base>,
 * forms only to itself. connect-src allows any https address because uploads go straight to the Blob store.
 */
export const PAGE_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "connect-src 'self' https:", "font-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

export const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS },
  });

/** Content-Disposition that works for browsers (filename*) and for KOReader (percent-decoded quoted name). */
export function disposition(name) {
  const enc = encodeURIComponent(name);
  return `attachment; filename="${enc}"; filename*=UTF-8''${enc}`;
}
