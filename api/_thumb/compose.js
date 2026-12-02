// SermonReach thumbnail composer. Port of the approved reference (make_thumbnail.py build).
// 1280x720 JPG, Anton lettering with no outline, dark scrim, speaker photo faded into a
// blurred copy of itself, City Light mark in the bottom right corner.
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import { FONT_B64, MARK_B64 } from './assets.js';

export const W = 1280, H = 720;
const MARGIN = 36;          // px from the right and bottom edges to the logo
const TEXT_LEFT = 54;       // left edge of the lettering
const BASE_FONT = 170;      // Anton size, about 150 px cap height
const LINE_GAP = 24;
const MAX_TEXT_W = 590;     // widest allowed headline line
const FACE_TARGET_X = 0.70; // speaker's face at 70% of canvas width
const RAMP = 190;           // feather width of the photo edge

export const BRANDS = {
  city_light: { name: 'City Light Church', accent: '#FCBF28', logoWidth: 100, halo: 'auto' }
};

let fontReady = false;
function ensureFont() {
  if (!fontReady) {
    GlobalFonts.register(Buffer.from(FONT_B64, 'base64'), 'Anton');
    fontReady = true;
  }
}

function hexRgb(h) {
  const s = h.replace('#', '');
  return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16));
}

// Copy rules: no em or en dashes, no emoji. Uppercase. "A|B|C" keeps its line breaks.
export function cleanHeadline(text) {
  return String(text || '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[‍️]/g, '')
    .replace(/[–—]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .toUpperCase();
}

function wrapWords(words, width) {
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= width) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

export function splitHeadline(raw, maxLines = 3, maxChars = 13) {
  const text = cleanHeadline(raw);
  if (!text) return [];
  if (text.includes('|')) return text.split('|').map(p => p.trim()).filter(Boolean).slice(0, maxLines);
  const words = text.split(' ').filter(Boolean);
  if (words.join(' ').length <= maxChars) return [words.join(' ')];
  const longest = Math.max(...words.map(w => w.length));
  for (let width = longest; width <= text.length; width++) {
    const lines = wrapWords(words, width);
    if (lines.length <= maxLines) return lines;
  }
  return wrapWords(words, text.length);
}

function fitFont(ctx, lines) {
  for (let size = BASE_FONT; size > 60; size -= 4) {
    ctx.font = `${size}px Anton`;
    const widest = Math.max(...lines.map(l => ctx.measureText(l).width));
    const cap = Math.round(ctx.measureText('H').actualBoundingBoxAscent);
    const total = lines.length * cap + (lines.length - 1) * LINE_GAP;
    if (widest <= MAX_TEXT_W && total <= H - 150) return { size, cap };
  }
  ctx.font = '60px Anton';
  return { size: 60, cap: Math.round(ctx.measureText('H').actualBoundingBoxAscent) };
}

// Horizontal alpha ramp: alpha = (x / ramp) ** 1.4, drawn as a canvas gradient.
function rampGradient(ctx, x0, x1) {
  const g = ctx.createLinearGradient(x0, 0, x1, 0);
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    g.addColorStop(t, `rgba(0,0,0,${Math.pow(t, 1.4).toFixed(4)})`);
  }
  return g;
}

function interp(x, xs, ys) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[1]) return ys[1];
  return ys[0] + (ys[1] - ys[0]) * ((x - xs[0]) / (xs[1] - xs[0]));
}

/**
 * compose({ photo: Buffer, headline: string, faceX: 0..1 | null, nudge: px })
 * faceX is the horizontal centre of the speaker's face as a fraction of the photo width.
 */
