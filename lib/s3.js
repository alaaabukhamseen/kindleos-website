// S3-compatible file storage (Backblaze B2, Cloudflare R2, ...) as the place where files and small documents live.
// Turned on by: S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
//   Backblaze B2: S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com  S3_REGION=us-west-004 (shown next to your bucket)
//   Cloudflare R2: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET (region "auto"; the R2_ names still work)
// No extra package: requests are signed here (AWS Signature Version 4). The browser uploads big files
// straight to the storage with a short-lived signed address, so they never pass through the website's functions.
// File names are stored in the same safe encoded form as the Supabase backend (see lib/supabase.js).
import { createHash, createHmac } from 'node:crypto';
import { encodePath, decodeName } from './supabase.js';

// S3_* names first, the older R2_* names as a fallback
const env = (n) => process.env['S3_' + n] || process.env['R2_' + n] || '';
const endpoint = () => (env('ENDPOINT') || (env('ACCOUNT_ID') ? `https://${env('ACCOUNT_ID')}.r2.cloudflarestorage.com` : '')).replace(/\/+$/, '');
const bucket = () => env('BUCKET');
const region = () => env('REGION') || 'auto';
const accessKey = () => env('ACCESS_KEY_ID');
const secretKey = () => env('SECRET_ACCESS_KEY');

export const enabled = () => Boolean(endpoint() && bucket() && accessKey() && secretKey());
/** 'Cloudflare R2' / 'Backblaze B2' / 'S3-compatible storage': for messages */
export const label = () => (/r2\.cloudflarestorage\.com/.test(endpoint()) ? 'R2' : /backblazeb2\.com/.test(endpoint()) ? 'B2' : 'S3 storage');
/** One file may be at most this big (one request carries up to 5 GB; the default here is 1 GB). */
export const maxFileBytes = () => (Number(env('MAX_MB')) > 0 ? Number(env('MAX_MB')) : 1024) * 1048576;

// ---------------------------------------------------------------------------------------------
// AWS Signature Version 4
// ---------------------------------------------------------------------------------------------
const sha256hex = (d) => createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
const rfc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
export const encodeKeyPath = (p) => p.split('/').map(rfc3986).join('/');

/**
 * Sign one request. `headers` are the headers that take part in the signature (lower-case names, host included).
 * Returns { authorization, canonicalRequest, signature }. With `query` holding the X-Amz-* fields instead of headers
 * (a presigned address) pass presign = true: the signature is returned and put in the query by the caller.
 */
export function sign({ method, path, query = {}, headers, payloadHash, amzDate, region = 'auto', accessKey, secretKey }) {
  const dateStamp = amzDate.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = Object.keys(query).sort().map((k) => `${rfc3986(k)}=${rfc3986(String(query[k]))}`).join('&');
  const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + secretKey, dateStamp), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    signature, canonicalRequest, signedHeaders, scope,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

const stamp = (d = new Date()) => d.toISOString().replace(/[:-]|\.\d{3}/g, '');

function parts(key) {
  const base = new URL(endpoint());
  return { base, host: base.host, path: `${base.pathname.replace(/\/+$/, '')}/${rfc3986(bucket())}${key ? '/' + encodeKeyPath(key) : ''}` };
}

async function call(method, key, { query = {}, body, headers = {}, expect } = {}) {
  const { base, host, path } = parts(key);
  const amzDate = stamp();
  const payload = body === undefined ? '' : body;
  const payloadHash = sha256hex(payload);
  const signed = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  for (const h of ['x-amz-copy-source']) if (headers[h]) signed[h] = headers[h];
  const { authorization } = sign({ method, path, query, headers: signed, payloadHash, amzDate, accessKey: accessKey(), secretKey: secretKey(), region: region() });
  const qs = Object.keys(query).sort().map((k) => `${rfc3986(k)}=${rfc3986(String(query[k]))}`).join('&');
  const res = await fetch(`${base.origin}${path}${qs ? '?' + qs : ''}`, {
    method, body: body === undefined ? undefined : body,
    headers: { ...headers, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, Authorization: authorization },
  });
  return res;
}
async function failed(res, what) {
  const text = await res.text().catch(() => '');
  const code = /<Code>([^<]*)<\/Code>/.exec(text)?.[1] || '';
  return new Error(`${label()} storage (${what}): ${res.status} ${code || text.slice(0, 120)}`);
}

// ---------------------------------------------------------------------------------------------
// the storage interface (same functions as lib/supabase.js)
// ---------------------------------------------------------------------------------------------
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (s, name) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s); return m ? unxml(m[1]) : undefined; };

/** All files under `prefix` ("" or "spaces/<id>/"): [{ pathname, size, uploadedAt }] */
export async function list(prefix) {
  const out = [];
  let token;
  do {
    const res = await call('GET', '', { query: { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) } });
    if (!res.ok) throw await failed(res, 'list');
    const xml = await res.text();
    for (const c of xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || []) {
      const rest = tag(c, 'Key').slice(prefix.length);
      const i = rest.indexOf('/');
      if (i <= 0) continue;
      const shelf = rest.slice(0, i);
      if (!prefix && (shelf === 'system' || shelf === 'spaces')) continue; // the site's own data and other people's
      const file = rest.slice(i + 1);
      const name = shelf === 'config' || shelf === 'system' ? file : decodeName(file);
      if (name === null || name === undefined || name.includes('/')) continue;
      out.push({ pathname: `${shelf}/${name}`, size: Number(tag(c, 'Size')) || 0, uploadedAt: new Date(tag(c, 'LastModified') || Date.now()) });
    }
    token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : undefined;
  } while (token);
  return out;
}

