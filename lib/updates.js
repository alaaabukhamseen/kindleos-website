// KindleOS updates. The website only STORES and LISTS them: the Kindle itself checks the signature with a key
// the website never has, so even a hacked website cannot make the Kindle install anything.
export const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;
export const MAX_UPDATE_BYTES = 5 * 1024 * 1024;

export function parseVersion(v) {
  const m = VERSION_RE.exec(String(v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** <0 when a is older than b, 0 when equal, >0 when newer. Both must be valid versions. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** "kindleos-0.2.1.json" -> "0.2.1", anything else -> null */
export function versionOfJsonName(name) {
  const m = /^kindleos-(\d+\.\d+\.\d+)\.json$/.exec(name);
  return m ? m[1] : null;
}

/** Check the signed description of an update. Returns { ok, value } or { ok: false, error }. */
export function cleanUpdate(doc, version) {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, error: 'not an object' };
  if (doc.version !== version) return { ok: false, error: 'version does not match the file name' };
  if (doc.file !== `kindleos-${version}.zip`) return { ok: false, error: 'file name does not match the version' };
  if (typeof doc.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(doc.sha256)) return { ok: false, error: 'bad sha256' };
  if (typeof doc.mac !== 'string' || !/^[0-9a-f]{64}$/.test(doc.mac)) return { ok: false, error: 'bad signature' };
  if (!Number.isInteger(doc.size) || doc.size < 1 || doc.size > MAX_UPDATE_BYTES) return { ok: false, error: 'bad size' };
  const notes = typeof doc.notes === 'string' ? doc.notes.slice(0, 500) : '';
  return { ok: true, value: { version, file: doc.file, sha256: doc.sha256, size: doc.size, mac: doc.mac, notes } };
}
