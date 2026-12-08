import { scoped } from '../lib/scope.js';
// The words Hangman and Barra Alsalfa play with. The Kindle may read them (its password is enough);
// only the website password may change them. Nothing here can reach the Kindle's settings or files.
import { guard, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { readJson, writeJson } from '../lib/store.js';
import { DEFAULT_PACKS, LIMITS, validatePacks, packsRevision, currentPacks } from '../lib/wordpacks.js';

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const packs = await currentPacks();
  // defaults is what "reset" uses: the words the plugin ships with
  return json({ revision: packsRevision(packs), packs, defaults: DEFAULT_PACKS, limits: LIMITS });
}

async function PUT_handler(request) {
  const denied = await guard(request);
  if (denied) return denied;
  if (crossSite(request) || !(request.headers.get('content-type') || '').includes('application/json')) {
    return json({ error: 'Forbidden' }, 403);
  }
  const text = await request.text();
  if (text.length > 300000) return json({ error: 'That is too much text for the word lists' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Bad request' }, 400);
  }
  const v = validatePacks(body?.packs);
  if (!v.ok) return json({ error: v.errors.join('; ') }, 400);
  await writeJson('wordpacks', { version: 1, packs: v.value, updatedAt: new Date().toISOString() });
  return json({ ok: true, revision: packsRevision(v.value), packs: v.value });
}

export const GET = scoped(GET_handler);
export const PUT = scoped(PUT_handler);
