// What the website may ask the Kindle to change. The list lives in settings-schema.json and the
// KindleOS plugin carries an identical copy: the Kindle only ever applies keys that are in ITS copy,
// so even a hacked website cannot make it change anything else.
import { createHash } from 'node:crypto';
import schema from './settings-schema.json' with { type: 'json' }; // an import, so Vercel is sure to include the file

export const SCHEMA = schema;
export const WALLPAPER_MODES = SCHEMA.wallpaper_modes.map((m) => m.value);

const BY_KEY = new Map(SCHEMA.settings.map((s) => [s.key, s]));

export const defaultConfig = () => ({ settings: {}, wallpaper: { mode: 'keep' }, weather: null });

/** Check the settings map. Returns { ok, value } or { ok: false, errors: [...] }. */
export function validateSettings(input) {
  const errors = [];
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['settings must be an object'] };
  }
  const value = {};
  for (const def of SCHEMA.settings) {
    if (!(def.key in input)) continue;
    const v = input[def.key];
    if (def.type === 'toggle') {
      if (typeof v !== 'boolean') errors.push(`${def.key}: must be on or off`);
      else value[def.key] = v;
    } else if (def.type === 'number') {
      if (!Number.isInteger(v) || v < def.min || v > def.max) errors.push(`${def.key}: must be a whole number from ${def.min} to ${def.max}`);
      else value[def.key] = v;
    } else if (def.type === 'choice') {
      if (!def.choices.some((c) => c.value === v)) errors.push(`${def.key}: not one of the allowed choices`);
      else value[def.key] = v;
    }
  }
  for (const key of Object.keys(input)) {
    if (!BY_KEY.has(key)) errors.push(`${key}: unknown setting`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

/** wallpapers: names of the pictures that exist on the site. */
export function validateWallpaper(input, wallpapers) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['wallpaper must be an object'] };
  if (!WALLPAPER_MODES.includes(input.mode)) return { ok: false, errors: ['wallpaper.mode: not an allowed mode'] };
  if (input.mode === 'single') {
    if (typeof input.single !== 'string' || !wallpapers.includes(input.single)) {
      return { ok: false, errors: ['wallpaper.single: pick one of the uploaded wallpapers'] };
    }
    return { ok: true, value: { mode: 'single', single: input.single } };
  }
  if (input.mode === 'random' || input.mode === 'order') {
    if (wallpapers.length === 0) return { ok: false, errors: ['wallpaper.mode: upload at least one wallpaper first'] };
  }
  return { ok: true, value: { mode: input.mode } };
}

/** A short fingerprint of the config. The Kindle applies settings only when this changes. */
export function revisionOf(config) {
  const stable = JSON.stringify({ settings: config.settings, wallpaper: config.wallpaper }, (k, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
  return createHash('sha1').update(stable).digest('hex').slice(0, 12);
}

/** Check a status report sent by the Kindle. */
export function cleanReport(b) {
  if (b === null || typeof b !== 'object' || Array.isArray(b)) return null;
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  const list = (v, n, m) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, n).map((x) => x.slice(0, m)) : []);
  return {
    ok: b.ok === true,
    device: str(b.device, 60),
    koreader: str(b.koreader, 40),
    kindleos: typeof b.kindleos === 'string' && /^\d+\.\d+\.\d+$/.test(b.kindleos) ? b.kindleos : undefined,
    battery: Number.isInteger(b.battery) && b.battery >= 0 && b.battery <= 100 ? b.battery : undefined,
    freeMb: Number.isFinite(b.free_mb) && b.free_mb >= 0 ? Math.round(b.free_mb) : undefined,
    revision: str(b.revision, 40),
    // which game-word fingerprint the Kindle actually has, for the "what will sync next" preview
    wordpacks: typeof b.wordpacks === 'string' && /^[0-9a-f]{6,64}$/.test(b.wordpacks) ? b.wordpacks : undefined,
    // the newest KindleOS error on the Kindle, so it can be fixed without SSH
    crash: str(b.crash, 3000),
    downloaded: list(b.downloaded, 200, 200),
    skipped: list(b.skipped, 200, 200),
    // "shelf/name" of every file the Kindle now has (just downloaded or already there): an open site then deletes its copy
    received: (Array.isArray(b.received) ? b.received : []).filter((x) => typeof x === 'string' && /^(books|manga|wallpapers)\/[^/\x00-\x1f\\]{1,200}$/.test(x)).slice(0, 200),
    failed: Array.isArray(b.failed)
      ? b.failed.slice(0, 50).map((f) => ({ name: str(f?.name, 200) || '?', error: str(f?.error, 200) || '?' }))
      : [],
    applied: list(b.applied, 50, 100),
    restartNeeded: list(b.restart_needed, 50, 100),
    // what is on the Kindle: { t: title, a: author, p: percent read 0-100, f: format, s: size in MB } (at most 300)
    library: (Array.isArray(b.library) ? b.library : [])
      .filter((x) => x && typeof x === 'object' && typeof x.t === 'string' && x.t.trim())
      .slice(0, 300)
      .map((x) => ({
        t: x.t.slice(0, 120),
        a: typeof x.a === 'string' ? x.a.slice(0, 80) : undefined,
        p: Number.isFinite(x.p) ? Math.max(0, Math.min(100, Math.round(x.p))) : undefined,
        f: typeof x.f === 'string' ? x.f.slice(0, 8).toLowerCase() : undefined,
        s: Number.isFinite(x.s) && x.s >= 0 ? Math.round(x.s * 10) / 10 : undefined,
        m: x.m === true ? true : undefined,
      })),
  };
}
