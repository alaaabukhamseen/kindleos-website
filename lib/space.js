// "Open" mode (KINDLEOS_OPEN=1): anyone can open the website without a password and gets a private space of their own.
// A space is a folder in the store (spaces/<id>/...). The browser holds a signed cookie for it; the Kindle holds a
// device key that it gets once by pairing (the Kindle shows a code, you type it on the website).
// Without KINDLEOS_OPEN the site works as before: one password, one library, no spaces.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const als = new AsyncLocalStorage();

export const openMode = () => process.env.KINDLEOS_OPEN === '1';

/** { space, level } for the request being handled ('admin' = the browser owner, 'device' = the paired Kindle), or {} */
export const current = () => als.getStore() || {};
/** Store path prefix of the current space: "" in password mode, "spaces/<id>/" in open mode. */
export const prefix = () => (current().space ? `spaces/${current().space}/` : '');

export const run = (ctx, fn) => als.run(ctx, fn);

// ---- limits for an open site (they keep one visitor from filling your storage) ----
export const LIMITS = {
  maxFileBytes: 150 * 1024 * 1024, // one file
  maxBookBytes: 1024 * 1024 * 1024, // one file that is stored in parts (a big book)
  maxPendingBytes: 250 * 1024 * 1024, // everything waiting to be delivered
  maxPendingFiles: 40,
  pendingDays: 7, // not picked up by the Kindle within a week: deleted
  codeMinutes: 10,
  maxNotesBytes: 300000,
};

function secret() {
  const s = process.env.KINDLEOS_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.KINDLEOS_LOCAL === '1') return 'local-dev-secret-local-dev-secret-0000';
  return null; // fail closed
}

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const SPACE_ID = /^s[0-9a-f]{24}$/;

const sign = (id) => createHmac('sha256', secret()).update('kindleos-space-v1:' + id).digest('hex').slice(0, 32);
export const newSpaceId = () => 's' + randomBytes(12).toString('hex');
export const cookieFor = (id) => `${id}.${sign(id)}`;

function cookieOf(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** The space id inside a valid, signed browser cookie, or null. */
export function spaceFromCookie(request) {
  if (!secret()) return null;
  const c = cookieOf(request, 'kos_space');
  if (!c) return null;
  const [id, sig] = c.split('.');
  if (!SPACE_ID.test(id || '') || !sig) return null;
  const want = Buffer.from(sign(id));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}

export function spaceCookieHeader(request, id) {
  const secure = (request.headers.get('x-forwarded-proto') || '') === 'https' ? '; Secure' : '';
  // Lax, not Strict: with Strict the browser hides the cookie when you arrive from a link, and you got a NEW empty space
  return `kos_space=${cookieFor(id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`;
}

// ---- the Kindle's device key ----
const deviceCache = new Map(); // key hash -> { space, until }

export const deviceKeyHash = (key) => sha(key);

/** The space a Kindle's device key belongs to, or null. `read` reads a system document (see store.readSys). */
export async function spaceFromDeviceKey(key, read) {
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return null;
  const h = sha(key);
  const hit = deviceCache.get(h);
  if (hit && hit.until > Date.now()) return hit.space;
  const rec = await read(`devices/${h}`);
  if (!rec || !SPACE_ID.test(rec.space || '')) { deviceCache.delete(h); return null; }
  deviceCache.set(h, { space: rec.space, until: Date.now() + 60000 });
  return rec.space;
}
export const forgetDeviceCache = () => deviceCache.clear();

export function basicPassword(request) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Basic ')) return null;
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    return i < 0 ? null : { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
  } catch {
    return null;
  }
}

// ---- pairing codes ----
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0 O 1 I
export function newCode() {
  const bytes = randomBytes(8);
  let out = '';
  for (const b of bytes) out += ALPHABET[b % 32];
  return out;
}
/** Tidy what a person typed: capitals, no spaces or dashes. Returns the 8-character code or null. */
export function cleanCode(text) {
  const c = String(text || '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{8}$/.test(c) ? c : null;
}
export const newPollToken = () => randomBytes(24).toString('hex');
export const newDeviceKey = () => randomBytes(32).toString('hex');
export const hashOf = sha;

export const clientIp = (request) => {
  const f = request.headers.get('x-forwarded-for');
  return (f ? f.split(',')[0].trim() : request.headers.get('x-real-ip')) || 'local';
};

export const MAX_DEVICES = 5;
/** The linked Kindles of the current space, as [{ hash, pairedAt }] (also reads the older single-Kindle record). */
export function devicesOf(doc) {
  if (Array.isArray(doc?.devices)) return doc.devices.filter((d) => typeof d?.hash === 'string');
  if (typeof doc?.deviceHash === 'string') return [{ hash: doc.deviceHash, pairedAt: doc.pairedAt }];
  return [];
}
