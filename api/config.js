// The settings the website sends to the Kindle, and the Kindle's last sync report (admin only).
import { guard, crossSite, deviceLoginEnabled } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { list, readJson, writeJson } from '../lib/store.js';
import { parsePathname, naturalCompare } from '../lib/config.js';
import { SCHEMA, defaultConfig, validateSettings, validateWallpaper, revisionOf } from '../lib/settings.js';

async function wallpaperNames() {
  return (await list())
    .map((f) => parsePathname(f.pathname))
    .filter((p) => p && p.shelf === 'wallpapers')
    .map((p) => p.name)
    .sort(naturalCompare);
}

export async function GET(request) {
  const denied = await guard(request);
  if (denied) return denied;
  const config = (await readJson('settings')) || defaultConfig();
  const status = await readJson('status');
  const log = (await readJson('log'))?.entries || [];
  return json({ schema: SCHEMA, config, revision: revisionOf(config), status, log, wallpapers: await wallpaperNames(), deviceLogin: deviceLoginEnabled() });
}

export async function PUT(request) {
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
  const s = validateSettings(body?.settings ?? {});
  if (!s.ok) return json({ error: s.errors.join('; ') }, 400);
  const w = validateWallpaper(body?.wallpaper ?? { mode: 'keep' }, await wallpaperNames());
  if (!w.ok) return json({ error: w.errors.join('; ') }, 400);
  const config = { settings: s.value, wallpaper: w.value, updatedAt: new Date().toISOString() };
  await writeJson('settings', config);
  return json({ ok: true, config, revision: revisionOf(config) });
}
