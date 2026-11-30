// The maths of making a Kindle wallpaper, with no browser code in it, so it can be tested in Node.
// The studio (studio.js) draws on a canvas and hands the pixels to these functions.

export const SCREEN = { width: 1072, height: 1448 }; // Kindle Paperwhite 4

/** Part of the source image that, scaled to the destination, covers it completely (centred crop). */
export function coverRect(sw, sh, dw, dh) {
  const scale = Math.max(dw / sw, dh / sh);
  const w = dw / scale;
  const h = dh / scale;
  return { sx: (sw - w) / 2, sy: (sh - h) / 2, sw: w, sh: h };
}

/** Where the whole image goes inside the destination, keeping its shape (bars on the sides or top). */
export function containRect(sw, sh, dw, dh) {
  const scale = Math.min(dw / sw, dh / sh);
  const w = sw * scale;
  const h = sh * scale;
  return { dx: (dw - w) / 2, dy: (dh - h) / 2, dw: w, dh: h };
}

/** RGBA pixels -> gray (0..255). Transparent pixels count as white paper. */
export function toGray(rgba, width, height) {
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = rgba[p + 3] / 255;
    const r = rgba[p] * a + 255 * (1 - a);
    const g = rgba[p + 1] * a + 255 * (1 - a);
    const b = rgba[p + 2] * a + 255 * (1 - a);
    out[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return out;
}

/** Stretch the gray levels so the darkest and lightest 'cutoff' percent are clipped (like most photo tools). */
export function autoContrast(gray, cutoff = 1) {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[Math.max(0, Math.min(255, Math.round(v)))]++;
  const clip = Math.floor((gray.length * cutoff) / 100);
  let lo = 0;
  let acc = 0;
  while (lo < 255 && acc + hist[lo] <= clip) acc += hist[lo++];
  let hi = 255;
  acc = 0;
  while (hi > lo && acc + hist[hi] <= clip) acc += hist[hi--];
  if (hi <= lo) return gray;
  const out = new Float32Array(gray.length);
  const scale = 255 / (hi - lo);
  for (let i = 0; i < gray.length; i++) out[i] = Math.max(0, Math.min(255, (gray[i] - lo) * scale));
  return out;
}

/** brightness: 1 = unchanged. contrast: 1 = unchanged (pivot at mid gray). */
export function adjust(gray, brightness = 1, contrast = 1) {
  if (brightness === 1 && contrast === 1) return gray;
  const out = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = Math.max(0, Math.min(255, (gray[i] * brightness - 128) * contrast + 128));
  return out;
}

export function invert(gray) {
  const out = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = 255 - gray[i];
  return out;
}

/**
 * Reduce to the 16 gray levels of the e-ink screen: 0, 17, 34 ... 255.
 * dither: spread the rounding error to neighbours (Floyd-Steinberg) so photos keep their detail.
 */
export function quantize16(gray, width, height, dither = true) {
  const out = new Uint8Array(gray.length);
  const buf = Float32Array.from(gray);
  const near = (v) => Math.max(0, Math.min(15, Math.round(v / 17))) * 17;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = buf[i];
      const q = near(old);
      out[i] = q;
      if (!dither) continue;
      const err = old - q;
      if (x + 1 < width) buf[i + 1] += (err * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) buf[i + width - 1] += (err * 3) / 16;
        buf[i + width] += (err * 5) / 16;
        if (x + 1 < width) buf[i + width + 1] += err / 16;
      }
    }
  }
  return out;
}

const RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LATIN_CHAR = /[A-Za-zÀ-ɏ]/;

/** true when the first letter of the text is from a right-to-left script (Arabic, Hebrew, ...). */
export function isRtl(text) {
  for (const ch of text) {
    if (RTL_CHAR.test(ch)) return true;
    if (LATIN_CHAR.test(ch)) return false;
  }
  return false;
}

/** Break text into lines no wider than maxWidth. measure(text) returns the width in pixels. */
export function wrapLines(measure, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (measure(trial) <= maxWidth || !line) line = trial;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Find the biggest font size (between minPx and maxPx) at which the text fits the box.
 * measureAt(px) returns a function measure(text). Returns { px, lines, lineHeight } or null when even minPx is too big.
 */
export function layoutText(measureAt, text, boxW, boxH, { maxPx = 240, minPx = 28, lineHeight = 1.35 } = {}) {
  for (let px = maxPx; px >= minPx; px -= 4) {
    const measure = measureAt(px);
    const lines = wrapLines(measure, text, boxW);
    const lh = Math.round(px * lineHeight);
    // every line must fit the width (a very long word makes the font shrink) and all lines the height
    if (lines.length * lh <= boxH && lines.every((l) => measure(l) <= boxW)) {
      return { px, lines, lineHeight: lh };
    }
  }
  return null;
}

/** A safe file name for the website's wallpaper shelf. */
export function wallpaperName(raw) {
  let n = String(raw || '').replace(/[\x00-\x1f\x7f\\/]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  n = n.replace(/\.(png|jpe?g)$/i, '').slice(0, 80).trim();
  return (n || 'wallpaper') + '.png';
}
