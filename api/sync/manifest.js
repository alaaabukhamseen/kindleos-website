// What the Kindle asks for when it syncs: the settings to apply and the list of files to have.
import { guard } from '../../lib/auth.js';
import { origin, json } from '../../lib/http.js';
import { list, readJson } from '../../lib/store.js';
import { parsePathname, naturalCompare, SYNC_SHELVES } from '../../lib/config.js';
import { defaultConfig, revisionOf } from '../../lib/settings.js';
import { currentPacks, packsRevision } from '../../lib/wordpacks.js';

export async function GET(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const config = (await readJson('settings')) || defaultConfig();
  const base = origin(request);
  const files = (await list())
    .map((f) => ({ f, p: parsePathname(f.pathname) }))
    .filter((x) => x.p && SYNC_SHELVES.includes(x.p.shelf))
    .sort((a, b) => naturalCompare(a.f.pathname, b.f.pathname))
    .map(({ f, p }) => ({
      shelf: p.shelf,
      name: p.name,
      size: f.size,
      url: `${base}/api/files/${p.shelf}/${encodeURIComponent(p.name)}`,
    }));
  return json({
    revision: revisionOf(config),
    generatedAt: new Date().toISOString(),
    settings: config.settings,
    wallpaper: config.wallpaper,
    // the Kindle downloads /api/wordpacks only when this fingerprint changed
    wordpacks: { revision: packsRevision(await currentPacks()) },
    files,
  });
}
