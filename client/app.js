// The website's browser code: tabs, uploads, the wallpaper studio, the settings form, the Kindle status.
import { upload } from '@vercel/blob/client';
import { renderPhoto, renderText } from './studio.js';
import { wallpaperName } from './wallpaper-core.js';
import { readEpubMeta, setEpubMeta, cleanName } from './epub-core.js';
import { tr, translateTree } from './i18n.js';
import { comicName, maybeComic, readKindlePictures, fitScreen, toGray16, encodeGray16Png, zipStored, pageName } from './comic-core.js';
import { compareVersions, parseVersion } from '../lib/updates.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const boot = JSON.parse($('#boot').textContent);
const LOCAL = boot.local === true;

// ---------------------------------------------------------------------------------------------
// language: English or العربية (remembered in this browser; see i18n.js)
// ---------------------------------------------------------------------------------------------
let LANG = (() => { try { return localStorage.getItem('kos_lang') === 'ar' ? 'ar' : 'en'; } catch { return 'en'; } })();
const originals = new WeakMap();
function applyLang() {
  document.documentElement.lang = LANG;
  document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  translateTree(document.body, LANG, originals);
  const b = document.querySelector('button.lang');
  if (b) b.textContent = LANG === 'ar' ? 'English' : 'العربية';
}
new MutationObserver((list) => {
  if (LANG !== 'ar') return;
  for (const m of list) {
    if (m.type === 'characterData') translateTree(m.target, LANG, originals);
    else for (const n of m.addedNodes) if (n.nodeType === 1 || n.nodeType === 3) translateTree(n, LANG, originals);
  }
}).observe(document.body, { subtree: true, childList: true, characterData: true });
for (const name of ['alert', 'confirm', 'prompt']) {
  const real = window[name].bind(window);
  window[name] = (msg, ...rest) => real(tr(String(msg ?? ''), LANG), ...rest);
}
{
  const brand = document.querySelector('header .brand');
  if (brand) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'lang';
    b.setAttribute('data-no-tr', '');
    b.addEventListener('click', () => {
      LANG = LANG === 'ar' ? 'en' : 'ar';
      try { localStorage.setItem('kos_lang', LANG); } catch { /* private window: not remembered */ }
      applyLang();
    });
    brand.after(b);
  }
}

/** Build an element: h('div', { class: 'x', onclick: fn }, 'text', childElement) - text is never parsed as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}

async function api(method, path, body) {
  const r = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}

// ---------------------------------------------------------------------------------------------
// tabs
// ---------------------------------------------------------------------------------------------
function showTab(name) {
  const known = $$('[data-panel]').map((p) => p.dataset.panel);
  if (!known.includes(name)) name = 'kindle';
  $$('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== name));
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
}
$$('[data-tab]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.tab; }));
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));
showTab(location.hash.slice(1));

// ---------------------------------------------------------------------------------------------
// uploads (books, manga, other files, finished wallpapers)
// ---------------------------------------------------------------------------------------------
/** The error a cancelled operation ends with (the X button). */
const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });
const isCancel = (err) => err?.name === 'AbortError';
function stopIfCancelled(signal) { if (signal?.aborted) throw cancelled(); }
// an upload request that the X button can stop
function abortable(x, signal, reject) {
  if (!signal) return;
  if (signal.aborted) { reject(cancelled()); return; }
  signal.addEventListener('abort', () => { x.abort(); reject(cancelled()); }, { once: true });
}

function putLocal(pathname, file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    abortable(x, signal, reject);
    x.open('POST', '/api/upload?dev=1&path=' + encodeURIComponent(pathname));
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(JSON.parse(x.responseText || '{}').error || 'Upload failed')));
    x.onerror = () => reject(new Error('Network error'));
    x.send(file);
  });
}

// Outside storage (Supabase or R2): ask our server for a one-time address, then send the file there from the browser.
async function putOutside(pathname, file, onProgress, total, signal) {
  const { url, form } = await api('POST', '/api/upload', { pathname, size: file.size, total: total ?? file.size });
  stopIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    abortable(x, signal, reject);
    x.open('PUT', url);
    if (form) x.setRequestHeader('x-upsert', 'false');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => {
      if (x.status < 300) return resolve();
      let why = 'Upload failed (' + x.status + ')';
      try { why = JSON.parse(x.responseText).message || why; } catch { /* keep the plain text */ }
      reject(new Error(x.status === 409 ? 'A file with this name already exists' : why));
    };
    x.onerror = () => reject(new Error('Network error. If this keeps happening, the storage may need its CORS setting (see the README).'));
    if (form) {
      const body = new FormData();
      body.append('cacheControl', '3600');
      body.append('', file);
      x.send(body);
    } else x.send(file);
  });
}

