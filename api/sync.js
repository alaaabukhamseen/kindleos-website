import { scoped } from '../lib/scope.js';
// Everything the Kindle calls during a sync: the manifest, the report, and the tiny ping used by
// "Check connection". They share one function because Vercel's Hobby plan allows only 12 serverless
// functions per deployment; vercel.json rewrites /api/sync/manifest, /api/sync/report and
// /api/sync/ping here with ?action=... so the Kindle still uses the same addresses.
import { guard, crossSite } from '../lib/auth.js';
import { origin, json } from '../lib/http.js';
import { list, readJson, writeJson, remove, directLinks } from '../lib/store.js';
import { openMode, LIMITS, current, devicesOf } from '../lib/space.js';
import { pairStart, pairClaim, pairPoll, unlink, nameDevice } from '../lib/pairing.js';
import { sweepPending } from '../lib/sweep.js';
import { parsePathname, naturalCompare, SYNC_SHELVES } from '../lib/config.js';
import { defaultConfig, revisionOf, cleanReport } from '../lib/settings.js';
import { currentPacks, packsRevision } from '../lib/wordpacks.js';
import { checksumsFor } from '../lib/checksums.js';
import { currentWeather } from '../lib/weather.js';

const actionOf = (request) => new URL(request.url).searchParams.get('action') || 'manifest';

async function GET_handler(request) {
  const action = actionOf(request);
  const denied = await guard(request, 'device');
  if (denied) return denied;

  if (action === 'ping') {
    // the smallest possible answer: the website is reachable and the Kindle password is right
    return json({ ok: true, time: new Date().toISOString() });
  }
  if (action !== 'manifest') return json({ error: 'Not found' }, 404);

  // what the Kindle asks for when it syncs: the settings to apply and the list of files to have
  if (openMode()) await sweepPending().catch(() => {});
  const config = (await readJson('settings')) || defaultConfig();
  const base = origin(request);
  const synced = (await list())
    .map((f) => ({ f, p: parsePathname(f.pathname) }))
    .filter((x) => x.p && SYNC_SHELVES.includes(x.p.shelf))
    .sort((a, b) => naturalCompare(a.f.pathname, b.f.pathname));
  // SHA-256 for files that were already hashed (or can be hashed within this request's budget); omitted otherwise
  const hashes = await checksumsFor(synced.map(({ f, p }) => ({ pathname: p.pathname, size: f.size })));
  // big files: addresses straight at the storage, so the Kindle is not cut off by the website's 60-second limit
  const direct = await directLinks(synced.map(({ p }) => p.pathname)).catch(() => ({}));
  const files = synced.map(({ f, p }) => ({
    shelf: p.shelf,
    name: p.name,
    size: f.size,
    ...(f.uploadedAt ? { added: Math.floor(new Date(f.uploadedAt).getTime() / 1000) } : {}),
    ...(hashes[p.pathname] ? { sha256: hashes[p.pathname] } : {}),
    url: `${base}/api/files/${p.shelf}/${encodeURIComponent(p.name)}`,
    ...(direct[p.pathname] ? { direct: direct[p.pathname] } : {}),
  }));
  // no city set = tell the Kindle to forget the old value; a fetch failure sends nothing, so the old value stays
  const weather = config.weather ? await currentWeather(config.weather).catch(() => null) : { none: true };
  return json({
    now: Math.floor(Date.now() / 1000), // lets the Kindle compare "added" with its own clock, even a wrong one
    revision: revisionOf(config),
    generatedAt: new Date().toISOString(),
    settings: config.settings,
    wallpaper: config.wallpaper,
    // the Kindle downloads /api/wordpacks only when this fingerprint changed
    wordpacks: { revision: packsRevision(await currentPacks()) },
    weather: weather || undefined,
    files,
  });
}

async function POST_handler(request) {
  const action = actionOf(request);
  // pairing (open mode only): the Kindle asks for a code and waits; the website claims it
  if (action === 'pair-start' || action === 'pair-claim' || action === 'pair-poll' || action === 'unlink' || action === 'device-name') {
    if (!openMode()) return json({ error: 'Not found' }, 404);
    if (action === 'pair-start') return pairStart(request);
    if (action === 'pair-poll') return pairPoll(request);
    if (crossSite(request)) return json({ error: 'Forbidden' }, 403);
    if (action === 'pair-claim') return pairClaim(request);
    const denied = await guard(request);
    if (denied) return denied;
    return action === 'device-name' ? nameDevice(request) : unlink(request);
  }
  if (action !== 'report') return json({ error: 'Not found' }, 404);
  const denied = await guard(request, 'device');
  if (denied) return denied;
  if (crossSite(request)) return json({ error: 'Forbidden' }, 403);
  const text = await request.text();
  if (text.length > 70000) return json({ error: 'Report too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Bad request' }, 400);
  }
  const report = cleanReport(body);
  if (!report) return json({ error: 'Bad report' }, 400);
  const receivedAt = new Date().toISOString();
  await writeJson('status', { ...report, receivedAt });
  // a short history for the Activity list: the newest 40 syncs
  const old = (await readJson('log'))?.entries;
  const entry = { at: receivedAt, ok: report.ok, downloaded: report.downloaded.length, failed: report.failed.length,
    applied: report.applied.length, kindleos: report.kindleos, battery: report.battery,
    problem: report.failed[0] ? `${report.failed[0].name}: ${report.failed[0].error}`.slice(0, 200) : undefined,
    files: report.downloaded.slice(0, 5) };
  await writeJson('log', { entries: [entry, ...(Array.isArray(old) ? old : [])].slice(0, 40) });
  if (openMode() && current().device) {
    // each linked Kindle's own last report, for the list on the Kindle tab
    const all = (await readJson('device-status')) || {};
    all[current().device] = { at: receivedAt, ok: report.ok, battery: report.battery, kindleos: report.kindleos, device: report.device };
    const linked = new Set(devicesOf(await readJson('kindle-link')).map((d) => d.hash));
    for (const k of Object.keys(all)) if (!linked.has(k)) delete all[k];
    await writeJson('device-status', all);
  }
  if (openMode() && report.received.length) {
    // The website keeps a file until EVERY linked Kindle has it, then deletes its copy. It only remembers wallpaper names.
    const who = current().device;
    const linked = devicesOf(await readJson('kindle-link')).map((d) => d.hash);
    const delivered = (await readJson('delivered'))?.files || {};
    const have = new Set((await readJson('kindle-files'))?.wallpapers || []);
    for (const path of report.received) {
      const p = parsePathname(path);
      if (!p || !SYNC_SHELVES.includes(p.shelf)) continue;
      if (p.shelf === 'wallpapers') have.add(p.name);
      const got = new Set([...(delivered[p.pathname] || []), ...(who ? [who] : [])]);
      if (linked.length > 0 && linked.every((h) => got.has(h))) {
        await remove(p.pathname).catch(() => {});
        delete delivered[p.pathname];
      } else delivered[p.pathname] = [...got];
    }
    // forget entries of files that are gone, so the list stays short
    const present = new Set((await list()).map((f) => f.pathname));
    for (const k of Object.keys(delivered)) if (!present.has(k)) delete delivered[k];
    await writeJson('delivered', { files: delivered });
    await writeJson('kindle-files', { wallpapers: [...have].slice(-200) });
  }
  return json({ ok: true });
}

export const GET = scoped(GET_handler);
export const POST = scoped(POST_handler);
