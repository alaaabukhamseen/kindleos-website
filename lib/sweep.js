// Open mode: files that wait for the Kindle are deleted after a week if it never picked them up.
import { list, remove } from './store.js';
import { SYNC_SHELVES, parsePathname } from './config.js';
import { LIMITS } from './space.js';

export async function sweepPending(now = Date.now()) {
  const old = (await list()).filter((f) => {
    const p = parsePathname(f.pathname);
    return p && SYNC_SHELVES.includes(p.shelf) && now - new Date(f.uploadedAt).getTime() > LIMITS.pendingDays * 86400000;
  });
  for (const f of old) await remove(f.pathname).catch(() => {});
  return old.length;
}
