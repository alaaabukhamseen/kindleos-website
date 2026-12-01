// "Check connection" on the Kindle: the smallest possible request that proves the website is reachable and
// the Kindle password is right. It touches nothing and downloads nothing.
import { guard } from '../../lib/auth.js';
import { json } from '../../lib/http.js';

export async function GET(request) {
  const denied = await guard(request, 'device');
  if (denied) return denied;
  return json({ ok: true, time: new Date().toISOString() });
}
