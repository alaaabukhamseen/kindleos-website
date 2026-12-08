// Wraps an API handler so that, in open mode, it runs inside the visitor's space: the store then reads and writes
// only that space's folder. In password mode the wrapper does nothing.
import { run, openMode, spaceFromCookie, spaceFromDeviceKey, basicPassword, deviceKeyHash } from './space.js';
import { readSys } from './store.js';

const USER = process.env.LIBRARY_USER || 'kindle';

export async function resolve(request) {
  const space = spaceFromCookie(request);
  if (space) return { space, level: 'admin' };
  const basic = basicPassword(request);
  if (basic && basic.user === USER) {
    const dev = await spaceFromDeviceKey(basic.password, readSys);
    if (dev) return { space: dev, level: 'device', device: deviceKeyHash(basic.password) };
  }
  return {};
}

export function scoped(fn) {
  return async (request, ...rest) => {
    if (!openMode()) return fn(request, ...rest);
    const ctx = await resolve(request);
    return run(ctx, () => fn(request, ...rest));
  };
}
