// Pairing a Kindle with a space (open mode). The Kindle asks for a code and shows it; the visitor types it on the
// website; the Kindle then receives its own secret device key, once. Codes live 10 minutes and are good for one pairing.
import { json, SECURITY_HEADERS } from './http.js';
import { readSys, writeSys, removeSys, readJson, writeJson } from './store.js';
import {
  LIMITS, newCode, cleanCode, newPollToken, newDeviceKey, hashOf, clientIp, current, run, forgetDeviceCache,
  newSpaceId, spaceCookieHeader, devicesOf, MAX_DEVICES,
} from './space.js';

/** Count one use of `bucket` for this visitor's address; false when it is over `max` within `windowSec` seconds. */
export async function allow(request, bucket, max, windowSec) {
  const slot = Math.floor(Date.now() / 1000 / windowSec);
  const key = `rate/${bucket}-${hashOf(clientIp(request)).slice(0, 16)}-${slot % 2}`;
  const rec = await readSys(key);
  const n = (rec && rec.slot === slot ? rec.n : 0) + 1;
  if (n > max) return false;
  await writeSys(key, { slot, n });
  return true;
}

/** A global counter (all visitors): false when more than `max` happened in this window. */
export async function allowGlobal(bucket, max, windowSec) {
  const slot = Math.floor(Date.now() / 1000 / windowSec);
  const key = `rate/${bucket}-global`;
  const rec = await readSys(key);
  const n = (rec && rec.slot === slot ? rec.n : 0) + 1;
  if (n > max) return false;
  await writeSys(key, { slot, n });
  return true;
}

const tooMany = () => json({ error: 'Too many tries. Wait a few minutes and try again.' }, 429);
const expired = (rec) => !rec || Date.now() - rec.created > LIMITS.codeMinutes * 60000;

/** New space for a first-time visitor: { id, setCookie } or null when too many were made lately. */
export async function createSpace(request) {
  if (!(await allow(request, 'newspace', 6, 3600)) || !(await allowGlobal('newspace', 200, 3600))) return null;
  const id = newSpaceId();
  await writeSys(`spaces/${id}`, { created: new Date().toISOString() });
  return { id, setCookie: spaceCookieHeader(request, id) };
}

/** Kindle: "give me a code". */
export async function pairStart(request) {
  if (!(await allow(request, 'pairstart', 20, 600))) return tooMany();
  const code = newCode();
  const token = newPollToken();
  await writeSys(`pair/${code}`, { pollHash: hashOf(token), created: Date.now(), space: null, tries: 0 });
  return json({ code, pollToken: token, expiresInMinutes: LIMITS.codeMinutes });
}

/** Website (cookie): "this code is on my Kindle". */
export async function pairClaim(request) {
  const space = current().space;
  if (!space || current().level !== 'admin') return json({ error: 'Open the website in this browser first.' }, 401);
  if (!(await allow(request, 'pairclaim', 12, 600))) return tooMany();
  const body = await request.json().catch(() => null);
  const code = cleanCode(body?.code);
  if (!code) return json({ error: 'The code has 8 letters and numbers, like ABCD-2345.' }, 400);
  const rec = await readSys(`pair/${code}`);
  if (expired(rec)) {
    if (rec) await removeSys(`pair/${code}`);
    return json({ error: 'That code is not right or has run out. Show a new code on the Kindle.' }, 404);
  }
  if (rec.space && rec.space !== space) return json({ error: 'That code is already used.' }, 409);
  await writeSys(`pair/${code}`, { ...rec, space });
  return json({ ok: true });
}

/** Kindle: "was my code claimed yet?" Answers with the device key once, then the code is gone. */
export async function pairPoll(request) {
  if (!(await allow(request, 'pairpoll', 300, 600))) return tooMany();
  const body = await request.json().catch(() => null);
  const code = cleanCode(body?.code);
  const token = typeof body?.pollToken === 'string' ? body.pollToken : '';
  if (!code || !/^[0-9a-f]{48}$/.test(token)) return json({ error: 'Bad request' }, 400);
  const rec = await readSys(`pair/${code}`);
  if (expired(rec)) {
    if (rec) await removeSys(`pair/${code}`);
    return json({ error: 'The code ran out. Show a new one.' }, 410);
  }
  if (hashOf(token) !== rec.pollHash) return json({ error: 'Not your code' }, 403);
  if (!rec.space) return json({ pending: true });
  const key = newDeviceKey();
  await removeSys(`pair/${code}`);
  // several Kindles can share one space (up to MAX_DEVICES: pairing a sixth drops the oldest)
  await run({ space: rec.space, level: 'admin' }, async () => {
    const devices = devicesOf(await readJson('kindle-link'));
    devices.push({ hash: hashOf(key), pairedAt: new Date().toISOString() });
    while (devices.length > MAX_DEVICES) await removeSys(`devices/${devices.shift().hash}`);
    await writeSys(`devices/${hashOf(key)}`, { space: rec.space, created: new Date().toISOString() });
    await writeJson('kindle-link', { devices });
  });
  forgetDeviceCache();
  return json({ key, paired: true }, 200);
}

/** Website: give one linked Kindle a name ("Bedroom"). */
export async function nameDevice(request) {
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 40) : null;
  if (typeof body?.hash !== 'string' || name === null) return json({ error: 'Bad request' }, 400);
  const doc = await readJson('kindle-link');
  const devices = devicesOf(doc);
  const d = devices.find((x) => x.hash === body.hash);
  if (!d) return json({ error: 'That Kindle is not linked' }, 404);
  d.name = name;
  await writeJson('kindle-link', { devices });
  return json({ ok: true, name });
}

/** Website: forget the paired Kindles (their keys stop working). With { hash } only that one. */
export async function unlink(request) {
  const body = await request.json().catch(() => ({}));
  const devices = devicesOf(await readJson('kindle-link'));
  const keep = [];
  for (const d of devices) {
    if (typeof body?.hash === 'string' && body.hash !== d.hash) keep.push(d);
    else await removeSys(`devices/${d.hash}`);
  }
  await writeJson('kindle-link', { devices: keep });
  forgetDeviceCache();
  return json({ ok: true });
}

export { SECURITY_HEADERS };
