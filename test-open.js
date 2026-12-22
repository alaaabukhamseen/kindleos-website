// Open mode: no password, a private space per visitor, a Kindle paired with a code, files deleted once delivered.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kindleos-open-'));
process.env.KINDLEOS_DATA = data;
process.env.KINDLEOS_OPEN = '1';
delete process.env.LIBRARY_PASSWORD;
const { start } = await import('./dev-server.js');
process.env.KINDLEOS_OPEN = '1'; // dev-server.js sets a default password; open mode must not need it
const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); fs.rmSync(data, { recursive: true, force: true }); });

/** A visitor: opens the page (gets a cookie), then uses that cookie. */
let v = 0;
async function visitor() {
  const r = await fetch(base + '/', { headers: { 'X-Forwarded-For': `10.2.${Math.floor(++v / 250)}.${v % 250}` } });
  assert.equal(r.status, 200);
  const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^kos_space=s[0-9a-f]{24}\.[0-9a-f]{32}$/);
  return { cookie, h: { Cookie: cookie, 'Content-Type': 'application/json' } };
}
let n = 0;
// each request pretends to come from a new address, so the per-address limits only trip in the test made for them
const jpost = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': headers['X-Forwarded-For'] || `10.1.${Math.floor(++n / 250)}.${n % 250}`, ...headers }, body: JSON.stringify(body) });
const upload = (v, shelf, name, content) => fetch(`${base}/api/upload?dev=1&path=${encodeURIComponent(shelf + '/' + name)}`, { method: 'POST', headers: { Cookie: v.cookie }, body: content });
const kindle = (key) => ({ Authorization: 'Basic ' + Buffer.from('kindle:' + key).toString('base64') });

async function pair(v) {
  const s = await (await jpost('/api/pair/start', {})).json();
  assert.match(s.code, /^[A-HJ-NP-Z2-9]{8}$/);
  const pending = await (await jpost('/api/pair/poll', { code: s.code, pollToken: s.pollToken })).json();
  assert.equal(pending.pending, true, 'not claimed yet');
  const c = await jpost('/api/pair/claim', { code: s.code.slice(0, 4) + '-' + s.code.slice(4).toLowerCase() }, v.h);
  assert.equal(c.status, 200);
  const done = await (await jpost('/api/pair/poll', { code: s.code, pollToken: s.pollToken })).json();
  assert.match(done.key, /^[0-9a-f]{64}$/);
  return { key: done.key, code: s.code, token: s.pollToken };
}

test('a first visit makes a private space; the page needs no password', async () => {
  const r = await fetch(base + '/', { headers: { 'X-Forwarded-For': '10.3.0.1' } });
  const html = await r.text();
  assert.match(html, /Link your Kindle/);
  assert.doesNotMatch(html, /data-tab="updates"/, 'no Updates tab on a shared site');
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Lax/); // Strict lost the space when you arrived from a link
});

test('API routes refuse a visitor with no cookie, a forged cookie, or no key', async () => {
  const v = await visitor();
  const forged = v.cookie.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  for (const h of [{}, { Cookie: forged }, { Cookie: 'kos_space=s' + 'a'.repeat(24) + '.' + '0'.repeat(32) }, kindle('0'.repeat(64)), kindle('wrong')]) {
    for (const [m, p] of [['GET', '/api/config'], ['GET', '/api/notes'], ['GET', '/api/sync/manifest'], ['GET', '/api/files/books/x.epub']]) {
      const r = await fetch(base + p, { method: m, headers: h });
      assert.equal(r.status, 401, `${m} ${p}`);
    }
  }
});

