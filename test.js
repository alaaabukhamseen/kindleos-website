import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kindleos-test-'));
process.env.KINDLEOS_DATA = data;
process.env.LIBRARY_PASSWORD = 'correct-horse-battery';
process.env.LIBRARY_DEVICE_PASSWORD = 'kindle-read-only-pass';
process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_fakestoreid_fakesecret'; // only signs tokens, never contacts Vercel
const { start } = await import('./dev-server.js');
const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
const AUTH = { Authorization: 'Basic ' + Buffer.from('kindle:correct-horse-battery').toString('base64') };
const DEVICE = { Authorization: 'Basic ' + Buffer.from('kindle:kindle-read-only-pass').toString('base64') };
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
  assert.match(x, /class="uploader card"/);
  for (const tab of ['kindle', 'wallpapers', 'books', 'settings', 'files']) assert.match(x, new RegExp(`data-panel="${tab}"`));
  assert.match(x, /id="studio-preview"/);
  assert.doesNotMatch(x, /upload-client/, 'old bundle name is gone');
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


// ---------------------------------------------------------------------------------------------
// Kindle sync: settings, manifest, status report, read-only Kindle password
// ---------------------------------------------------------------------------------------------
const JSONH = { 'Content-Type': 'application/json' };
const putConfig = (body, headers = AUTH) => fetch(base + '/api/config', { method: 'PUT', headers: { ...headers, ...JSONH }, body: JSON.stringify(body) });

test('config: admin only, starts empty, rejects bad settings, saves good ones', async () => {
  assert.equal((await fetch(base + '/api/config')).status, 401);
  assert.equal((await fetch(base + '/api/config', { headers: DEVICE })).status, 403);
  const first = await (await fetch(base + '/api/config', { headers: AUTH })).json();
  assert.deepEqual(first.config.settings, {});
  assert.equal(first.config.wallpaper.mode, 'keep');
  assert.ok(first.schema.settings.length >= 8);

  const bad = async (body, text) => {
    const r = await putConfig(body);
    assert.equal(r.status, 400, text);
    return (await r.json()).error;
  };
  assert.match(await bad({ settings: { evil_setting: 1 } }, 'unknown key'), /unknown setting/);
  assert.match(await bad({ settings: { night_mode: 'yes' } }, 'wrong type'), /on or off/);
  assert.match(await bad({ settings: { full_refresh_count: 500 } }, 'out of range'), /0 to 50/);
  assert.match(await bad({ settings: { full_refresh_count: 2.5 } }, 'not whole'), /whole number/);
  assert.match(await bad({ settings: { language: 'klingon' } }, 'bad choice'), /allowed choices/);
  assert.match(await bad({ settings: { copt_font_size: '22' } }, 'string for choice number'), /allowed choices/);
  assert.match(await bad({ settings: [] }, 'array'), /object/);
  assert.match(await bad({ settings: {}, wallpaper: { mode: 'dance' } }, 'bad mode'), /allowed mode/);
  assert.match(await bad({ settings: {}, wallpaper: { mode: 'random' } }, 'random with none'), /upload at least one/);
  assert.match(await bad({ settings: {}, wallpaper: { mode: 'single', single: 'nope.png' } }, 'missing single'), /pick one/);
  assert.equal((await fetch(base + '/api/config', { headers: AUTH })).status, 200);
  assert.deepEqual((await (await fetch(base + '/api/config', { headers: AUTH })).json()).config.settings, {}, 'nothing saved by the refused requests');

  // CSRF and content type
  assert.equal((await putConfig({ settings: {} }, { ...AUTH, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, 'Content-Type': 'text/plain' }, body: '{}' })).status, 403);
  assert.equal((await putConfig({ settings: {} }, DEVICE)).status, 403);

  const ok = await putConfig({ settings: { night_mode: true, full_refresh_count: 7, copt_font_size: 24, language: 'ar', auto_suspend_timeout_seconds: 1800 } });
  assert.equal(ok.status, 200);
  const saved = await (await fetch(base + '/api/config', { headers: AUTH })).json();
  assert.equal(saved.config.settings.night_mode, true);
  assert.equal(saved.config.settings.language, 'ar');
  assert.equal(saved.revision, (await ok.json()).revision);
});

