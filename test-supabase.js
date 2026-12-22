// Supabase Storage backend, against a pretend Supabase server written for this test (it follows the documented
// Storage REST API: bucket, list, upload, signed upload, download with Range, delete, move). It proves the site's side
// is consistent; a real Supabase project is the final check.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const KEY = 'service-role-key-for-the-test-0123456789';
const objects = new Map(); // key -> Buffer
const tokens = new Map(); // token -> key
let bucketMade = 0;

function multipartFile(buf, contentType) {
  const boundary = /boundary=(.+)$/.exec(contentType)[1];
  const text = buf.toString('latin1');
  for (const part of text.split('--' + boundary)) {
    const i = part.indexOf('\r\n\r\n');
    if (i < 0) continue;
    if (/name=""/.test(part.slice(0, i))) return Buffer.from(part.slice(i + 4).replace(/\r\n$/, ''), 'latin1');
  }
  return null;
}

const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const u = new URL(req.url, 'http://x');
  const send = (code, obj) => { const b = Buffer.from(obj === undefined ? '' : JSON.stringify(obj)); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': b.length }); res.end(b); };
  const p = u.pathname.replace('/storage/v1', '');
  const dec = (s) => s.split('/').map(decodeURIComponent).join('/');
  // the browser's signed upload carries a token instead of the service key
  const m = /^\/object\/upload\/sign\/[^/]+\/(.+)$/.exec(p);
  if (m && req.method === 'PUT') {
    const key = dec(m[1]);
    if (tokens.get(u.searchParams.get('token')) !== key) return send(401, { message: 'bad token' });
    if (objects.has(key)) return send(409, { message: 'The resource already exists' });
    objects.set(key, multipartFile(body, req.headers['content-type']));
    return send(200, { Key: key });
  }
  // a signed download address: the token stands in for the key, and Range works
  const dm = /^\/object\/sign\/[^/]+\/(.+)$/.exec(p);
  if (dm && req.method === 'GET') {
    const key = dec(dm[1]);
    if (tokens.get(u.searchParams.get('token')) !== 'get:' + key) return send(400, { error: 'InvalidJWT', message: 'bad token' });
    const data = objects.get(key);
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (r) {
      const piece = data.subarray(Number(r[1]), r[2] === '' ? data.length : Number(r[2]) + 1);
      res.writeHead(206, { 'Content-Range': `bytes ${r[1]}-${Number(r[1]) + piece.length - 1}/${data.length}`, 'Content-Length': piece.length });
      return res.end(piece);
    }
    res.writeHead(200, { 'Content-Length': data.length }); return res.end(data);
  }
  if (req.headers.authorization !== 'Bearer ' + KEY || req.headers.apikey !== KEY) return send(401, { message: 'no key' });
  let j = {};
  try { j = body.length && (req.headers['content-type'] || '').includes('json') ? JSON.parse(body) : {}; } catch { /* raw body */ }
  if (dm && req.method === 'POST') {
    const key = dec(dm[1]);
    if (!objects.has(key)) return send(400, { message: 'Object not found' });
    if (!(j.expiresIn > 0)) return send(400, { message: 'expiresIn is required' });
    const token = 'dl' + tokens.size;
    tokens.set(token, 'get:' + key);
    return send(200, { signedURL: `/object/sign/kindleos/${dm[1]}?token=${token}` });
  }
  if (p === '/bucket' && req.method === 'POST') { bucketMade++; return bucketMade === 1 ? send(200, { name: j.name }) : send(409, { message: 'The resource already exists' }); }
  if ((m && req.method === 'POST')) {
    const key = dec(m[1]);
    if (objects.has(key)) return send(409, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
    const token = 'tok' + tokens.size;
    tokens.set(token, key);
    return send(200, { url: `/object/upload/sign/kindleos/${m[1]}?token=${token}`, token });
  }
  const lm = /^\/object\/list\/([^/]+)$/.exec(p);
  if (lm && req.method === 'POST') {
    const prefix = j.prefix ? j.prefix + '/' : '';
    const seen = new Map();
    for (const [k, v] of objects) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const first = rest.split('/')[0];
      if (j.search && !first.includes(j.search)) continue;
      if (rest.includes('/')) seen.set(first, { name: first, id: null });
      else seen.set(first, { name: first, id: 'id-' + k, updated_at: new Date().toISOString(), metadata: { size: v.length } });
    }
    const all = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    return send(200, all.slice(j.offset || 0, (j.offset || 0) + (j.limit || 100)));
  }
  if (req.method === 'POST' && p.startsWith('/object/move')) {
    const from = j.sourceKey, to = j.destinationKey;
    if (!objects.has(from)) return send(404, { message: 'not found' });
    objects.set(to, objects.get(from)); objects.delete(from); return send(200, { message: 'Successfully moved' });
  }
  const om = /^\/object\/([^/]+)\/(.+)$/.exec(p);
  if (req.method === 'POST' && om && !p.startsWith('/object/authenticated')) {
    const key = dec(om[2]);
    if (objects.has(key) && req.headers['x-upsert'] !== 'true') return send(409, { message: 'The resource already exists' });
    objects.set(key, body); return send(200, { Key: key });
  }
  const gm = /^\/object\/authenticated\/([^/]+)\/(.+)$/.exec(p);
  if (req.method === 'GET' && gm) {
    const data = objects.get(dec(gm[2]));
    if (!data) return send(400, { message: 'Object not found' });
    const r = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (r) {
      const piece = data.subarray(Number(r[1]), Number(r[2]) + 1);
      res.writeHead(206, { 'Content-Range': `bytes ${r[1]}-${Number(r[1]) + piece.length - 1}/${data.length}`, 'Content-Length': piece.length });
      return res.end(piece);
    }
    res.writeHead(200, { 'Content-Length': data.length }); return res.end(data);
  }
  if (req.method === 'DELETE' && /^\/object\/[^/]+$/.test(p)) { for (const k of j.prefixes || []) objects.delete(k); return send(200, []); }
  send(404, { message: 'no such route ' + req.method + ' ' + p });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
process.env.SUPABASE_URL = `http://127.0.0.1:${fake.address().port}`;
process.env.SUPABASE_SERVICE_KEY = KEY;
delete process.env.KINDLEOS_LOCAL;
process.env.KINDLEOS_OPEN = '1';
process.env.KINDLEOS_SECRET = 'a'.repeat(40);
test.after(() => fake.close());

const store = await import('./lib/store.js');
const space = await import('./lib/space.js');
const A = 's' + 'a'.repeat(24), B = 's' + 'b'.repeat(24);
const inSpace = (id, fn) => space.run({ space: id, level: 'admin' }, fn);

async function sendSigned(pathname) {
  const { url } = await (await import('./lib/supabase.js')).signedUpload(space.prefix(), pathname);
  return url;
}
const put = async (url, bytes) => {
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob([bytes]));
  return fetch(url, { method: 'PUT', body: form, headers: { 'x-upsert': 'false' } });
};

