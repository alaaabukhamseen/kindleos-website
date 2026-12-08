import { scoped } from '../../lib/scope.js';
// The newest KindleOS update that is ready (both files uploaded, description valid, zip present with the right size).
// Only the Kindle's button asks for this; nothing is ever pushed to the Kindle.
import { guard } from '../../lib/auth.js';
import { json } from '../../lib/http.js';
import { list, read } from '../../lib/store.js';
import { parsePathname } from '../../lib/config.js';
import { compareVersions, versionOfJsonName, cleanUpdate } from '../../lib/updates.js';

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const files = (await list())
    .map((f) => ({ f, p: parsePathname(f.pathname) }))
    .filter((x) => x.p && x.p.shelf === 'updates');
  const sizes = new Map(files.map((x) => [x.p.name, x.f.size]));
  const candidates = files
    .map((x) => ({ name: x.p.name, version: versionOfJsonName(x.p.name) }))
    .filter((c) => c.version)
    .sort((a, b) => compareVersions(b.version, a.version));
  const ignored = [];
  for (const c of candidates) {
    const file = await read(`updates/${c.name}`);
    if (!file || file.size > 20000) { ignored.push(`${c.name}: unreadable`); continue; }
    let doc;
    try {
      doc = JSON.parse(await new Response(file.stream).text());
    } catch {
      ignored.push(`${c.name}: not valid JSON`);
      continue;
    }
    const checked = cleanUpdate(doc, c.version);
    if (!checked.ok) { ignored.push(`${c.name}: ${checked.error}`); continue; }
    if (sizes.get(checked.value.file) !== checked.value.size) {
      ignored.push(`${c.name}: the zip ${checked.value.file} is missing or a different size`);
      continue;
    }
    return json({ ...checked.value, ignored });
  }
  return json({ version: null, ignored });
}

export const GET = scoped(GET_handler);
