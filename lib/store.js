// One small interface over two backends:
//   - Vercel Blob (private store)  -> used on Vercel
//   - a local folder (.data/)      -> only when KINDLEOS_LOCAL=1, for testing on your PC
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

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

export async function list() {
  if (isLocal()) {
    const out = [];
    for (const shelf of await fs.readdir(LOCAL_DIR).catch(() => [])) {
      for (const name of await fs.readdir(path.join(LOCAL_DIR, shelf)).catch(() => [])) {
        const st = await fs.stat(path.join(LOCAL_DIR, shelf, name));
        if (st.isFile()) out.push({ pathname: `${shelf}/${name}`, size: st.size, uploadedAt: st.mtime });
      }
    }
    return out;
  }
  const { list: blobList } = await sdk();
  const out = [];
  let cursor;
  do {
    const page = await blobList({ limit: 1000, cursor });
    for (const b of page.blobs) out.push({ pathname: b.pathname, size: b.size, uploadedAt: new Date(b.uploadedAt) });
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
export async function stat(pathname) {
  if (isLocal()) {
    const st = await fs.stat(path.join(LOCAL_DIR, pathname)).catch(() => null);
    return st?.isFile() ? { size: st.size, contentType: typeFor(pathname) } : null;
  }
  const b = await findBlob(pathname);
  return b ? { size: b.size, contentType: typeFor(pathname) } : null;
}

/**
 * {stream, size, contentType, partial?} or null. range = { start, end } (inclusive) asks for a piece of the file;
 * partial is true only when the store really answered with that piece, so a caller never labels a full body 206.
 */
export async function read(pathname, range) {
  if (isLocal()) {
    const s = await stat(pathname);
    if (!s) return null;
    if (range) {
      const start = Math.max(0, Math.min(range.start, s.size - 1));
      const end = Math.max(start, Math.min(range.end ?? s.size - 1, s.size - 1));
      return {
        ...s, size: end - start + 1, partial: true, total: s.size, start, end,
        stream: Readable.toWeb(createReadStream(path.join(LOCAL_DIR, pathname), { start, end })),
      };
    }
    return { ...s, stream: Readable.toWeb(createReadStream(path.join(LOCAL_DIR, pathname))), partial: false };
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

export async function remove(pathname) {
  if (isLocal()) {
    await fs.unlink(path.join(LOCAL_DIR, pathname)).catch(() => {});
    return;
  }
  const { del } = await blobSdk();
  await del(pathname);
}

/** Rename a file (the caller has checked that the new name is free). */
export async function rename(from, to) {
  if (isLocal()) {
    await fs.rename(path.join(LOCAL_DIR, from), path.join(LOCAL_DIR, to));
    return;
  }
  const b = await findBlob(from);
  if (!b) throw new Error('not found');
  const { rename: blobRename } = await sdk();
  await blobRename(b.url, to, { access: 'private' });
}

/** Local mode only: write an uploaded file. Refuses to overwrite. */
export async function writeLocal(pathname, webStream) {
  if (!isLocal()) throw new Error('local writes are disabled');
  const dest = path.join(LOCAL_DIR, pathname);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const { createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  await pipeline(Readable.fromWeb(webStream), createWriteStream(dest, { flags: 'wx' }));
}

// ---------------------------------------------------------------------------
// Small JSON documents (settings, Kindle status). Stored as config/<name>.json.
// ---------------------------------------------------------------------------
const CONFIG_NAME = /^[a-z][a-z0-9-]{0,30}$/;

export async function readJson(name) {
  if (!CONFIG_NAME.test(name)) throw new Error('bad config name');
  if (isLocal()) {
    try {
      return JSON.parse(await fs.readFile(path.join(LOCAL_DIR, 'config', `${name}.json`), 'utf8'));
    } catch {
      return null;
    }
  }
  const { get } = await blobSdk();
  const r = await get(`config/${name}.json`, { access: 'private', useCache: false });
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
    await fs.mkdir(path.join(LOCAL_DIR, 'config'), { recursive: true });
    await fs.writeFile(path.join(LOCAL_DIR, 'config', `${name}.json`), text);
    return;
  }
  const { put } = await blobSdk();
  await put(`config/${name}.json`, text, {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
}