// A file bigger than one piece of the storage is cut into parts (name.kos-part-0001-of-0012, ...) and sent one after the
// other; the website puts them back together when the Kindle downloads the file. A part that fails is tried again.
async function putInParts(shelf, name, file, onProgress, signal) {
  const size = boot.partBytes;
  const count = Math.ceil(file.size / size);
  const base = `${shelf}/${name}`;
  const label = (n) => `${base}.kos-part-${String(n).padStart(4, '0')}-of-${String(count).padStart(4, '0')}`;
  try {
    for (let n = 1; n <= count; n++) {
      const piece = file.slice((n - 1) * size, n * size);
      for (let attempt = 1; ; attempt++) {
        stopIfCancelled(signal);
        try {
          await putOutside(label(n), piece, (p) => onProgress(Math.round((((n - 1) + p / 100) / count) * 100)), file.size, signal);
          break;
        } catch (err) {
          if (isCancel(err) || attempt >= 3 || /already exists|Link your Kindle|can be at most|Too much|At most/.test(err.message)) throw err;
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
    }
  } catch (err) {
    // do not leave half a file behind (but never touch a finished file that was already there)
    if (!/already exists/.test(err.message)) await api('POST', '/api/delete', { pathname: base }).catch(() => {});
    throw err;
  }
}

async function uploadFile(shelf, name, file, onProgress, signal) {
  const pathname = `${shelf}/${name}`;
  stopIfCancelled(signal);
  if (LOCAL) return putLocal(pathname, file, onProgress, signal);
  if (boot.storage && boot.partBytes && file.size > boot.partBytes) return putInParts(shelf, name, file, onProgress, signal);
  if (boot.storage) return putOutside(pathname, file, onProgress, undefined, signal);
  // an open site keeps every visitor in a folder of their own: the server checks the path starts with it
  return upload((boot.prefix || '') + pathname, file, {
    access: 'private',
    handleUploadUrl: '/api/upload',
    multipart: file.size > 20 * 1048576,
    onUploadProgress: (p) => onProgress(Math.round(p.percentage)),
    abortSignal: signal,
  }).catch((err) => { throw signal?.aborted ? cancelled() : err; });
}

// A picture book (.azw3 / .mobi of manga or comics) becomes a small CBZ the Kindle opens instantly (see comic-core.js).
// Runs here in the browser: the website itself could not handle a big book within its time limit.
// Returns { blob, name, pages } or { skip: "why" }.
async function makeComic(file, onProgress, signal) {
  stopIfCancelled(signal);
  const found = readKindlePictures(new Uint8Array(await file.arrayBuffer()));
  if (found.skip) return found;
  const { pages } = found;
  const out = new Array(pages.length);
  let done = 0;
  const canvas = () => (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
  async function one(i) {
    stopIfCancelled(signal);
    const bmp = await createImageBitmap(new Blob([pages[i]]));
    const { width, height } = fitScreen(bmp.width, bmp.height);
    const c = canvas();
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, width, height);
    bmp.close?.();
    const levels = toGray16(ctx.getImageData(0, 0, width, height).data, width, height);
    out[i] = { name: pageName(i, pages.length), data: await encodeGray16Png(levels, width, height) };
    if (!signal?.aborted) onProgress(Math.round((++done / pages.length) * 100));
  }
  let next = 0;
  try {
    await Promise.all(Array.from({ length: 4 }, async () => { while (next < pages.length) await one(next++); }));
  } catch (err) {
    next = pages.length; // stop the other workers
    onProgress = () => {};
    throw err;
  }
  stopIfCancelled(signal);
  return { blob: new Blob(zipStored(out), { type: 'application/vnd.comicbook+zip' }), name: comicName(file.name), pages: pages.length };
}

/** One line in an upload log: text, a progress bar, and an X that cancels it (controller.abort()). */
function progressLine(log, text, controller) {
  const bar = h('i');
  const label = h('span', {}, text);
  const stop = controller
    ? h('button', { type: 'button', class: 'x', title: 'Cancel', 'aria-label': 'Cancel', onclick: () => controller.abort() }, '×')
    : null;
  const line = h('div', { class: 'prog' }, h('div', { class: 'row' }, label, stop), h('div', { class: 'bar' }, bar));
  log.append(line);
  const finished = () => stop?.remove();
  return {
    set: (p) => { bar.style.width = p + '%'; },
    done: (t) => { label.textContent = t; },
    finish: (t) => { label.textContent = t; finished(); },
    fail: (t) => { label.textContent = t; line.classList.add('err'); line.querySelector('.bar')?.remove(); finished(); },
    cancelled: (t) => { label.textContent = t; line.classList.add('off'); line.querySelector('.bar')?.remove(); finished(); },
  };
}

// ---------------------------------------------------------------------------------------------
// choosing files: whole folders too (drop them, or "Choose a folder"); each file's name, and an EPUB's title and
// author, can be changed before it is sent
// ---------------------------------------------------------------------------------------------
const JUNK = /^(\.|thumbs\.db$|desktop\.ini$)/i;

// every file inside dropped folders (folders are walked to the end)
async function filesFromDrop(dt) {
  const out = [];
  const walk = async (entry) => {
    if (!entry) return;
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
      if (f) out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res) => reader.readEntries(res, () => res([])));
        if (!batch.length) break;
        for (const e of batch) await walk(e);
      }
    }
  };
  const items = [...(dt.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
  if (items.some(Boolean)) for (const e of items) await walk(e);
  else out.push(...(dt.files || []));
  return out;
}

function setupChooser(form) {
  const input = $('input[type=file]', form);
  const ready = h('div', { class: 'ready' });
  input.after(ready);
  // a second, hidden picker that takes a whole folder
  const folderInput = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true });
  const folderBtn = h('button', { type: 'button', class: 'folder' }, 'Choose a folder');
  folderBtn.addEventListener('click', () => folderInput.click());
  input.after(folderBtn, folderInput);
  const setFiles = (list) => {
    const dt = new DataTransfer();
    for (const f of list) if (!JUNK.test(f.name)) dt.items.add(f);
    input.files = dt.files;
    render();
  };
  folderInput.addEventListener('change', () => setFiles([...folderInput.files]));
  // drag and drop anywhere on the form
  form.addEventListener('dragover', (e) => { e.preventDefault(); form.classList.add('drop'); });
  form.addEventListener('dragleave', (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove('drop'); });
  form.addEventListener('drop', async (e) => {
    e.preventDefault();
    form.classList.remove('drop');
    setFiles(await filesFromDrop(e.dataTransfer));
  });
  input.addEventListener('change', () => render());

  function render() {
    const files = [...input.files];
    ready.replaceChildren();
    if (!files.length) return;
    ready.append(h('div', { class: 'ready-head' }, `${files.length} file${files.length === 1 ? '' : 's'} ready. You can change names before sending.`));
    files.forEach((f, i) => {
      const base = f.name.replace(/\.[^.]+$/, '');
      const ext = /\.[^.]+$/.exec(f.name)?.[0] || '';
      const row = h('div', { class: 'ready-row', 'data-i': i },
        h('label', {}, 'Name'), h('div', { class: 'name-ext' }, h('input', { type: 'text', class: 'r-name', value: base }), h('span', {}, ext)));
      if (/\.epub$/i.test(f.name)) {
        const title = h('input', { type: 'text', class: 'r-title', placeholder: 'reading...' });
        const author = h('input', { type: 'text', class: 'r-author', placeholder: 'reading...' });
        row.append(h('label', {}, 'Title (shown on the Kindle)'), title, h('label', {}, 'Author'), author);
        if (f.size < 300 * 1048576) {
          f.arrayBuffer().then(readEpubMeta).then((m) => {
            title.value = m.title; author.value = m.author;
            title.dataset.was = m.title; author.dataset.was = m.author;
            title.placeholder = author.placeholder = '';
          }).catch(() => { title.placeholder = author.placeholder = ''; });
        }
      }
      ready.append(row);
    });
  }
  /** what the person typed for file i: { name, title, author, changedMeta } */
  return (i, f) => {
    const row = $(`.ready-row[data-i="${i}"]`, ready);
    const name = cleanName(row ? $('.r-name', row).value : f.name, f.name);
    const t = row && $('.r-title', row);
    const a = row && $('.r-author', row);
    const title = t ? t.value.trim() : '';
    const author = a ? a.value.trim() : '';
    const changedMeta = Boolean(t && ((title && title !== (t.dataset.was || '')) || (author && author !== (a.dataset.was || ''))));
    return { name, title, author, changedMeta };
  };
}

