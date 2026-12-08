import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { openMode, current } from './space.js';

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

/** Which password did the request's Basic header carry? 'admin', 'device' or false. */
function basicLevel(request, admin, device) {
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
  const given = decoded.slice(i + 1);
  // compare against both so the time taken does not reveal which one matched
  const isAdmin = same(given, admin);
  const isDevice = device ? same(given, device) : false;
  if (userOk && isAdmin) return 'admin';
  if (userOk && isDevice) return 'device';
  return false;
}

/**
 * Two levels of access:
 *   admin  - the website password (or the login cookie): everything
 *   device - the optional Kindle password (LIBRARY_DEVICE_PASSWORD): only reading files, fetching the settings,
 *            and reporting sync results. A lost Kindle can then not upload, delete or change settings.
 * Returns 'admin' | 'device' | false (wrong or missing login) | null (server has no password configured).
 */
export function authLevel(request) {
  if (openMode()) { // open mode: the space cookie (browser) or the paired device key (Kindle), resolved by lib/scope.js
    if (!process.env.KINDLEOS_SECRET && process.env.KINDLEOS_LOCAL !== '1') return null;
    return current().level || false;
  }
  const admin = process.env.LIBRARY_PASSWORD;
  if (!admin || admin.length < 8) return null; // fail closed: never run without a real password
  let device = process.env.LIBRARY_DEVICE_PASSWORD;
  if (!device || device.length < 8 || device === admin) device = null;
  const basic = basicLevel(request, admin, device);
  if (basic) return basic;
  const c = cookieOf(request, COOKIE);
  return c !== null && same(c, sessionValue(admin)) ? 'admin' : false;
}

/** true = allowed, false = wrong/missing login, null = server not configured. need: 'admin' (default) or 'device'. */
export function checkAuth(request, need = 'admin') {
  const level = authLevel(request);
  if (level === null) return null;
  if (level === 'admin') return true;
  return level === 'device' && need === 'device';
}

/** Set-Cookie value to send after a successful password login, so the page's own uploads/deletes stay logged in. */
export function sessionCookie(request) {
  if (openMode()) return `kos_unused=0; Path=/; Max-Age=0`;
  const password = process.env.LIBRARY_PASSWORD;
  const secure = (request.headers.get('x-forwarded-proto') || '') === 'https' ? '; Secure' : '';
  return `${COOKIE}=${sessionValue(password)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}`;
}

/** Returns a Response to send when the request must be refused, or null when it may continue. */
export async function guard(request, need = 'admin') {
  const ok = checkAuth(request, need);
  if (ok === true) return null;
  if (ok === null) {
    return new Response(openMode() ? 'Server is not configured: set KINDLEOS_SECRET (at least 32 characters).' : 'Server is not configured: set LIBRARY_PASSWORD (at least 8 characters).', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (authLevel(request) === 'device') {
    return new Response('This password can only read. Use the website password for this.', { status: 403, headers: { 'Cache-Control': 'no-store' } });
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

/** true when a usable Kindle-only (read-only) password is set. */
export function deviceLoginEnabled() {
  if (openMode()) return false;
  const admin = process.env.LIBRARY_PASSWORD;
  const device = process.env.LIBRARY_DEVICE_PASSWORD;
  return Boolean(admin && device && device.length >= 8 && device !== admin);
}
