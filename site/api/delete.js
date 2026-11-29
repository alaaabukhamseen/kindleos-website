import { guard, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { parsePathname } from '../lib/config.js';
import { remove } from '../lib/store.js';

export async function POST(request) {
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
  return json({ ok: true });
}