test('two visitors never see each other\'s files, notes or settings', async () => {
  const a = await visitor();
  const b = await visitor();
  assert.equal((await upload(a, 'books', 'secret.epub', 'AAA')).status, 413, 'uploads wait for a linked Kindle');
  const ka = await pair(a);
  const kb = await pair(b);
  assert.equal((await upload(a, 'books', 'secret.epub', 'AAA')).status, 200);
  const manA = await (await fetch(base + '/api/sync/manifest', { headers: kindle(ka.key) })).json();
  const manB = await (await fetch(base + '/api/sync/manifest', { headers: kindle(kb.key) })).json();
  assert.deepEqual(manA.files.map((f) => f.name), ['secret.epub']);
  assert.deepEqual(manB.files, []);
  assert.equal((await fetch(base + '/api/files/books/secret.epub', { headers: { Cookie: b.cookie } })).status, 404);
  assert.equal((await fetch(base + '/api/files/books/secret.epub', { headers: kindle(kb.key) })).status, 404);
  assert.equal(await (await fetch(base + '/api/files/books/secret.epub', { headers: kindle(ka.key) })).text(), 'AAA');
  // notes
  assert.equal((await jpost('/api/notes', { notes: [{ id: 'note-aaaaaa', title: 'mine', text: 'x', updated: 1700000000 }] }, a.h)).status, 200);
  assert.deepEqual((await (await fetch(base + '/api/notes', { headers: b.h })).json()).notes, []);
});

test('a Kindle key can read and sync but not change the website', async () => {
  const a = await visitor();
  const k = await pair(a);
  for (const [m, p, body] of [['PUT', '/api/config', '{}'], ['POST', '/api/delete', '{}'], ['POST', '/api/rename', '{}'], ['POST', '/api/unlink', '{}'], ['POST', '/api/upload?dev=1&path=books%2Fx.epub', 'x']]) {
    const r = await fetch(base + p, { method: m, headers: { ...kindle(k.key), 'Content-Type': 'application/json' }, body });
    assert.ok([401, 403].includes(r.status), `${m} ${p} -> ${r.status}`);
  }
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k.key) })).status, 200);
});

test('pairing: wrong poll token, used code, bad and expired codes', async () => {
  const a = await visitor();
  const s = await (await jpost('/api/pair/start', {})).json();
  assert.equal((await jpost('/api/pair/poll', { code: s.code, pollToken: 'f'.repeat(48) })).status, 403);
  assert.equal((await jpost('/api/pair/claim', { code: 'NOPE' }, a.h)).status, 400);
  assert.equal((await jpost('/api/pair/claim', { code: 'ZZZZ2222' }, a.h)).status, 404);
  assert.equal((await jpost('/api/pair/claim', { code: s.code }, {})).status, 401, 'a claim needs a browser with a space');
  // the key is given out once
  assert.equal((await jpost('/api/pair/claim', { code: s.code }, a.h)).status, 200);
  const first = await (await jpost('/api/pair/poll', { code: s.code, pollToken: s.pollToken })).json();
  assert.ok(first.key);
  assert.equal((await jpost('/api/pair/poll', { code: s.code, pollToken: s.pollToken })).status, 410);
  // a code that ran out
  const t = await (await jpost('/api/pair/start', {})).json();
  const file = path.join(data, 'system', 'pair', t.code + '.json');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...rec, created: Date.now() - 11 * 60000 }));
  assert.equal((await jpost('/api/pair/claim', { code: t.code }, a.h)).status, 404);
});

test('a second visitor cannot take a code someone else already claimed', async () => {
  const a = await visitor();
  const b = await visitor();
  const s = await (await jpost('/api/pair/start', {})).json();
  assert.equal((await jpost('/api/pair/claim', { code: s.code }, a.h)).status, 200);
  assert.equal((await jpost('/api/pair/claim', { code: s.code }, b.h)).status, 409);
});

