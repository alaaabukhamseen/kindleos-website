import { scoped } from '../lib/scope.js';
// Browser uploads go straight to Vercel Blob (they cannot pass through a function: 4.5 MB body limit).
// This route only hands out a short-lived upload token, after checking the password.
import { handleUpload } from '@vercel/blob/client';
import { checkAuth, authLevel, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { parsePathname, MAX_BYTES } from '../lib/config.js';
import { localMode, writeLocal, list, listRaw, readJson, stat, externalOn, storageMaxBytes, signedUpload, parsePart } from '../lib/store.js';
import { openMode, LIMITS, current, prefix, devicesOf } from '../lib/space.js';

// open mode: a visitor may only add a limited amount (what waits for the Kindle counts, what it already took does not)
// size = this upload (one part, for a big file); total = the whole file
async function roomFor(size, total = size) {
  // the one catch of the shared website: a Kindle must be linked first (this also keeps anonymous visitors from using it as free storage)
  if (!devicesOf(await readJson('kindle-link')).length) return 'Link your Kindle first (Kindle tab). Then you can add files for it.';
  const cap = storageMaxBytes() ?? LIMITS.maxFileBytes; // the outside storage decides how big one piece may be
  const whole = storageMaxBytes() ? LIMITS.maxBookBytes : LIMITS.maxFileBytes; // a file kept in parts may be bigger
  const pendingCap = Math.max(LIMITS.maxPendingBytes, whole); // always room for at least one biggest file
  if (size > cap) return `A file can be at most ${Math.round(cap / 1048576)} MB on the shared website.`;
  if (total > whole) return `A file can be at most ${Math.round(whole / 1048576)} MB on the shared website.`;
  const mine = (await list()).filter((f) => !f.pathname.startsWith('config/'));
  if (mine.length >= LIMITS.maxPendingFiles) return `At most ${LIMITS.maxPendingFiles} files can wait for the Kindle. Sync it first.`;
  // parts that are still arriving count too
  const bytes = (await listRaw()).filter((f) => !f.pathname.startsWith('config/')).reduce((n, f) => n + f.size, 0);
  if (bytes + size > pendingCap) return 'Too much is waiting for the Kindle. Sync it first.';
  return null;
}

async function POST_handler(request) {
  if (crossSite(request)) return json({ error: 'Forbidden' }, 403);
  const url = new URL(request.url);

  // Local testing only: no Blob store on your PC, so write into .data/ instead.
  if (localMode() && url.searchParams.has('dev')) {
    if (checkAuth(request) !== true) return json({ error: 'Login required' }, authLevel(request) === 'device' ? 403 : 401);
    const t = parsePathname(url.searchParams.get('path'));
    if (!t) return json({ error: 'Bad path' }, 400);
    if (openMode()) {
      const size = Number(request.headers.get('content-length') || 0);
      const why = await roomFor(size);
      if (why) return json({ error: why }, 413);
    }
    try {
      await writeLocal(t.pathname, request.body);
    } catch (e) {
      return json({ error: e.code === 'EEXIST' ? 'A file with this name already exists' : e.message }, 409);
    }
    return json({ ok: true });
  }

  // Outside storage (S3-compatible or Supabase): the browser asks for an address it may upload ONE file to, and then sends the file there itself.
  if (externalOn()) {
    const req = await request.json().catch(() => null);
    if (!req || typeof req.pathname !== 'string') return json({ error: 'Bad request' }, 400);
    if (checkAuth(request) !== true) return json({ error: 'Login required' }, authLevel(request) === 'device' ? 403 : 401);
    // a big file arrives as several parts: "<name>.kos-part-0002-of-0012", each at most one piece of the storage
    const part = parsePart(req.pathname.split('/').slice(1).join('/'));
    const base = part ? parsePathname(`${req.pathname.split('/')[0]}/${part.base}`) : null;
    const t = part ? base && { ...base, pathname: req.pathname } : parsePathname(req.pathname);
    if (!t) return json({ error: 'Bad file name or shelf' }, 400);
    const size = Number(req.size) || 0;
    const total = part ? Number(req.total) || size * part.of : size;
    if (openMode()) {
      if (!current().space) return json({ error: 'Not your folder' }, 403);
      const why = await roomFor(size, total);
      if (why) return json({ error: why }, 413);
    } else if (size > storageMaxBytes() || total > MAX_BYTES) {
      return json({ error: `A file can be at most ${Math.round(Math.min(MAX_BYTES, part ? MAX_BYTES : storageMaxBytes()) / 1048576)} MB.` }, 413);
    }
    if (part && part.of > 9999) return json({ error: 'Too many parts' }, 400);
    if ((await stat(t.pathname)) || (base && (await stat(base.pathname)))) return json({ error: 'A file with this name already exists' }, 409);
    try {
      return json(await signedUpload(t.pathname));
    } catch (e) {
      if (e.exists) return json({ error: 'A file with this name already exists' }, 409);
      console.error(e);
      return json({ error: 'The file storage did not answer. Try again in a moment.' }, 502);
    }
  }

  // Token requests are checked here. The "upload completed" callback is signed by Vercel Blob itself.
  const body = await request.json().catch(() => null);
  if (!body) return json({ error: 'Bad request' }, 400);
  if (body.type === 'blob.generate-client-token' && checkAuth(request) !== true) {
    return json({ error: 'Login required' }, authLevel(request) === 'device' ? 403 : 401);
  }
  try {
    const result = await handleUpload({
      request,
      body,
      onBeforeGenerateToken: async (pathname) => {
        if (checkAuth(request) !== true) throw new Error('Login required');
        if (openMode()) {
          // the browser sends the full path; it must be inside this visitor's own space
          if (!current().space || !pathname.startsWith(prefix())) throw new Error('Not your folder');
          if (!parsePathname(pathname.slice(prefix().length))) throw new Error('Bad file name or shelf');
          const why = await roomFor(0);
          if (why) throw new Error(why);
        } else if (!parsePathname(pathname)) throw new Error('Bad file name or shelf');
        return {
          addRandomSuffix: false, // keep the real file name
          allowOverwrite: false, // never replace an existing file
          maximumSizeInBytes: openMode() ? LIMITS.maxFileBytes : MAX_BYTES,
        };
      },
    });
    return json(result);
  } catch (e) {
    return json({ error: e.message }, 400);
  }
}

export const POST = scoped(POST_handler);
