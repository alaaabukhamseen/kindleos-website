// Turning a picture book (manga or comic sent as a Kindle .azw3 / .mobi / .azw) into a small CBZ the Kindle opens
// instantly: the pictures in reading order, each turned into a 16-gray PNG no bigger than the screen.
// KOReader's ebook reader handles a big picture .azw3 badly (a 673 MB book took minutes and never opened on a
// Paperwhite 4); as a CBZ it opens one page at a time, and it is about 5 times smaller to upload and download.
// Pure functions (no DOM), so Node tests run them too. Decoding the pictures is left to the caller (the browser).

export const SCREEN = { width: 1072, height: 1448 };
const COMPRESS_NONE = 1;
const COMPRESS_PALMDOC = 2;

/** "Big Book.azw3" -> "Big Book.cbz" */
export const comicName = (name) => name.replace(/\.(azw3|azw|mobi)$/i, '') + '.cbz';
/** Only these may be picture books we can turn into a CBZ. */
export const maybeComic = (name) => /\.(azw3|azw|mobi)$/i.test(name);

const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);

/** PalmDoc (LZ77-style) decompression of one text record. */
export function palmdoc(data) {
  const out = [];
  let i = 0;
  while (i < data.length) {
    const c = data[i++];
    if (c === 0 || (c >= 9 && c <= 0x7f)) out.push(c);
    else if (c >= 1 && c <= 8) { for (let k = 0; k < c && i < data.length; k++) out.push(data[i++]); }
    else if (c >= 0xc0) out.push(0x20, c ^ 0x80);
    else {
      if (i >= data.length) break;
      const pair = (c << 8) | data[i++];
      const dist = (pair >> 3) & 0x7ff;
      const n = (pair & 7) + 3;
      for (let k = 0; k < n; k++) {
        if (dist < 1 || dist > out.length) break;
        out.push(out[out.length - dist]);
      }
    }
  }
  return Uint8Array.from(out);
}

// bytes at the end of a text record that are not text (their presence is flagged in the MOBI header)
function trailingSize(rec, flags) {
  let size = 0;
  for (let bit = 15; bit > 0; bit--) {
    if (!(flags & (1 << bit))) continue;
    let v = 0;
    let shift = 0;
    const pos = rec.length - size - 1;
    for (let k = 0; k < 4 && pos - k >= 0; k++) {
      const b = rec[pos - k];
      v |= (b & 0x7f) << shift;
      shift += 7;
      if (b & 0x80) break;
    }
    size += v;
  }
  if (flags & 1) size += (rec[rec.length - size - 1] & 3) + 1;
  return Math.min(size, rec.length);
}

const IMAGE_MAGIC = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38]]; // PNG, JPEG, GIF
const isImage = (r) => IMAGE_MAGIC.some((m) => m.every((x, i) => r[i] === x));

/**
 * The pictures of a Kindle book in reading order, when it is a picture book:
 *   { pages: [Uint8Array, ...] }            - a picture book we can convert
 *   { skip: "why" }                         - anything else (a normal book, DRM, a format we do not read)
 */
export function readKindlePictures(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b.length < 78 + 8 || String.fromCharCode(...b.subarray(60, 68)) !== 'BOOKMOBI') return { skip: 'not a Kindle book' };
  const n = u16(b, 76);
  if (n < 3 || 78 + 8 * n > b.length) return { skip: 'damaged file' };
  const offs = [];
  for (let i = 0; i < n; i++) offs.push(u32(b, 78 + 8 * i));
  offs.push(b.length);
  for (let i = 0; i < n; i++) if (offs[i] > offs[i + 1] || offs[i + 1] > b.length) return { skip: 'damaged file' };
  const rec = (i) => b.subarray(offs[i], offs[i + 1]);
  const r0 = rec(0);
  if (r0.length < 116 || String.fromCharCode(...r0.subarray(16, 20)) !== 'MOBI') return { skip: 'not a Kindle book' };
  const compression = u16(r0, 0);
  if (u16(r0, 12) !== 0) return { skip: 'the book is locked (DRM)' };
  if (compression !== COMPRESS_NONE && compression !== COMPRESS_PALMDOC) return { skip: 'text compression this site does not read' };
  const textCount = u16(r0, 8);
  const headerLen = u32(r0, 20);
  const firstImage = u32(r0, 108);
  const flags = headerLen >= 0xe4 && r0.length >= 16 + 0xe4 ? u16(r0, 16 + 0xe2) : 0;
  if (textCount < 1 || textCount >= n || firstImage <= textCount || firstImage >= n) return { skip: 'no pictures' };
  // the text, to find the pictures in the order they are shown
  const parts = [];
  let len = 0;
  for (let i = 1; i <= textCount; i++) {
    const r = rec(i);
    const body = r.subarray(0, r.length - trailingSize(r, flags));
    const t = compression === COMPRESS_PALMDOC ? palmdoc(body) : body;
    parts.push(t);
    len += t.length;
  }
  const text = new Uint8Array(len);
  let at = 0;
  for (const t of parts) { text.set(t, at); at += t.length; }
  const s = new TextDecoder('latin1').decode(text);
  // KF8 (.azw3) says kindle:embed:XXXX (base 32, from 1); older MOBI says recindex="00001" (from 1)
  const refs = [];
  for (const m of s.matchAll(/kindle:embed:([0-9A-V]{4})/g)) refs.push(parseInt(m[1], 32));
  if (!refs.length) for (const m of s.matchAll(/recindex=["']?(\d{1,5})/gi)) refs.push(Number(m[1]));
  const seen = new Set();
  const pages = [];
  for (const r of refs) {
    const idx = firstImage + r - 1;
    if (seen.has(idx) || r < 1 || idx >= n) continue;
    seen.add(idx);
    const p = rec(idx);
    if (isImage(p)) pages.push(p);
  }
  // a picture book: many pictures, and they are nearly the whole book
  const pictureBytes = pages.reduce((x, p) => x + p.length, 0);
  const words = s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().length;
  if (pages.length < 10) return { skip: 'not a picture book' };
  if (pictureBytes < 0.8 * b.length || words > pages.length * 400) return { skip: 'not a picture book' };
  return { pages };
}

/**
 * RGBA pixels -> one gray level 0..15 per pixel (the Paperwhite shows 16 grays).
 */
export function toGray16(rgba, width, height) {
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    const a = rgba[i + 3] / 255;
    const y = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a); // see-through = white
    out[j] = Math.min(15, Math.round(y / 17));
  }
  return out;
}

