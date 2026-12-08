import { scoped } from '../lib/scope.js';
import { guard } from '../lib/auth.js';
import { origin } from '../lib/http.js';
import { list } from '../lib/store.js';
import { rootFeed, shelfFeed, OPDS_HEADERS } from '../lib/opds.js';
import { OPDS_SHELVES } from '../lib/config.js';

async function GET_handler(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  const shelf = new URL(request.url).searchParams.get('shelf');
  const files = await list();
  const base = origin(request);
  if (!shelf) return new Response(rootFeed(base, files), { headers: OPDS_HEADERS });
  if (!OPDS_SHELVES.includes(shelf)) return new Response('Unknown shelf', { status: 404 });
  return new Response(shelfFeed(base, shelf, files), { headers: OPDS_HEADERS });
}

export const GET = scoped(GET_handler);