test('supabase is chosen, the bucket is made once, documents round-trip', async () => {
  assert.equal(store.supabaseOn(), true);
  assert.equal(await inSpace(A, () => store.readJson('settings')), null, 'a missing document is null');
  await inSpace(A, () => store.writeJson('settings', { a: 1 }));
  await inSpace(A, () => store.writeJson('settings', { a: 2 }));
  assert.deepEqual(await inSpace(A, () => store.readJson('settings')), { a: 2 });
  assert.equal(await inSpace(B, () => store.readJson('settings')), null, 'another space does not see it');
  await store.writeSys('rate/x-1', { n: 3 });
  assert.deepEqual(await store.readSys('rate/x-1'), { n: 3 });
  await store.removeSys('rate/x-1');
  assert.equal(await store.readSys('rate/x-1'), null);
  assert.equal(bucketMade, 1, 'the bucket was asked for once');
});

test('files: upload with a signed address, odd names, list, range, rename, remove, no overwrite', async () => {
  const name = 'books/monster 1 to 20 bundle الأرشيف #1?&.epub';
  await inSpace(A, async () => {
    const url = await sendSigned(name);
    assert.equal((await put(url, 'hello-epub-bytes')).status, 200);
    assert.equal((await put(url, 'again')).status, 409, 'a name that exists is never replaced');
    await assert.rejects(() => sendSigned(name), (e) => e.exists === true, 'no upload address for a taken name');
    const files = (await store.list()).filter((f) => !f.pathname.startsWith('config/'));
    assert.deepEqual(files.map((f) => [f.pathname, f.size]), [[name, 16]]);
    assert.deepEqual(await store.stat(name), { size: 16, contentType: 'application/epub+zip' });
    assert.equal(await store.stat('books/none.epub'), null);
    const whole = await store.read(name);
    assert.equal(await new Response(whole.stream).text(), 'hello-epub-bytes');
    const piece = await store.read(name, { start: 6, end: 9 });
    assert.equal(piece.partial, true);
    assert.equal(await new Response(piece.stream).text(), 'epub');
    assert.equal(piece.total, 16);
    await store.rename(name, 'books/renamed ✓.epub');
    assert.equal(await store.stat(name), null);
    assert.equal((await store.stat('books/renamed ✓.epub')).size, 16);
    await store.remove('books/renamed ✓.epub');
    assert.equal(await store.stat('books/renamed ✓.epub'), null);
  });
  for (const k of objects.keys()) assert.match(k, /^[A-Za-z0-9_\/.=-]+$/, 'stored keys use only safe characters: ' + k);
});