/** Fits (w, h) inside the screen without making it bigger. */
export function fitScreen(w, h) {
  const k = Math.min(1, SCREEN.width / w, SCREEN.height / h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

// CRC-32 (PNG chunks and ZIP entries)
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(data, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function zlib(data) {
  const s = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** A 4-bit grayscale PNG from gray levels 0..15 (one byte each). */
export async function encodeGray16Png(levels, width, height) {
  const rowBytes = Math.ceil(width / 2);
  const raw = new Uint8Array((rowBytes + 1) * height);
  let prev = new Uint8Array(rowBytes);
  const cur = new Uint8Array(rowBytes);
  const sub = new Uint8Array(rowBytes);
  const up = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    cur.fill(0);
    const row = y * width;
    for (let x = 0; x < width; x++) cur[x >> 1] |= (x & 1) ? levels[row + x] : levels[row + x] << 4;
    // pick the filter that gives the smallest numbers (the usual PNG rule of thumb)
    let sNone = 0, sSub = 0, sUp = 0;
    for (let i = 0; i < rowBytes; i++) {
      sub[i] = (cur[i] - (i ? cur[i - 1] : 0)) & 0xff;
      up[i] = (cur[i] - prev[i]) & 0xff;
      sNone += cur[i] < 128 ? cur[i] : 256 - cur[i];
      sSub += sub[i] < 128 ? sub[i] : 256 - sub[i];
      sUp += up[i] < 128 ? up[i] : 256 - up[i];
    }
    const o = y * (rowBytes + 1);
    if (sUp <= sSub && sUp <= sNone && y > 0) { raw[o] = 2; raw.set(up, o + 1); }
    else if (sSub <= sNone) { raw[o] = 1; raw.set(sub, o + 1); }
    else { raw[o] = 0; raw.set(cur, o + 1); }
    prev = Uint8Array.from(cur);
  }
  const idat = await zlib(raw);
  const chunk = (type, body) => {
    const out = new Uint8Array(12 + body.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr.set([4, 0, 0, 0, 0], 8); // 4 bits, grayscale, deflate, no filter method, no interlace
  return concat([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array(0))]);
}

function concat(list) {
  const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of list) { out.set(x, at); at += x.length; }
  return out;
}

/**
 * A ZIP with the files stored as they are (PNG is compressed already), as a list of byte pieces (for a Blob).
 * entries: [{ name, data: Uint8Array }]. Names are plain ASCII (0001.png ...). Up to 4 GB in all.
 */
export function zipStored(entries) {
  const out = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nm = new TextEncoder().encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nm.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 10, true); lv.setUint16(6, 0, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true); // time 00:00:00, date 1980-01-01
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, nm.length, true); lv.setUint16(28, 0, true);
    local.set(nm, 30);
    const cd = new Uint8Array(46 + nm.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 10, true); cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nm.length, true); cv.setUint32(42, offset, true);
    cd.set(nm, 46);
    out.push(local, data);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  return [...out, ...central, end];
}

/** "0001.png" ... so the pages sort in reading order */
export const pageName = (i, count) => `${String(i + 1).padStart(Math.max(4, String(count).length), '0')}.png`;