test('the website deletes a file once the Kindle reports it has it, and remembers wallpaper names', async () => {
  const a = await visitor();
  const k = await pair(a);
  await upload(a, 'books', 'gone.epub', 'bye');
  await upload(a, 'wallpapers', 'night.png', 'png');
  await upload(a, 'books', 'stays.epub', 'stay');
  const report = { ok: true, downloaded: ['gone.epub', 'night.png'], received: ['books/gone.epub', 'wallpapers/night.png', '../../etc/passwd', 'books/'] };
  assert.equal((await jpost('/api/sync/report', report, kindle(k.key))).status, 200);
  const man = await (await fetch(base + '/api/sync/manifest', { headers: kindle(k.key) })).json();
  assert.deepEqual(man.files.map((f) => f.name), ['stays.epub']);
  const cfg = await (await fetch(base + '/api/config', { headers: a.h })).json();
  assert.deepEqual(cfg.wallpapers, ['night.png'], 'the choice is still offered');
  assert.deepEqual(cfg.waitingWallpapers, []);
  assert.equal(cfg.linked, true);
  // it can be chosen as the sleep picture even though the website no longer has the file
  const put = await fetch(base + '/api/config', { method: 'PUT', headers: a.h, body: JSON.stringify({ wallpaper: { mode: 'single', single: 'night.png' } }) });
  assert.equal(put.status, 200);
});

test('a visitor can only add a limited amount', async () => {
  const a = await visitor();
  await pair(a);
  for (let i = 0; i < 40; i++) assert.equal((await upload(a, 'books', `b${i}.epub`, 'x')).status, 200);
  const r = await upload(a, 'books', 'one-too-many.epub', 'x');
  assert.equal(r.status, 413);
});

test('old files nobody collected are deleted after a week', async () => {
  const a = await visitor();
  const k = await pair(a);
  await upload(a, 'books', 'old.epub', 'x');
  await upload(a, 'books', 'new.epub', 'x');
  const space = a.cookie.split('=')[1].split('.')[0];
  const old = path.join(data, 'spaces', space, 'books', 'old.epub');
  const eightDays = new Date(Date.now() - 8 * 86400000);
  fs.utimesSync(old, eightDays, eightDays);
  const man = await (await fetch(base + '/api/sync/manifest', { headers: kindle(k.key) })).json();
  assert.deepEqual(man.files.map((f) => f.name), ['new.epub']);
});

test('several Kindles can use one space; unlinking one leaves the others', async () => {
  const a = await visitor();
  const k1 = await pair(a);
  const k2 = await pair(a);
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k1.key) })).status, 200, 'the first still works');
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k2.key) })).status, 200);
  const cfg = await (await fetch(base + '/api/config', { headers: a.h })).json();
  assert.equal(cfg.devices.length, 2);
  const { forgetDeviceCache } = await import('./lib/space.js');
  assert.equal((await jpost('/api/unlink', { hash: cfg.devices[0].hash }, a.h)).status, 200);
  forgetDeviceCache();
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k1.key) })).status, 401);
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k2.key) })).status, 200);
  assert.equal((await jpost('/api/unlink', {}, a.h)).status, 200);
  forgetDeviceCache();
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(k2.key) })).status, 401);
});

test('a file waits until every linked Kindle has it', async () => {
  const a = await visitor();
  const k1 = await pair(a);
  const k2 = await pair(a);
  await upload(a, 'books', 'shared.epub', 'both');
  const names = async (k) => (await (await fetch(base + '/api/sync/manifest', { headers: kindle(k.key) })).json()).files.map((f) => f.name);
  assert.equal((await jpost('/api/sync/report', { ok: true, received: ['books/shared.epub'] }, kindle(k1.key))).status, 200);
  assert.deepEqual(await names(k2), ['shared.epub'], 'the second Kindle can still get it');
  assert.equal((await jpost('/api/sync/report', { ok: true, received: ['books/shared.epub'] }, kindle(k1.key))).status, 200);
  assert.deepEqual(await names(k2), ['shared.epub'], 'the same Kindle reporting twice does not count twice');
  assert.equal((await jpost('/api/sync/report', { ok: true, received: ['books/shared.epub'] }, kindle(k2.key))).status, 200);
  assert.deepEqual(await names(k2), [], 'now both have it, so the website deleted it');
});

