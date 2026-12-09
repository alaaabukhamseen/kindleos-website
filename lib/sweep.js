// Open mode: files that wait for the Kindle are deleted after a week if it never picked them up.
import { list, listRaw, listIncomplete, remove, storageMaxBytes } from './store.js';
import { SYNC_SHELVES, parsePathname } from './config.js';
import { LIMITS } from './space.js';

export async function sweepPending(now = Date.now()) {
  // a PIECE bigger than allowed (the browser sends pieces straight to the outside storage, which cannot be told the
  // exact size beforehand) is deleted; a big file kept in parts is only judged by its pieces
  const cap = storageMaxBytes() ?? LIMITS.maxFileBytes;
  const big = (await listRaw()).filter((f) => {
    const p = parsePathname(f.pathname.replace(/\.kos-part-\d{4}-of-\d{4}$/, ''));
    return p && SYNC_SHELVES.includes(p.shelf) && f.size > cap;
  });
  const old = (await list()).filter((f) => {
    const p = parsePathname(f.pathname);
    return p && SYNC_SHELVES.includes(p.shelf) && now - new Date(f.uploadedAt).getTime() > LIMITS.pendingDays * 86400000;
  });
  // an upload that stopped half way leaves parts behind: gone after a day
  const stuck = (await listIncomplete()).filter((f) => now - new Date(f.uploadedAt).getTime() > 86400000);
  for (const f of [...big, ...old, ...stuck]) await remove(f.pathname).catch(() => {});
  return big.length + old.length + stuck.length;
}
