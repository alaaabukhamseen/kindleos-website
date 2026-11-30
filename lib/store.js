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
  const { list: blobList } = await blobSdk();
  const out = [];
  let cursor;
  do {
    const page = await blobList({ limit: 1000, cursor });
    for (const b of page.blobs) out.push({ pathname: b.pathname, size: b.size, uploadedAt: new Date(b.uploadedAt) });
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/** {size, contentType} or null. Does not download the file. */
export async function stat(pathname) {
  if (isLocal()) {
    const st = await fs.stat(path.join(LOCAL_DIR, pathname)).catch(() => null);
    return st?.isFile() ? { size: st.size, contentType: typeFor(pathname) } : null;
  }
  const { head, BlobNotFoundError } = await blobSdk();
  try {
    const b = await head(pathname);
    return { size: b.size, contentType: typeFor(pathname) };
  } catch (e) {
    if (e instanceof BlobNotFoundError) return null;
    throw e;
  }
}

/** {stream, size, contentType} or null */
export async function read(pathname) {
  if (isLocal()) {
    const s = await stat(pathname);
    if (!s) return null;
    return { ...s, stream: Readable.toWeb(createReadStream(path.join(LOCAL_DIR, pathname))) };
  }
  const { get } = await blobSdk();
  const r = await get(pathname, { access: 'private' });
  if (!r || r.statusCode !== 200) return null;
  return { stream: r.stream, size: r.blob.size, contentType: typeFor(pathname) };
}

export async function remove(pathname) {
  if (isLocal()) {
    await fs.unlink(path.join(LOCAL_DIR, pathname)).catch(() => {});
    return;
  }
  const { del } = await blobSdk();
  await del(pathname);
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
