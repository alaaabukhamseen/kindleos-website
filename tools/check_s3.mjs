// Run once after making the bucket and key: talks to your real S3-compatible bucket (Backblaze B2, Cloudflare R2, ...),
// stores a small test file with an Arabic name, reads it back (whole and a piece), renames it, and deletes it.
// It cannot test the browser itself: set S3_CORS_ORIGIN=https://your-site to also ask the bucket to allow browser
// uploads from that address (this is the CORS rule the website's upload needs).
//   S3_ENDPOINT=https://s3.us-west-004.backblazeb2.com S3_REGION=us-west-004 S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... node tools/check_s3.mjs
import * as r2 from '../lib/s3.js';

if (!r2.enabled()) { console.error('Set S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY first.'); process.exit(2); }
const prefix = `spaces/s${'0'.repeat(24)}/`; // a throw-away folder
const name = 'books/اختبار test #1?.txt';
let step = 0;
const ok = (what, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${++step}. ${what}`); if (!cond) process.exitCode = 1; return cond; };
const text = async (r) => (r ? new Response(r.stream).text() : null);

try {
  if (process.env.S3_CORS_ORIGIN) {
    try { await r2.setCors(process.env.S3_CORS_ORIGIN); ok(`the bucket now allows browser uploads from ${process.env.S3_CORS_ORIGIN}`, true); }
    catch (e) { ok(`could not set the CORS rule (${e.message}). Set it in the storage's own settings instead (see the README).`, false); }
  }
  await r2.putText(prefix, 'config/check.json', '{"hello":1}');
  ok('a small document is stored and read back', (await r2.getText(prefix, 'config/check.json')) === '{"hello":1}');
  const { url } = await r2.signedUpload(prefix, name);
  const up = await fetch(url, { method: 'PUT', body: '0123456789' });
  ok(`a file is uploaded to the signed address (answer ${up.status})`, up.ok);
  const files = (await r2.list(prefix)).filter((f) => !f.pathname.startsWith('config/'));
  ok('it is listed with its real name and size', files.length === 1 && files[0].pathname === name && files[0].size === 10);
  ok('stat finds it', (await r2.stat(prefix, name))?.size === 10);
  ok('it downloads whole', (await text(await r2.read(prefix, name))) === '0123456789');
  const piece = await r2.read(prefix, name, { start: 2, end: 4 });
  ok('a piece downloads (Range) and is marked partial', piece?.partial === true && (await text(piece)) === '234');
  await r2.move(prefix, name, 'books/moved.txt');
  ok('rename works', (await r2.stat(prefix, name)) === null && (await r2.stat(prefix, 'books/moved.txt'))?.size === 10);
} catch (e) {
  ok('no error: ' + e.message, false);
} finally {
  for (const n of ['books/moved.txt', name, 'config/check.json']) await r2.remove(prefix, n).catch(() => {});
  const left = (await r2.list(prefix).catch(() => [{}])).length;
  ok('the test files are cleaned up', left === 0);
}
console.log(process.exitCode ? '\nSomething did not work. Send me the lines above (not your keys).' : '\nS3 storage works with this site.');
