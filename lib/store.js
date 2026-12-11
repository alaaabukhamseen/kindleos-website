// One small interface over two backends:
//   - Vercel Blob (private store)  -> used on Vercel
//   - a local folder (.data/)      -> only when KINDLEOS_LOCAL=1, for testing on your PC
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prefix } from './space.js';
import * as sb from './supabase.js';
import * as s3 from './s3.js';

/** The outside storage in use (S3-compatible first, then Supabase), or null for Vercel Blob / the local folder. */
const ext = () => (isLocal() ? null : s3.enabled() ? s3 : sb.enabled() ? sb : null);
export const externalOn = () => ext() !== null;
export const supabaseOn = () => ext() === sb;
/** 's3', 'supabase' or '' - the page's own code uses this to choose how to upload */
export const storageName = () => (ext() === s3 ? 's3' : ext() === sb ? 'supabase' : '');
/** the biggest file the storage accepts, or null when the site's own limit is the only one */
export const storageMaxBytes = () => ext()?.maxFileBytes() ?? null;
/** An address the browser may upload one file to: { url, form } (see lib/r2.js and lib/supabase.js). */
export async function signedUpload(pathname) {
  const r = await ext().signedUpload(prefix(), pathname);
  return { form: r.form ?? true, ...r };
}

const LOCAL_DIR = path.resolve(process.env.KINDLEOS_DATA || '.data');
const isLocal = () => process.env.KINDLEOS_LOCAL === '1';
export const localMode = isLocal;

const TYPES = {
  epub: 'application/epub+zip', pdf: 'application/pdf', cbz: 'application/vnd.comicbook+zip',
  mobi: 'application/x-mobipocket-ebook', azw3: 'application/vnd.amazon.ebook', txt: 'text/plain',
  fb2: 'application/x-fictionbook+xml', zip: 'application/zip', json: 'application/json',
};
export const typeFor = (name) => TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream';

async function blobSdk() {
  return import('@vercel/blob');
}

