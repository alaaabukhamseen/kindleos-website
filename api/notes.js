import { scoped } from '../lib/scope.js';
// Notes. GET gives the whole list (with deleted notes marked, so the Kindle can drop them too).
// POST merges the notes you send into the list. The Kindle's password may do this too (and nothing else that writes):
// it can only add or change notes, never files, settings or updates.
import { guard, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { readJson, writeJson } from '../lib/store.js';
import { mergeNotes } from '../lib/notes.js';

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const doc = await readJson('notes');
  return json({ notes: mergeNotes(doc?.notes, []) });
}

async function POST_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  if (crossSite(request) || !(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Forbidden' }, 403);
  const text = await request.text();
  if (text.length > 400000) return json({ error: 'Too much text at once' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Bad request' }, 400);
  }
  if (!Array.isArray(body?.notes)) return json({ error: 'Send {"notes": [...]}' }, 400);
  const doc = await readJson('notes');
  const merged = mergeNotes(doc?.notes, body.notes);
  await writeJson('notes', { notes: merged, updatedAt: new Date().toISOString() });
  return json({ notes: merged });
}

export const GET = scoped(GET_handler);
export const POST = scoped(POST_handler);