test('spaces are separate and the site itself does not list other people\'s data', async () => {
  await inSpace(A, async () => { assert.equal((await put(await sendSigned('books/a.epub'), 'AAA')).status, 200); });
  await inSpace(B, async () => { assert.equal((await put(await sendSigned('books/b.epub'), 'BBBB')).status, 200); });
  const names = async (id) => (await inSpace(id, () => store.list())).filter((f) => f.pathname.startsWith('books/')).map((f) => f.pathname);
  assert.deepEqual(await names(A), ['books/a.epub']);
  assert.deepEqual(await names(B), ['books/b.epub']);
});

test('the upload route hands out an address only to the owner, after the checks', async () => {
  const { POST } = await import('./api/upload.js');
  const cookie = `kos_space=${space.cookieFor(A)}`;
  await inSpace(A, () => store.writeJson('kindle-link', { devices: [{ hash: 'd'.repeat(64), pairedAt: 1 }] }));
  const ask = (body, headers = { cookie }) => POST(new Request('http://site/api/upload', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
  const ok = await ask({ pathname: 'books/new one.epub', size: 1000 });
  assert.equal(ok.status, 200);
  const d = await ok.json();
  assert.match(d.url, /\/object\/upload\/sign\/kindleos\//);
  assert.equal(JSON.stringify(d).includes(KEY), false, 'the service key never reaches the browser');
  assert.equal((await ask({ pathname: 'books/new one.epub', size: 1000 }, {})).status, 401, 'no cookie, no address');
  assert.equal((await ask({ pathname: 'nothere/x.epub', size: 1 })).status, 400, 'bad shelf');
  assert.equal((await ask({ pathname: 'books/big.epub', size: 60 * 1048576 })).status, 413, 'over the storage limit');
  assert.equal((await ask({ pathname: 'books/a.epub', size: 5 })).status, 409, 'already there');
  const noKindle = `kos_space=${space.cookieFor(B)}`;
  const r = await ask({ pathname: 'books/z.epub', size: 5 }, { cookie: noKindle });
  assert.equal(r.status, 413);
  assert.match((await r.json()).error, /Link your Kindle/);
});

test('a big book: parts are accepted by the upload route and read back as one file', async () => {
  const { POST } = await import('./api/upload.js');
  const cookie = `kos_space=${space.cookieFor(A)}`;
  const ask = (body) => POST(new Request('http://site/api/upload', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }));
  assert.equal(store.partBytes() > 0 && store.partBytes() < 50 * 1048576, true, 'pieces are cut below the storage limit');
  const total = 3 * 1048576 * 100; // 300 MB book
  const pieces = ['aaaa', 'bbbb', 'cc'];
  for (let n = 1; n <= 3; n++) {
    const r = await ask({ pathname: store.partName('books/Big Book.azw3', n, 3), size: 40 * 1048576, total });
    assert.equal(r.status, 200, 'part ' + n + ' ' + JSON.stringify(await r.clone().json()));
    const { url } = await r.json();
    assert.equal((await put(url, pieces[n - 1])).status, 200);
  }
  assert.equal((await ask({ pathname: store.partName('books/Big Book.azw3', 1, 3), size: 5, total })).status, 409, 'a part is never replaced');
  assert.equal((await ask({ pathname: store.partName('books/Big Book.azw3', 1, 3), size: 5, total: 2 * 1024 ** 3 })).status, 413, 'more than the biggest book');
  await inSpace(A, async () => {
    assert.equal((await store.stat('books/Big Book.azw3')).size, 10);
    assert.equal(await new Response((await store.read('books/Big Book.azw3', { start: 2, end: 8 })).stream).text(), 'aabbbbc');
    assert.equal((await ask({ pathname: 'books/Big Book.azw3', size: 5 })).status, 409, 'the whole name is taken too');
    // the Kindle's direct addresses: one per part, in order, each downloadable without the key, Range included
    const links = (await store.directLinks(['books/Big Book.azw3', 'books/missing.epub']))['books/Big Book.azw3'];
    assert.deepEqual(links.map((l) => l.size), [4, 4, 2]);
    const bodies = await Promise.all(links.map(async (l) => (await fetch(l.url)).text()));
    assert.equal(bodies.join(''), 'aaaabbbbcc');
    const piece = await fetch(links[1].url, { headers: { Range: 'bytes=1-' } });
    assert.equal(piece.status, 206);
    assert.equal(await piece.text(), 'bbb');
    await store.remove('books/Big Book.azw3');
    assert.equal(await store.stat('books/Big Book.azw3'), null);
  });
});

test('a new-style secret key (sb_secret_...) works whichever way the storage wants it sent', async () => {
  const sbm = await import('./lib/supabase.js');
  for (const style of ['wants-both', 'wants-apikey-only']) {
    const seen = [];
    const srv = http.createServer((req, res) => {
      seen.push({ apikey: req.headers.apikey, auth: req.headers.authorization });
      const ok = style === 'wants-both' ? req.headers.authorization === 'Bearer sb_secret_x' : !req.headers.authorization;
      const code = ok ? 200 : 400;
      const body = ok ? '[]' : JSON.stringify({ message: style === 'wants-both' ? 'headers must have required property authorization' : 'Invalid Compact JWS' });
      res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(body);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const keepUrl = process.env.SUPABASE_URL, keepKey = process.env.SUPABASE_SERVICE_KEY;
    process.env.SUPABASE_URL = `http://127.0.0.1:${srv.address().port}`;
    process.env.SUPABASE_SERVICE_KEY = 'sb_secret_x';
    sbm._resetForTests();
    try {
      assert.deepEqual(await sbm.list('spaces/s1/'), [], style);
      assert.ok(seen.every((r) => r.apikey === 'sb_secret_x'));
      const before = seen.length;
      await sbm.list('spaces/s1/');
      const last = seen[seen.length - 1];
      assert.equal(!!last.auth, style === 'wants-both', 'the working way is remembered: ' + style);
      assert.ok(seen.length - before <= 2, 'no wasted retries once it is known');
    } finally {
      process.env.SUPABASE_URL = keepUrl; process.env.SUPABASE_SERVICE_KEY = keepKey; sbm._resetForTests();
      srv.close();
    }
  }
});