async function rawList() {
  if (isLocal()) {
    const out = [];
    const base = path.join(LOCAL_DIR, prefix());
    for (const shelf of await fs.readdir(base).catch(() => [])) {
      for (const name of await fs.readdir(path.join(base, shelf)).catch(() => [])) {
        const st = await fs.stat(path.join(base, shelf, name)).catch(() => null);
        if (!st) continue;
        if (st.isFile()) out.push({ pathname: `${shelf}/${name}`, size: st.size, uploadedAt: st.mtime });
      }
    }
    return out;
  }
  if (ext()) return ext().list(prefix());
  const { list: blobList } = await sdk();
  const out = [];
  let cursor;
  do {
    const page = await blobList({ limit: 1000, cursor, ...(prefix() ? { prefix: prefix() } : {}) });
    for (const b of page.blobs) out.push({ pathname: b.pathname.slice(prefix().length), size: b.size, uploadedAt: new Date(b.uploadedAt) });
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

let sdkOverride = null; // tests can replace the Blob library
export function _useBlobSdkForTests(fake) { sdkOverride = fake; }
async function sdk() { return sdkOverride || blobSdk(); }

/**
 * Find a stored file by its exact name. The library's get(pathname) builds an address from the name WITHOUT escaping it,
 * so names containing # ? or % would not be found. Asking the store for the file's real address avoids that.
 */
async function findBlob(pathname) {
  pathname = prefix() + pathname;
  const { list: blobList } = await sdk();
  let cursor;
  do {
    const page = await blobList({ prefix: pathname, limit: 100, cursor });
    const hit = page.blobs.find((b) => b.pathname === pathname);
    if (hit) return hit;
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return null;
}

/** {size, contentType} or null. Does not download the file. */
async function rawStat(pathname) {
  if (isLocal()) {
    const st = await fs.stat(path.join(LOCAL_DIR, prefix(), pathname)).catch(() => null);
    return st?.isFile() ? { size: st.size, contentType: typeFor(pathname) } : null;
  }
  if (ext()) {
    const f = await ext().stat(prefix(), pathname);
    return f ? { size: f.size, contentType: typeFor(pathname) } : null;
  }
  const b = await findBlob(pathname);
  return b ? { size: b.size, contentType: typeFor(pathname) } : null;
}

/**
 * {stream, size, contentType, partial?} or null. range = { start, end } (inclusive) asks for a piece of the file;
 * partial is true only when the store really answered with that piece, so a caller never labels a full body 206.
 */
async function rawRead(pathname, range) {
  if (isLocal()) {
    const s = await rawStat(pathname);
    if (!s) return null;
    if (range) {
      const start = Math.max(0, Math.min(range.start, s.size - 1));
      const end = Math.max(start, Math.min(range.end ?? s.size - 1, s.size - 1));
      return {
        ...s, size: end - start + 1, partial: true, total: s.size, start, end,
        stream: Readable.toWeb(createReadStream(path.join(LOCAL_DIR, prefix(), pathname), { start, end })),
      };
    }
    return { ...s, stream: Readable.toWeb(createReadStream(path.join(LOCAL_DIR, prefix(), pathname))), partial: false };
  }
  if (ext()) {
    const r = await ext().read(prefix(), pathname, range);
    return r ? { ...r, contentType: typeFor(pathname) } : null;
  }
  const b = await findBlob(pathname);
  if (!b) return null;
  const { get } = await sdk();
  const headers = range ? { Range: `bytes=${range.start}-${range.end}` } : undefined;
  const r = await get(b.url, { access: 'private', headers });
  if (!r || r.statusCode !== 200) return null;
  if (range) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range') || '');
    if (m) {
      return {
        stream: r.stream, size: Number(m[2]) - Number(m[1]) + 1, contentType: typeFor(pathname),
        partial: true, total: Number(m[3]), start: Number(m[1]), end: Number(m[2]),
      };
    }
  }
  return { stream: r.stream, size: r.blob.size, contentType: typeFor(pathname), partial: false };
}

async function rawRemove(pathname) {
  if (isLocal()) {
    await fs.unlink(path.join(LOCAL_DIR, prefix(), pathname)).catch(() => {});
    return;
  }
  if (ext()) return ext().remove(prefix(), pathname);
  const { del } = await blobSdk();
  await del(prefix() + pathname);
}

/** Rename a file (the caller has checked that the new name is free). */
async function rawRename(from, to) {
  if (isLocal()) {
    await fs.rename(path.join(LOCAL_DIR, prefix(), from), path.join(LOCAL_DIR, prefix(), to));
    return;
  }
  if (ext()) return ext().move(prefix(), from, to);
  const b = await findBlob(from);
  if (!b) throw new Error('not found');
  const { rename: blobRename } = await sdk();
  await blobRename(b.url, prefix() + to, { access: 'private' });
}

// ---------------------------------------------------------------------------
// Big files are stored as PARTS: "books/Big.azw3.kos-part-0001-of-0012", ... (the browser cuts them, because the outside
// storage limits one file, e.g. Supabase 50 MB). Everything below this line hides that: a complete set of parts looks
// like ONE file (list, stat, read with Range, remove, rename), so the Kindle, the lists and the downloads need no change.
// ---------------------------------------------------------------------------
const PART = /^(.+)\.kos-part-(\d{4})-of-(\d{4})$/;
export const partName = (base, n, of) => `${base}.kos-part-${String(n).padStart(4, '0')}-of-${String(of).padStart(4, '0')}`;
/** { base, n, of } when the name is one part of a bigger file, else null */
export function parsePart(name) {
  const m = PART.exec(name);
  return m ? { base: m[1], n: Number(m[2]), of: Number(m[3]) } : null;
}
/** How big one part is when the browser cuts a file, or 0 when this storage needs no cutting. */
export const partBytes = () => (ext() ? Math.min(storageMaxBytes() - 2 * 1048576, 256 * 1048576) : 0);

/** Splits raw store entries into ordinary files, complete part sets and incomplete part sets. */
function groups(raw) {
  const plain = [];
  const sets = new Map();
  for (const f of raw) {
    const p = parsePart(f.pathname);
    if (!p || p.of < 1 || p.n < 1 || p.n > p.of) { plain.push(f); continue; }
    const key = `${p.base}\n${p.of}`;
    if (!sets.has(key)) sets.set(key, { base: p.base, of: p.of, parts: [] });
    sets.get(key).parts.push({ ...f, n: p.n });
  }
  const whole = [];
  const incomplete = [];
  for (const g of sets.values()) {
    g.parts.sort((a, b) => a.n - b.n);
    const ok = g.parts.length === g.of && g.parts.every((x, i) => x.n === i + 1);
    const when = new Date(Math.max(...g.parts.map((x) => new Date(x.uploadedAt).getTime())));
    (ok ? whole : incomplete).push({ pathname: g.base, size: g.parts.reduce((n, x) => n + x.size, 0), uploadedAt: when, parts: g.parts });
  }
  return { plain, whole, incomplete };
}

/** Every stored file as the store really has it (parts included). */
export const listRaw = rawList;

/** The files, with each complete set of parts shown as one file. */
export async function list() {
  const { plain, whole } = groups(await rawList());
  const taken = new Set(plain.map((f) => f.pathname));
  return [...plain, ...whole.filter((g) => !taken.has(g.pathname)).map(({ parts, ...f }) => f)];
}

/** Part sets that never became complete (an upload that stopped half way). */
export async function listIncomplete() {
  return groups(await rawList()).incomplete.map(({ parts, ...f }) => f);
}

async function wholeSet(pathname) {
  const g = groups(await rawList());
  return g.whole.find((x) => x.pathname === pathname) || null;
}

/** {size, contentType} or null. Does not download the file. */
export async function stat(pathname) {
  const one = await rawStat(pathname);
  if (one) return one;
  const set = await wholeSet(pathname);
  return set ? { size: set.size, contentType: typeFor(pathname) } : null;
}

// one stream over the pieces [start, end] of the parts, in order
function joined(parts, start, end) {
  const segs = [];
  let at = 0;
  for (const p of parts) {
    const first = at;
    const last = at + p.size - 1;
    at += p.size;
    if (last < start || first > end) continue;
    const from = Math.max(start, first) - first;
    const to = Math.min(end, last) - first;
    segs.push({ pathname: p.pathname, range: from === 0 && to === p.size - 1 ? undefined : { start: from, end: to } });
  }
  let k = 0;
  let reader = null;
  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (k >= segs.length) return controller.close();
          const r = await rawRead(segs[k].pathname, segs[k].range);
          k++;
          if (!r) return controller.error(new Error('a part of the file is missing'));
          reader = r.stream.getReader();
        }
        const { done, value } = await reader.read();
        if (done) { reader = null; continue; }
        return controller.enqueue(value);
      }
    },
    cancel() { return reader?.cancel().catch(() => {}); },
  });
}