export async function compose({ photo, headline, faceX = null, nudge = 0, brand = 'city_light' }) {
  ensureFont();
  const b = BRANDS[brand] || BRANDS.city_light;
  const accent = hexRgb(b.accent);

  // Normalise the photo: honour EXIF rotation, cap the working size.
  const base = await sharp(photo).rotate().resize({ width: 1920, withoutEnlargement: true }).toBuffer();
  const meta = await sharp(base).metadata();
  const sw = meta.width, sh = meta.height;

  // Background: blurred, darkened copy of the photo.
  const bgBuf = await sharp(base).resize(W, H, { fit: 'cover' }).blur(38).modulate({ brightness: 0.42 }).png().toBuffer();
  const bgImg = await loadImage(bgBuf);

  // Foreground: full height.
  const fs = H / sh;
  const fgW = Math.max(1, Math.round(sw * fs));
  const fgBuf = await sharp(base).resize(fgW, H).png().toBuffer();
  const fgImg = await loadImage(fgBuf);

  const faceFound = typeof faceX === 'number' && faceX >= 0 && faceX <= 1;
  let L = faceFound ? Math.round(FACE_TARGET_X * W - faceX * fgW) : 150;
  L += Math.round(nudge || 0);
  L = Math.max(-(fgW - W), Math.min(360, L));

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bgImg, 0, 0, W, H);

  // Feathered photo layer.
  const layer = createCanvas(fgW, H);
  const lctx = layer.getContext('2d');
  lctx.drawImage(fgImg, 0, 0);
  const mask = createCanvas(fgW, H);
  const mctx = mask.getContext('2d');
  mctx.fillStyle = '#000';
  mctx.fillRect(0, 0, fgW, H);
  const ramp = Math.min(RAMP, fgW);
  mctx.save();
  mctx.globalCompositeOperation = 'destination-out';
  mctx.fillRect(0, 0, ramp, H);                       // clear the left strip, then paint the ramp
  mctx.restore();
  mctx.fillStyle = rampGradient(mctx, 0, ramp);
  mctx.fillRect(0, 0, ramp, H);
  if (L + fgW < W) {                                   // photo ends before the right edge: feather that side too
    mctx.save();
    mctx.globalCompositeOperation = 'destination-out';
    mctx.fillRect(fgW - ramp, 0, ramp, H);
    mctx.restore();
    mctx.save();
    mctx.translate(fgW, 0);
    mctx.scale(-1, 1);
    mctx.fillStyle = rampGradient(mctx, 0, ramp);
    mctx.fillRect(0, 0, ramp, H);
    mctx.restore();
  }
  lctx.globalCompositeOperation = 'destination-in';
  lctx.drawImage(mask, 0, 0);
  ctx.drawImage(layer, L, 0);

  // Lettering geometry.
  const lines = splitHeadline(headline);
  if (!lines.length) throw new Error('Headline is empty');
  const { size, cap } = fitFont(ctx, lines);
  ctx.font = `${size}px Anton`;
  const total = lines.length * cap + (lines.length - 1) * LINE_GAP;
  const top = Math.floor((H - total) / 2) - 10;
  const widest = Math.max(...lines.map(l => ctx.measureText(l).width));

  // Dark scrim behind the lettering: wide up high, narrow low.
  const textBottom = top + total;
  const edgeHi = TEXT_LEFT + widest + 30, fadeHi = TEXT_LEFT + widest + 230;
  const edgeLo = Math.min(edgeHi, 330), fadeLo = Math.min(fadeHi, 480);
  const y0 = textBottom - 150, y1 = textBottom - 60;
  const scrim = ctx.createImageData(W, H);
  const sd = scrim.data;
  for (let y = 0; y < H; y++) {
    const edge = interp(y, [y0, y1], [edgeHi, edgeLo]);
    const fade = interp(y, [y0, y1], [fadeHi, fadeLo]);
    const span = Math.max(fade - edge, 1);
    for (let x = 0; x < W; x++) {
      const t = Math.min(1, Math.max(0, (fade - x) / span));
      const a = Math.pow(t, 1.3) * 0.88;
      sd[(y * W + x) * 4 + 3] = Math.round(a * 255);
    }
  }
  const scrimCanvas = createCanvas(W, H);
  scrimCanvas.getContext('2d').putImageData(scrim, 0, 0);
  ctx.drawImage(scrimCanvas, 0, 0);

  // Lettering: no outline, a faint soft shadow only.
  ctx.font = `${size}px Anton`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.59)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 5;
  lines.forEach((line, i) => {
    const baseY = top + cap + i * (cap + LINE_GAP);
    const last = i === lines.length - 1 && lines.length > 1;
    ctx.fillStyle = last ? `rgb(${accent.join(',')})` : '#ffffff';
    ctx.fillText(line, TEXT_LEFT, baseY);
  });
  ctx.restore();

  // Logo mark: bottom right, transparent, halo when it sits on a light area.
  const logo = await loadImage(Buffer.from(MARK_B64, 'base64'));
  const lw = b.logoWidth;
  const lh = Math.round(logo.height * lw / logo.width);
  const px = W - MARGIN - lw, py = H - MARGIN - lh;
  const rx = Math.max(0, px - 20), ry = Math.max(0, py - 20);
  const rw = Math.min(W - rx, lw + 40), rh = Math.min(H - ry, lh + 40);
  const reg = ctx.getImageData(rx, ry, rw, rh).data;
  let lum = 0;
  for (let i = 0; i < reg.length; i += 4) lum += 0.299 * reg[i] + 0.587 * reg[i + 1] + 0.114 * reg[i + 2];
  lum /= (reg.length / 4);
  const halo = b.halo === 'always' || (b.halo === 'auto' && lum > 100);
  if (halo) {
    for (const [blur, op] of [[40, 0.75], [14, 0.9]]) {
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${op})`;
      ctx.shadowBlur = blur;
      ctx.drawImage(logo, px, py, lw, lh);
      ctx.restore();
    }
  }
  ctx.drawImage(logo, px, py, lw, lh);

  // Encode, staying under YouTube's 2 MB limit.
  const png = canvas.toBuffer('image/png');
  let q = 93, jpeg;
  for (;;) {
    jpeg = await sharp(png).jpeg({ quality: q, chromaSubsampling: '4:4:4', mozjpeg: true }).toBuffer();
    if (jpeg.length < 1_900_000 || q <= 70) break;
    q -= 5;
  }

  const warnings = [];
  if (size < 100) warnings.push('This headline is long, so the lettering is small. A shorter headline reads better on a phone.');
  if (!faceFound) warnings.push('Could not find the speaker\'s face, so the photo is placed by default. Use Move speaker if needed.');
  if (jpeg.length >= 2_000_000) warnings.push('The file is over 2 MB, which is YouTube\'s limit.');

  return {
    jpeg,
    meta: {
      lines, fontSize: size, halo, faceFound, photoShift: L, bytes: jpeg.length, quality: q,
      logoBox: { x: px, y: py, w: lw, h: lh },
      textBox: { x: TEXT_LEFT, y: top, w: Math.round(widest), h: total },
      warnings
    }
  };
}