/** { size } or null */
export async function stat(prefix, pathname) {
  const res = await call('HEAD', prefix + encodePath(pathname));
  if (res.status === 404) return null;
  if (!res.ok) throw await failed(res, 'stat');
  return { size: Number(res.headers.get('content-length')) || 0 };
}

/** { stream, size, partial, total?, start?, end? } or null. range = { start, end } inclusive. */
export async function read(prefix, pathname, range) {
  const res = await call('GET', prefix + encodePath(pathname), { headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {} });
  if (res.status === 404) { await res.body?.cancel().catch(() => {}); return null; }
  if (!res.ok) throw await failed(res, 'read');
  if (res.status === 206) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range') || '');
    if (m) return { stream: res.body, size: Number(m[2]) - Number(m[1]) + 1, partial: true, total: Number(m[3]), start: Number(m[1]), end: Number(m[2]) };
  }
  return { stream: res.body, size: Number(res.headers.get('content-length')) || 0, partial: false };
}

export async function getText(prefix, pathname) {
  const r = await read(prefix, pathname);
  return r ? new Response(r.stream).text() : null;
}

export async function putText(prefix, pathname, text) {
  const res = await call('PUT', prefix + encodePath(pathname), { body: text, headers: { 'Content-Type': 'application/json' } });
  if (!res.ok) throw await failed(res, 'write');
}

export async function remove(prefix, pathname) {
  const res = await call('DELETE', prefix + encodePath(pathname));
  if (!res.ok && res.status !== 404) throw await failed(res, 'delete');
}

export async function move(prefix, from, to) {
  const copy = await call('PUT', prefix + encodePath(to), { headers: { 'x-amz-copy-source': `/${rfc3986(bucket())}/${encodeKeyPath(prefix + encodePath(from))}` } });
  if (!copy.ok) throw await failed(copy, 'rename');
  await remove(prefix, from);
}

/** Let a website's browser upload straight to the bucket (needed once). Returns true, or throws with the storage's answer. */
export async function setCors(origin) {
  const xmlBody = `<CORSConfiguration><CORSRule><AllowedOrigin>${origin.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</AllowedOrigin><AllowedMethod>PUT</AllowedMethod><AllowedHeader>*</AllowedHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`;
  const md5 = createHash('md5').update(xmlBody).digest('base64'); // S3 requires it for this call
  const res = await call('PUT', '', { query: { cors: '' }, body: xmlBody, headers: { 'Content-Type': 'application/xml', 'Content-MD5': md5 } });
  if (!res.ok) throw await failed(res, 'set CORS');
  return true;
}

/**
 * An address the browser can send ONE file to (PUT, the raw file as the body) for 15 minutes: { url, form: false }.
 * The storage itself would overwrite a name that exists, so the website checks that the name is free before handing this out.
 */
export function signedUpload(prefix, pathname, now = new Date()) {
  const { base, host, path } = parts(prefix + encodePath(pathname));
  const amzDate = stamp(now);
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey()}/${amzDate.slice(0, 8)}/${region()}/s3/aws4_request`,
    'X-Amz-Date': amzDate, 'X-Amz-Expires': '900', 'X-Amz-SignedHeaders': 'host',
  };
  const { signature } = sign({ method: 'PUT', path, query, headers: { host }, payloadHash: 'UNSIGNED-PAYLOAD', amzDate, accessKey: accessKey(), secretKey: secretKey(), region: region() });
  const qs = Object.keys(query).sort().map((k) => `${rfc3986(k)}=${rfc3986(query[k])}`).join('&');
  return Promise.resolve({ url: `${base.origin}${path}?${qs}&X-Amz-Signature=${signature}`, form: false });
}

/** A presigned GET address for one file, valid `seconds` (Range works on it). */
export function signedDownload(prefix, pathname, seconds, now = new Date()) {
  const { base, host, path } = parts(prefix + encodePath(pathname));
  const amzDate = stamp(now);
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKey()}/${amzDate.slice(0, 8)}/${region()}/s3/aws4_request`,
    'X-Amz-Date': amzDate, 'X-Amz-Expires': String(Math.min(Math.max(1, Math.floor(seconds)), 604800)), 'X-Amz-SignedHeaders': 'host',
  };
  const { signature } = sign({ method: 'GET', path, query, headers: { host }, payloadHash: 'UNSIGNED-PAYLOAD', amzDate, accessKey: accessKey(), secretKey: secretKey(), region: region() });
  const qs = Object.keys(query).sort().map((k) => `${rfc3986(k)}=${rfc3986(query[k])}`).join('&');
  return Promise.resolve(`${base.origin}${path}?${qs}&X-Amz-Signature=${signature}`);
}
