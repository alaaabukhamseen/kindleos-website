// S3-compatible backend (Backblaze B2, Cloudflare R2, ...). First the request signing is checked against the examples Amazon publishes for Signature
// Version 4 (so it is the real algorithm), then the storage functions run against a pretend S3 server that
// verifies every signature itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';

const ACCESS = 'AKIAIOSFODNN7EXAMPLE', SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const { sign } = await import('./lib/s3.js');
const EMPTY = createHash('sha256').update('').digest('hex');

test("signing matches Amazon's published examples", () => {
  const a = sign({
    method: 'GET', path: '/test.txt', region: 'us-east-1', amzDate: '20130524T000000Z', accessKey: ACCESS, secretKey: SECRET,
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': EMPTY, 'x-amz-date': '20130524T000000Z' },
    payloadHash: EMPTY,
  });
  assert.equal(a.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41', 'header-signed GET with Range');
  const b = sign({
    method: 'GET', path: '/test.txt', region: 'us-east-1', amzDate: '20130524T000000Z', accessKey: ACCESS, secretKey: SECRET,
    headers: { host: 'examplebucket.s3.amazonaws.com' }, payloadHash: 'UNSIGNED-PAYLOAD',
    query: { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${ACCESS}/20130524/us-east-1/s3/aws4_request`, 'X-Amz-Date': '20130524T000000Z', 'X-Amz-Expires': '86400', 'X-Amz-SignedHeaders': 'host' },
  });
  assert.equal(b.signature, 'aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404', 'presigned address');
});

// ---- a pretend R2 ----
const R2KEY = 's3-access-key', R2SECRET = 's3-secret-key-for-the-test', REGION = 'us-west-004';
const objects = new Map(); // key -> Buffer
let badSignatures = 0;
let corsXml = null;
const usedRegions = new Set();

function verify(req, body, url) {
  const q = Object.fromEntries(url.searchParams);
  const presigned = 'X-Amz-Signature' in q;
  let amzDate, signedNames, got, payloadHash, region, query = { ...q };
  if (presigned) {
    region = q['X-Amz-Credential'].split('/')[2];
    amzDate = q['X-Amz-Date']; signedNames = q['X-Amz-SignedHeaders'].split(';'); got = q['X-Amz-Signature']; payloadHash = 'UNSIGNED-PAYLOAD';
    delete query['X-Amz-Signature'];
  } else {
    const m = /SignedHeaders=([^,]+), Signature=(\w+)/.exec(req.headers.authorization || '');
    if (!m) return false;
    region = /Credential=[^/]+\/\d+\/([^/]+)\//.exec(req.headers.authorization)[1];
    amzDate = req.headers['x-amz-date']; signedNames = m[1].split(';'); got = m[2]; payloadHash = req.headers['x-amz-content-sha256'];
    if (createHash('sha256').update(body).digest('hex') !== payloadHash) return false;
  }
  const headers = Object.fromEntries(signedNames.map((n) => [n, req.headers[n]]));
  const want = sign({ method: req.method, path: url.pathname, query, headers, payloadHash, amzDate, region, accessKey: R2KEY, secretKey: R2SECRET }).signature;
  return want === got;
}
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://x');
  const send = (code, text = '', headers = {}) => { res.writeHead(code, { 'Content-Length': Buffer.byteLength(text), ...headers }); res.end(text); };
  usedRegions.add(/Credential=[^/]+\/\d+\/([^/]+)\//.exec(req.headers.authorization || '')?.[1] || url.searchParams.get('X-Amz-Credential')?.split('/')[2]);
  if (!verify(req, body, url)) { badSignatures++; return send(403, '<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
  const m = /^\/kindleos(?:\/(.*))?$/.exec(url.pathname);
  if (!m) return send(404, '<Error><Code>NoSuchBucket</Code></Error>');
  const key = m[1] === undefined ? '' : m[1].split('/').map(decodeURIComponent).join('/');
  if (req.method === 'GET' && key === '') {
    const prefix = url.searchParams.get('prefix') || '';
    const all = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = Number(url.searchParams.get('continuation-token') || 0);
    const page = all.slice(start, start + 2); // small pages: pagination is exercised
    const more = start + 2 < all.length;
    return send(200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}${page.map((k) => `<Contents><Key>${xml(k)}</Key><LastModified>${new Date().toISOString()}</LastModified><Size>${objects.get(k).length}</Size></Contents>`).join('')}</ListBucketResult>`, { 'Content-Type': 'application/xml' });
  }
  if (req.method === 'PUT' && key === '' && url.searchParams.has('cors')) {
    if (req.headers['content-md5'] !== createHash('md5').update(body).digest('base64')) return send(400, '<Error><Code>BadDigest</Code></Error>');
    corsXml = body.toString(); return send(200);
  }
  if (req.method === 'PUT') {
    const src = req.headers['x-amz-copy-source'];
    if (src) { const from = decodeURIComponent(src).replace(/^\/kindleos\//, ''); if (!objects.has(from)) return send(404, '<Error><Code>NoSuchKey</Code></Error>'); objects.set(key, objects.get(from)); return send(200, '<CopyObjectResult/>'); }
    objects.set(key, body); return send(200);
  }
  if (req.method === 'DELETE') { objects.delete(key); return send(204); }
  const data = objects.get(key);
  if (!data) return send(404, req.method === 'HEAD' ? '' : '<Error><Code>NoSuchKey</Code></Error>');
  if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': data.length }); return res.end(); }
  const r = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  if (r) { const piece = data.subarray(Number(r[1]), Number(r[2]) + 1); res.writeHead(206, { 'Content-Range': `bytes ${r[1]}-${Number(r[1]) + piece.length - 1}/${data.length}`, 'Content-Length': piece.length }); return res.end(piece); }
  res.writeHead(200, { 'Content-Length': data.length }); res.end(data);
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
test.after(() => fake.close());
process.env.S3_ENDPOINT = `http://127.0.0.1:${fake.address().port}`;
process.env.S3_BUCKET = 'kindleos';
process.env.S3_ACCESS_KEY_ID = R2KEY;
process.env.S3_SECRET_ACCESS_KEY = R2SECRET;
process.env.S3_REGION = REGION;
delete process.env.KINDLEOS_LOCAL;
process.env.KINDLEOS_OPEN = '1';
process.env.KINDLEOS_SECRET = 'a'.repeat(40);

const store = await import('./lib/store.js');
const space = await import('./lib/space.js');
const A = 's' + 'a'.repeat(24), B = 's' + 'b'.repeat(24);
const inSpace = (id, fn) => space.run({ space: id, level: 'admin' }, fn);

test('S3 storage is chosen and documents round-trip', async () => {
  assert.equal(store.storageName(), 's3');
  assert.equal(store.storageMaxBytes(), 1024 * 1048576, 'the default biggest file is 1 GB');
  assert.equal(await inSpace(A, () => store.readJson('settings')), null);
  await inSpace(A, () => store.writeJson('settings', { a: 1, ar: 'مرحبا' }));
  assert.deepEqual(await inSpace(A, () => store.readJson('settings')), { a: 1, ar: 'مرحبا' });
  assert.equal(await inSpace(B, () => store.readJson('settings')), null);
  await store.writeSys('rate/x-1', { n: 3 });
  assert.deepEqual(await store.readSys('rate/x-1'), { n: 3 });
  await store.removeSys('rate/x-1');
  assert.equal(await store.readSys('rate/x-1'), null);
});

test('files: signed browser upload, odd names, list with pages, range, rename, remove', async () => {
  const name = 'books/Monster 1-20 - bundle [الأرشيف] #1?&.azw3';
  await inSpace(A, async () => {
    const { url, form } = await store.signedUpload(name);
    assert.equal(form, false, 'S3 storage takes the raw file');
    assert.match(url, /X-Amz-Signature=[0-9a-f]{64}/);
    assert.equal((await fetch(url, { method: 'PUT', body: 'hello-azw3-bytes' })).status, 200, 'a PUT to the signed address is accepted');
    const tampered = url.replace(/X-Amz-Signature=./, (m) => m.slice(0, -1) + (m.endsWith('0') ? '1' : '0'));
    assert.equal((await fetch(tampered, { method: 'PUT', body: 'x' })).status, 403, 'a changed signature is refused');
    for (const n of ['a', 'b', 'c']) await store.writeJson('note-' + n, { n }); // more entries than one page
    const files = (await store.list()).filter((f) => f.pathname.startsWith('books/'));
    assert.deepEqual(files.map((f) => [f.pathname, f.size]), [[name, 16]]);
    assert.equal((await store.list()).filter((f) => f.pathname.startsWith('config/')).length >= 4, true, 'all pages are read');
    assert.deepEqual(await store.stat(name), { size: 16, contentType: 'application/vnd.amazon.ebook' });
    assert.equal(await store.stat('books/none.azw3'), null);
    assert.equal(await new Response((await store.read(name)).stream).text(), 'hello-azw3-bytes');
    const piece = await store.read(name, { start: 6, end: 9 });
    assert.equal(piece.partial, true);
    assert.equal(await new Response(piece.stream).text(), 'azw3');
    assert.equal(piece.total, 16);
    // the Kindle's direct address: a presigned GET, with Range
    const [link] = (await store.directLinks([name]))[name];
    assert.equal(link.size, 16);
    assert.equal(await (await fetch(link.url)).text(), 'hello-azw3-bytes');
    assert.equal(await (await fetch(link.url, { headers: { Range: 'bytes=6-9' } })).text(), 'azw3');
    await store.rename(name, 'books/renamed ✓.azw3');
    assert.equal(await store.stat(name), null);
    assert.equal((await store.stat('books/renamed ✓.azw3')).size, 16);
    await store.remove('books/renamed ✓.azw3');
    assert.equal(await store.stat('books/renamed ✓.azw3'), null);
  });
  assert.equal(badSignatures, 1, 'the only refused signature was the tampered one');
  for (const k of objects.keys()) assert.match(k, /^[A-Za-z0-9_\/.=-]+$/, 'stored keys use only safe characters: ' + k);
});

test('spaces are separate', async () => {
  await inSpace(A, async () => fetch((await store.signedUpload('books/a.azw3')).url, { method: 'PUT', body: 'AAA' }));
  await inSpace(B, async () => fetch((await store.signedUpload('books/b.azw3')).url, { method: 'PUT', body: 'BBBB' }));
  const names = async (id) => (await inSpace(id, () => store.list())).filter((f) => f.pathname.startsWith('books/')).map((f) => f.pathname);
  assert.deepEqual(await names(A), ['books/a.azw3']);
  assert.deepEqual(await names(B), ['books/b.azw3']);
});

test('the upload route allows up to 1 GB, refuses more, and the sweep removes oversize files', async () => {
  const { POST } = await import('./api/upload.js');
  const cookie = `kos_space=${space.cookieFor(A)}`;
  await inSpace(A, () => store.writeJson('kindle-link', { devices: [{ hash: 'd'.repeat(64), pairedAt: 1 }] }));
  const ask = (body, headers = { cookie }) => POST(new Request('http://site/api/upload', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
  const ok = await ask({ pathname: 'books/big one.azw3', size: 900 * 1048576 });
  assert.equal(ok.status, 200, 'a 900 MB file is accepted');
  const d = await ok.json();
  assert.equal(d.form, false);
  assert.equal(JSON.stringify(d).includes(R2SECRET), false, 'the secret never reaches the browser');
  assert.equal((await ask({ pathname: 'books/x.azw3', size: 1100 * 1048576 })).status, 413, 'over 1 GB is refused');
  assert.equal((await ask({ pathname: 'books/a.azw3', size: 5 })).status, 409, 'a taken name is refused');
  assert.equal((await ask({ pathname: 'books/x.azw3', size: 5 }, {})).status, 401);
  // a browser that lied about the size: the file is bigger than allowed, the sweep deletes it
  process.env.S3_MAX_MB = '1';
  try {
    await inSpace(A, async () => {
      await fetch((await store.signedUpload('books/huge.azw3')).url, { method: 'PUT', body: Buffer.alloc(2 * 1048576) });
      const { sweepPending } = await import('./lib/sweep.js');
      assert.equal(await sweepPending(), 1);
      assert.equal(await store.stat('books/huge.azw3'), null);
      assert.ok(await store.stat('books/a.azw3'), 'normal files stay');
    });
  } finally { delete process.env.S3_MAX_MB; }
});

test('the region from the settings is used in every signature, and the CORS rule can be set', async () => {
  assert.deepEqual([...usedRegions], [REGION], 'only the configured region was ever used');
  const s3m = await import('./lib/s3.js');
  assert.equal(await s3m.setCors('https://my-site.vercel.app'), true);
  assert.match(corsXml, /<AllowedOrigin>https:\/\/my-site\.vercel\.app<\/AllowedOrigin><AllowedMethod>PUT<\/AllowedMethod>/);
  assert.equal(badSignatures, 1, 'still only the tampered one was refused');
});

test('the older R2_ setting names still work, and the region is then "auto"', async () => {
  const keep = { ...process.env };
  for (const k of Object.keys(process.env)) if (k.startsWith('S3_')) delete process.env[k];
  process.env.R2_ACCOUNT_ID = 'abc123'; process.env.R2_ACCESS_KEY_ID = 'k'; process.env.R2_SECRET_ACCESS_KEY = 's'; process.env.R2_BUCKET = 'b';
  try {
    const s3m = await import('./lib/s3.js');
    assert.equal(s3m.enabled(), true);
    assert.equal(s3m.label(), 'R2');
    const { url } = await s3m.signedUpload('', 'books/x.epub');
    assert.match(url, /^https:\/\/abc123\.r2\.cloudflarestorage\.com\/b\//);
    assert.ok(url.includes('%2Fauto%2Fs3%2Faws4_request'), 'region auto in the credential');
  } finally {
    for (const k of Object.keys(process.env)) if (k.startsWith('R2_')) delete process.env[k];
    Object.assign(process.env, Object.fromEntries(Object.entries(keep).filter(([k]) => k.startsWith('S3_'))));
  }
});
