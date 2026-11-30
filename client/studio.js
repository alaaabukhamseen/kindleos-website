// The wallpaper studio: turns a photo or some text into a Kindle-ready picture on a canvas.
// All the maths is in wallpaper-core.js (tested); this file only draws.
import { SCREEN, coverRect, containRect, toGray, autoContrast, adjust, invert, quantize16, isRtl, layoutText } from './wallpaper-core.js';

const FONTS = {
  serif: 'Georgia, "Times New Roman", "DejaVu Serif", serif',
  sans: '"Helvetica Neue", Arial, "DejaVu Sans", sans-serif',
  mono: '"Courier New", "DejaVu Sans Mono", monospace',
};

function newCanvas() {
  const c = document.createElement('canvas');
  c.width = SCREEN.width;
  c.height = SCREEN.height;
  return c;
}

/** Turn whatever is drawn on the canvas into the 16 grays of the e-ink screen. */
function finish(canvas, { auto, brightness = 1, contrast = 1, dither = true }) {
  const { width: w, height: h } = canvas;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  let g = toGray(img.data, w, h);
  if (auto) g = autoContrast(g, 1);
  g = adjust(g, brightness, contrast);
  const q = quantize16(g, w, h, dither);
  for (let i = 0, p = 0; i < q.length; i++, p += 4) {
    img.data[p] = img.data[p + 1] = img.data[p + 2] = q[i];
    img.data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** image: a loaded <img> or ImageBitmap. opts: { fit: 'fill'|'fit', bars: 'white'|'black', brightness, contrast, dither } */
export function renderPhoto(image, opts) {
  const { width: W, height: H } = SCREEN;
  const c = newCanvas();
  const ctx = c.getContext('2d');
  ctx.fillStyle = opts.bars === 'black' ? '#000' : '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (opts.fit === 'fit') {
    const r = containRect(iw, ih, W, H);
    ctx.drawImage(image, r.dx, r.dy, r.dw, r.dh);
  } else {
    const r = coverRect(iw, ih, W, H);
    ctx.drawImage(image, r.sx, r.sy, r.sw, r.sh, 0, 0, W, H);
  }
  // 'auto' would turn black bars gray, so only stretch contrast when the bars are white
  return { canvas: finish(c, { auto: opts.bars !== 'black' || opts.fit !== 'fit', brightness: opts.brightness, contrast: opts.contrast, dither: opts.dither }) };
}

/** opts: { text, font: 'serif'|'sans'|'mono', author, invert, dither }. Returns { canvas } or { error }. */
export function renderText(opts) {
  const { width: W, height: H } = SCREEN;
  const c = newCanvas();
  const ctx = c.getContext('2d');
  const bg = opts.invert ? '#000' : '#fff';
  const fg = opts.invert ? '#fff' : '#000';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  const text = (opts.text || '').trim();
  if (!text) return { error: 'Type some text first.' };
  const family = FONTS[opts.font] || FONTS.serif;
  ctx.direction = isRtl(text) ? 'rtl' : 'ltr';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = fg;
  const margin = Math.round(W * 0.1);
  const authorH = opts.author ? 90 : 0;
  const boxW = W - 2 * margin;
  const boxH = H - 2 * margin - authorH;
  const measureAt = (px) => {
    ctx.font = `${px}px ${family}`;
    return (t) => ctx.measureText(t).width;
  };
  const layout = layoutText(measureAt, text, boxW, boxH);
  if (!layout) return { error: 'That text is too long for one screen. Shorten it.' };
  ctx.font = `${layout.px}px ${family}`;
  const top = margin + Math.round((boxH - layout.lines.length * layout.lineHeight) / 2);
  layout.lines.forEach((line, i) => ctx.fillText(line, W / 2, top + i * layout.lineHeight + Math.round(layout.lineHeight * 0.8)));
  if (opts.author) {
    ctx.font = `40px ${family}`;
    ctx.direction = isRtl(opts.author) ? 'rtl' : 'ltr';
    ctx.fillText(opts.author.trim(), W / 2, H - margin);
  }
  return { canvas: finish(c, { auto: false, dither: opts.dither }) };
}
