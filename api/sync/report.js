// The Kindle tells the website how its last sync went. The website shows it on the Kindle page.
import { guard, crossSite } from '../../lib/auth.js';
import { json } from '../../lib/http.js';
import { readJson, writeJson } from '../../lib/store.js';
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
  const receivedAt = new Date().toISOString();
  await writeJson('status', { ...report, receivedAt });
  // a short history for the Activity list: the newest 40 syncs
  const old = (await readJson('log'))?.entries;
  const entry = { at: receivedAt, ok: report.ok, downloaded: report.downloaded.length, failed: report.failed.length,
    applied: report.applied.length, alaaos: report.alaaos, battery: report.battery,
    problem: report.failed[0] ? `${report.failed[0].name}: ${report.failed[0].error}`.slice(0, 200) : undefined,
    files: report.downloaded.slice(0, 5) };
  await writeJson('log', { entries: [entry, ...(Array.isArray(old) ? old : [])].slice(0, 40) });
  return json({ ok: true });
}
