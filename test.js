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
const { packsRevision } = await import('./lib/wordpacks.js');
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
    ['POST', '/api/delete'], ['POST', '/api/rename'], ['GET', '/api/notes'], ['POST', '/api/notes']]) {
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
  assert.match(await bad({ settings: { screensaver_show_message: 'no' } }, 'sleep word wrong type'), /on or off/);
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

  const ok = await putConfig({ settings: { night_mode: true, full_refresh_count: 7, copt_font_size: 24, language: 'ar', auto_suspend_timeout_seconds: 1800, screensaver_show_message: false } });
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

// ---------------------------------------------------------------------------------------------
// KindleOS updates: the website only stores and lists them
// ---------------------------------------------------------------------------------------------
const HEX = (c) => c.repeat(64);
const upd = (version, over = {}) => ({ version, file: `kindleos-${version}.zip`, sha256: HEX('a'), size: 5, mac: HEX('b'), notes: `notes ${version}`, ...over });
const putUpdate = (version, over, zipBytes = 'zip-5') => {
  put(`updates/kindleos-${version}.json`, JSON.stringify(upd(version, over)));
  if (zipBytes !== null) put(`updates/kindleos-${version}.zip`, zipBytes);
};
const clearUpdates = () => fs.rmSync(path.join(data, 'updates'), { recursive: true, force: true });
const info = async (headers = DEVICE) => (await fetch(base + '/api/update/info', { headers })).json();

test('update info: login rules', async () => {
  assert.equal((await fetch(base + '/api/update/info')).status, 401);
  assert.equal((await fetch(base + '/api/update/info', { headers: BAD })).status, 401);
  assert.equal((await fetch(base + '/api/update/info', { headers: DEVICE })).status, 200);
  assert.equal((await fetch(base + '/api/update/info', { headers: AUTH })).status, 200);
});

test('update info: nothing uploaded means no update', async () => {
  clearUpdates();
  const r = await info();
  assert.equal(r.version, null);
});

test('update info: picks the highest version by number (0.10.0 beats 0.9.9) and returns the signed fields', async () => {
  clearUpdates();
  putUpdate('0.9.9'); putUpdate('0.10.0'); putUpdate('0.2.1');
  const r = await info();
  assert.equal(r.version, '0.10.0');
  assert.equal(r.file, 'kindleos-0.10.0.zip');
  assert.equal(r.sha256, HEX('a'));
  assert.equal(r.mac, HEX('b'));
  assert.equal(r.size, 5);
  assert.equal(r.notes, 'notes 0.10.0');
  assert.deepEqual(r.ignored, []);
});

test('update info: skips broken uploads and falls back to the next good one', async () => {
  clearUpdates();
  putUpdate('1.0.0');                                  // good
  putUpdate('2.0.0', {}, null);                        // json without its zip
  putUpdate('3.0.0', { size: 999 });                   // zip has a different size than the json says
  put('updates/kindleos-4.0.0.json', 'this is not json');
  put('updates/kindleos-4.0.0.zip', 'zip-5');
  putUpdate('5.0.0', { sha256: 'xyz' });               // bad hash text
  putUpdate('6.0.0', { mac: HEX('b').slice(1) });      // bad signature text
  putUpdate('7.0.0', { version: '7.0.1' });            // json says another version than its file name
  putUpdate('8.0.0', { file: '../evil.zip' });         // wrong file name
  putUpdate('9.0.0', { size: 6 * 1024 * 1024 });       // too big for the Kindle
  put('updates/kindleos-10.0.0.json', '[]');
  put('updates/random.json', '{}');
  const r = await info();
  assert.equal(r.version, '1.0.0');
  assert.equal(r.ignored.length, 9, r.ignored.join(' | '));
  assert.ok(r.ignored.every((m) => /kindleos-\d+\.\d+\.\d+\.json/.test(m)), 'each ignored upload is named');
});

test('update info: only invalid uploads means no update', async () => {
  clearUpdates();
  putUpdate('2.0.0', {}, null);
  const r = await info();
  assert.equal(r.version, null);
  assert.equal(r.ignored.length, 1);
});

test('updates shelf: admin uploads, the Kindle password can only download', async () => {
  clearUpdates();
  putUpdate('3.1.4', {}, 'ZIP-BYTES-5');
  assert.equal(await (await fetch(base + '/api/files/updates/kindleos-3.1.4.zip', { headers: DEVICE })).text(), 'ZIP-BYTES-5');
  assert.equal((await fetch(base + '/api/upload?dev=1&path=updates%2Fevil.zip', { method: 'POST', headers: DEVICE, body: 'x' })).status, 403);
  assert.equal((await fetch(base + '/api/upload?dev=1&path=updates%2Fkindleos-9.9.9.zip', { method: 'POST', headers: AUTH, body: 'x' })).status, 200);
  // the Kindle never gets updates through the normal sync
  const m = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.ok(!m.files.some((f) => f.shelf === 'updates'), 'updates are not part of the normal sync');
  const opds = await (await fetch(base + '/opds', { headers: DEVICE })).text();
  assert.doesNotMatch(opds, /updates/i);
  clearUpdates();
});

test('report: the KindleOS version is kept only when it looks like a version', async () => {
  const post = (body) => fetch(base + '/api/sync/report', { method: 'POST', headers: { ...DEVICE, ...JSONH }, body: JSON.stringify(body) });
  assert.equal((await post({ ok: true, kindleos: '0.2.0' })).status, 200);
  assert.equal((await (await fetch(base + '/api/config', { headers: AUTH })).json()).status.kindleos, '0.2.0');
  assert.equal((await post({ ok: true, kindleos: '<script>' })).status, 200);
  assert.equal((await (await fetch(base + '/api/config', { headers: AUTH })).json()).status.kindleos, undefined);
});

test('page has the Updates tab', async () => {
  const x = await (await fetch(base + '/', { headers: AUTH })).text();
  assert.match(x, /data-panel="updates"/);
  assert.match(x, /sign_update\.py/);
});

// ---------------------------------------------------------------------------------------------
// Vercel Blob lookups (a stand-in for the library that copies its flaw: get(pathname) does not escape the name)
// ---------------------------------------------------------------------------------------------
const storeModule = await import('./lib/store.js'); // (after the test data folder is set up above)

function fakeBlobLibrary(files) {
  const url = (p) => `https://store1.private.blob.vercel-storage.com/${encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
  const all = Object.keys(files).map((p) => ({ pathname: p, size: files[p].length, url: url(p), uploadedAt: new Date().toISOString() }));
  const calls = { getWith: [] };
  return {
    calls,
    list: async ({ prefix = '', limit = 1000, cursor } = {}) => {
      const hits = all.filter((b) => b.pathname.startsWith(prefix));
      const start = cursor ? Number(cursor) : 0;
      const slice = hits.slice(start, start + Math.min(limit, 2)); // tiny pages to exercise paging
      const more = start + slice.length < hits.length;
      return { blobs: slice, hasMore: more, cursor: more ? String(start + slice.length) : undefined };
    },
    get: async (urlOrPathname, opts) => {
      calls.getWith.push(urlOrPathname);
      if (opts?.access !== 'private') throw new Error('access is required');
      if (!/^https:\/\//.test(urlOrPathname)) return null; // the real library builds an unescaped address from a plain name: odd names come back not found
      const hit = all.find((b) => b.url === urlOrPathname);
      if (!hit) return null;
      return { statusCode: 200, stream: new Response(files[hit.pathname]).body, blob: { size: hit.size } };
    },
  };
}

test('storage lookups find files whose names contain spaces, # ? % or Arabic letters, and never the wrong file', async () => {
  const files = {
    'wallpapers/plain.png': 'p', 'wallpapers/a b.png': 'space', 'wallpapers/50% off #1?.png': 'odd', 'books/كتاب جميل.epub': 'arabic',
    'wallpapers/a.png': 'AAA', 'wallpapers/a.png.bak': 'BAK', 'wallpapers/a.png.old': 'OLD', 'wallpapers/a.png.zzz': 'ZZZ',
  };
  const fake = fakeBlobLibrary(files);
  storeModule._useBlobSdkForTests(fake);
  process.env.KINDLEOS_LOCAL = '0';
  try {
    for (const name of Object.keys(files)) {
      const r = await storeModule.read(name);
      assert.ok(r, `${name} must be found`);
      assert.equal(await new Response(r.stream).text(), files[name], name);
      assert.equal((await storeModule.stat(name)).size, files[name].length, `size of ${name}`);
    }
    assert.equal(await storeModule.read('wallpapers/missing.png'), null);
    assert.equal(await storeModule.stat('wallpapers/missing.png'), null);
    assert.equal(await storeModule.read('wallpapers/a'), null, 'a prefix of another name is not a match');
    assert.ok(fake.calls.getWith.every((x) => /^https:\/\//.test(x)), 'the library is only ever asked with a real address');
  } finally {
    process.env.KINDLEOS_LOCAL = '1';
    storeModule._useBlobSdkForTests(null);
  }
});

test('the file route: /api/files/<shelf>/<name> reaches the plain function, with odd names and without catch-all file names', async () => {
  put('wallpapers/50% off #1?.png', 'odd-name');
  put('wallpapers/with space.png', 'space-name');
  const odd = await fetch(base + '/api/files/wallpapers/' + encodeURIComponent('50% off #1?.png'), { headers: DEVICE });
  assert.equal(odd.status, 200);
  assert.equal(await odd.text(), 'odd-name');
  assert.equal(await (await fetch(base + '/api/files/wallpapers/with%20space.png', { headers: DEVICE })).text(), 'space-name');
  const missing = await fetch(base + '/api/files/wallpapers/nothing-here.png', { headers: DEVICE });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Not found: wallpapers\/nothing-here\.png/, 'the 404 says which file was not found');
  // the direct form works too, and the rewrite really is in vercel.json
  assert.equal(await (await fetch(base + '/api/file?shelf=wallpapers&name=with%20space.png', { headers: DEVICE })).text(), 'space-name');
  const rewrites = JSON.parse(fs.readFileSync(new URL('./vercel.json', import.meta.url))).rewrites;
  assert.ok(rewrites.some((r) => r.source === '/api/files/:shelf/:name' && r.destination === '/api/file?shelf=:shelf&name=:name'));
  assert.ok(!fs.existsSync(new URL('./api/files', import.meta.url)), 'no catch-all route folder is left');
});

// ---------------------------------------------------------------------------------------------
// notes, rename, activity log
// ---------------------------------------------------------------------------------------------
const { mergeNotes, cleanNote } = await import('./lib/notes.js');

test('notes: merge keeps the newest edit, deletions win ties, odd input is dropped', () => {
  const a = { id: 'note-aaaa', title: 'A', text: 'old', updated: 100 };
  const merged = mergeNotes([a], [{ ...a, text: 'newer', updated: 200 }, { ...a, id: 'note-bbbb', title: 'B', updated: 50 }], 1000);
  assert.equal(merged.find((n) => n.id === 'note-aaaa').text, 'newer');
  assert.equal(merged.length, 2);
  assert.equal(mergeNotes([a], [{ ...a, text: 'older', updated: 50 }], 1000)[0].text, 'old', 'an older edit never wins');
  const tie = mergeNotes([a], [{ id: 'note-aaaa', updated: 100, deleted: true }], 1000);
  assert.equal(tie.find((n) => n.id === 'note-aaaa').deleted, true, 'on a tie the deletion wins');
  assert.equal(tie[0].text, '', 'a deleted note carries no text');
  for (const bad of [null, 5, 'x', [], { id: '../x', updated: 1 }, { id: 'ok-idok', updated: -1 }, { id: 'ok-idok', updated: 1.5 }, { id: 'ok-idok' }, { id: 'a', updated: 1 }]) {
    assert.equal(cleanNote(bad), null, JSON.stringify(bad));
  }
  const long = cleanNote({ id: 'note-long', title: 't'.repeat(500), text: 'x'.repeat(50000) + '\u0000', updated: 1 });
  assert.equal(long.title.length, 120);
  assert.equal(long.text.length, 20000);
  const old = mergeNotes([{ id: 'note-gone', updated: 10, deleted: true }], [], 10 + 61 * 24 * 3600);
  assert.equal(old.length, 0, 'old deletions are forgotten after 60 days');
  const many = Array.from({ length: 400 }, (_, i) => ({ id: 'note-' + String(i).padStart(4, '0'), title: 'n', text: '', updated: i + 1 }));
  assert.equal(mergeNotes([], many, 1000).filter((n) => !n.deleted).length, 300, 'at most 300 notes');
});

test('notes: the website and the Kindle can both write; wrong logins and other sites cannot', async () => {
  const JSONHDR = { 'Content-Type': 'application/json' };
  const T0 = Math.floor(Date.now() / 1000);
  const send = (headers, body) => fetch(base + '/api/notes', { method: 'POST', headers: { ...headers, ...JSONHDR }, body: JSON.stringify(body) });
  let r = await send(AUTH, { notes: [{ id: 'web-note-1', title: 'From the web', text: 'hello', updated: T0 }] });
  assert.equal(r.status, 200);
  r = await send(DEVICE, { notes: [{ id: 'kindle-note-1', title: 'From the Kindle', text: 'hi', updated: T0 + 1 }] });
  assert.equal(r.status, 200);
  const list = (await (await fetch(base + '/api/notes', { headers: DEVICE })).json()).notes;
  assert.deepEqual(list.map((n) => n.id).sort(), ['kindle-note-1', 'web-note-1']);
  assert.equal((await send(BAD, { notes: [] })).status, 401);
  assert.equal((await send({ ...AUTH, Origin: 'https://evil.example' }, { notes: [] })).status, 403);
  assert.equal((await fetch(base + '/api/notes', { method: 'POST', headers: { ...AUTH, 'Content-Type': 'text/plain' }, body: '{}' })).status, 403);
  assert.equal((await send(AUTH, { notes: 'nope' })).status, 400);
  assert.equal((await fetch(base + '/api/notes', { method: 'POST', headers: { ...AUTH, ...JSONHDR }, body: '{oops' })).status, 400);
  assert.equal((await fetch(base + '/api/notes', { method: 'POST', headers: { ...AUTH, ...JSONHDR }, body: JSON.stringify({ notes: [], pad: 'x'.repeat(500000) }) })).status, 413);
  // a deletion from the Kindle reaches the website list as a tombstone
  r = await send(DEVICE, { notes: [{ id: 'web-note-1', updated: T0 + 5, deleted: true }] });
  const after = (await r.json()).notes;
  assert.equal(after.find((n) => n.id === 'web-note-1').deleted, true);
  // the Kindle's password still cannot do anything else that writes
  assert.equal((await fetch(base + '/api/delete', { method: 'POST', headers: { ...DEVICE, ...JSONHDR }, body: JSON.stringify({ pathname: 'books/Dune.epub' }) })).status, 403);
  assert.equal((await fetch(base + '/api/rename', { method: 'POST', headers: { ...DEVICE, ...JSONHDR }, body: JSON.stringify({ pathname: 'books/Dune.epub', name: 'x.epub' }) })).status, 403);
});

test('rename: moves one file, never overwrites, refuses odd names, follows a single wallpaper', async () => {
  const JSONHDR = { 'Content-Type': 'application/json' };
  const ren = (pathname, name, headers = AUTH) => fetch(base + '/api/rename', { method: 'POST', headers: { ...headers, ...JSONHDR }, body: JSON.stringify({ pathname, name }) });
  put('books/rename-me.epub', 'RM');
  put('books/taken.epub', 'TAKEN');
  assert.equal((await ren('books/rename-me.epub', 'renamed.epub')).status, 200);
  assert.equal(fs.existsSync(path.join(data, 'books/rename-me.epub')), false);
  assert.equal(fs.readFileSync(path.join(data, 'books/renamed.epub'), 'utf8'), 'RM');
  assert.equal((await ren('books/renamed.epub', 'taken.epub')).status, 409);
  assert.equal(fs.readFileSync(path.join(data, 'books/taken.epub'), 'utf8'), 'TAKEN', 'the other file is untouched');
  assert.equal(fs.existsSync(path.join(data, 'books/renamed.epub')), true, 'the file kept its name after a refused rename');
  for (const bad of ['', '  ', '../x.epub', 'a/b.epub', '.hidden', 'x'.repeat(201), 'a\\b', 'tab\tname']) {
    assert.equal((await ren('books/renamed.epub', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await ren('books/missing.epub', 'new.epub')).status, 404);
  assert.equal((await ren('../etc/passwd', 'x')).status, 400);
  assert.equal((await ren('nope/x.epub', 'y.epub')).status, 400);
  assert.equal((await ren('books/renamed.epub', 'x.epub', BAD)).status, 401);
  // a wallpaper chosen as "the only one" keeps working after a rename
  put('wallpapers/pic.png', 'PNG');
  await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, ...JSONHDR }, body: JSON.stringify({ settings: {}, wallpaper: { mode: 'single', single: 'pic.png' } }) });
  assert.equal((await ren('wallpapers/pic.png', 'pic2.png')).status, 200);
  const cfg = await (await fetch(base + '/api/config', { headers: AUTH })).json();
  assert.equal(cfg.config.wallpaper.single, 'pic2.png');
});

test('activity log: every report is added, newest first, capped at 40', async () => {
  const JSONHDR = { 'Content-Type': 'application/json' };
  for (let i = 0; i < 43; i++) {
    const r = await fetch(base + '/api/sync/report', { method: 'POST', headers: { ...DEVICE, ...JSONHDR },
      body: JSON.stringify({ ok: i % 2 === 0, downloaded: i === 42 ? ['last.epub'] : [], failed: i === 41 ? [{ name: 'x.epub', error: 'disk full' }] : [], kindleos: '0.4.0' }) });
    assert.equal(r.status, 200);
  }
  const cfg = await (await fetch(base + '/api/config', { headers: AUTH })).json();
  assert.equal(cfg.log.length, 40);
  assert.equal(cfg.log[0].downloaded, 1, 'newest first');
  assert.equal(cfg.log[1].problem, 'x.epub: disk full');
  assert.equal(cfg.log[0].kindleos, '0.4.0');
});

test('notes: a timestamp far in the future cannot lock a note forever', () => {
  const now = 1_800_000_000;
  const poisoned = mergeNotes([], [{ id: 'note-lock1', title: 'x', text: 'evil', updated: 4_000_000_000 }], now)[0];
  assert.ok(poisoned.updated <= now + 24 * 3600, 'clamped to about one day ahead');
  const fixed = mergeNotes([poisoned], [{ id: 'note-lock1', title: 'x', text: 'fixed by owner', updated: now + 3 * 24 * 3600 }], now + 3 * 24 * 3600 + 5);
  assert.equal(fixed[0].text, 'fixed by owner', 'a later honest edit wins after a day or two');
  const tomb = mergeNotes([], [{ id: 'note-lock2', updated: 4_000_000_000, deleted: true }], now)[0];
  assert.ok(tomb.updated <= now + 24 * 3600);
  assert.equal(mergeNotes([tomb], [], now + 61 * 24 * 3600).length, 0, 'such a deletion is forgotten like any other');
});

test('word packs: the Kindle can read them, only the website password can change them', async () => {
  const before = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.equal(typeof before.wordpacks.revision, 'string');
  assert.ok(before.wordpacks.revision.length >= 8);

  // the Kindle password reads the words and gets the built-in set first
  const r = await fetch(base + '/api/wordpacks', { headers: DEVICE });
  assert.equal(r.status, 200);
  const got = await r.json();
  assert.deepEqual(got.packs, got.defaults);
  assert.equal(got.packs.hangman.en[0].category, 'Animals');
  assert.ok(got.packs.barra.ar[0].words.includes('كبسة'));
  assert.ok(got.limits.words > 0);

  // a wrong login, or the read-only Kindle password trying to save, is refused
  assert.equal((await fetch(base + '/api/wordpacks')).status, 401);
  assert.equal((await fetch(base + '/api/wordpacks', { headers: BAD })).status, 401);
  const save = (body, headers = AUTH) => fetch(base + '/api/wordpacks', { method: 'PUT', headers: { ...headers, ...JSONH }, body: JSON.stringify(body) });
  assert.equal((await save({ packs: got.packs }, DEVICE)).status, 403);
  assert.equal((await save({ packs: got.packs }, { ...AUTH, Origin: 'https://evil.example' })).status, 403, 'cross-site writes are refused');

  // saving changes the words and the manifest fingerprint the Kindle watches
  const packs = structuredClone(got.packs);
  packs.hangman.ar[0].words.push('بومة');
  packs.barra.en[0].category = 'Food & drink';
  const saved = await save({ packs });
  assert.equal(saved.status, 200);
  const after = await saved.json();
  assert.equal(after.revision, packsRevision(packs));
  assert.equal(after.packs.hangman.ar[0].words.at(-1), 'بومة');
  assert.equal((await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json()).wordpacks.revision, after.revision);
  assert.notEqual(after.revision, before.wordpacks.revision);
  assert.deepEqual((await (await fetch(base + '/api/wordpacks', { headers: DEVICE })).json()).packs, after.packs);
});

test('word packs: bad input is refused with a message that says what to fix', async () => {
  const save = (body) => fetch(base + '/api/wordpacks', { method: 'PUT', headers: { ...AUTH, ...JSONH }, body: JSON.stringify(body) });
  const bad = async (body, pattern) => {
    const r = await save(body);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, pattern);
  };
  await bad({}, /set of lists/);
  await bad({ packs: { hangman: { en: [] } } }, /at least one category/);
  await bad({ packs: { hangman: { en: [{ category: '', words: ['x'] }] } } }, /name/);
  await bad({ packs: { hangman: { en: [{ category: 'A', words: [] }] } } }, /at least one word/);
  await bad({ packs: { hangman: { fr: [{ category: 'A', words: ['x'] }] } } }, /unknown language/);
  // Hangman words must be winnable: every letter has to exist on the Kindle's keyboard
  await bad({ packs: { hangman: { en: [{ category: 'A', words: ['Spider-Man'] }] } } }, /cannot be played in Hangman/);
  await bad({ packs: { hangman: { en: [{ category: 'A', words: ['R2D2'] }] } } }, /cannot be played in Hangman/);
  await bad({ packs: { hangman: { en: [{ category: 'A', words: ['café'] }] } } }, /cannot be played in Hangman/);
  await bad({ packs: { hangman: { ar: [{ category: 'A', words: ['cat'] }] } } }, /cannot be played in Hangman/);
  await bad({ packs: { hangman: { en: [{ category: 'A', words: ['جمل'] }] } } }, /cannot be played in Hangman/);
  // Barra has no such limit, and good Hangman words (spaces, Arabic marks) pass
  const { validatePacks } = await import('./lib/wordpacks.js');
  const fine = validatePacks({ barra: { en: [{ category: 'A', words: ['Spider-Man', 'R2D2'] }] }, hangman: { en: [{ category: 'B', words: ['ice cream'] }], ar: [{ category: 'ج', words: ['أَسَد', 'كرة القدم', 'ـعمر'] }] } });
  assert.equal(fine.ok, true, JSON.stringify(fine.errors));
  await bad({ packs: { poker: { en: [{ category: 'A', words: ['x'] }] } } }, /unknown game/);
  // too much text at once
  const huge = { packs: { hangman: { en: [{ category: 'A', words: ['x'.repeat(400000)] }] } } };
  assert.equal((await save(huge)).status, 413);
  // nothing saved by the bad requests: the good words from the previous test are still there
  assert.equal((await (await fetch(base + '/api/wordpacks', { headers: DEVICE })).json()).packs.barra.en[0].category, 'Food & drink');
});

test('check connection: one small answer, Kindle password enough, and it changes nothing', async () => {
  assert.equal((await fetch(base + '/api/sync/ping')).status, 401);
  assert.equal((await fetch(base + '/api/sync/ping', { headers: BAD })).status, 401);
  const r = await fetch(base + '/api/sync/ping', { headers: DEVICE });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.ok, true);
  assert.ok(!Number.isNaN(Date.parse(body.time)));
  const before = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  await fetch(base + '/api/sync/ping', { headers: DEVICE });
  const after = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.deepEqual(after.files, before.files);
});

test('security headers: the page forbids framing and inline scripts; files and answers are not sniffed', async () => {
  const page = await fetch(base + '/', { headers: AUTH });
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /unsafe-inline/);
  const html = await page.text();
  assert.doesNotMatch(html, /<script(?![^>]*(src=|type="application\/json"))/i, 'the page has no inline script');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'the page has no inline event handlers');
  const file = await fetch(base + '/api/files/books/Dune.epub', { headers: DEVICE });
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.match(file.headers.get('content-security-policy'), /sandbox/);
  const api = await fetch(base + '/api/notes', { headers: DEVICE });
  assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
});

// ---- checksums, resumable downloads, weather and the sync preview -------------------------------------------
test('manifest: files carry a SHA-256 that matches the bytes', async () => {
  const { createHash } = await import('node:crypto');
  const m = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  const dune = m.files.find((f) => f.name === 'Dune.epub');
  assert.equal(dune.sha256, createHash('sha256').update('epub-bytes').digest('hex'));
  const again = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.equal(again.files.find((f) => f.name === 'Dune.epub').sha256, dune.sha256);
  // a replaced file of another size gets a new fingerprint, never the cached old one
  put('books/Dune.epub', 'epub-bytes-v2');
  const changed = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.equal(changed.files.find((f) => f.name === 'Dune.epub').sha256, createHash('sha256').update('epub-bytes-v2').digest('hex'));
  put('books/Dune.epub', 'epub-bytes');
});

test('file download: a range gives 206 with the right piece, a bad range is refused', async () => {
  const url = base + '/api/files/books/Dune.epub'; // "epub-bytes"
  const part = await fetch(url, { headers: { ...DEVICE, Range: 'bytes=5-' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'bytes');
  assert.equal(part.headers.get('content-range'), 'bytes 5-9/10');
  const last = await fetch(url, { headers: { ...DEVICE, Range: 'bytes=-3' } });
  assert.equal(await last.text(), 'tes');
  assert.equal((await fetch(url, { headers: { ...DEVICE, Range: 'bytes=50-' } })).status, 416);
  assert.equal((await fetch(url, { headers: { ...DEVICE, Range: 'bogus' } })).status, 400);
  const full = await fetch(url, { headers: DEVICE });
  assert.equal(full.status, 200);
  assert.equal(await full.text(), 'epub-bytes');
});

test('weather: place is checked, answers are cached, an old answer survives a failed fetch', async () => {
  const { cleanPlace, weatherFrom, currentWeather } = await import('./lib/weather.js');
  assert.equal(cleanPlace({ lat: 91, lon: 0 }), null);
  assert.equal(cleanPlace('Riyadh'), null);
  assert.deepEqual(cleanPlace({ lat: 24.7, lon: 46.7, label: 'Riyadh' }), { lat: 24.7, lon: 46.7, label: 'Riyadh' });
  assert.equal(weatherFrom({ current: { temperature_2m: 500, weather_code: 1 } }), null);
  assert.deepEqual(weatherFrom({ current: { temperature_2m: 23.6, weather_code: 3, is_day: 1 } }), { temperature: 24, code: 3, is_day: true });
  // the forecast: good days are kept and rounded, bad days are dropped, the current weather survives without them
  const dailyApi = { time: ['2026-12-08', '2026-12-09', 'junk', '2026-12-11', '2026-12-12'], weather_code: [3, 61, 0, 999, 0],
    temperature_2m_max: [29.4, 27, 20, 20, 99], temperature_2m_min: [17.6, 16, 10, 10, 10], precipitation_probability_max: [10, 80.4, 0, 0, 0] };
  const withDaily = weatherFrom({ current: { temperature_2m: 20, weather_code: 0, is_day: 1 }, daily: dailyApi });
  assert.deepEqual(withDaily.daily, [{ date: '2026-12-08', code: 3, max: 29, min: 18, rain: 10 }, { date: '2026-12-09', code: 61, max: 27, min: 16, rain: 80 }]);
  assert.equal(weatherFrom({ current: { temperature_2m: 20, weather_code: 0 }, daily: { time: 'x' } }).daily, undefined);
  assert.equal(weatherFrom({ current: { temperature_2m: 20, weather_code: 0 }, daily: { time: Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`),
    weather_code: Array(12).fill(1), temperature_2m_max: Array(12).fill(5), temperature_2m_min: Array(12).fill(1) } }).daily.length, 7);

  const place = { lat: 24.7, lon: 46.7, label: 'Riyadh' };
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, json: async () => ({ current: { temperature_2m: 30, weather_code: 0, is_day: 1 } }) }; };
  const down = async () => { calls++; throw new Error('offline'); };
  const t0 = Date.now() + 10 * 24 * 3600 * 1000; // a clean slate in time, so earlier tests' cache never counts
  const first = await currentWeather(place, { now: t0, fetchImpl: ok });
  assert.deepEqual(first, { temperature: 30, code: 0, is_day: true, place: 'Riyadh' });
  await currentWeather(place, { now: t0 + 60_000, fetchImpl: ok });
  assert.equal(calls, 1, 'fresh cache is reused');
  const stale = await currentWeather(place, { now: t0 + 2 * 3600_000, fetchImpl: down });
  assert.equal(stale.temperature, 30, 'service down: the older value is kept');
  assert.equal(await currentWeather(place, { now: t0 + 20 * 3600_000, fetchImpl: down }), null, 'too old: nothing is better than wrong');
  assert.equal(await currentWeather({ lat: 1, lon: 1 }, { now: t0, fetchImpl: down }), null, 'another place never gets this one');
});

