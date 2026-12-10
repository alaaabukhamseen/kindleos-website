// Supabase Storage as the place where files and small documents live (instead of Vercel Blob).
// Turned on by two environment variables: SUPABASE_URL and SUPABASE_SERVICE_KEY (the "service_role" key: server only,
// it is never sent to a browser). Plain web requests, no extra package. The bucket is private and made on first use.
//
// File names are stored in a safe form (f_ + base64url of the name): Supabase refuses some characters, and Arabic or
// spaces or # ? must work. The shelf folder and the config/ and system/ documents keep their plain names.

const base = () => String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const key = () => process.env.SUPABASE_SERVICE_KEY || '';
const bucket = () => process.env.SUPABASE_BUCKET || 'kindleos';

export const enabled = () => Boolean(base() && key());
/** One file may be at most this big (the free Supabase plan allows 50 MB per file). */
export const maxFileBytes = () => (Number(process.env.SUPABASE_MAX_MB) > 0 ? Number(process.env.SUPABASE_MAX_MB) : 50) * 1048576;

const PLAIN = new Set(['config', 'system']);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s) => Buffer.from(s, 'base64url').toString('utf8');

/** "shelf/My book.epub" -> "shelf/f_<base64url>" ; config/ and system/ documents stay as they are. */
export function encodePath(pathname) {
  const i = pathname.indexOf('/');
  if (i <= 0 || i === pathname.length - 1) throw new Error('bad path');
  const first = pathname.slice(0, i);
  return PLAIN.has(first) ? pathname : `${first}/f_${b64(pathname.slice(i + 1))}`;
}
/** The reverse of the name part: "f_..." -> the real file name, or null when it is not one of ours. */
export const decodeName = (s) => (typeof s === 'string' && s.startsWith('f_') ? unb64(s.slice(2)) : null);

const seg = (k) => k.split('/').map(encodeURIComponent).join('/');

// The legacy service_role key (a long "eyJ..." text) goes in both the apikey and the Authorization header. The newer
// secret keys ("sb_secret_...") are not JWTs: documentation and reports disagree on whether Storage wants them in
// Authorization too, so we try the supabase-js way (both headers) first and fall back to apikey only, and remember
// which one this project accepted.
let authMode = null; // 'both' | 'apikey'
const modesToTry = () => (authMode ? [authMode] : key().startsWith('sb_') ? ['both', 'apikey'] : ['both']);

async function call(method, p, { body, headers, json, duplex } = {}) {
  let res;
  for (const mode of modesToTry()) {
    res = await fetch(`${base()}/storage/v1${p}`, {
      method,
      headers: {
        apikey: key(), ...(mode === 'both' ? { Authorization: `Bearer ${key()}` } : {}),
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : body,
      ...(duplex ? { duplex: 'half' } : {}),
    });
    if (res.status !== 400 && res.status !== 401 && res.status !== 403) { if (res.ok) authMode = mode; return res; }
    // keep trying only when the message is about how the key was sent
    const said = await res.clone().text().catch(() => '');
    if (!/jws|jwt|authori[sz]ation|apikey/i.test(said)) return res;
  }
  return res;
}
async function failed(res, what) {
  const text = await res.text().catch(() => '');
  return new Error(`Supabase storage (${what}): ${res.status} ${text.slice(0, 160)}`);
}

let bucketReady = null;
async function ensureBucket() {
  bucketReady ||= (async () => {
    const res = await call('POST', '/bucket', { json: { id: bucket(), name: bucket(), public: false, file_size_limit: maxFileBytes() } });
    if (res.ok) return true;
    const text = await res.text().catch(() => '');
    if (res.status === 409 || /already exists|duplicate/i.test(text)) return true; // made earlier
    bucketReady = null;
    throw new Error(`Supabase storage (create bucket): ${res.status} ${text.slice(0, 160)}`);
  })();
  return bucketReady;
}
export const _resetForTests = () => { bucketReady = null; authMode = null; };

/** Entries of one folder: [{ name, folder, size, updatedAt }] */
async function listFolder(folder) {
  await ensureBucket();
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await call('POST', `/object/list/${encodeURIComponent(bucket())}`, {
      json: { prefix: folder.replace(/\/+$/, ''), limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } },
    });
    if (!res.ok) throw await failed(res, 'list');
    const page = await res.json();
    for (const e of page) out.push({ name: e.name, folder: e.id === null || e.id === undefined, size: Number(e.metadata?.size) || 0, updatedAt: e.updated_at || e.created_at });
    if (page.length < 1000) break;
  }
  return out;
}

