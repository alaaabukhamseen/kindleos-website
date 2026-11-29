import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kindleos-test-'));
process.env.KINDLEOS_DATA = data;
process.env.LIBRARY_PASSWORD = 'correct-horse-battery';
process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_fakestoreid_fakesecret'; // only signs tokens, never contacts Vercel
const { start } = await import('./dev-server.js');
const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const AUTH = { Authorization: 'Basic ' + Buffer.from('kindle:correct-horse-battery').toString('base64') };
const BAD = { Authorization: 'Basic ' + Buffer.from('kindle:wrong-password').toString('base64') };

const put = (p, content) => {
  fs.mkdirSync(path.join(data, path.dirname(p)), { recursive: true });
  fs.writeFileSync(path.join(data, p), content);
};
const bigPdf = Buffer.alloc(3 * 1024 * 1024, 7); // bigger than the 4.5 MB limit would be pointless; streaming is what matters
put('books/Dune.epub', 'epub-bytes');
put('manga/One Piece ch10.cbz', 'ch10');
put('manga/One Piece ch2.cbz', 'ch2');
put('manga/كتاب & <x>.cbz', 'arabic');
put('apps/tool.zip', 'zipdata');
put('books/big.pdf', bigPdf);
put('manga/secret.cbz', 'keep-me');

test.after(() => { server.close(); fs.rmSync(data, { recursive: true, force: true }); });

test('every route refuses a missing or wrong password', async () => {
  for (const [method, p] of [['GET', '/'], ['GET', '/opds'], ['GET', '/opds/manga'], ['GET', '/api/catalog'],
    ['GET', '/api/files/books/Dune.epub'], ['HEAD', '/api/files/books/Dune.epub'],
    ['POST', '/api/delete']]) {
    for (const h of [{}, BAD]) {
      const r = await fetch(base + p, { method, headers: h, body: method === 'POST' ? '{}' : undefined });
      assert.equal(r.status, 401, `${method} ${p}`);
    }
  }
});

test('server refuses to run without a real password', async () => {
  const { checkAuth } = await import('./lib/auth.js');
  const keep = process.env.LIBRARY_PASSWORD;
  for (const bad of [undefined, '', 'short']) {
    if (bad === undefined) delete process.env.LIBRARY_PASSWORD; else process.env.LIBRARY_PASSWORD = bad;
    assert.equal(checkAuth(new Request(base, { headers: AUTH })), null);
  }
  process.env.LIBRARY_PASSWORD = keep;
});

