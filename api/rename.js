import { scoped } from '../lib/scope.js';
import { guard, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { parsePathname } from '../lib/config.js';
import { rename, stat, readJson, writeJson } from '../lib/store.js';

// Rename one file inside its shelf. Never overwrites: if the new name is taken the answer is an error.
async function POST_handler(request) {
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
  const from = parsePathname(body?.pathname);
  if (!from) return json({ error: 'Bad path' }, 400);
  const to = parsePathname(`${from.shelf}/${typeof body?.name === 'string' ? body.name.trim() : ''}`);
  if (!to) return json({ error: 'That name cannot be used (no slashes, not empty, not starting with a dot).' }, 400);
  if (to.pathname === from.pathname) return json({ ok: true });
  if (!(await stat(from.pathname))) return json({ error: 'File not found' }, 404);
  if (await stat(to.pathname)) return json({ error: 'A file with that name already exists.' }, 409);
  await rename(from.pathname, to.pathname);
  if (from.shelf === 'wallpapers') {
    const cfg = await readJson('settings');
    if (cfg?.wallpaper?.mode === 'single' && cfg.wallpaper.single === from.name) {
      await writeJson('settings', { ...cfg, wallpaper: { ...cfg.wallpaper, single: to.name }, updatedAt: new Date().toISOString() });
    }
  }
  return json({ ok: true, pathname: to.pathname });
}

export const POST = scoped(POST_handler);
