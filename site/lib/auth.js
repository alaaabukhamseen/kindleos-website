import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const sha = (s) => createHash('sha256').update(String(s)).digest();
const same = (a, b) => timingSafeEqual(sha(a), sha(b));

export const USER = process.env.LIBRARY_USER || 'kindle';

const COOKIE = 'kos';
const sessionValue = (password) => createHmac('sha256', password).update('kindleos-session-v1').digest('hex');

function cookieOf(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function basicOk(request, password) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const i = decoded.indexOf(':');
  if (i < 0) return false;
  const userOk = same(decoded.slice(0, i), USER);
  const passOk = same(decoded.slice(i + 1), password);
  return userOk && passOk;
}

/** true = ok, false = wrong/missing credentials, null = server has no password configured */
export function checkAuth(request) {
  const password = process.env.LIBRARY_PASSWORD;
  if (!password || password.length < 8) return null; // fail closed: never run without a real password
  if (basicOk(request, password)) return true;
  const c = cookieOf(request, COOKIE);
  return c !== null && same(c, sessionValue(password));
}

/** Set-Cookie value to send after a successful password login, so the page's own uploads/deletes stay logged in. */
export function sessionCookie(request) {
  const password = process.env.LIBRARY_PASSWORD;
  const secure = (request.headers.get('x-forwarded-proto') || '') === 'https' ? '; Secure' : '';
  return `${COOKIE}=${sessionValue(password)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`;
}

/** Returns a Response to send when the request must be refused, or null when it may continue. */
export async function guard(request) {
  const ok = checkAuth(request);
  if (ok === true) return null;
  if (ok === null) {
    return new Response('Server is not configured: set LIBRARY_PASSWORD (at least 8 characters).', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  await new Promise((r) => setTimeout(r, 400)); // slow down password guessing
  return new Response('Login required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="KindleOS library", charset="UTF-8"', 'Cache-Control': 'no-store' },
  });
}

/** Refuse state-changing requests that were triggered by another website (CSRF). */
export function crossSite(request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return true;
  const o = request.headers.get('origin');
  if (o) {
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
    try { if (new URL(o).host !== host) return true; } catch { return true; }
  }
  return false;
}
