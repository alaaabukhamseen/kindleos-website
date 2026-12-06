// Shelves are folders inside the Blob store: books/..., manga/..., apps/..., misc/...
export const SHELVES = [
  { id: 'books', label: 'Books' },
  { id: 'manga', label: 'Manga & comics' },
  { id: 'wallpapers', label: 'Wallpapers' },
  { id: 'updates', label: 'KindleOS updates' },
  { id: 'apps', label: 'Apps' },
  { id: 'misc', label: 'Other' },
];

// KOReader's OPDS browser only offers files it has a reader for (epub, pdf, cbz, ...),
// so the apps shelf is not part of the OPDS feed. Apps are listed in /api/catalog instead.
export const OPDS_SHELVES = ['books', 'manga', 'misc'];

// The Kindle downloads these shelves when it syncs. Apps are never installed automatically:
// running code that arrives from the internet should always be a deliberate step.
export const SYNC_SHELVES = ['books', 'manga', 'wallpapers'];

// The Kindle's storage is FAT32-like: a single file must stay under 4 GB.
export const MAX_BYTES = 3.5 * 1024 ** 3;

export const shelfLabel = (id) => SHELVES.find((s) => s.id === id)?.label ?? id;

// "shelf/filename" - one level only, no dots-only names, no control characters.
const SHELF_IDS = SHELVES.map((s) => s.id);
export function parsePathname(p) {
  if (typeof p !== 'string') return null;
  const parts = p.split('/');
  if (parts.length !== 2) return null;
  const [shelf, name] = parts;
  if (!SHELF_IDS.includes(shelf)) return null;
  if (!name || name.length > 200 || name.startsWith('.')) return null;
  if (/[\x00-\x1f\x7f\\]/.test(name)) return null;
  return { shelf, name, pathname: p };
}

export function naturalCompare(a, b) {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}