$$('form.uploader').forEach((form) => {
  const log = $('.log', form);
  const chosen = setupChooser(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const files = [...$('input[type=file]', form).files];
    const shelf = $('select', form).value;
    if (!files.length) return;
    const go = $('button[type=submit]', form);
    go.disabled = true;
    let failed = 0;
    const comics = $('input.comic', form)?.checked;
    // every file gets its line (and its X) at once, so a file still waiting can be cancelled too
    const jobs = files.map((f, i) => {
      const controller = new AbortController();
      return { f, wish: chosen(i, f), controller, ui: progressLine(log, `${f.name} (${(f.size / 1048576).toFixed(1)} MB): waiting`, controller) };
    });
    for (const { f, wish, controller, ui } of jobs) {
      const signal = controller.signal;
      try {
        stopIfCancelled(signal);
        let send = f;
        let name = wish.name;
        let note = '';
        if (wish.changedMeta && /\.epub$/i.test(f.name)) {
          ui.done(`${name}: setting the title and author...`);
          send = new Blob(await setEpubMeta(await f.arrayBuffer(), { title: wish.title, author: wish.author }), { type: 'application/epub+zip' });
          note = ` (title: ${wish.title || '-'}, author: ${wish.author || '-'})`;
        }
        if (comics && maybeComic(f.name)) {
          ui.done(`${name}: checking if it is a picture book...`);
          const c = await makeComic(f, (p) => { if (signal.aborted) return; ui.set(p); ui.done(`${name}: making it Kindle-friendly... ${p}%`); }, signal)
            .catch((err) => { if (isCancel(err)) throw err; return { skip: err.message }; });
          if (c.blob) {
            send = c.blob;
            name = comicName(name);
            note = ` (made Kindle-friendly: ${c.pages} pages, ${(f.size / 1048576).toFixed(0)} MB → ${(c.blob.size / 1048576).toFixed(0)} MB)`;
            ui.set(0);
          }
        }
        stopIfCancelled(signal);
        ui.done(`${name}: uploading...${note}`);
        await uploadFile(shelf, name, send, ui.set, signal);
        ui.set(100);
        ui.finish(`${name}: done${note}`);
      } catch (err) {
        failed++;
        if (isCancel(err)) ui.cancelled(`${f.name}: cancelled (nothing was kept)`);
        else ui.fail(`${f.name}: ${err.message}`);
      }
    }
    go.disabled = false;
    if (!failed) location.reload();
  });
});

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button.del');
  if (!b) return;
  const pathname = b.dataset.path;
  if (!confirm(`Delete "${pathname.split('/').slice(1).join('/')}" permanently? This cannot be undone.`)) return;
  b.disabled = true;
  try {
    await api('POST', '/api/delete', { pathname });
    location.reload();
  } catch (err) {
    b.disabled = false;
    alert(err.message);
  }
});

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button.ren');
  if (!b) return;
  const pathname = b.dataset.path;
  const old = pathname.split('/').slice(1).join('/');
  const name = prompt('New name for this file:', old);
  if (name === null || name.trim() === '' || name.trim() === old) return;
  b.disabled = true;
  try {
    await api('POST', '/api/rename', { pathname, name: name.trim() });
    location.reload();
  } catch (err) {
    b.disabled = false;
    alert(err.message);
  }
});