test('at most five Kindles per space: the oldest is dropped', async () => {
  const a = await visitor();
  const keys = [];
  for (let i = 0; i < 6; i++) keys.push(await pair(a));
  const { forgetDeviceCache } = await import('./lib/space.js');
  forgetDeviceCache();
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(keys[0].key) })).status, 401);
  assert.equal((await fetch(base + '/api/sync/ping', { headers: kindle(keys[5].key) })).status, 200);
});

test('pairing is limited: too many codes from one address are refused', async () => {
  let last;
  for (let i = 0; i < 25; i++) last = (await jpost('/api/pair/start', {}, { 'X-Forwarded-For': '203.0.113.9' })).status;
  assert.equal(last, 429);
});

test('cross-site pairing requests are refused', async () => {
  const a = await visitor();
  const r = await fetch(base + '/api/pair/claim', { method: 'POST', headers: { ...a.h, 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ code: 'ABCDEFGH' }) });
  assert.equal(r.status, 403);
});

test('one address cannot make endless spaces', async () => {
  let last;
  for (let i = 0; i < 8; i++) last = (await fetch(base + '/', { headers: { 'X-Forwarded-For': '198.51.100.7' } })).status;
  assert.equal(last, 429);
});

test('each Kindle can be named and shows its own last report', async () => {
  const a = await visitor();
  const k1 = await pair(a);
  const k2 = await pair(a);
  const devs = (await (await fetch(base + '/api/config', { headers: a.h })).json()).devices;
  assert.equal((await jpost('/api/device', { hash: devs[1].hash, name: '  Bedroom <b>  ' }, a.h)).status, 200);
  assert.equal((await jpost('/api/device', { hash: 'f'.repeat(64), name: 'x' }, a.h)).status, 404);
  assert.equal((await jpost('/api/device', { hash: devs[0].hash, name: 'x' }, kindle(k1.key))).status, 403, 'a Kindle cannot rename');
  assert.equal((await jpost('/api/sync/report', { ok: true, battery: 77, kindleos: '0.9.0', received: [] }, kindle(k2.key))).status, 200);
  const after = (await (await fetch(base + '/api/config', { headers: a.h })).json()).devices;
  assert.equal(after[1].name, 'Bedroom b');
  assert.equal(after[1].last.battery, 77);
  assert.equal(after[0].last, null, 'the other Kindle has not reported');
});

test('the Kindle library report is cleaned, capped, and shown to the owner only', async () => {
  const a = await visitor(), b = await visitor();
  const ka = await pair(a);
  const items = [{ t: 'Dune', a: 'Frank Herbert', p: 42.4, f: 'EPUB', s: 1.26 }, { t: '   ' }, { t: 'x'.repeat(500), p: 900, evil: '<script>' }, 'junk', null];
  for (let i = 0; i < 400; i++) items.push({ t: 'Book ' + i });
  assert.equal((await jpost('/api/sync/report', { ok: true, library: items }, kindle(ka.key))).status, 200);
  const cfg = await (await fetch(base + '/api/config', { headers: { Cookie: a.cookie } })).json();
  const lib = cfg.status.library;
  assert.equal(lib.length, 300, 'capped at 300');
  assert.deepEqual(lib[0], { t: 'Dune', a: 'Frank Herbert', p: 42, f: 'epub', s: 1.3 });
  assert.equal(lib[1].t.length, 120, 'long titles are cut');
  assert.equal(lib[1].p, 100, 'percent is clamped');
  assert.equal(lib[1].evil, undefined, 'unknown fields are dropped');
  const other = await (await fetch(base + '/api/config', { headers: { Cookie: b.cookie } })).json();
  assert.equal(other.status ?? null, null, "another visitor does not see this Kindle's library");
});
