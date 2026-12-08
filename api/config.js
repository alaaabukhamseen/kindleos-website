import { scoped } from '../lib/scope.js';
// The settings the website sends to the Kindle, the Kindle's last sync report, the weather city, and a preview
// of what the next sync will bring (admin only).
import { guard, crossSite, deviceLoginEnabled } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { list, readJson, writeJson } from '../lib/store.js';
import { parsePathname, naturalCompare, SYNC_SHELVES } from '../lib/config.js';
import { SCHEMA, defaultConfig, validateSettings, validateWallpaper, revisionOf } from '../lib/settings.js';
import { currentPacks, packsRevision } from '../lib/wordpacks.js';
import { buildPreview } from '../lib/preview.js';
import { cleanPlace } from '../lib/weather.js';
import { openMode, devicesOf } from '../lib/space.js';

async function deviceList() {
  const stat = (await readJson('device-status')) || {};
  return devicesOf(await readJson('kindle-link')).map((d) => ({ hash: d.hash, pairedAt: d.pairedAt, name: d.name || '', last: stat[d.hash] || null }));
}

async function siteFiles() {
  const parsed = (await list()).map((f) => ({ ...f, p: parsePathname(f.pathname) })).filter((x) => x.p);
  // open site: wallpapers the Kindle already received are gone from the server but still count as choices
  const gone = openMode() ? (await readJson('kindle-files'))?.wallpapers || [] : [];
  const waiting = parsed.filter((x) => x.p.shelf === 'wallpapers').map((x) => x.p.name);
  return {
    wallpapers: [...new Set([...waiting, ...gone])].sort(naturalCompare),
    waitingWallpapers: waiting,
    synced: parsed.filter((x) => SYNC_SHELVES.includes(x.p.shelf)).map((x) => ({ name: x.p.name })),
  };
}

async function previewOf(config, status, files) {
  return buildPreview({
    files,
    status,
    revision: revisionOf(config),
    packs: packsRevision(await currentPacks()),
  });
}

async function GET_handler(request) {
  const denied = await guard(request);
  if (denied) return denied;
  const config = (await readJson('settings')) || defaultConfig();
  const status = await readJson('status');
  const log = (await readJson('log'))?.entries || [];
  const files = await siteFiles();
  return json({
    schema: SCHEMA,
    config: { ...config, weather: config.weather ?? null },
    revision: revisionOf(config),
    status,
    log,
    wallpapers: files.wallpapers,
    deviceLogin: deviceLoginEnabled(),
    open: openMode(),
    linked: openMode() ? devicesOf(await readJson('kindle-link')).length > 0 : undefined,
    devices: openMode() ? await deviceList() : undefined,
    waitingWallpapers: files.waitingWallpapers,
    preview: await previewOf(config, status, files.synced),
  });
}

async function PUT_handler(request) {
  const denied = await guard(request);
  if (denied) return denied;
  if (crossSite(request) || !(request.headers.get('content-type') || '').includes('application/json')) {
    return json({ error: 'Forbidden' }, 403);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Bad request' }, 400);
  }
  const existing = (await readJson('settings')) || defaultConfig();
  const files = await siteFiles();
  const s = validateSettings(body?.settings ?? existing.settings ?? {});
  if (!s.ok) return json({ error: s.errors.join('; ') }, 400);
  const w = validateWallpaper(body?.wallpaper ?? existing.wallpaper ?? { mode: 'keep' }, files.wallpapers);
  if (!w.ok) return json({ error: w.errors.join('; ') }, 400);
  // weather is optional: leave it alone unless the request mentions it; null means "remove it"
  let weather = existing.weather ?? null;
  if (body && Object.prototype.hasOwnProperty.call(body, 'weather')) {
    if (body.weather === null) weather = null;
    else {
      weather = cleanPlace(body.weather);
      if (!weather) return json({ error: 'weather: choose a city from the list' }, 400);
    }
  }
  const config = { settings: s.value, wallpaper: w.value, weather, updatedAt: new Date().toISOString() };
  await writeJson('settings', config);
  const status = await readJson('status');
  return json({
    ok: true,
    config,
    revision: revisionOf(config),
    preview: await previewOf(config, status, files.synced),
  });
}

export const GET = scoped(GET_handler);
export const PUT = scoped(PUT_handler);