/** All files under `prefix` ("" or "spaces/<id>/"), one folder level of shelves: [{ pathname, size, uploadedAt }] */
export async function list(prefix) {
  const out = [];
  for (const top of await listFolder(prefix)) {
    if (!top.folder) continue;
    if (!prefix && (top.name === 'system' || top.name === 'spaces')) continue; // other people's and the site's own data
    for (const f of await listFolder(prefix + top.name)) {
      if (f.folder) continue;
      const name = PLAIN.has(top.name) ? f.name : decodeName(f.name);
      if (name === null) continue;
      out.push({ pathname: `${top.name}/${name}`, size: f.size, uploadedAt: new Date(f.updatedAt || Date.now()) });
    }
  }
  return out;
}

/** { size } or null */
export async function stat(prefix, pathname) {
  const k = prefix + encodePath(pathname);
  const dir = k.slice(0, k.lastIndexOf('/'));
  const name = k.slice(k.lastIndexOf('/') + 1);
  await ensureBucket();
  const res = await call('POST', `/object/list/${encodeURIComponent(bucket())}`, { json: { prefix: dir, search: name, limit: 100 } });
  if (!res.ok) throw await failed(res, 'stat');
  const hit = (await res.json()).find((e) => e.name === name && e.id !== null);
  return hit ? { size: Number(hit.metadata?.size) || 0 } : null;
}

/** { stream, size, partial, total?, start?, end? } or null. range = { start, end } inclusive. */
export async function read(prefix, pathname, range) {
  await ensureBucket();
  const k = prefix + encodePath(pathname);
  const res = await call('GET', `/object/authenticated/${encodeURIComponent(bucket())}/${seg(k)}`, range ? { headers: { Range: `bytes=${range.start}-${range.end}` } } : {});
  if (res.status === 404 || res.status === 400) { await res.body?.cancel().catch(() => {}); return null; }
  if (!res.ok && res.status !== 206) throw await failed(res, 'read');
  if (res.status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
    if (m) return { stream: res.body, size: Number(m[2]) - Number(m[1]) + 1, partial: true, total: Number(m[3]), start: Number(m[1]), end: Number(m[2]) };
  }
  return { stream: res.body, size: Number(res.headers.get('content-length')) || 0, partial: false };
}

/** Small documents: the text of an object or null. */
export async function getText(prefix, pathname) {
  const r = await read(prefix, pathname);
  return r ? new Response(r.stream).text() : null;
}

/** Write a small document (replaces an existing one). */
export async function putText(prefix, pathname, text) {
  await ensureBucket();
  const k = prefix + encodePath(pathname);
  const res = await call('POST', `/object/${encodeURIComponent(bucket())}/${seg(k)}`, {
    headers: { 'Content-Type': 'application/json', 'x-upsert': 'true' }, body: text,
  });
  if (!res.ok) throw await failed(res, 'write');
}

export async function remove(prefix, pathname) {
  await ensureBucket();
  const res = await call('DELETE', `/object/${encodeURIComponent(bucket())}`, { json: { prefixes: [prefix + encodePath(pathname)] } });
  if (!res.ok) throw await failed(res, 'delete');
}

export async function move(prefix, from, to) {
  await ensureBucket();
  const res = await call('POST', '/object/move', { json: { bucketId: bucket(), sourceKey: prefix + encodePath(from), destinationKey: prefix + encodePath(to) } });
  if (!res.ok) throw await failed(res, 'rename');
}

/** An address the browser can upload ONE named file to for a short time (it never replaces an existing file): { url, token }. */
export async function signedUpload(prefix, pathname) {
  await ensureBucket();
  const k = prefix + encodePath(pathname);
  const res = await call('POST', `/object/upload/sign/${encodeURIComponent(bucket())}/${seg(k)}`, { headers: { 'x-upsert': 'false' }, json: {} });
  if (!res.ok) {
    const err = await failed(res, 'upload address');
    if (res.status === 409 || /duplicate|already exists/i.test(err.message)) err.exists = true; // Supabase refuses a name that is taken
    throw err;
  }
  const d = await res.json();
  const url = /^https?:/.test(d.url) ? d.url : `${base()}/storage/v1${d.url}`;
  return { url, token: d.token };
}

/**
 * An address anyone holding it can DOWNLOAD one file from for `seconds` (the Kindle fetches big books straight from the
 * storage this way, without the website's 60-second limit in between). Range works on it.
 */
export async function signedDownload(prefix, pathname, seconds) {
  const k = prefix + encodePath(pathname);
  const res = await call('POST', `/object/sign/${encodeURIComponent(bucket())}/${seg(k)}`, { json: { expiresIn: seconds } });
  if (!res.ok) throw await failed(res, 'download address');
  const d = await res.json();
  const u = d.signedURL || d.signedUrl;
  if (typeof u !== 'string') throw new Error('Supabase storage (download address): no address in the answer');
  return /^https?:/.test(u) ? u : `${base()}/storage/v1${u.startsWith('/') ? '' : '/'}${u}`;
}
