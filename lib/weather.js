// The weather shown in the Kindle's status panel.
//
// The Kindle never calls a weather service: the website fetches it (Open-Meteo, no key needed), keeps it for a
// while, and sends the last known value with the sync manifest. If the service is unreachable the previous value
// is sent rather than nothing, so the panel keeps showing something useful.
import { readJson, writeJson } from './store.js';

const FRESH_MS = 30 * 60 * 1000; // fetch again after half an hour
const KEEP_MS = 12 * 60 * 60 * 1000; // a failed fetch may use a value up to 12 hours old
const URL = 'https://api.open-meteo.com/v1/forecast';

/** A place the website may ask about: { lat, lon, label } or null. */
export function cleanPlace(p) {
  if (p === null || p === undefined) return null;
  if (typeof p !== 'object' || Array.isArray(p)) return null;
  const lat = Number(p.lat);
  const lon = Number(p.lon);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  const label = typeof p.label === 'string' ? p.label.slice(0, 80) : '';
  return { lat, lon, label };
}

/** Turn Open-Meteo's answer into the small object the Kindle stores. */
export function weatherFrom(api) {
  const c = api?.current;
  if (!c) return null;
  const temperature = Number(c.temperature_2m);
  const code = Number(c.weather_code);
  if (!Number.isFinite(temperature) || temperature < -90 || temperature > 60) return null;
  if (!Number.isInteger(code) || code < 0 || code > 99) return null;
  return { temperature: Math.round(temperature), code, is_day: c.is_day === 1 || c.is_day === true };
}

/** What is cached for this exact place, if anything. */
function cachedFor(cache, place) {
  if (!cache || cache.lat !== place.lat || cache.lon !== place.lon) return null;
  const data = cache.data;
  if (!data || typeof data !== 'object') return null;
  return data;
}

/**
 * The weather to put in the manifest. Returns null when no city is set or nothing could ever be fetched.
 * fetchImpl is injectable so the tests never touch the network.
 */
export async function currentWeather(place, { now = Date.now(), fetchImpl = fetch } = {}) {
  place = cleanPlace(place);
  if (!place) return null;
  const cache = await readJson('weather');
  const cached = cachedFor(cache, place);
  const age = cache && Number.isFinite(Date.parse(cache.fetchedAt)) ? now - Date.parse(cache.fetchedAt) : Infinity;
  const withPlace = (data) => ({ ...data, place: place.label });

  if (cached && age < FRESH_MS) return withPlace(cached);

  try {
    const q = new URLSearchParams({
      latitude: String(place.lat),
      longitude: String(place.lon),
      current: 'temperature_2m,weather_code,is_day',
      timezone: 'auto',
    });
    const r = await fetchImpl(`${URL}?${q}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`weather ${r.status}`);
    const data = weatherFrom(await r.json());
    if (!data) throw new Error('weather answer was not usable');
    await writeJson('weather', { lat: place.lat, lon: place.lon, fetchedAt: new Date(now).toISOString(), data });
    return withPlace(data);
  } catch {
    // the service is down or slow: an older value for the same place is better than an empty panel
    if (cached && age < KEEP_MS) return withPlace(cached);
    return null;
  }
}
