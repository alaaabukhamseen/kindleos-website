// OPDS 1.2 (Atom) feeds. KOReader's catalog browser reads these.
import { OPDS_SHELVES, shelfLabel, naturalCompare, parsePathname } from './config.js';
import { typeFor } from './store.js';

const NAV = 'application/atom+xml;profile=opds-catalog;kind=navigation';
const ACQ = 'application/atom+xml;profile=opds-catalog;kind=acquisition';

export const esc = (s) =>
  String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const stripExt = (n) => n.replace(/\.[^.]{1,5}$/, '');

function feed({ id, title, self, kind, entries }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>${esc(id)}</id>
  <title>${esc(title)}</title>
  <updated>${new Date().toISOString()}</updated>
  <author><name>KindleOS</name></author>
  <link rel="self" href="${esc(self)}" type="${kind}"/>
  <link rel="start" href="${esc(new URL('/opds', self).href)}" type="${NAV}"/>
${entries.join('\n')}
</feed>
`;
}

export function rootFeed(origin, files) {
  const entries = OPDS_SHELVES.map((id) => {
    const n = files.filter((f) => f.pathname.startsWith(id + '/')).length;
    return `  <entry>
    <id>urn:kindleos:shelf:${id}</id>
    <title>${esc(shelfLabel(id))}</title>
    <updated>${new Date().toISOString()}</updated>
    <content type="text">${n} file${n === 1 ? '' : 's'}</content>
    <link rel="subsection" href="${esc(origin)}/opds/${id}" type="${ACQ}"/>
  </entry>`;
  });
  return feed({ id: 'urn:kindleos:root', title: 'KindleOS library', self: `${origin}/opds`, kind: NAV, entries });
}

export function shelfFeed(origin, shelf, files) {
  const mine = files
    .map((f) => ({ ...f, p: parsePathname(f.pathname) }))
    .filter((f) => f.p && f.p.shelf === shelf)
    .sort((a, b) => naturalCompare(a.p.name, b.p.name));
  const entries = mine.map((f) => `  <entry>
    <id>urn:kindleos:file:${esc(f.pathname)}</id>
    <title>${esc(stripExt(f.p.name))}</title>
    <updated>${new Date(f.uploadedAt).toISOString()}</updated>
    <link rel="http://opds-spec.org/acquisition" href="${esc(origin)}/api/files/${encodePath(f.pathname)}" type="${typeFor(f.p.name)}" length="${f.size}"/>
  </entry>`);
  return feed({ id: `urn:kindleos:shelf:${shelf}`, title: shelfLabel(shelf), self: `${origin}/opds/${shelf}`, kind: ACQ, entries });
}

export const OPDS_HEADERS = { 'Content-Type': 'application/atom+xml;charset=utf-8', 'Cache-Control': 'no-store' };
