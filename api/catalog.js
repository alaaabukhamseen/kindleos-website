import { scoped } from '../lib/scope.js';
// JSON list of everything, for Kindle-side tools (the future app installer).
import { guard } from '../lib/auth.js';
import { origin, json } from '../lib/http.js';
import { list } from '../lib/store.js';
import { parsePathname, naturalCompare } from '../lib/config.js';

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const base = origin(request);
  const files = (await list())
    .map((f) => ({ f, p: parsePathname(f.pathname) }))
    .filter((x) => x.p)
    .sort((a, b) => naturalCompare(a.f.pathname, b.f.pathname))
    .map(({ f, p }) => ({
      shelf: p.shelf,
      name: p.name,
      size: f.size,
      uploadedAt: f.uploadedAt,
      url: `${base}/api/files/${p.shelf}/${encodeURIComponent(p.name)}`,
    }));
  return json({ files });
}

export const GET = scoped(GET_handler);
