// The picture-book converter (client/comic-core.js): reading a Kindle book's pictures in order, the 16-gray PNG
// writer and the ZIP writer. The browser part (decoding pictures) is checked in a real browser separately.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  palmdoc, readKindlePictures, toGray16, fitScreen, encodeGray16Png, zipStored, crc32, comicName, maybeComic, pageName,
} from './client/comic-core.js';

// PalmDoc "compression" that only uses literals (enough to test the reader), plus one real back-reference test below
function palmLiteral(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i];
    if (c === 0 || (c >= 9 && c <= 0x7f)) { out.push(c); i++; continue; }
    const n = Math.min(8, bytes.length - i);
    out.push(n, ...bytes.subarray(i, i + n));
    i += n;
  }
  return Uint8Array.from(out);
}

const fakePng = (tag) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode('picture ' + tag), ...new Uint8Array(2000).fill(tag)]);

/** A small Kindle book: record 0 (headers), text records, then the pictures. */
function makeBook({ html, pictures, compression = 2, drm = 0, kf8 = true }) {
  const text = new TextEncoder().encode(html);
  const textRecs = [];
  for (let i = 0; i < text.length; i += 4096) {
    const t = text.subarray(i, i + 4096);
    textRecs.push(compression === 2 ? palmLiteral(t) : t);
  }
  const r0 = new Uint8Array(16 + 0xe8);
  const v = new DataView(r0.buffer);
  v.setUint16(0, compression); v.setUint32(4, text.length); v.setUint16(8, textRecs.length); v.setUint16(12, drm);
  r0.set(new TextEncoder().encode('MOBI'), 16);
  v.setUint32(20, 0xe8); v.setUint32(24, 2); v.setUint32(36, kf8 ? 8 : 6);
  v.setUint32(108, 1 + textRecs.length); // first picture record
  v.setUint16(16 + 0xe2, 0); // no trailing entries
  const recs = [r0, ...textRecs, ...pictures];
  const head = new Uint8Array(78 + 8 * recs.length + 2);
  head.set(new TextEncoder().encode('BOOKMOBI'), 60);
  const hv = new DataView(head.buffer);
  hv.setUint16(76, recs.length);
  let at = head.length;
  recs.forEach((r, i) => { hv.setUint32(78 + 8 * i, at); at += r.length; });
  const out = new Uint8Array(at);
  out.set(head);
  at = head.length;
  for (const r of recs) { out.set(r, at); at += r.length; }
  return out;
}
const embed = (n) => `kindle:embed:${n.toString(32).toUpperCase().padStart(4, '0')}`;
const pageHtml = (order) => order.map((n) => `<div><img src="${embed(n)}?mime=image/png"/></div>`).join('');

test('names', () => {
  assert.equal(comicName('Monster 1-20 - bundle [الأرشيف].azw3'), 'Monster 1-20 - bundle [الأرشيف].cbz');
  assert.equal(comicName('a.MOBI'), 'a.cbz');
  assert.equal(maybeComic('x.azw3') && maybeComic('x.mobi') && maybeComic('x.azw'), true);
  assert.equal(maybeComic('x.epub') || maybeComic('x.cbz') || maybeComic('x.pdf'), false);
  assert.equal(pageName(0, 521), '0001.png');
  assert.equal(pageName(9999, 12000), '10000.png');
});

test('palmdoc: literals, escapes, space pairs and back-references', () => {
  // "abcabcabc": "abc" then a back-reference of distance 3, length 6 -> 0x80 | (3 << 3) | (6 - 3)
  const pair = 0x8000 | (3 << 3) | (6 - 3);
  assert.equal(new TextDecoder().decode(palmdoc(Uint8Array.from([0x61, 0x62, 0x63, pair >> 8, pair & 0xff]))), 'abcabcabc');
  assert.equal(new TextDecoder().decode(palmdoc(Uint8Array.from([0x41, 0xe1]))), 'A a'); // 0xe1 = space + 'a'
  assert.deepEqual([...palmdoc(Uint8Array.from([2, 0xff, 0x80]))], [0xff, 0x80]);
});

test('a picture book: pictures come in reading order, not storage order', () => {
  const pictures = Array.from({ length: 12 }, (_, i) => fakePng(i + 1));
  const order = [3, 1, 2, 12, 4, 5, 6, 7, 8, 9, 10, 11]; // as the book shows them
  for (const compression of [1, 2]) {
    const r = readKindlePictures(makeBook({ html: pageHtml(order), pictures, compression }));
    assert.ok(r.pages, JSON.stringify(r.skip));
    assert.equal(r.pages.length, 12);
    assert.deepEqual(r.pages.map((p) => p[p.length - 1]), order, 'compression ' + compression);
  }
  // an older MOBI says recindex
  const old = readKindlePictures(makeBook({ html: order.map((n) => `<img recindex="${String(n).padStart(5, '0')}">`).join(''), pictures, kf8: false }));
  assert.deepEqual(old.pages.map((p) => p[p.length - 1]), order);
  // a picture shown twice (a repeated cover) is kept once
  assert.equal(readKindlePictures(makeBook({ html: pageHtml([1, ...order]), pictures })).pages.length, 12);
});