test('weather and preview: the city is saved with the settings and the Kindle is told', async () => {
  const get = async () => (await fetch(base + '/api/config', { headers: AUTH })).json();
  const before = await get();
  assert.equal(before.config.weather, null);
  const m0 = await (await fetch(base + '/api/sync/manifest', { headers: DEVICE })).json();
  assert.deepEqual(m0.weather, { none: true });
  const bad = await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, ...JSONH }, body: JSON.stringify({ weather: { lat: 500, lon: 0 } }) });
  assert.equal(bad.status, 400);
  const saved = await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, ...JSONH }, body: JSON.stringify({ weather: { lat: 24.7, lon: 46.7, label: 'Riyadh' } }) });
  assert.equal(saved.status, 200);
  const after = await saved.json();
  assert.equal(after.config.weather.label, 'Riyadh');
  assert.ok(after.preview && typeof after.preview.fileCount === 'number');
  // a later save that does not mention the weather keeps it; null removes it
  await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, ...JSONH }, body: JSON.stringify({ settings: {} }) });
  assert.equal((await get()).config.weather.label, 'Riyadh');
  await fetch(base + '/api/config', { method: 'PUT', headers: { ...AUTH, ...JSONH }, body: JSON.stringify({ weather: null }) });
  assert.equal((await get()).config.weather, null);
});

test('sync preview: names what is new since the last report', async () => {
  const { buildPreview } = await import('./lib/preview.js');
  const files = [{ name: 'a' }, { name: 'b' }];
  const first = buildPreview({ files, status: null, revision: 'r1', packs: 'p1' });
  assert.equal(first.firstSync, true);
  assert.equal(first.fileCount, 2);
  const status = { skipped: ['a'], downloaded: [], revision: 'r1', wordpacks: 'p1' };
  const next = buildPreview({ files, status, revision: 'r2', packs: 'p2' });
  assert.deepEqual(next.files, ['b']);
  assert.equal(next.settings, true);
  assert.equal(next.words, true);
  const same = buildPreview({ files: [{ name: 'a' }], status, revision: 'r1', packs: 'p1' });
  assert.equal(same.fileCount, 0);
  assert.equal(same.settings, false);
  assert.equal(same.words, false);
});