/**
 * {stream, size, contentType, partial?} or null. range = { start, end } (inclusive) asks for a piece of the file;
 * partial is true only when the store really answered with that piece, so a caller never labels a full body 206.
 */
export async function read(pathname, range) {
  if (await rawStat(pathname)) return rawRead(pathname, range);
  const set = await wholeSet(pathname);
  if (!set) return null;
  const start = range ? Math.max(0, Math.min(range.start, set.size - 1)) : 0;
  const end = range ? Math.max(start, Math.min(range.end ?? set.size - 1, set.size - 1)) : set.size - 1;
  return {
    stream: joined(set.parts, start, end), size: end - start + 1, contentType: typeFor(pathname),
    partial: Boolean(range), total: set.size, start, end,
  };
}

/**
 * Short-lived addresses the Kindle can download each file from directly at the outside storage, in order:
 * { "<pathname>": [{ url, size }, ...] } (one entry for a plain file, one per part for a file kept in parts).
 * Empty when the files live in Vercel Blob or the local folder; a file whose addresses could not be made is left out
 * (the Kindle then downloads it through the website as before).
 */
export async function directLinks(pathnames, seconds = 4 * 3600) {
  const out = {};
  const store = ext();
  if (!store || typeof store.signedDownload !== 'function' || pathnames.length === 0) return out;
  const { plain, whole } = groups(await rawList());
  const plainBy = new Map(plain.map((f) => [f.pathname, f]));
  const wholeBy = new Map(whole.map((g) => [g.pathname, g]));
  await Promise.all(pathnames.map(async (p) => {
    const pieces = plainBy.has(p) ? [plainBy.get(p)] : wholeBy.get(p)?.parts;
    if (!pieces) return;
    try {
      out[p] = await Promise.all(pieces.map(async (x) => ({ url: await store.signedDownload(prefix(), x.pathname, seconds), size: x.size })));
    } catch { /* this one goes through the website */ }
  }));
  return out;
}

/** Delete a file; for a file kept in parts, every part (also the parts of an upload that was never finished). */
export async function remove(pathname) {
  const g = groups(await rawList());
  const mine = [...g.whole, ...g.incomplete].filter((x) => x.pathname === pathname).flatMap((x) => x.parts);
  if (!mine.length) return rawRemove(pathname);
  for (const p of mine) await rawRemove(p.pathname);
}