test('anything else is left alone', () => {
  const pictures = Array.from({ length: 12 }, (_, i) => fakePng(i + 1));
  assert.match(readKindlePictures(makeBook({ html: pageHtml([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]), pictures, drm: 2 })).skip, /DRM/);
  const novel = '<p>' + 'It was a dark and stormy night. '.repeat(20000) + '</p>' + pageHtml([1]);
  assert.match(readKindlePictures(makeBook({ html: novel, pictures: [fakePng(1)] })).skip, /picture book/);
  assert.match(readKindlePictures(new TextEncoder().encode('PK not a kindle book at all'.padEnd(200))).skip, /not a Kindle book/);
  assert.match(readKindlePictures(makeBook({ html: pageHtml([1]), pictures: [fakePng(1)], compression: 17480 })).skip, /compression/);
  // damaged: record offsets past the end
  const bad = makeBook({ html: pageHtml([1, 2]), pictures: [fakePng(1), fakePng(2)] });
  new DataView(bad.buffer).setUint32(78 + 8, 999999999);
  assert.match(readKindlePictures(bad).skip, /damaged/);
});

test('gray levels and screen fit', () => {
  const px = Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255, 0, 0, 0, 0]); // black, white, mid, see-through
  assert.deepEqual([...toGray16(px, 4, 1)], [0, 15, 8, 15]);
  assert.deepEqual(fitScreen(840, 1206), { width: 840, height: 1206 }, 'smaller pages are not blown up');
  assert.deepEqual(fitScreen(2144, 2896), { width: 1072, height: 1448 });
  assert.deepEqual(fitScreen(3000, 1000), { width: 1072, height: 357 });
});

// reads our PNG back with nothing but zlib: the bytes must give the same gray levels
function readPng(png) {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  let w, h, idat = [];
  for (;;) {
    const len = v.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    assert.equal(v.getUint32(at + 8 + len), crc32(png.subarray(at + 4, at + 8 + len)), type + ' checksum');
    if (type === 'IHDR') { w = v.getUint32(at + 8); h = v.getUint32(at + 12); assert.equal(png[at + 16], 4); assert.equal(png[at + 17], 0); }
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const rb = Math.ceil(w / 2);
  const levels = new Uint8Array(w * h);
  let prev = new Uint8Array(rb);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (rb + 1)];
    const row = Uint8Array.from(raw.subarray(y * (rb + 1) + 1, (y + 1) * (rb + 1)));
    for (let i = 0; i < rb; i++) {
      if (f === 1) row[i] = (row[i] + (i ? row[i - 1] : 0)) & 0xff;
      else if (f === 2) row[i] = (row[i] + prev[i]) & 0xff;
      else assert.equal(f, 0);
    }
    for (let x = 0; x < w; x++) levels[y * w + x] = x & 1 ? row[x >> 1] & 15 : row[x >> 1] >> 4;
    prev = row;
  }
  return { w, h, levels };
}

test('the 16-gray PNG reads back exactly (odd width too)', async () => {
  for (const [w, h] of [[7, 5], [64, 40], [1, 1]]) {
    const levels = Uint8Array.from({ length: w * h }, (_, i) => (i * 7 + (i % w) * 3) % 16);
    const back = readPng(await encodeGray16Png(levels, w, h));
    assert.deepEqual([back.w, back.h], [w, h]);
    assert.deepEqual([...back.levels], [...levels]);
  }
});

test('the ZIP opens with a standard tool and has the pages in order', async () => {
  const pages = [];
  for (let i = 0; i < 3; i++) pages.push({ name: pageName(i, 3), data: await encodeGray16Png(new Uint8Array(16).fill(i * 5), 4, 4) });
  const zip = Buffer.concat(zipStored(pages));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kos-cbz-')), 'x.cbz');
  fs.writeFileSync(file, zip);
  const said = execFileSync('python3', ['-I', '-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip(), z.namelist())', file]).toString();
  assert.equal(said.trim(), "None ['0001.png', '0002.png', '0003.png']");
  fs.rmSync(path.dirname(file), { recursive: true });
});

// your own big test book, when it is on this computer (not in the repository)
const BIG = path.join(os.homedir(), 'Downloads', 'Monster 1-20 - bundle [الأرشيف].azw3');
test('the real 673 MB test book: 521 pictures found', { skip: !fs.existsSync(BIG) && 'test book not on this computer' }, () => {
  const r = readKindlePictures(fs.readFileSync(BIG));
  assert.equal(r.pages?.length, 521);
  assert.equal(r.pages.every((p) => p[0] === 0x89 && p[1] === 0x50), true);
});
