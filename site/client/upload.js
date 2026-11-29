import { upload } from '@vercel/blob/client';

const $ = (id) => document.getElementById(id);
const box = $('up');
const log = $('log');
const local = box?.dataset.local === '1';

function line(text, cls = '') {
  const d = document.createElement('div');
  d.className = 'prog ' + cls;
  d.textContent = text;
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.innerHTML = '<i></i>';
  d.append(bar);
  log.append(d);
  return {
    set(p) { bar.firstChild.style.width = p + '%'; },
    text(t, c) { d.firstChild.textContent = t; if (c) { d.className = 'prog ' + c; bar.remove(); } },
  };
}

// Local testing only (no Blob store on the PC).
function putLocal(pathname, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/upload?dev=1&path=' + encodeURIComponent(pathname));
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => (x.status < 300 ? resolve() : reject(new Error(JSON.parse(x.responseText || '{}').error || 'Upload failed')));
    x.onerror = () => reject(new Error('Network error'));
    x.send(file);
  });
}

$('go')?.addEventListener('click', async () => {
  const files = [...$('files').files];
  if (!files.length) return;
  const shelf = $('shelf').value;
  const go = $('go');
  go.disabled = true;
  let failed = 0;
  for (const f of files) {
    const pathname = `${shelf}/${f.name}`;
    const ui = line(`${f.name} (${(f.size / 1048576).toFixed(1)} MB)`);
    try {
      if (local) await putLocal(pathname, f, ui.set);
      else {
        await upload(pathname, f, {
          access: 'private',
          handleUploadUrl: '/api/upload',
          multipart: f.size > 20 * 1048576,
          onUploadProgress: (p) => ui.set(Math.round(p.percentage)),
        });
      }
      ui.set(100);
      ui.text(`${f.name}: done`);
    } catch (e) {
      failed++;
      ui.text(`${f.name}: ${e.message}`, 'err');
    }
  }
  go.disabled = false;
  if (!failed) location.reload();
});

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button.del');
  if (!b) return;
  const path = b.dataset.path;
  if (!confirm(`Delete "${path.split('/').slice(1).join('/')}" permanently? This cannot be undone.`)) return;
  b.disabled = true;
  const r = await fetch('/api/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pathname: path }) });
  if (r.ok) b.closest('li').remove();
  else { b.disabled = false; alert('Delete failed'); }
});
