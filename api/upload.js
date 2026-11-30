// Browser uploads go straight to Vercel Blob (they cannot pass through a function: 4.5 MB body limit).
// This route only hands out a short-lived upload token, after checking the password.
import { handleUpload } from '@vercel/blob/client';
import { checkAuth, authLevel, crossSite } from '../lib/auth.js';
import { json } from '../lib/http.js';
import { parsePathname, MAX_BYTES } from '../lib/config.js';
import { localMode, writeLocal } from '../lib/store.js';

export async function POST(request) {
  if (crossSite(request)) return json({ error: 'Forbidden' }, 403);
  const url = new URL(request.url);

  // Local testing only: no Blob store on your PC, so write into .data/ instead.
  if (localMode() && url.searchParams.has('dev')) {
    if (checkAuth(request) !== true) return json({ error: 'Login required' }, authLevel(request) === 'device' ? 403 : 401);
    const t = parsePathname(url.searchParams.get('path'));
    if (!t) return json({ error: 'Bad path' }, 400);
    try {
      await writeLocal(t.pathname, request.body);
    } catch (e) {
      return json({ error: e.code === 'EEXIST' ? 'A file with this name already exists' : e.message }, 409);
    }
    return json({ ok: true });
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
        if (!parsePathname(pathname)) throw new Error('Bad file name or shelf');
        return {
          addRandomSuffix: false, // keep the real file name
          allowOverwrite: false, // never replace an existing file
          maximumSizeInBytes: MAX_BYTES,
        };
      },
    });
    return json(result);
  } catch (e) {
    return json({ error: e.message }, 400);
  }
}