test('manifest: Kindle password works, lists only synced shelves, carries settings and a revision', async () => {
  put('wallpapers/a b.png', 'png-a');
  put('wallpapers/zebra.png', 'png-z');
  assert.equal((await fetch(base + '/api/sync/manifest')).status, 401);
  assert.equal((await fetch(base + '/api/sync/manifest', { headers: BAD })).status, 401);
  const r = await fetch(base + '/api/sync/manifest', { headers: DEVICE });
  assert.equal(r.status, 200);
  const m = await r.json();
  assert.ok(m.revision.length >= 8);
  assert.equal(m.settings.night_mode, true);
  assert.equal(m.wallpaper.mode, 'keep');
  const shelves = new Set(m.files.map((f) => f.shelf));
  assert.deepEqual([...shelves].sort(), ['books', 'manga', 'wallpapers']);
  assert.ok(!m.files.some((f) => f.shelf === 'apps' || f.shelf === 'misc'), 'apps are never synced automatically');
  const wp = m.files.find((f) => f.name === 'a b.png');
  assert.equal(wp.size, 5);
  assert.match(wp.url, /\/api\/files\/wallpapers\/a%20b\.png$/);
  assert.equal((await fetch(wp.url, { headers: DEVICE })).status, 200, 'the Kindle can download what the manifest lists');
  assert.equal(await (await fetch(wp.url, { headers: DEVICE })).text(), 'png-a');
  // the admin password also works
  assert.equal((await fetch(base + '/api/sync/manifest', { headers: AUTH })).status, 200);

  // revision changes when settings change, and when only the wallpaper mode changes
  const before = m.revision;
  assert.equal((await putConfig({ settings: { night_mode: true, full_refresh_count: 7, copt_font_size: 24, language: 'ar', auto_suspend_timeout_seconds: 1800 }, wallpaper: { mode: 'single', single: 'zebra.png' } })).status, 200);
  const m2 = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.notEqual(m2.revision, before);
  assert.deepEqual(m2.wallpaper, { mode: 'single', single: 'zebra.png' });
  // same content again = same revision (key order does not matter)
  await putConfig({ wallpaper: { mode: 'single', single: 'zebra.png' }, settings: { auto_suspend_timeout_seconds: 1800, language: 'ar', copt_font_size: 24, full_refresh_count: 7, night_mode: true } });
  assert.equal((await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json()).revision, m2.revision);
});

test('Kindle password is read-only', async () => {
  for (const [method, p, body] of [['GET', '/'], ['POST', '/api/delete', '{"pathname":"manga/One Piece ch2.cbz"}'], ['POST', '/api/upload?dev=1&path=manga%2Fhack.cbz', 'x']]) {
    const r = await fetch(base + p, { method, headers: { ...DEVICE, ...JSONH }, body });
    assert.equal(r.status, 403, `${method} ${p}`);
  }
  assert.ok(!fs.existsSync(path.join(data, 'manga/hack.cbz')));
  assert.ok(fs.existsSync(path.join(data, 'manga/One Piece ch2.cbz')));
  for (const p of ['/opds', '/opds/manga', '/api/catalog', '/api/files/books/Dune.epub']) {
    assert.equal((await fetch(base + p, { headers: DEVICE })).status, 200, p);
  }
  // a login with the Kindle password never sets the web login cookie
  assert.equal((await fetch(base + '/api/files/books/Dune.epub', { headers: DEVICE })).headers.get('set-cookie'), null);
});

