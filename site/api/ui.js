import { guard, sessionCookie } from '../lib/auth.js';
import { origin } from '../lib/http.js';
import { list, localMode } from '../lib/store.js';
import { SHELVES, parsePathname, naturalCompare } from '../lib/config.js';
import { esc } from '../lib/opds.js';

const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

const CSS = `
:root{--bg:#f6f5f1;--card:#fff;--ink:#1d1d1b;--mute:#6b6a65;--line:#e3e1da;--acc:#1f5f4a;--acc-ink:#fff;--bad:#a8321f}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--card:#1f1f1c;--ink:#ecebe6;--mute:#9a988f;--line:#33332e;--acc:#6fcfa9;--acc-ink:#0d2a20;--bad:#ff8b78}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 4rem}
h1{font-size:1.4rem;margin:.2rem 0 .1rem}h2{font-size:1.05rem;margin:1.8rem 0 .5rem}
.sub{color:var(--mute);margin:0 0 1.2rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1rem}
label{display:block;font-size:.85rem;color:var(--mute);margin:.6rem 0 .2rem}
select,input[type=file]{width:100%;padding:.5rem;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit}
button{font:inherit;padding:.5rem .9rem;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
button.main{background:var(--acc);color:var(--acc-ink);border-color:var(--acc);margin-top:.9rem}
button.del{color:var(--bad);padding:.2rem .6rem;font-size:.85rem}
button:disabled{opacity:.5;cursor:default}
ul{list-style:none;margin:0;padding:0}
li.row{display:flex;gap:.6rem;align-items:center;padding:.55rem 0;border-top:1px solid var(--line)}
li.row:first-child{border-top:0}
.name{flex:1;min-width:0;overflow-wrap:anywhere}.meta{color:var(--mute);font-size:.8rem;white-space:nowrap}
a{color:var(--acc)}.empty{color:var(--mute);padding:.3rem 0}
.prog{margin:.3rem 0;font-size:.85rem}.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden}
.bar i{display:block;height:100%;width:0;background:var(--acc)}.err{color:var(--bad)}
code{background:var(--bg);padding:.1rem .35rem;border-radius:4px;font-size:.9em}
`;

export async function GET(request) {
  const denied = await guard(request);
  if (denied) return denied;
  const base = origin(request);
  const files = await list();

  const sections = SHELVES.map((s) => {
    const mine = files
      .map((f) => ({ ...f, p: parsePathname(f.pathname) }))
      .filter((f) => f.p && f.p.shelf === s.id)
      .sort((a, b) => naturalCompare(a.p.name, b.p.name));
    const rows = mine.length
      ? mine.map((f) => `<li class="row"><span class="name"><a href="/api/files/${s.id}/${encodeURIComponent(f.p.name)}">${esc(f.p.name)}</a></span><span class="meta">${mb(f.size)}</span><button class="del" data-path="${esc(f.pathname)}">Delete</button></li>`).join('')
      : '<li class="empty">Nothing here yet.</li>';
    return `<h2>${esc(s.label)}</h2><div class="card"><ul>${rows}</ul></div>`;
  }).join('');

  const options = SHELVES.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KindleOS library</title><style>${CSS}</style></head><body><main>
<h1>KindleOS library</h1>
<p class="sub">Upload here, read on the Kindle. In KOReader add the catalog <code>${esc(base)}/opds</code></p>
<div class="card" id="up" data-local="${localMode() ? '1' : '0'}">
  <label for="shelf">Shelf</label><select id="shelf">${options}</select>
  <label for="files">Files</label><input id="files" type="file" multiple>
  <button class="main" id="go">Upload</button>
  <div id="log"></div>
</div>
${sections}
<script type="module" src="/upload-client.js"></script>
</main></body></html>`;
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': sessionCookie(request) },
  });
}
