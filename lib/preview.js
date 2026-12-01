// "What will sync next": a plain-language diff between what the website has and what the Kindle had at its last
// sync. It is a best guess from the last report (the Kindle only names the files it saw), not a promise: the
// Kindle still decides, and it never overwrites a file that is already there.
import { DEFAULT_PACKS, packsRevision } from './wordpacks.js';

const SHOW = 25;

/**
 * files:     [{ name }] from the synced shelves
 * status:    the last report stored by /api/sync/report, or null
 * revision:  the current settings fingerprint
 * packs:     the current word-list fingerprint
 */
export function buildPreview({ files, status, revision, packs }) {
  const known = new Set([...(status?.skipped || []), ...(status?.downloaded || [])]);
  const newFiles = files.map((f) => f.name).filter((n) => !known.has(n));
  const firstSync = !status;
  // the built-in lists the plugin ships are identical to the default packs, so no download is due for those
  const defaultPacks = packsRevision(DEFAULT_PACKS);
  const kindlePacks = status?.wordpacks || defaultPacks;
  return {
    firstSync,
    fileCount: firstSync ? files.length : newFiles.length,
    files: (firstSync ? files.map((f) => f.name) : newFiles).slice(0, SHOW),
    moreFiles: Math.max(0, (firstSync ? files.length : newFiles.length) - SHOW),
    settings: firstSync ? true : revision !== status.revision,
    words: firstSync ? false : packs !== kindlePacks,
    // a report is capped at 200 names per list, so a very large library can look smaller than it is
    partialReport: (status?.skipped?.length || 0) >= 200 || (status?.downloaded?.length || 0) >= 200,
  };
}
