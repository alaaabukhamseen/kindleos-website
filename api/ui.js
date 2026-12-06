import { guard, sessionCookie } from '../lib/auth.js';
import { list, localMode } from '../lib/store.js';
import { SHELVES, parsePathname, naturalCompare } from '../lib/config.js';
import { esc } from '../lib/opds.js';
import { SECURITY_HEADERS, PAGE_CSP } from '../lib/http.js';

const mb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

const CSS = `
:root{--bg:#f6f5f1;--card:#fff;--ink:#1d1d1b;--mute:#6b6a65;--line:#e3e1da;--acc:#1f5f4a;--acc-ink:#fff;--bad:#a8321f;--note:#fff4d6}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--card:#1f1f1c;--ink:#ecebe6;--mute:#9a988f;--line:#33332e;--acc:#6fcfa9;--acc-ink:#0d2a20;--bad:#ff8b78;--note:#3a3320}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
header{max-width:62rem;margin:0 auto;padding:1.2rem 1rem 0}
h1{font-size:1.4rem;margin:0 0 .6rem}h2{font-size:1.1rem;margin:1.6rem 0 .5rem}h3{font-size:1rem;margin:1.4rem 0 .4rem;color:var(--mute)}
nav{display:flex;gap:.3rem;overflow-x:auto;border-bottom:1px solid var(--line)}
nav button{font:inherit;border:0;background:none;color:var(--mute);padding:.6rem .9rem;cursor:pointer;border-bottom:3px solid transparent;white-space:nowrap}
nav button[aria-selected=true]{color:var(--ink);border-bottom-color:var(--acc);font-weight:600}
main{max-width:62rem;margin:0 auto;padding:0 1rem 4rem}
.card,.panelcard{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1rem}
label{display:block;font-size:.85rem;color:var(--mute);margin:.6rem 0 .2rem}
select,input[type=file],input[type=text],input[type=number],textarea{width:100%;padding:.5rem;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink);font:inherit}
textarea{min-height:6rem}
button{font:inherit;padding:.5rem .9rem;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
button.main{background:var(--acc);color:var(--acc-ink);border-color:var(--acc);margin-top:.9rem}
button.del{color:var(--bad);padding:.2rem .6rem;font-size:.85rem}button.ren{padding:.2rem .6rem;font-size:.85rem}
.notebody{white-space:pre-wrap;overflow-wrap:anywhere;margin:.2rem 0 0;color:var(--mute);font-size:.9rem}
button:disabled{opacity:.5;cursor:default}
ul{list-style:none;margin:0;padding:0}
li.row{display:flex;gap:.6rem;align-items:center;padding:.55rem 0;border-top:1px solid var(--line)}
li.row:first-child{border-top:0}
.name{flex:1;min-width:0;overflow-wrap:anywhere}.meta{color:var(--mute);font-size:.8rem;white-space:nowrap}
a{color:var(--acc)}.empty,.muted{color:var(--mute)}.muted{font-size:.9rem}.err{color:var(--bad)}
.note{background:var(--note);padding:.5rem .8rem;border-radius:6px}
.prog{margin:.3rem 0;font-size:.85rem}.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden}
.bar i{display:block;height:100%;width:0;background:var(--acc)}
code{background:var(--bg);padding:.1rem .35rem;border-radius:4px;font-size:.9em;overflow-wrap:anywhere}
ol{padding-left:1.2rem}li{margin:.3rem 0}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem;margin:0 0 .6rem}dt{color:var(--mute)}dd{margin:0;overflow-wrap:anywhere}
.setting{display:grid;grid-template-columns:4.5rem 1fr minmax(8rem,14rem);gap:.8rem;align-items:center;padding:.7rem 0;border-top:1px solid var(--line)}
.setting.off .what,.setting.off .ctl{opacity:.55}
.switch{display:flex;gap:.4rem;align-items:center;margin:0;font-size:.85rem}
.ctl{display:flex;gap:.4rem;align-items:center}.ctl input[type=number],.ctl select{width:auto;min-width:6rem}
fieldset{border:1px solid var(--line);border-radius:8px;margin:1rem 0}legend{color:var(--mute);padding:0 .4rem}
.radio{display:block;font-size:1rem;color:var(--ink);margin:.3rem 0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(10rem,1fr));gap:.8rem;margin:1rem 0}
.grid .card{padding:.5rem}.grid img{width:100%;aspect-ratio:1072/1448;object-fit:contain;background:#fff;border:1px solid var(--line);border-radius:4px}
.grid .cap{display:flex;flex-direction:column;gap:.3rem;font-size:.8rem;margin-top:.4rem}.fname{overflow-wrap:anywhere;color:var(--mute)}
.grid .pick{display:none;color:var(--ink);margin:0}.grid.picking .pick{display:block}
.studio{display:grid;grid-template-columns:minmax(0,1fr) 15rem;gap:1.2rem}
@media (max-width:42rem){.studio{grid-template-columns:1fr}.setting{grid-template-columns:1fr}button,select,input[type=file]{min-height:2.7rem}li.row{flex-wrap:wrap}}
#studio-preview{width:100%;max-width:15rem;aspect-ratio:1072/1448;border:1px solid var(--line);background:#fff;border-radius:4px}
.seg{display:flex;gap:.4rem;margin-bottom:.6rem}.seg button[aria-pressed=true]{background:var(--acc);color:var(--acc-ink);border-color:var(--acc)}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:.6rem}
.toast{position:fixed;left:50%;bottom:1.2rem;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:.6rem 1rem;border-radius:8px;max-width:90vw;z-index:9}
.toast.err{background:var(--bad);color:#fff}
.wpcat{border-top:1px solid var(--line);margin-top:1rem;padding-top:.6rem}
.wpcat .row2{grid-template-columns:1fr auto;align-items:end}
.wpcat .words{min-height:5rem;font-family:ui-monospace,monospace;font-size:.9rem}
.wpcat button.del{margin-bottom:.2rem}
[hidden]{display:none!important}
`;

