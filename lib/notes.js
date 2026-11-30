// Notes written on the website or on the Kindle. Both sides keep the full list and merge by id, newest edit wins.
// A deleted note stays in the list for a while as a "tombstone" so the other side learns that it was deleted.
export const MAX_NOTES = 300;
export const MAX_TEXT = 20000;
export const MAX_TITLE = 120;
export const MAX_FUTURE_SECONDS = 24 * 3600;
const KEEP_DELETED_SECONDS = 60 * 24 * 3600;
const ID = /^[A-Za-z0-9_-]{6,40}$/;

/** One note from outside, checked: { id, title, text, updated, deleted } or null. */
export function cleanNote(n) {
  if (n === null || typeof n !== 'object' || Array.isArray(n)) return null;
  if (typeof n.id !== 'string' || !ID.test(n.id)) return null;
  if (!Number.isInteger(n.updated) || n.updated < 0 || n.updated > 4102444800) return null; // seconds since 1970, before the year 2100
  const deleted = n.deleted === true;
  const title = typeof n.title === 'string' ? n.title.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, MAX_TITLE) : '';
  const text = typeof n.text === 'string' ? n.text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').slice(0, MAX_TEXT) : '';
  return { id: n.id, title, text: deleted ? '' : text, updated: n.updated, deleted };
}

/** Merge two lists (existing first). For the same id the larger `updated` wins; on a tie, a deletion wins. */
export function mergeNotes(existing, incoming, now = Math.floor(Date.now() / 1000)) {
  const byId = new Map();
  for (const raw of [...(existing || []), ...(incoming || [])]) {
    const n = cleanNote(raw);
    if (!n) continue;
    // a clock set far in the future (a Kindle with a wrong date, or a hostile one) must not make a note impossible to
    // ever edit or delete again: "newest wins" would otherwise be won forever
    n.updated = Math.min(n.updated, now + MAX_FUTURE_SECONDS);
    const old = byId.get(n.id);
    if (!old || n.updated > old.updated || (n.updated === old.updated && n.deleted && !old.deleted)) byId.set(n.id, n);
  }
  let all = [...byId.values()].filter((n) => !n.deleted || now - n.updated < KEEP_DELETED_SECONDS);
  const live = all.filter((n) => !n.deleted).sort((a, b) => b.updated - a.updated).slice(0, MAX_NOTES);
  const dead = all.filter((n) => n.deleted).sort((a, b) => b.updated - a.updated).slice(0, 200);
  return [...live, ...dead];
}

export const liveNotes = (list) => (list || []).filter((n) => !n.deleted);
