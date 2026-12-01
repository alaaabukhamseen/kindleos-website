// SHA-256 fingerprints for the files the Kindle downloads, so a damaged download is noticed and retried.
//
// Hashing a file means reading it once. The answers are cached in config/checksums.json, keyed by name and size,
// so each file is read once ever. Very large files are skipped (they are still size-checked by the Kindle, and a
// resume is still safe): reading hundreds of megabytes inside one serverless request is not dependable.
import { createHash } from 'node:crypto';
import { read, readJson, writeJson } from './store.js';

const MAX_BYTES = 64 * 1024 * 1024;
const BUDGET_MS = 3500; // leave time for the rest of the manifest inside Vercel's limit

/**
 * { pathname: sha256 } for as many of the given files as can be hashed now.
 * files: [{ pathname, size }]. Never throws for one unreadable file.
 */
export async function checksumsFor(files, { now = Date.now } = {}) {
  const cache = (await readJson('checksums'))?.files || {};
  const wanted = files.filter((f) => f.size >= 0 && f.size <= MAX_BYTES);
  const next = {};
  const result = {};

  // reuse what was already worked out for an unchanged file
  for (const f of wanted) {
    const old = cache[f.pathname];
    if (old && old.size === f.size && /^[0-9a-f]{64}$/.test(old.sha256 || '')) {
      next[f.pathname] = old;
      result[f.pathname] = old.sha256;
    }
  }

  const todo = wanted.filter((f) => !result[f.pathname]).sort((a, b) => a.size - b.size);
  const started = now();
  for (const f of todo) {
    if (now() - started > BUDGET_MS) break;
    try {
      const h = createHash('sha256');
      const file = await read(f.pathname);
      if (!file) continue;
      for await (const chunk of file.stream) h.update(chunk);
      const sha256 = h.digest('hex');
      next[f.pathname] = { size: f.size, sha256 };
      result[f.pathname] = sha256;
    } catch {
      // unreadable right now: it simply has no checksum this time
    }
  }

  if (JSON.stringify(cache) !== JSON.stringify(next)) await writeJson('checksums', { files: next });
  return result;
}
