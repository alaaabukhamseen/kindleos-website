import { scoped } from '../lib/scope.js';
import { guard, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { parsePathname } from '../lib/config.js';
import { remove, readJson, writeJson } from '../lib/store.js';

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
  const t = parsePathname(body?.pathname);
  if (!t) return json({ error: 'Bad path' }, 400);
  await remove(t.pathname); // one file, exactly the one the user clicked
  if (t.shelf === 'wallpapers') {
    // the Kindle must not be told to show a picture that no longer exists
    const cfg = await readJson('settings');
    if (cfg?.wallpaper?.mode === 'single' && cfg.wallpaper.single === t.name) {
      await writeJson('settings', { ...cfg, wallpaper: { mode: 'keep' }, updatedAt: new Date().toISOString() });
    }
  }
  return json({ ok: true });
}

export const POST = scoped(POST_handler);
