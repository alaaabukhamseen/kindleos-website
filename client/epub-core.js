// Reading and changing an EPUB's title and author before it is sent (the Kindle's library shows these).
// An EPUB is a ZIP: the book's details are in its OPF file (found through META-INF/container.xml). Only that one file
// is replaced; every other file is copied byte for byte. Pure functions: the browser and the Node tests use them.
import { crc32 } from './comic-core.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** The entries of a ZIP: [{ name, method, crc, compSize, size, data (the compressed bytes) }], in order. */
export function readZip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a ZIP file');
  const count = u16(b, eocd + 10);
  let at = u32(b, eocd + 16);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (u32(b, at) !== 0x02014b50) throw new Error('damaged ZIP file');
    const method = u16(b, at + 10);
    const crc = u32(b, at + 16);
    const compSize = u32(b, at + 20);
    const size = u32(b, at + 24);
    const nameLen = u16(b, at + 28);
    const extraLen = u16(b, at + 30);
    const commentLen = u16(b, at + 32);
    const local = u32(b, at + 42);
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLen));
    if (u32(b, local) !== 0x04034b50) throw new Error('damaged ZIP file');
    const dataAt = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    out.push({ name, method, crc, compSize, size, data: b.subarray(dataAt, dataAt + compSize) });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function inflateRaw(data) {
  const s = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function deflateRaw(data) {
  const s = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** The plain bytes of one entry. */
export async function entryBytes(e) {
  if (e.method === 0) return e.data;
  if (e.method === 8) return inflateRaw(e.data);
  throw new Error('unsupported compression in the EPUB');
}

/** A ZIP from entries (compressed bytes are kept as they are). Returns a list of pieces for a Blob. */
export function writeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nm = new TextEncoder().encode(e.name);
    const flag = /[^\x00-\x7f]/.test(e.name) ? 0x800 : 0; // UTF-8 names
    const local = new Uint8Array(30 + nm.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, flag, true); lv.setUint16(8, e.method, true);
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true);
    lv.setUint32(14, e.crc, true); lv.setUint32(18, e.data.length, true); lv.setUint32(22, e.size, true);
    lv.setUint16(26, nm.length, true); lv.setUint16(28, 0, true);
    local.set(nm, 30);
    const cd = new Uint8Array(46 + nm.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, flag, true);
    cv.setUint16(10, e.method, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
    cv.setUint32(16, e.crc, true); cv.setUint32(20, e.data.length, true); cv.setUint32(24, e.size, true);
    cv.setUint16(28, nm.length, true); cv.setUint32(42, offset, true);
    cd.set(nm, 46);
    parts.push(local, e.data);
    central.push(cd);
    offset += local.length + e.data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  return [...parts, ...central, end];
}

const unescapeXml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TITLE = /(<dc:title\b[^>]*>)([\s\S]*?)(<\/dc:title>)/i;
const CREATOR = /(<dc:creator\b[^>]*>)([\s\S]*?)(<\/dc:creator>)/i;

async function findOpf(entries) {
  const container = entries.find((e) => e.name === 'META-INF/container.xml');
  if (!container) throw new Error('not an EPUB (no container.xml)');
  const xml = new TextDecoder().decode(await entryBytes(container));
  const path = /full-path\s*=\s*["']([^"']+)["']/i.exec(xml)?.[1];
  const opf = path && entries.find((e) => e.name === path);
  if (!opf) throw new Error('not an EPUB (no OPF file)');
  return opf;
}

/** { title, author } of an EPUB (empty strings when missing). */
export async function readEpubMeta(buf) {
  const entries = readZip(buf);
  const opf = new TextDecoder().decode(await entryBytes(await findOpf(entries)));
  return {
    title: unescapeXml(TITLE.exec(opf)?.[2] || '').trim(),
    author: unescapeXml(CREATOR.exec(opf)?.[2] || '').trim(),
  };
}

/** The OPF text with a new title and author (an author is added when the book had none). */
export function setOpfMeta(opf, { title, author }) {
  let out = opf;
  if (title != null && title !== '') {
    out = TITLE.test(out) ? out.replace(TITLE, (_, a, __, c) => a + escapeXml(title) + c)
      : out.replace(/<\/metadata>/i, `<dc:title>${escapeXml(title)}</dc:title></metadata>`);
  }
  if (author != null && author !== '') {
    out = CREATOR.test(out) ? out.replace(CREATOR, (_, a, __, c) => a + escapeXml(author) + c)
      : out.replace(/<\/metadata>/i, `<dc:creator>${escapeXml(author)}</dc:creator></metadata>`);
  }
  return out;
}

/** A new EPUB (pieces for a Blob) with the given title and author. Everything else is unchanged. */
export async function setEpubMeta(buf, meta) {
  const entries = readZip(buf);
  const opfEntry = await findOpf(entries);
  const opf = new TextDecoder().decode(await entryBytes(opfEntry));
  const bytes = new TextEncoder().encode(setOpfMeta(opf, meta));
  const data = await deflateRaw(bytes);
  const replaced = { name: opfEntry.name, method: 8, crc: crc32(bytes), size: bytes.length, data };
  return writeZip(entries.map((e) => (e === opfEntry ? replaced : e)));
}

/** A file name from what was typed: no slashes or control characters, extension kept. */
export function cleanName(typed, originalName) {
  const ext = /\.[^.]+$/.exec(originalName)?.[0] || '';
  let base = String(typed ?? '').replace(/[\/\\\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (ext && base.toLowerCase().endsWith(ext.toLowerCase())) base = base.slice(0, -ext.length).trim();
  if (!base) return originalName;
  const bytes = (s) => new TextEncoder().encode(s).length;
  const letters = Array.from(base).slice(0, 180);
  while (letters.length > 1 && bytes(letters.join('') + ext) > 190) letters.pop();
  return letters.join('') + ext;
}
