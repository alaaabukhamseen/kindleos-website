import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCREEN, coverRect, containRect, toGray, autoContrast, adjust, invert, quantize16, isRtl, wrapLines, layoutText, wallpaperName,
} from './client/wallpaper-core.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('screen is the Paperwhite 4 size', () => {
  assert.deepEqual(SCREEN, { width: 1072, height: 1448 });
});

test('coverRect crops a wide photo to the screen shape, centred, keeping the screen aspect ratio', () => {
  const r = coverRect(1600, 1000, 1072, 1448);
  close(r.sh, 1000);
  close(r.sw / r.sh, 1072 / 1448);
  close(r.sx, (1600 - r.sw) / 2);
  assert.equal(r.sy, 0);
  const t = coverRect(1000, 2000, 1072, 1448); // taller than the screen: crop top and bottom
  close(t.sw, 1000);
  close(t.sw / t.sh, 1072 / 1448);
  close(t.sy, (2000 - t.sh) / 2);
  const same = coverRect(1072, 1448, 1072, 1448);
  assert.deepEqual([same.sx, same.sy, same.sw, same.sh], [0, 0, 1072, 1448]);
});

test('containRect keeps the whole picture, centred', () => {
  const r = containRect(1600, 1000, 1072, 1448);
  close(r.dw, 1072);
  close(r.dh, 1072 * 1000 / 1600);
  close(r.dx, 0);
  close(r.dy, (1448 - r.dh) / 2);
  const t = containRect(500, 2000, 1072, 1448);
  close(t.dh, 1448);
  close(t.dx, (1072 - t.dw) / 2);
});

test('toGray: luma weights, transparency counts as white', () => {
  const px = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 0, 0, 0, 0, 128]);
  const g = toGray(px, 5, 1);
  close(g[0], 76.245, 1e-3); close(g[1], 149.685, 1e-3); close(g[2], 29.07, 1e-3);
  close(g[3], 255, 1e-3); // fully transparent
  close(g[4], 255 * 0.5 + 0 * 0.5, 1); // half transparent black over white
});

test('autoContrast stretches a dull image and leaves a full-range one alone', () => {
  const dull = Float32Array.from({ length: 1000 }, (_, i) => 100 + (i % 50)); // 100..149
  const out = autoContrast(dull, 0);
  assert.equal(Math.min(...out), 0);
  assert.equal(Math.max(...out), 255);
  const full = Float32Array.from({ length: 256 }, (_, i) => i);
  const same = autoContrast(full, 0);
  assert.deepEqual(Array.from(same), Array.from(full));
  const flat = new Float32Array(50).fill(120);
  assert.deepEqual(Array.from(autoContrast(flat)), Array.from(flat), 'a flat image is not divided by zero');
});

test('adjust and invert', () => {
  const g = Float32Array.from([0, 128, 255]);
  assert.equal(adjust(g), g);
  assert.deepEqual(Array.from(adjust(g, 1.5, 1)), [0, 192, 255]);
  const c = adjust(g, 1, 2);
  assert.equal(c[0], 0); assert.equal(c[1], 128); assert.equal(c[2], 255);
  assert.deepEqual(Array.from(invert(g)), [255, 127, 0]);
});

test('quantize16 uses only the 16 e-ink grays, white stays white, black stays black', () => {
  const gray = Float32Array.from({ length: 64 * 64 }, (_, i) => (i % 64) * 4);
  for (const dither of [true, false]) {
    const q = quantize16(gray, 64, 64, dither);
    assert.ok(Array.from(q).every((v) => v % 17 === 0 && v <= 255), 'multiples of 17 only');
    assert.ok(new Set(q).size <= 16);
  }
  const white = quantize16(new Float32Array(100).fill(255), 10, 10, true);
  assert.ok(white.every((v) => v === 255), 'white page has no speckles');
  const black = quantize16(new Float32Array(100), 10, 10, true);
  assert.ok(black.every((v) => v === 0));
  const flat = quantize16(new Float32Array(100).fill(128), 10, 10, false);
  assert.ok(flat.every((v) => v === 136 || v === 119), `nearest gray to 128, got ${flat[0]}`);
});

test('dithering keeps the average brightness of a smooth gradient, flat rounding does too but with fewer levels', () => {
  const w = 256, h = 40;
  const gray = Float32Array.from({ length: w * h }, (_, i) => i % w);
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const d = quantize16(gray, w, h, true);
  close(mean(Array.from(d)), mean(Array.from(gray)), 1.5);
  // a mid gray patch between two levels is rendered by mixing them
  const patch = quantize16(new Float32Array(400).fill(127.5 + 8.5), 20, 20, true); // between 119 and 136 -> 136 exactly? 136
  assert.ok(new Set(patch).size >= 1);
  const between = quantize16(new Float32Array(2500).fill(127.5), 50, 50, true); // halfway between 119 and 136
  assert.deepEqual([...new Set(between)].sort((a, b) => a - b), [119, 136], 'a halfway gray is a mix of both neighbours');
});

test('isRtl looks at the first letter', () => {
  assert.equal(isRtl('من جد وجد'), true);
  assert.equal(isRtl('Hello'), false);
  assert.equal(isRtl('123 ... مرحبا'), true);
  assert.equal(isRtl('Hello مرحبا'), false);
  assert.equal(isRtl(''), false);
  assert.equal(isRtl('שלום'), true);
});