/** Rename a file (the caller has checked that the new name is free); every part of it moves. */
export async function rename(from, to) {
  const set = await wholeSet(from);
  if (!set) return rawRename(from, to);
  for (const p of set.parts) await rawRename(p.pathname, partName(to, p.n, set.parts.length));
}

/** Local mode only: write an uploaded file. Refuses to overwrite. */
export async function writeLocal(pathname, webStream) {
  if (!isLocal()) throw new Error('local writes are disabled');
  const dest = path.join(LOCAL_DIR, prefix(), pathname);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const { createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  // a cancelled or broken upload never leaves half a file: write next to it, then rename when complete
  if (await fs.stat(dest).catch(() => null)) throw Object.assign(new Error('EEXIST: file already exists'), { code: 'EEXIST' });
  const temp = `${dest}.uploading-${process.pid}-${Date.now()}`;
  try {
    await pipeline(Readable.fromWeb(webStream), createWriteStream(temp, { flags: 'wx' }));
    await fs.link(temp, dest); // fails if the name was taken meanwhile: never replaces a file
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Small JSON documents (settings, Kindle status). Stored as config/<name>.json.
// ---------------------------------------------------------------------------
const CONFIG_NAME = /^[a-z][a-z0-9-]{0,30}$/;

export async function readJson(name) {
  if (!CONFIG_NAME.test(name)) throw new Error('bad config name');
  if (isLocal()) {
    try {
      return JSON.parse(await fs.readFile(path.join(LOCAL_DIR, prefix(), 'config', `${name}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
  if (ext()) {
    try { const t = await ext().getText(prefix(), `config/${name}.json`); return t ? JSON.parse(t) : null; } catch { return null; }
  }
  const { get } = await blobSdk();
  const r = await get(`${prefix()}config/${name}.json`, { access: 'private', useCache: false });
  if (!r || r.statusCode !== 200) return null;
  try {
    return JSON.parse(await new Response(r.stream).text());
  } catch {
    return null;
  }
}

export async function writeJson(name, data) {
  if (!CONFIG_NAME.test(name)) throw new Error('bad config name');
  const text = JSON.stringify(data, null, 2);
  if (isLocal()) {
    await fs.mkdir(path.join(LOCAL_DIR, prefix(), 'config'), { recursive: true });
    await fs.writeFile(path.join(LOCAL_DIR, prefix(), 'config', `${name}.json`), text);
    return;
  }
  if (ext()) return ext().putText(prefix(), `config/${name}.json`, text);
  const { put } = await blobSdk();
  await put(`${prefix()}config/${name}.json`, text, {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
}

// ---------------------------------------------------------------------------
// Documents that belong to the site, not to one visitor (open mode): device keys, pairing codes, rate counters.
// Stored as system/<kind>/<id>.json. Only this file touches them.
// ---------------------------------------------------------------------------
const SYS_NAME = /^(devices|pair|rate|spaces)\/[A-Za-z0-9_-]{1,100}$/;

export async function readSys(name) {
  if (!SYS_NAME.test(name)) throw new Error('bad system name');
  if (isLocal()) {
    try {
      return JSON.parse(await fs.readFile(path.join(LOCAL_DIR, 'system', `${name}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
  if (ext()) {
    try { const t = await ext().getText('', `system/${name}.json`); return t ? JSON.parse(t) : null; } catch { return null; }
  }
  const { get } = await blobSdk();
  const r = await get(`system/${name}.json`, { access: 'private', useCache: false }).catch(() => null);
  if (!r || r.statusCode !== 200) return null;
  try {
    return JSON.parse(await new Response(r.stream).text());
  } catch {
    return null;
  }
}

export async function writeSys(name, data) {
  if (!SYS_NAME.test(name)) throw new Error('bad system name');
  const text = JSON.stringify(data);
  if (isLocal()) {
    const file = path.join(LOCAL_DIR, 'system', `${name}.json`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
    return;
  }
  if (ext()) return ext().putText('', `system/${name}.json`, text);
  const { put } = await blobSdk();
  await put(`system/${name}.json`, text, { access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
}

export async function removeSys(name) {
  if (!SYS_NAME.test(name)) throw new Error('bad system name');
  if (isLocal()) {
    await fs.unlink(path.join(LOCAL_DIR, 'system', `${name}.json`)).catch(() => {});
    return;
  }
  if (ext()) return ext().remove('', `system/${name}.json`).catch(() => {});
  const { del } = await blobSdk();
  await del(`system/${name}.json`).catch(() => {});
}
