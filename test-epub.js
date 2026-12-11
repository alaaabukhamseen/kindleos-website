// Changing an EPUB's title and author before sending (client/epub-core.js). The test EPUB is made by Python's
// standard zipfile (compressed, like real books), and the result is checked with it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readZip, readEpubMeta, setEpubMeta, setOpfMeta, cleanName } from './client/epub-core.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kos-epub-'));
test.after(() => fs.rmSync(dir, { recursive: true }));
const py = (code, ...args) => execFileSync('python3', ['-I', '-c', code, ...args]).toString();

function makeEpub(file, { title = 'Old Title', author = 'Old Author', withAuthor = true } = {}) {
  py(`
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1], 'w')
z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip')
z.writestr('META-INF/container.xml', '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>', zipfile.ZIP_DEFLATED)
meta = '<dc:title>' + sys.argv[2] + '</dc:title>' + (('<dc:creator opf:role="aut">' + sys.argv[3] + '</dc:creator>') if sys.argv[4] == '1' else '')
z.writestr('OEBPS/content.opf', '<?xml version="1.0"?><package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' + meta + '<dc:language>ar</dc:language></metadata><manifest/></package>', zipfile.ZIP_DEFLATED)
z.writestr('OEBPS/ch1.xhtml', '<html><body>' + 'نص عربي طويل ' * 500 + '</body></html>', zipfile.ZIP_DEFLATED)
z.writestr('OEBPS/صورة.png', bytes(range(256)) * 20, zipfile.ZIP_STORED)
z.close()`, file, title, author, withAuthor ? '1' : '0');
  return new Uint8Array(fs.readFileSync(file));
}

test('reads the title and author', async () => {
  const buf = makeEpub(path.join(dir, 'a.epub'), { title: 'Tom &amp; Jerry', author: 'نجيب محفوظ' });
  assert.deepEqual(await readEpubMeta(buf), { title: 'Tom & Jerry', author: 'نجيب محفوظ' });
});

test('changes only the title and author; every other file stays byte for byte', async () => {
  const src = path.join(dir, 'b.epub');
  const buf = makeEpub(src);
  const out = path.join(dir, 'b-new.epub');
  fs.writeFileSync(out, Buffer.concat((await setEpubMeta(buf, { title: 'الأرشيف <1>', author: 'Alaa & Co' })).map((x) => Buffer.from(x))));
  const said = JSON.parse(py(`
import sys, zipfile, json
a = zipfile.ZipFile(sys.argv[1]); b = zipfile.ZipFile(sys.argv[2])
same = all(a.read(n) == b.read(n) for n in a.namelist() if not n.endswith('.opf'))
print(json.dumps({"ok": b.testzip() is None, "names": b.namelist(), "first_stored": b.infolist()[0].compress_type == 0,
  "same": same, "opf": b.read('OEBPS/content.opf').decode()}))`, src, out));
  assert.equal(said.ok, true, 'the new EPUB is a valid ZIP');
  assert.equal(said.names[0], 'mimetype', 'mimetype stays first');
  assert.equal(said.first_stored, true, 'and uncompressed (EPUB rule)');
  assert.equal(said.same, true, 'other files unchanged');
  assert.match(said.opf, /<dc:title>الأرشيف &lt;1&gt;<\/dc:title>/);
  assert.match(said.opf, /<dc:creator opf:role="aut">Alaa &amp; Co<\/dc:creator>/, 'attributes on the author are kept');
  assert.match(said.opf, /<dc:language>ar<\/dc:language>/);
  assert.deepEqual(await readEpubMeta(new Uint8Array(fs.readFileSync(out))), { title: 'الأرشيف <1>', author: 'Alaa & Co' });
});

test('a book without an author gets one', async () => {
  const buf = makeEpub(path.join(dir, 'c.epub'), { withAuthor: false });
  const parts = await setEpubMeta(buf, { title: 'X', author: 'New Author' });
  const back = await readEpubMeta(Buffer.concat(parts.map((x) => Buffer.from(x))));
  assert.deepEqual(back, { title: 'X', author: 'New Author' });
});

test('not an EPUB is refused clearly', async () => {
  await assert.rejects(readEpubMeta(new TextEncoder().encode('just text, not a zip'.padEnd(100))), /not a ZIP/);
  const zipOnly = path.join(dir, 'd.zip');
  py("import sys, zipfile\nz=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('a.txt','hi'); z.close()", zipOnly);
  await assert.rejects(readEpubMeta(new Uint8Array(fs.readFileSync(zipOnly))), /not an EPUB/);
  assert.equal(readZip(new Uint8Array(fs.readFileSync(zipOnly)))[0].name, 'a.txt');
});

test('empty fields leave the book as it was', () => {
  const opf = '<metadata><dc:title>A</dc:title><dc:creator>B</dc:creator></metadata>';
  assert.equal(setOpfMeta(opf, { title: '', author: '' }), opf);
});

test('file names: slashes removed, extension kept, empty means unchanged', () => {
  assert.equal(cleanName('My / New\\Name', 'old.epub'), 'My New Name.epub');
  assert.equal(cleanName('Already.epub', 'old.epub'), 'Already.epub');
  assert.equal(cleanName('   ', 'old.epub'), 'old.epub');
  assert.equal(cleanName('..hidden', 'a.pdf'), 'hidden.pdf');
  assert.equal(cleanName('مونستر ١', 'x.cbz'), 'مونستر ١.cbz');
});
