// A big file kept in parts looks like ONE file everywhere (list, stat, read with Range, rename, delete).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kos-parts-'));
process.env.KINDLEOS_LOCAL = '1';
process.env.KINDLEOS_DATA = dir;
const store = await import('./lib/store.js');
const { sweepPending } = await import('./lib/sweep.js');

const whole = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
const put = async (name, buf) => { await fs.mkdir(path.join(dir, 'books'), { recursive: true }); await fs.writeFile(path.join(dir, 'books', name), buf); };
const cut = async (base, sizes) => {
  let at = 0;
  for (let i = 0; i < sizes.length; i++) { await put(store.partName(base, i + 1, sizes.length), whole.subarray(at, at + sizes[i])); at += sizes[i]; }
};
const text = async (r) => Buffer.from(await new Response(r.stream).arrayBuffer());

test('parts are named and read back', () => {
  assert.equal(store.partName('books/a.azw3', 2, 12), 'books/a.azw3.kos-part-0002-of-0012');
  assert.deepEqual(store.parsePart('a.azw3.kos-part-0002-of-0012'), { base: 'a.azw3', n: 2, of: 12 });
  assert.equal(store.parsePart('a.azw3'), null);
});

test('a complete set is one file with the total size', async () => {
  await cut('big.azw3', [400, 400, 200]);
  const files = await store.list();
  assert.deepEqual(files.map((f) => [f.pathname, f.size]), [['books/big.azw3', 1000]]);
  assert.equal((await store.stat('books/big.azw3')).size, 1000);
});

test('reading joins the parts, also with a Range that crosses parts', async () => {
  assert.deepEqual(await text(await store.read('books/big.azw3')), whole);
  const r = await store.read('books/big.azw3', { start: 350, end: 850 });
  assert.equal(r.partial, true);
  assert.equal(r.size, 501);
  assert.deepEqual(await text(r), whole.subarray(350, 851));
  assert.deepEqual(await text(await store.read('books/big.azw3', { start: 990, end: 5000 })), whole.subarray(990));
});

test('a set with a missing part is not a file yet, and is cleaned up when old', async () => {
  await fs.rm(path.join(dir, 'books', 'big.azw3.kos-part-0002-of-0003'));
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.stat('books/big.azw3'), null);
  assert.equal((await store.listIncomplete()).length, 1);
  assert.equal(await sweepPending(Date.now() + 2 * 86400000), 1);
  assert.equal((await store.listRaw()).length, 0);
});

test('rename moves every part; remove deletes every part', async () => {
  await cut('book.azw3', [500, 500]);
  await store.rename('books/book.azw3', 'books/new.azw3');
  assert.deepEqual((await store.list()).map((f) => f.pathname), ['books/new.azw3']);
  assert.deepEqual(await text(await store.read('books/new.azw3')), whole);
  await store.remove('books/new.azw3');
  assert.equal((await store.listRaw()).length, 0);
});

test('an ordinary file is untouched, and a big file is not swept for its total size', async () => {
  await put('plain.epub', whole);
  await cut('huge.azw3', [300, 300, 400]);
  assert.deepEqual((await store.list()).map((f) => f.pathname).sort(), ['books/huge.azw3', 'books/plain.epub']);
  assert.equal(await sweepPending(), 0);
  assert.equal((await store.list()).length, 2);
});