function shelfList(files, id) {
  const mine = files
    .map((f) => ({ ...f, p: parsePathname(f.pathname) }))
    .filter((f) => f.p && f.p.shelf === id)
    .sort((a, b) => naturalCompare(a.p.name, b.p.name));
  const rows = mine.length
    ? mine.map((f) => `<li class="row"><span class="name"><a href="/api/files/${id}/${encodeURIComponent(f.p.name)}">${esc(f.p.name)}</a></span><span class="meta">${mb(f.size)}</span><button class="ren" data-path="${esc(f.pathname)}">Rename</button><button class="del" data-path="${esc(f.pathname)}">Delete</button></li>`).join('')
    : '<li class="empty">Nothing here yet.</li>';
  const label = SHELVES.find((s) => s.id === id).label;
  return `<h2>${esc(label)}</h2><div class="card"><ul>${rows}</ul></div>`;
}

function uploader(ids) {
  const options = ids.map((id) => `<option value="${id}">${esc(SHELVES.find((s) => s.id === id).label)}</option>`).join('');
  return `<form class="uploader card"><label>Shelf</label><select>${options}</select><label>Files</label><input type="file" multiple><button class="main" type="submit">Upload</button><div class="log"></div></form>`;
}

export async function GET(request) {
  const denied = await guard(request);
  if (denied) return denied;
  const files = await list();
  const boot = JSON.stringify({ local: localMode() }).replace(/</g, '\\u003c');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kindle control</title><style>${CSS}</style></head><body>
<header><h1>Kindle control</h1>
<nav role="tablist">
  <button data-tab="kindle" role="tab">Kindle</button>
  <button data-tab="wallpapers" role="tab">Wallpapers</button>
  <button data-tab="books" role="tab">Books</button>
  <button data-tab="notes" role="tab">Notes</button>
  <button data-tab="words" role="tab">Words</button>
  <button data-tab="settings" role="tab">Settings</button>
  <button data-tab="updates" role="tab">Updates</button>
  <button data-tab="files" role="tab">Other files</button>
</nav></header>
<main>

<section data-panel="kindle" hidden>
  <h2>Connect your Kindle (once)</h2>
  <div class="card">
    <ol>
      <li>On the Kindle open the book <b>KindleOS</b>, tap <b>Sync with my website</b>, then <b>Set up</b>.</li>
      <li>Website address: <code id="site-url"></code><br>Password: your <b>Kindle password</b> (the user name is always <code>kindle</code>).</li>
      <li>Tap <b>Sync now</b>. From then on, whenever you add wallpapers or books here, tap <b>Sync now</b> on the Kindle.</li>
    </ol>
    <p class="muted" id="device-login-note"></p>
  </div>
  <h2>Last sync</h2>
  <div class="card" id="kindle-status"><p class="muted">Loading...</p></div>
  <h2>What will sync next</h2>
  <div class="card" id="sync-preview"><p class="muted">Loading...</p></div>
  <h2>Weather in the status panel</h2>
  <div class="card" id="weather-card"><p class="muted">Loading...</p></div>
  <h2>Activity</h2>
  <div class="card" id="kindle-log"><p class="muted">Loading...</p></div>
</section>

<section data-panel="notes" hidden>
  <h2>Notes</h2>
  <p class="muted">Notes you write here appear on the Kindle (KindleOS > Notes) the next time it syncs, and notes you write on the Kindle appear here.
  Whichever side was edited last wins. Keep secrets out of notes: the Kindle stores them as plain text.</p>
  <form class="card" id="note-form">
    <label for="note-title">Title</label><input id="note-title" type="text" maxlength="120" dir="auto">
    <label for="note-text">Note</label><textarea id="note-text" dir="auto" maxlength="20000"></textarea>
    <input type="hidden" id="note-id">
    <button class="main" type="submit" id="note-save">Save note</button>
    <button type="button" id="note-cancel" hidden>Cancel editing</button>
  </form>
  <h2>Your notes</h2>
  <div class="card"><ul id="notes-list"><li class="empty">Loading...</li></ul></div>
</section>

<section data-panel="wallpapers" hidden>
  <h2>Make a wallpaper</h2>
  <div class="card studio" id="studio">
    <div>
      <div class="seg">
        <button type="button" data-studio-mode="photo" aria-pressed="true">From a photo</button>
        <button type="button" data-studio-mode="text" aria-pressed="false">From text</button>
      </div>
      <div data-studio-controls="photo">
        <label for="ph-file">Photo</label><input id="ph-file" type="file" accept="image/*">
        <div class="row2">
          <div><label for="ph-fit">Shape</label><select id="ph-fit"><option value="fill">Fill the screen (crop)</option><option value="fit">Whole picture</option></select></div>
          <div><label for="ph-bars">Bars (whole picture)</label><select id="ph-bars"><option value="white">White</option><option value="black">Black</option></select></div>
        </div>
        <label for="ph-bright">Brightness (e-ink looks darker, try more)</label><input id="ph-bright" type="range" min="0.6" max="1.8" step="0.05" value="1.1">
        <label for="ph-contrast">Contrast</label><input id="ph-contrast" type="range" min="0.6" max="1.8" step="0.05" value="1">
        <label><input id="ph-dither" type="checkbox" checked> Dither (keeps detail in photos)</label>
      </div>
      <div data-studio-controls="text" hidden>
        <label for="tx-text">Text (Arabic works, right to left)</label><textarea id="tx-text" dir="auto" placeholder="Read more. Scroll less."></textarea>
        <div class="row2">
          <div><label for="tx-font">Font</label><select id="tx-font"><option value="serif">Serif</option><option value="sans">Sans</option><option value="mono">Monospace</option></select></div>
          <div><label for="tx-author">Small line at the bottom</label><input id="tx-author" type="text" dir="auto"></div>
        </div>
        <label><input id="tx-invert" type="checkbox"> White text on black</label>
        <label><input id="tx-dither" type="checkbox" checked> Smooth edges (dither)</label>
      </div>
      <label for="studio-name">Name</label><input id="studio-name" type="text" placeholder="my-wallpaper">
      <p class="err" id="studio-msg"></p>
      <button type="button" class="main" id="studio-add" disabled>Add to my Kindle wallpapers</button>
      <div id="studio-log"></div>
    </div>
    <div><canvas id="studio-preview" width="1072" height="1448"></canvas><p class="muted">Exactly what the Kindle will show (1072 x 1448, 16 grays).</p></div>
  </div>
  <h2>On your Kindle</h2>
  <div class="card" id="wallpaper-modes"><p class="muted">Loading...</p></div>
  <p class="muted">You can also upload ready-made pictures: Books tab is for books, but any .png or .jpg uploaded to the Wallpapers shelf works. <a href="#books">Go to uploads</a></p>
  ${uploader(['wallpapers'])}
</section>

<section data-panel="books" hidden>
  <h2>Add books</h2>
  ${uploader(['books', 'manga'])}
  <p class="muted">The Kindle downloads these when you press Sync. Tip: merge manga chapters into one file first.</p>
  ${shelfList(files, 'books')}
  ${shelfList(files, 'manga')}
</section>

<section data-panel="words" hidden>
  <h2>The words the games use</h2>
  <p class="muted">Hangman and Barra Alsalfa pick their words from here. Change them and press Save: the Kindle
  downloads the new lists at its next sync, with no new version and no Update. One word per line. The lists
  work in both languages, so Arabic needs no special handling.</p>
  <div id="words-editor"><p class="muted">Loading...</p></div>
  <div class="card">
    <button type="button" class="main" id="words-save">Save the words</button>
    <button type="button" id="words-reset">Reset to the built-in words</button>
  </div>
</section>

<section data-panel="settings" hidden>
  <h2>Kindle settings</h2>
  <p class="muted">Turn on <b>Set</b> next to a setting to send it to the Kindle. Settings you leave off stay exactly as they are on the Kindle. The Kindle only accepts the settings listed here.</p>
  <div class="card"><div id="settings-form"><p class="muted">Loading...</p></div><button type="button" class="main" id="settings-save">Save settings</button></div>
</section>

<section data-panel="updates" hidden>
  <h2>KindleOS updates</h2>
  <p class="muted"><b>You normally do not need this tab.</b> KindleOS updates straight from GitHub: on the Kindle tap <b>Update</b>, then <b>Check for an update</b>. This tab is only a backup route for when GitHub has nothing. Updates are never sent to the Kindle by themselves, and only install if they are signed with your secret key (the Kindle checks this; this website never has the key).</p>
  <div class="card" id="update-status"><p class="muted">Loading...</p></div>
  <h2>Backup: publish a version here</h2>
  <div class="card">
    <ol>
      <li>On your computer, in the <b>kindleos</b> folder: <code>./make_release.sh</code> then <code>python3 tools/sign_update.py sign dist/kindleos-X.Y.Z.zip</code></li>
      <li>Upload the two files below: <code>kindleos-X.Y.Z.zip</code> and <code>kindleos-X.Y.Z.json</code></li>
      <li>On the Kindle open KindleOS and press <b>Update</b>.</li>
    </ol>
  </div>
  ${uploader(['updates'])}
  ${shelfList(files, 'updates')}
</section>

<section data-panel="files" hidden>
  <h2>Other files</h2>
  <p class="muted">These are stored here but never sent to the Kindle automatically.</p>
  ${uploader(['apps', 'misc'])}
  ${shelfList(files, 'apps')}
  ${shelfList(files, 'misc')}
  <p class="muted">KOReader catalog (for browsing books on the Kindle): <code>/opds</code></p>
</section>

</main>
<script type="application/json" id="boot">${boot}</script>
<script type="module" src="/app.js"></script>
</body></html>`;
  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': sessionCookie(request), 'Content-Security-Policy': PAGE_CSP, ...SECURITY_HEADERS },
  });
}
