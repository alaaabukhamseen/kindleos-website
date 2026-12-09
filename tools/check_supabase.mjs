// Run once after setting SUPABASE_URL and SUPABASE_SERVICE_KEY: talks to your real Supabase project, makes the bucket,
// stores a small test file with an Arabic name, reads it back (whole and a piece), renames it, and deletes it.
//   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_SERVICE_KEY=... node tools/check_supabase.mjs
import * as sb from '../lib/supabase.js';

if (!sb.enabled()) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY first.'); process.exit(2); }
const prefix = `spaces/s${'0'.repeat(24)}/`; // a throw-away folder
const name = 'books/اختبار test #1?.txt';
let step = 0;
const ok = (what, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${++step}. ${what}`); if (!cond) process.exitCode = 1; return cond; };
const text = async (r) => (r ? new Response(r.stream).text() : null);

try {
  await sb.putText(prefix, 'config/check.json', '{"hello":1}');
  ok('a small document is stored and read back', (await sb.getText(prefix, 'config/check.json')) === '{"hello":1}');
  const { url } = await sb.signedUpload(prefix, name);
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob(['0123456789']));
  const up = await fetch(url, { method: 'PUT', body: form, headers: { 'x-upsert': 'false' } });
  ok(`a file is uploaded to the signed address (answer ${up.status})`, up.ok);
  const files = (await sb.list(prefix)).filter((f) => !f.pathname.startsWith('config/'));
  ok('it is listed with its real name and size', files.length === 1 && files[0].pathname === name && files[0].size === 10);
  ok('stat finds it', (await sb.stat(prefix, name))?.size === 10);
  ok('it downloads whole', (await text(await sb.read(prefix, name))) === '0123456789');
  const piece = await sb.read(prefix, name, { start: 2, end: 4 });
  ok(`a piece downloads (Range) and is marked partial`, piece?.partial === true && (await text(piece)) === '234');
  const again = await fetch((await sb.signedUpload(prefix, name)).url, { method: 'PUT', body: form, headers: { 'x-upsert': 'false' } });
  ok(`uploading the same name again is refused (answer ${again.status})`, !again.ok);
  await sb.move(prefix, name, 'books/moved.txt');
  ok('rename works', (await sb.stat(prefix, name)) === null && (await sb.stat(prefix, 'books/moved.txt'))?.size === 10);
} catch (e) {
  ok('no error: ' + e.message, false);
} finally {
  for (const n of ['books/moved.txt', name, 'config/check.json']) await sb.remove(prefix, n).catch(() => {});
  const left = (await sb.list(prefix).catch(() => [{}])).length;
  ok('the test files are cleaned up', left === 0);
}
console.log(process.exitCode ? '\nSomething did not work. Send me the lines above.' : '\nSupabase storage works with this site.');