test('Kindle password rules: short or identical to the website password is ignored', async () => {
  const keep = process.env.LIBRARY_DEVICE_PASSWORD;
  const probe = (pw) => fetch(base + '/api/sync/manifest', { headers: { Authorization: 'Basic ' + Buffer.from('kindle:' + pw).toString('base64') } });
  process.env.LIBRARY_DEVICE_PASSWORD = 'short';
  assert.equal((await probe('short')).status, 401);
  process.env.LIBRARY_DEVICE_PASSWORD = 'correct-horse-battery';
  assert.equal((await probe('correct-horse-battery')).status, 200, 'the website password still works as admin');
  assert.equal((await fetch(base + '/', { headers: { Authorization: 'Basic ' + Buffer.from('kindle:correct-horse-battery').toString('base64') } })).status, 200);
  delete process.env.LIBRARY_DEVICE_PASSWORD;
  assert.equal((await probe('kindle-read-only-pass')).status, 401);
  process.env.LIBRARY_DEVICE_PASSWORD = keep;
  assert.equal((await probe('kindle-read-only-pass')).status, 200);
});

test('report: the Kindle can report, input is cleaned, the website shows it', async () => {
  const post = (body, headers = DEVICE) => fetch(base + '/api/sync/report', { method: 'POST', headers: { ...headers, ...JSONH }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  assert.equal((await post({}, {})).status, 401);
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post('x'.repeat(30000))).status, 413);
  const r = await post({
    ok: true, device: 'Kindle PW4', koreader: 'v2026.07.1', battery: 80, free_mb: 26000.7, revision: 'abc123',
    downloaded: ['a.png', 5, 'b.epub'], failed: [{ name: 'x.cbz', error: 'no space' }, 'garbage'], applied: ['night_mode'], restart_needed: ['language'],
    evil: '<script>alert(1)</script>', battery_extra: 1,
  });
  assert.equal(r.status, 200);
  const status = (await (await fetch(base + '/api/config', { headers: AUTH })).json()).status;
  assert.equal(status.ok, true);
  assert.equal(status.battery, 80);
  assert.equal(status.freeMb, 26001);
  assert.deepEqual(status.downloaded, ['a.png', 'b.epub'], 'non-strings dropped');
  assert.equal(status.failed.length, 2);
  assert.equal(status.failed[1].name, '?');
  assert.deepEqual(status.restartNeeded, ['language']);
  assert.ok(!('evil' in status), 'unknown fields are not stored');
  assert.ok(status.receivedAt);
  assert.equal((await post({ battery: 500, device: 'x'.repeat(500) })).status, 200);
  const st2 = (await (await fetch(base + '/api/config', { headers: AUTH })).json()).status;
  assert.equal(st2.battery, undefined);
  assert.equal(st2.device.length, 60);
});


test('deleting the wallpaper the Kindle is set to show switches the choice back to "leave as it is"', async () => {
  put('wallpapers/chosen.png', 'c');
  put('wallpapers/other.png', 'o');
  assert.equal((await putConfig({ settings: {}, wallpaper: { mode: 'single', single: 'chosen.png' } })).status, 200);
  const j = { 'Content-Type': 'application/json' };
  // deleting a different wallpaper leaves the choice alone
  assert.equal((await fetch(base + '/api/delete', { method: 'POST', headers: { ...AUTH, ...j }, body: '{"pathname":"wallpapers/other.png"}' })).status, 200);
  assert.deepEqual((await (await fetch(base + '/api/config', { headers: AUTH })).json()).config.wallpaper, { mode: 'single', single: 'chosen.png' });
  assert.equal((await fetch(base + '/api/delete', { method: 'POST', headers: { ...AUTH, ...j }, body: '{"pathname":"wallpapers/chosen.png"}' })).status, 200);
  assert.deepEqual((await (await fetch(base + '/api/config', { headers: AUTH })).json()).config.wallpaper, { mode: 'keep' });
});
