// The Kindle tells the website how its last sync went. The website shows it on the Kindle page.
import { guard, crossSite } from '../../lib/auth.js';
import { json } from '../../lib/http.js';
import { writeJson } from '../../lib/store.js';
import { cleanReport } from '../../lib/settings.js';

export async function POST(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  if (crossSite(request)) return json({ error: 'Forbidden' }, 403);
  const text = await request.text();
  if (text.length > 20000) return json({ error: 'Report too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Bad request' }, 400);
  }
  const report = cleanReport(body);
  if (!report) return json({ error: 'Bad report' }, 400);
  await writeJson('status', { ...report, receivedAt: new Date().toISOString() });
  return json({ ok: true });
}