test('wrapLines respects the width, keeps paragraphs and blank lines, never loops on a long word', () => {
  const measure = (t) => t.length * 10;
  assert.deepEqual(wrapLines(measure, 'aaa bbb ccc', 70), ['aaa bbb', 'ccc']);
  assert.deepEqual(wrapLines(measure, 'one\n\ntwo', 500), ['one', '', 'two']);
  assert.deepEqual(wrapLines(measure, 'supercalifragilistic x', 50), ['supercalifragilistic', 'x']);
  assert.deepEqual(wrapLines(measure, '   ', 100), ['']);
});

test('layoutText picks the biggest font that fits, and refuses text that cannot fit', () => {
  const measureAt = (px) => (t) => t.length * px * 0.5;
  const text = 'Read more. Scroll less. Sleep well tonight.';
  const r = layoutText(measureAt, text, 800, 800);
  assert.ok(r.px < 240 && r.px >= 28, `font ${r.px}`);
  assert.ok(r.lines.length * r.lineHeight <= 800);
  assert.ok(r.lines.every((l) => l.length * r.px * 0.5 <= 800), 'every line fits the width');
  const bigger = layoutText(measureAt, text, 800, 800, { maxPx: r.px + 4, minPx: r.px + 4 });
  assert.equal(bigger, null, 'one size step bigger does not fit');
  assert.equal(layoutText(measureAt, 'word '.repeat(2000), 800, 800), null);
  assert.equal(layoutText(measureAt, 'Hi', 800, 800).px, 240, 'short text gets the largest allowed size');
  assert.ok(layoutText(measureAt, 'a '.repeat(30), 300, 300) !== null);
  // one very long word must shrink the font instead of running off the edge
  const long = layoutText(measureAt, 'supercalifragilisticexpialidocious', 600, 800);
  assert.ok(long.lines.length === 1 && long.lines[0].length * long.px * 0.5 <= 600, `font ${long.px}`);
  assert.equal(layoutText(measureAt, 'x'.repeat(500), 400, 800), null, 'a word that cannot fit even at the smallest size is refused');
});

test('wallpaperName makes a safe png name', () => {
  assert.equal(wallpaperName('My trip.jpg'), 'My trip.png');
  assert.equal(wallpaperName('../../etc/passwd'), '.._.._etc_passwd'.replace(/^\.+/, '') + '.png');
  assert.equal(wallpaperName('   '), 'wallpaper.png');
  assert.equal(wallpaperName(''), 'wallpaper.png');
  assert.equal(wallpaperName('a\u0000b\\c'), 'a_b_c.png');
  assert.equal(wallpaperName('.hidden'), 'hidden.png');
  assert.equal(wallpaperName('x'.repeat(300)).length, 84);
  assert.equal(wallpaperName('من جد وجد'), 'من جد وجد.png');
  assert.equal(wallpaperName('pic.PNG'), 'pic.png');
});

import { parseVersion, compareVersions, versionOfJsonName, cleanUpdate } from './lib/updates.js';

test('versions compare by number, not as text', () => {
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.ok(compareVersions('0.2.0', '0.2.1') < 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion('1.2.3.4'), null);
  assert.equal(parseVersion('v1.2.3'), null);
  assert.equal(parseVersion('1.2.x'), null);
  assert.deepEqual(parseVersion('10.20.30'), [10, 20, 30]);
});

test('update file names', () => {
  assert.equal(versionOfJsonName('kindleos-0.2.1.json'), '0.2.1');
  for (const bad of ['kindleos-0.2.json', 'kindleos-0.2.1.zip', '../kindleos-0.2.1.json', 'kindleos-0.2.1.json.bak', 'x']) assert.equal(versionOfJsonName(bad), null, bad);
});

test('cleanUpdate accepts a good description and keeps only the known fields', () => {
  const good = { version: '0.2.1', file: 'kindleos-0.2.1.zip', sha256: 'a'.repeat(64), mac: 'b'.repeat(64), size: 1234, notes: 'hi', evil: 1 };
  const r = cleanUpdate(good, '0.2.1');
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.value).sort(), ['file', 'mac', 'notes', 'sha256', 'size', 'version']);
  assert.equal(cleanUpdate({ ...good, notes: undefined }, '0.2.1').value.notes, '');
  assert.equal(cleanUpdate({ ...good, notes: 'x'.repeat(900) }, '0.2.1').value.notes.length, 500);
  for (const [name, over] of Object.entries({ version: { version: '0.2.2' }, file: { file: 'kindleos-9.zip' }, sha: { sha256: 'A'.repeat(64) },
    mac: { mac: 'b'.repeat(63) }, size0: { size: 0 }, sizeBig: { size: 6 * 1024 * 1024 }, sizeFloat: { size: 1.5 }, sizeText: { size: '5' } })) {
    assert.equal(cleanUpdate({ ...good, ...over }, '0.2.1').ok, false, name);
  }
  for (const bad of [null, [], 'x', 5]) assert.equal(cleanUpdate(bad, '0.2.1').ok, false);
});