// ---------------------------------------------------------------------------------------------
// state shared by the Kindle, Wallpapers and Settings tabs
// ---------------------------------------------------------------------------------------------
let state = null; // { schema, config, status, wallpapers, revision, deviceLogin }
let update = null; // { version, file, size, notes, ... } or { version: null }

function toast(text, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' err' : ''), role: 'status' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}

async function saveConfig(patch) {
  const next = { settings: state.config.settings, wallpaper: state.config.wallpaper, weather: state.config.weather ?? null, ...patch };
  try {
    const r = await api('PUT', '/api/config', next);
    state.config = r.config;
    state.revision = r.revision;
    state.preview = r.preview;
    toast('Saved. Your Kindle gets this the next time you press Sync.');
    renderKindle();
    renderWeather();
    return true;
  } catch (err) {
    toast(err.message, true);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Kindle tab: how to connect + what happened at the last sync
// ---------------------------------------------------------------------------------------------
function ago(iso) {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(LANG === 'ar' ? 'ar' : 'en', { numeric: 'auto' });
  if (s < 60) return rtf.format(-s, 'second');
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

function renderKindle() {
  const box = $('#kindle-status');
  if (!box || !state) return;
  box.replaceChildren();
  const st = state.status;
  if (!st) {
    box.append(h('p', { class: 'muted' }, 'Your Kindle has not synced yet. Link it with the steps above.'));
  } else {
    const rows = [
      ['Last sync', `${ago(st.receivedAt)} (${new Date(st.receivedAt).toLocaleString()})`],
      ['Result', st.ok ? 'All good' : 'Finished with problems'],
      ['Received', st.downloaded.length ? `${st.downloaded.length} file(s): ${st.downloaded.slice(0, 6).join(', ')}${st.downloaded.length > 6 ? ' ...' : ''}` : 'Nothing new'],
    ];
    if (st.applied.length) rows.push(['Settings applied', st.applied.join(', ')]);
    if (st.restartNeeded.length) rows.push(['Needs a KOReader restart', st.restartNeeded.join(', ')]);
    if (st.failed.length) rows.push(['Problems', st.failed.map((f) => `${f.name}: ${f.error}`).join('; ')]);
    if (st.crash) rows.push(['Last KindleOS error', st.crash]);
    if (st.battery !== undefined) rows.push(['Battery', `${st.battery}%`]);
    if (st.freeMb !== undefined) rows.push(['Free space', `${(st.freeMb / 1024).toFixed(1)} GB`]);
    if (st.koreader) rows.push(['KOReader', st.koreader]);
    if (st.kindleos) {
      const newer = update && update.version && parseVersion(st.kindleos) && compareVersions(update.version, st.kindleos) > 0;
      rows.push(['KindleOS', newer ? `${st.kindleos} (version ${update.version} is ready: press Update in KindleOS on the Kindle)` : st.kindleos]);
    }
    box.append(h('dl', {}, rows.map(([k, v]) => [h('dt', {}, k), h('dd', { class: k === 'Problems' ? 'err' : '' }, v)])));
  }
  const pending = state.config.updatedAt && (!st || !st.revision || st.revision !== state.revision);
  box.append(h('p', { class: pending ? 'note' : 'muted' }, pending
    ? 'You changed settings or wallpapers that the Kindle has not picked up yet.'
    : 'The Kindle has the latest settings.'));
  renderPreview();
}

/** The "What will sync next" card: the files and changes waiting for the next Sync. */
function renderPreview() {
  const box = $('#sync-preview');
  if (!box || !state) return;
  const p = state.preview;
  box.replaceChildren();
  if (!p) return box.append(h('p', { class: 'muted' }, 'Could not work out what will sync.'));
  if (p.firstSync) {
    const what = [`${p.fileCount} file(s)`];
    if (p.settings) what.push('your settings and sleep screen');
    box.append(h('p', {}, `The Kindle has not synced yet. Its first sync will bring ${what.join(' and ')}.`));
    if (p.files.length) box.append(h('ul', {}, p.files.map((n) => h('li', {}, n))));
    if (p.moreFiles) box.append(h('p', { class: 'muted' }, `...and ${p.moreFiles} more.`));
    return;
  }
  const items = [];
  if (p.fileCount) items.push(`${p.fileCount} new file(s) to download.`);
  if (p.settings) items.push('Your settings or sleep screen will be applied.');
  if (p.words) items.push("The games' word lists will be updated.");
  if (!items.length) items.push('Nothing new: the Kindle already has everything.');
  box.append(h('ul', {}, items.map((t) => h('li', {}, t))));
  if (p.files.length) box.append(h('ul', {}, p.files.map((n) => h('li', { class: 'muted' }, n))));
  if (p.moreFiles) box.append(h('p', { class: 'muted' }, `...and ${p.moreFiles} more.`));
  if (p.partialReport) box.append(h('p', { class: 'muted' }, 'Based on the last report, which lists only the first 200 files.'));
  box.append(h('p', { class: 'muted' }, 'Files are only added, never replaced: a file with the same name already on the Kindle is left alone.'));
}

/** The weather city: searched here, fetched by the website, read by the Kindle at sync. */
function renderWeather() {
  const box = $('#weather-card');
  if (!box || !state) return;
  box.replaceChildren();
  const w = state.config.weather;
  if (w) {
    const label = w.label || `${w.lat.toFixed(2)}, ${w.lon.toFixed(2)}`;
    box.append(h('p', {}, `The status panel shows the weather for ${label}.`));
    box.append(h('p', { class: 'muted' }, 'The website fetches it; the Kindle reads the saved value at each sync, so it never needs its own weather connection.'));
    box.append(h('button', { type: 'button', onclick: () => saveConfig({ weather: null }) }, 'Remove weather'));
  } else {
    box.append(h('p', { class: 'muted' }, 'Pick a city to show its weather in the Kindle status panel.'));
  }
  const input = h('input', { type: 'text', placeholder: 'City, for example Riyadh', dir: 'auto' });
  const find = h('button', { type: 'button' }, w ? 'Change city' : 'Find city');
  const results = h('div');
  find.onclick = async () => {
    const q = input.value.trim();
    if (!q) { results.replaceChildren(h('p', { class: 'err' }, 'Type a city name first.')); return; }
    find.disabled = true;
    results.replaceChildren(h('p', { class: 'muted' }, 'Searching...'));
    try {
      const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json`);
      if (!r.ok) throw new Error(`search failed (${r.status})`);
      const j = await r.json();
      const found = Array.isArray(j.results) ? j.results : [];
      if (!found.length) {
        results.replaceChildren(h('p', { class: 'err' }, 'No city found. Try the English name.'));
        return;
      }
      results.replaceChildren(h('ul', {}, found.map((c) => h('li', { class: 'row' },
        h('span', { class: 'name' }, [c.name, c.admin1, c.country].filter(Boolean).join(', ')),
        h('button', {
          type: 'button',
          onclick: () => saveConfig({ weather: { lat: c.latitude, lon: c.longitude, label: [c.name, c.country].filter(Boolean).join(', ') } }),
        }, 'Use this')))));
    } catch (err) {
      results.replaceChildren(h('p', { class: 'err' }, `Could not search: ${err.message}`));
    } finally {
      find.disabled = false;
    }
  };
  box.append(h('div', { class: 'row2' }, input, find), results);
}

/** The Activity card: the last syncs, newest first. */
function renderLog() {
  const box = $('#kindle-log');
  if (!box || !state) return;
  box.replaceChildren();
  const log = state.log || [];
  if (!log.length) return box.append(h('p', { class: 'muted' }, 'Nothing yet. Every time the Kindle syncs, it shows up here.'));
  box.append(h('ul', {}, log.slice(0, 15).map((e) => h('li', { class: 'row' },
    h('span', { class: 'name' }, `${e.ok ? 'OK' : 'Problem'}: ${e.downloaded} new file(s)${e.applied ? `, ${e.applied} setting(s)` : ''}${e.problem ? ` - ${e.problem}` : ''}`),
    h('span', { class: 'meta' }, `${ago(e.at)}${e.kindleos ? ` - KindleOS ${e.kindleos}` : ''}`)))));
}

// ---------------------------------------------------------------------------------------------
// Library tab: what the Kindle reported at its last sync, with search
// ---------------------------------------------------------------------------------------------
function readBar(p) {
  const i = h('i');
  i.style.width = p + '%';
  return h('div', { class: 'readbar', title: `${p}% read` }, i);
}

function renderLibrary() {
  const list = $('#lib-list');
  if (!list || !state) return;
  const st = state.status;
  const items = st?.library || [];
  const note = $('#lib-note');
  if (note) note.textContent = st ? `${items.length} item(s) on your Kindle, as of its last sync ${ago(st.receivedAt)}.` : 'Your Kindle has not synced yet.';
  const q = ($('#lib-search')?.value || '').trim().toLowerCase();
  const shown = items.filter((x) => !q || x.t.toLowerCase().includes(q) || (x.a || '').toLowerCase().includes(q));
  list.replaceChildren();
  if (!shown.length) return list.append(h('li', { class: 'empty' }, items.length ? 'Nothing matches.' : 'No books reported yet. Sync the Kindle once to see them here.'));
  for (const x of shown) {
    list.append(h('li', { class: 'row' },
      h('div', { class: 'name' }, h('b', {}, x.t), x.a ? h('div', { class: 'muted' }, x.a) : ''),
      h('span', { class: 'meta' }, [x.m ? 'manga' : '', x.f ? x.f.toUpperCase() : '', x.s !== undefined ? `${x.s} MB` : ''].filter(Boolean).join(' · ')),
      readBar(x.p ?? 0)));
  }
}
$('#lib-search')?.addEventListener('input', renderLibrary);

// ---------------------------------------------------------------------------------------------
// Notes tab
// ---------------------------------------------------------------------------------------------
let notes = [];
const newId = () => 'w' + [...crypto.getRandomValues(new Uint8Array(9))].map((x) => x.toString(36).padStart(2, '0')).join('');
const nowSec = () => Math.floor(Date.now() / 1000);

function renderNotes() {
  const list = $('#notes-list');
  if (!list) return;
  list.replaceChildren();
  const live = notes.filter((n) => !n.deleted).sort((a, b) => b.updated - a.updated);
  if (!live.length) return list.append(h('li', { class: 'empty' }, 'No notes yet.'));
  for (const n of live) {
    list.append(h('li', { class: 'row' },
      h('div', { class: 'name' }, h('b', {}, n.title || '(no title)'), h('div', { class: 'notebody' }, n.text)),
      h('span', { class: 'meta' }, new Date(n.updated * 1000).toLocaleString()),
      h('button', { class: 'ren', type: 'button', onclick: () => editNote(n) }, 'Edit'),
      h('button', { class: 'del', type: 'button', onclick: () => removeNote(n) }, 'Delete')));
  }
}

function editNote(n) {
  $('#note-id').value = n.id;
  $('#note-title').value = n.title;
  $('#note-text').value = n.text;
  $('#note-cancel').hidden = false;
  $('#note-save').textContent = 'Save changes';
  $('#note-title').focus();
}

function resetNoteForm() {
  $('#note-id').value = '';
  $('#note-title').value = '';
  $('#note-text').value = '';
  $('#note-cancel').hidden = true;
  $('#note-save').textContent = 'Save note';
}

async function sendNotes(changed) {
  const r = await api('POST', '/api/notes', { notes: changed });
  notes = r.notes;
  renderNotes();
}

async function removeNote(n) {
  if (!confirm(`Delete the note "${n.title || '(no title)'}"? It disappears from the Kindle at the next sync.`)) return;
  try { await sendNotes([{ id: n.id, title: n.title, text: '', updated: Math.max(nowSec(), n.updated + 1), deleted: true }]); } catch (err) { toast(err.message, true); }
}

$('#note-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('#note-title').value.trim();
  const text = $('#note-text').value;
  if (!title && !text.trim()) return toast('Write something first.', true);
  try {
    const before = notes.find((n) => n.id === $('#note-id').value);
    await sendNotes([{ id: before?.id || newId(), title, text, updated: Math.max(nowSec(), (before?.updated || 0) + 1), deleted: false }]);
    resetNoteForm();
    toast('Saved. Your Kindle gets it the next time you press Sync.');
  } catch (err) { toast(err.message, true); }
});
$('#note-cancel')?.addEventListener('click', resetNoteForm);

function renderPair() {
  if (!boot.open) return;
  const list = state.devices || [];
  $('#pair-linked').hidden = list.length === 0;
  const ul = $('#pair-devices');
  ul.replaceChildren();
  list.forEach((d, i) => {
    const shown = d.name || `Kindle ${i + 1}`;
    const bits = [];
    if (d.last) {
      bits.push(`synced ${ago(d.last.at)}`);
      if (Number.isInteger(d.last.battery)) bits.push(`battery ${d.last.battery}%`);
      if (d.last.kindleos) bits.push(`KindleOS ${d.last.kindleos}`);
    } else bits.push(d.pairedAt ? `linked ${ago(d.pairedAt)}, not synced yet` : 'not synced yet');
    ul.append(h('li', { class: 'row' },
      h('span', { class: 'name' }, h('b', {}, shown), h('br'), h('span', { class: 'muted' }, bits.join('  -  '))),
      h('button', { type: 'button', class: 'ren', onclick: async () => {
        const name = prompt('A name for this Kindle:', d.name || '');
        if (name === null) return;
        try { await api('POST', '/api/device', { hash: d.hash, name }); state = await api('GET', '/api/config'); renderPair(); }
        catch (err) { toast(err.message, true); }
      } }, 'Name'),
      h('button', { type: 'button', class: 'del', onclick: async () => {
        if (!confirm(`Unlink ${shown}? It will stop syncing until you link it again.`)) return;
        try { await api('POST', '/api/unlink', { hash: d.hash }); state = await api('GET', '/api/config'); renderPair(); renderKindle(); }
        catch (err) { toast(err.message, true); }
      } }, 'Unlink')));
  });
}

function setupPair() {
  if (!boot.open) return;
  $('#pair-go').addEventListener('click', async () => {
    const msg = $('#pair-msg');
    msg.textContent = '';
    try {
      await api('POST', '/api/pair/claim', { code: $('#pair-code').value });
    } catch (err) { msg.textContent = err.message; return; }
    const before = (state.devices || []).length;
    $('#pair-code').value = '';
    toast('Code accepted. Your Kindle finishes linking in a few seconds.');
    // the Kindle collects its key by itself; look until it has
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try {
        state = await api('GET', '/api/config');
      } catch { continue; }
      if ((state.devices || []).length > before) { renderPair(); renderKindle(); toast('Your Kindle is linked.'); return; }
    }
    msg.textContent = 'The Kindle did not pick it up. Keep the code screen open on the Kindle and try again.';
  });
}

function renderConnect() {
  $('#site-url').textContent = location.origin;
  $('#device-login-note').textContent = state.deviceLogin
    ? 'A separate Kindle-only password is set, so the Kindle can read but never change anything here.'
    : 'Tip: set LIBRARY_DEVICE_PASSWORD on the server to give the Kindle its own read-only password. Right now it would use your main password.';
}

// ---------------------------------------------------------------------------------------------
// Words tab: the lists Hangman and Barra Alsalfa play with (no new release needed)
// ---------------------------------------------------------------------------------------------
let words = null; // { revision, packs, defaults }

const WP_GAMES = [
  ['hangman', 'Hangman'],
  ['barra', 'Barra Alsalfa (برا السالفة)'],
];

function categoryEditor(list, cat, index) {
  return h('div', { class: 'wpcat' },
    h('div', { class: 'row2' },
      h('div', {},
        h('label', {}, 'Category name'),
        h('input', { type: 'text', dir: 'auto', maxlength: 40, value: cat.category,
          oninput: (e) => { cat.category = e.target.value; } })),
      h('button', { type: 'button', class: 'del', onclick: () => { list.splice(index, 1); renderWords(); } }, 'Remove')),
    h('label', {}, 'Words, one per line'),
    h('textarea', { class: 'words', dir: 'auto',
      oninput: (e) => { cat.words = e.target.value.split('\n'); } }, (cat.words || []).join('\n')));
}

function renderWords() {
  const root = $('#words-editor');
  if (!root || !words) return;
  root.replaceChildren();
  root.append(h('p', { class: 'muted' }, 'Saving here does not install anything: the Kindle reads the new words when it syncs next.'));
  for (const [game, label] of WP_GAMES) {
    for (const [lang, langLabel] of [['en', 'English'], ['ar', 'العربية']]) {
      const list = (words.packs[game] ||= {})[lang] ||= [];
      const card = h('div', { class: 'card' },
        h('h3', {}, `${label} - ${langLabel}`),
        h('p', { class: 'muted' }, game === 'hangman'
          ? 'Each category is a list of words Hangman picks from.'
          : 'Everyone but the outsider sees the word; the outsider then picks it from these words.'),
        list.map((cat, i) => categoryEditor(list, cat, i)),
        h('button', { type: 'button', onclick: () => { list.push({ category: '', words: [] }); renderWords(); } }, '+ Add a category'));
      root.append(card);
    }
  }
}

function collectPacks() {
  const out = {};
  for (const [game, byLang] of Object.entries(words.packs)) {
    out[game] = {};
    for (const [lang, list] of Object.entries(byLang)) {
      out[game][lang] = list
        .map((c) => ({ category: String(c.category || '').trim(), words: (c.words || []).map((w) => String(w).trim()).filter(Boolean) }))
        .filter((c) => c.category || c.words.length);
    }
  }
  return out;
}

function setupWords() {
  const save = $('#words-save');
  const reset = $('#words-reset');
  if (!save || !reset) return;
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const r = await api('PUT', '/api/wordpacks', { packs: collectPacks() });
      words.packs = r.packs;
      words.revision = r.revision;
      renderWords();
      toast('Saved. Your Kindle gets the new words at its next sync.');
    } catch (err) {
      toast(err.message, true);
    }
    save.disabled = false;
  });
  reset.addEventListener('click', () => {
    if (!confirm('Put back the words that came with KindleOS? Your changes here are lost (the Kindle changes at its next sync).')) return;
    words.packs = structuredClone(words.defaults);
    renderWords();
    toast('The built-in words are shown. Press Save to send them to the Kindle.');
  });
}

// ---------------------------------------------------------------------------------------------
// Settings tab: one row per setting the Kindle accepts
// ---------------------------------------------------------------------------------------------
function renderSettings() {
  const root = $('#settings-form');
  root.replaceChildren();
  const rows = [];
  for (const group of state.schema.groups) {
    const defs = state.schema.settings.filter((s) => s.group === group.id);
    if (!defs.length) continue;
    root.append(h('h3', {}, group.label));
    for (const def of defs) {
      const has = def.key in state.config.settings;
      const cur = state.config.settings[def.key];
      const factor = def.factor || 1;
      let control;
      if (def.type === 'toggle') {
        control = h('input', { type: 'checkbox', checked: cur === true });
      } else if (def.type === 'number') {
        control = h('input', { type: 'number', min: Math.ceil(def.min / factor), max: Math.floor(def.max / factor), step: 1, value: has ? cur / factor : '' });
      } else {
        control = h('select', {}, def.choices.map((c, i) => h('option', { value: i, selected: has && c.value === cur }, c.label)));
      }
      const on = h('input', { type: 'checkbox', checked: has, 'aria-label': `Change "${def.label}" on the Kindle`, onchange: () => { control.disabled = !on.checked; row.classList.toggle('off', !on.checked); } });
      control.disabled = !has;
      const row = h('div', { class: 'setting' + (has ? '' : ' off') },
        h('label', { class: 'switch' }, on, h('span', {}, 'Set')),
        h('div', { class: 'what' },
          h('strong', {}, def.label),
          h('div', { class: 'muted' }, def.help, ' ', h('em', {}, `Applies: ${def.apply}.`))),
        h('div', { class: 'ctl' }, control, def.unit ? h('span', { class: 'muted' }, ' ' + def.unit) : null));
      rows.push({ def, on, control });
      root.append(row);
    }
  }
  $('#settings-save').onclick = async () => {
    const settings = {};
    for (const { def, on, control } of rows) {
      if (!on.checked) continue;
      if (def.type === 'toggle') settings[def.key] = control.checked;
      else if (def.type === 'number') {
        if (control.value === '') return toast(`${def.label}: enter a number`, true);
        settings[def.key] = Math.round(Number(control.value) * (def.factor || 1));
      } else settings[def.key] = def.choices[Number(control.value)].value;
    }
    await saveConfig({ settings });
  };
}

// ---------------------------------------------------------------------------------------------
// Wallpapers tab: studio, what the Kindle shows, the pictures
// ---------------------------------------------------------------------------------------------
function renderWallpaperList() {
  const root = $('#wallpaper-modes');
  root.replaceChildren();
  const w = state.config.wallpaper;
  let single = w.single || state.wallpapers[0] || '';
  const radios = state.schema.wallpaper_modes.map((m) => h('label', { class: 'radio' },
    h('input', { type: 'radio', name: 'wpmode', value: m.value, checked: w.mode === m.value, onchange: () => { grid.classList.toggle('picking', m.value === 'single'); } }), m.label));
  const grid = h('div', { class: 'grid' + (w.mode === 'single' ? ' picking' : '') });
  if (!state.wallpapers.length) grid.append(h('p', { class: 'muted' }, 'No wallpapers yet. Make one above.'));
  for (const name of state.wallpapers) {
    // on an open site a wallpaper the Kindle already received is deleted from the website: nothing to show or delete here
    const here = !boot.open || (state.waitingWallpapers || []).includes(name);
    grid.append(h('div', { class: 'card' },
      here ? h('img', { src: `/api/files/wallpapers/${encodeURIComponent(name)}`, alt: name, loading: 'lazy' }) : h('p', { class: 'muted' }, 'Already on your Kindle'),
      h('div', { class: 'cap' },
        h('label', { class: 'pick' }, h('input', { type: 'radio', name: 'wpsingle', value: name, checked: name === single, onchange: () => { single = name; } }), ' Use this one'),
        h('span', { class: 'fname' }, name),
        here ? h('button', { type: 'button', class: 'del', 'data-path': `wallpapers/${name}` }, 'Delete') : null)));
  }
  const save = h('button', { type: 'button', class: 'main', onclick: async () => {
    const mode = $('input[name=wpmode]:checked', root)?.value || 'keep';
    await saveConfig({ wallpaper: mode === 'single' ? { mode, single } : { mode } });
  } }, 'Save sleep-screen choice');
  root.append(h('fieldset', {}, h('legend', {}, 'When your Kindle goes to sleep it shows...'), radios), grid, save);
}

function setupStudio() {
  const panel = $('#studio');
  const preview = $('#studio-preview');
  const msg = $('#studio-msg');
  const add = $('#studio-add');
  const nameInput = $('#studio-name');
  let mode = 'photo';
  let image = null;
  let current = null;
  let timer = null;

  const val = (id) => $(id, panel);
  function schedule() { clearTimeout(timer); timer = setTimeout(redraw, 120); }

  function redraw() {
    msg.textContent = '';
    let result = null;
    if (mode === 'photo') {
      if (!image) { current = null; preview.getContext('2d').clearRect(0, 0, preview.width, preview.height); add.disabled = true; return; }
      result = renderPhoto(image, {
        fit: val('#ph-fit').value, bars: val('#ph-bars').value,
        brightness: Number(val('#ph-bright').value), contrast: Number(val('#ph-contrast').value), dither: val('#ph-dither').checked,
      });
    } else {
      result = renderText({ text: val('#tx-text').value, font: val('#tx-font').value, author: val('#tx-author').value, invert: val('#tx-invert').checked, dither: val('#tx-dither').checked });
    }
    if (result.error) { current = null; msg.textContent = result.error; add.disabled = true; return; }
    current = result.canvas;
    preview.width = current.width;
    preview.height = current.height;
    preview.getContext('2d').drawImage(current, 0, 0);
    add.disabled = false;
  }

  $$('[data-studio-mode]', panel).forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.studioMode;
    $$('[data-studio-mode]', panel).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $$('[data-studio-controls]', panel).forEach((c) => (c.hidden = c.dataset.studioControls !== mode));
    redraw();
  }));
  $$('input, select, textarea', panel).forEach((el) => el.addEventListener('input', schedule));
  $('#ph-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      image = await createImageBitmap(f);
      if (!nameInput.value) nameInput.value = f.name.replace(/\.[^.]+$/, '');
      redraw();
    } catch {
      image = null;
      msg.textContent = 'That file is not a picture this browser can open.';
    }
  });
  add.addEventListener('click', async () => {
    if (!current) return;
    const name = wallpaperName(nameInput.value || (mode === 'text' ? val('#tx-text').value.split('\n')[0] : 'wallpaper'));
    add.disabled = true;
    const controller = new AbortController();
    const ui = progressLine($('#studio-log'), name, controller);
    try {
      const blob = await new Promise((res) => current.toBlob(res, 'image/png'));
      await uploadFile('wallpapers', name, blob, ui.set, controller.signal);
      ui.finish(`${name}: added`);
      location.hash = 'wallpapers';
      location.reload();
    } catch (err) {
      if (isCancel(err)) { ui.cancelled(`${name}: cancelled`); add.disabled = false; return; }
      ui.fail(`${name}: ${/exists/i.test(err.message) ? 'a wallpaper with this name already exists. Pick another name.' : err.message}`);
      add.disabled = false;
    }
  });
  redraw();
}

// ---------------------------------------------------------------------------------------------
// Updates tab
// ---------------------------------------------------------------------------------------------
function renderUpdates() {
  const box = $('#update-status');
  if (!box) return;
  box.replaceChildren();
  if (!update || !update.version) {
    box.append(h('p', {}, 'No update is ready. Follow the steps below to publish one.'));
  } else {
    box.append(h('dl', {},
      h('dt', {}, 'Ready for the Kindle'), h('dd', {}, `KindleOS ${update.version}`),
      h('dt', {}, 'Size'), h('dd', {}, `${(update.size / 1024).toFixed(0)} KB`),
      update.notes ? [h('dt', {}, 'What is new'), h('dd', {}, update.notes)] : null));
    box.append(h('p', { class: 'muted' }, 'It installs only when you press Update on the Kindle.'));
  }
  if (update?.ignored?.length) box.append(h('p', { class: 'err' }, `Ignored: ${update.ignored.join('; ')}`));
  const installed = state?.status?.kindleos;
  if (installed) box.append(h('p', { class: 'muted' }, `Version on your Kindle (at the last sync): ${installed}`));
}

// ---------------------------------------------------------------------------------------------
// start
// ---------------------------------------------------------------------------------------------
setupStudio();
setupPair();
if (!boot.open) api('GET', '/api/update/info').then((u) => { update = u; renderUpdates(); renderKindle(); }).catch(() => {});
api('GET', '/api/config').then((data) => {
  state = data;
  renderConnect();
  renderPair();
  renderKindle();
  renderLibrary();
  renderWeather();
  renderLog();
  renderSettings();
  renderWallpaperList();
  renderUpdates();
}).catch((err) => toast(`Could not load settings: ${err.message}`, true));
api('GET', '/api/notes').then((r) => { notes = r.notes; renderNotes(); }).catch(() => {});
setupWords();
api('GET', '/api/wordpacks').then((r) => { words = r; renderWords(); })
  .catch((err) => toast(`Could not load the words: ${err.message}`, true));

applyLang();