test('OPDS root lists shelves but not apps', async () => {
  const x = await (await fetch(base + '/opds', { headers: AUTH })).text();
  assert.match(x, /<title>Books<\/title>/);
  assert.match(x, /<title>Manga &amp; comics<\/title>/);
  assert.doesNotMatch(x, /apps/i);
  assert.match(x, /\/opds\/manga"/);
});

test('OPDS shelf: natural order, escaped names, real sizes, extension in href', async () => {
  const r = await fetch(base + '/opds/manga', { headers: AUTH });
  assert.match(r.headers.get('content-type'), /atom\+xml/);
  const x = await r.text();
  assert.ok(x.indexOf('ch2') < x.indexOf('ch10'), 'ch2 must come before ch10');
  assert.match(x, /&lt;x&gt;/);              // < > escaped in the title
  assert.doesNotMatch(x, /<x>/);
  assert.match(x, /href="[^"]+One%20Piece%20ch2\.cbz" type="application\/vnd\.comicbook\+zip" length="3"/);
  assert.equal((await fetch(base + '/opds/apps', { headers: AUTH })).status, 404);
});

test('download returns the exact bytes; HEAD tells KOReader the file name', async () => {
  const r = await fetch(base + '/api/files/books/big.pdf', { headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), String(bigPdf.length));
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(bigPdf));
  const h = await fetch(base + '/api/files/manga/One%20Piece%20ch10.cbz', { method: 'HEAD', headers: AUTH });
  assert.equal(h.status, 200);
  const cd = h.headers.get('content-disposition');
  assert.equal(decodeURIComponent(cd.match(/filename="([^"]+)"/)[1]), 'One Piece ch10.cbz'); // what KOReader does
  const a = await fetch(base + '/api/files/manga/' + encodeURIComponent('كتاب & <x>.cbz'), { headers: AUTH });
  assert.equal(await a.text(), 'arabic');
});

test('path tricks are refused', async () => {
  for (const p of ['/api/files/..%2F..%2Fetc%2Fpasswd', '/api/files/books/..%2Fmanga%2Fsecret.cbz',
    '/api/files/books/.hidden', '/api/files/other/x.epub', '/api/files/books/a/b.epub', '/api/files/%E0%A4%A']) {
    const r = await fetch(base + p, { headers: AUTH });
    assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
  }
});

test('catalog json includes apps with download urls', async () => {
  const j = await (await fetch(base + '/api/catalog', { headers: AUTH })).json();
  const app = j.files.find((f) => f.shelf === 'apps');
  assert.equal(app.name, 'tool.zip');
  assert.match(app.url, /\/api\/files\/apps\/tool\.zip$/);
});

test('web page needs login, escapes names, has upload form', async () => {
  const x = await (await fetch(base + '/', { headers: AUTH })).text();
  assert.match(x, /id="go"/);
  assert.match(x, /&lt;x&gt;/);
  assert.doesNotMatch(x, /<x>/);
});

test('delete: needs JSON, blocks cross-site, removes exactly one file', async () => {
  const del = (headers, body) => fetch(base + '/api/delete', { method: 'POST', headers: { ...AUTH, ...headers }, body });
  const j = { 'Content-Type': 'application/json' };
  assert.equal((await del({ 'Content-Type': 'text/plain' }, '{"pathname":"manga/secret.cbz"}')).status, 403);
  assert.equal((await del({ ...j, 'Sec-Fetch-Site': 'cross-site' }, '{"pathname":"manga/secret.cbz"}')).status, 403);
  assert.equal((await del({ ...j, Origin: 'https://evil.example' }, '{"pathname":"manga/secret.cbz"}')).status, 403);
  assert.equal((await del(j, '{"pathname":"../../etc/passwd"}')).status, 400);
  await del(j, '{"pathname":"manga/*"}'); // a literal name, not a wildcard: must delete nothing
  assert.equal(fs.readdirSync(path.join(data, 'manga')).length, 4, 'no wildcard deletion');
  assert.ok(fs.existsSync(path.join(data, 'manga/secret.cbz')), 'nothing deleted by the refused requests');
  assert.equal((await del(j, '{"pathname":"manga/secret.cbz"}')).status, 200);
  assert.ok(!fs.existsSync(path.join(data, 'manga/secret.cbz')));
  assert.ok(fs.existsSync(path.join(data, 'manga/One Piece ch2.cbz')), 'other files untouched');
});

test('local upload never overwrites', async () => {
  const up = () => fetch(base + '/api/upload?dev=1&path=manga%2Fnew.cbz', { method: 'POST', headers: AUTH, body: 'first' });
  assert.equal((await up()).status, 200);
  assert.equal((await up()).status, 409);
  assert.equal(fs.readFileSync(path.join(data, 'manga/new.cbz'), 'utf8'), 'first');
  const bad = await fetch(base + '/api/upload?dev=1&path=..%2Fx', { method: 'POST', headers: AUTH, body: 'x' });
  assert.equal(bad.status, 400);
});

test('Vercel Blob upload-token route: password required, bad names refused, good name gets a token', async () => {
  const req = (pathname, headers) => fetch(base + '/api/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ type: 'blob.generate-client-token', payload: { pathname, clientPayload: null, multipart: true } }),
  });
  assert.equal((await req('manga/a.cbz', {})).status, 401);
  assert.equal((await req('manga/a.cbz', BAD)).status, 401);
  assert.equal((await req('../a.cbz', AUTH)).status, 400);
  assert.equal((await req('apps/../../a', AUTH)).status, 400);
  const ok = await req('manga/a.cbz', AUTH);
  const body = await ok.json();
  assert.equal(ok.status, 200, JSON.stringify(body));
  assert.equal(body.type, 'blob.generate-client-token');
  assert.ok(body.clientToken.length > 20);
});

test('page login sets a session cookie that works for uploads; a forged cookie does not', async () => {
  const page = await fetch(base + '/', { headers: AUTH });
  const cookie = page.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const pair = cookie.split(';')[0];
  const tok = (h) => fetch(base + '/api/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...h },
    body: JSON.stringify({ type: 'blob.generate-client-token', payload: { pathname: 'manga/c.cbz', clientPayload: null, multipart: false } }),
  });
  assert.equal((await tok({ Cookie: pair })).status, 200);
  assert.equal((await tok({ Cookie: 'kos=deadbeef' })).status, 401);
  assert.equal((await tok({ Cookie: 'kos=' + pair.split('=')[1].replace(/.$/, 'x') })).status, 401);
});
