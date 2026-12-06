// SermonReach thumbnail composer. Port of the approved reference (make_thumbnail.py build).
// 1280x720 JPG, Anton lettering with no outline, dark scrim, speaker photo faded into a
// blurred copy of itself, City Light mark in the bottom right corner.
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import { FONT_B64, MARK_B64 } from './assets.js';
import { FONT_MONTSERRAT_B64, FONT_BEBAS_B64, FONT_OSWALD_B64, FONT_PLAYFAIR_B64, FONT_ARCHIVO_B64 } from './fonts.js';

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

// Lettering choices for series styles. All are open license fonts (SIL OFL) embedded in the function.
// maxW is the widest a headline line may be, so wide fonts get a little more room.
export const FONT_CHOICES = {
  anton:      { label: 'Anton',                  desc: 'tall, heavy, condensed sans-serif (the Standard look)', maxW: 590 },
  montserrat: { label: 'Montserrat Black',       desc: 'wide, bold, clean geometric sans-serif',               maxW: 650 },
  bebas:      { label: 'Bebas Neue',             desc: 'tall, narrow, all-caps display sans-serif',            maxW: 590 },
  oswald:     { label: 'Oswald Bold',            desc: 'sturdy, slightly narrow gothic sans-serif',            maxW: 610 },
  playfair:   { label: 'Playfair Display Black', desc: 'elegant high-contrast serif',                          maxW: 620 },
  archivo:    { label: 'Archivo Black',          desc: 'heavy, compact grotesque sans-serif',                  maxW: 620 }
};
const FONT_DATA = {
  anton: FONT_B64, montserrat: FONT_MONTSERRAT_B64, bebas: FONT_BEBAS_B64,
  oswald: FONT_OSWALD_B64, playfair: FONT_PLAYFAIR_B64, archivo: FONT_ARCHIVO_B64
};
const fontReady = new Set();
const fontBufs = new Map(); // keep the font bytes alive for as long as the process runs
const fam = id => 'SR_' + id;
function ensureFont(id = 'anton') {
  if (!FONT_DATA[id]) id = 'anton';
  if (!fontReady.has(id)) {
    const buf = Buffer.from(FONT_DATA[id], 'base64');
    fontBufs.set(id, buf);
    GlobalFonts.register(buf, fam(id));
    fontReady.add(id);
  }
}
const capCache = {};
function capRatio(id) {
  if (!capCache[id]) {
    ensureFont(id);
    const c = createCanvas(10, 10).getContext('2d');
    c.font = `100px ${fam(id)}`;
    capCache[id] = c.measureText('H').actualBoundingBoxAscent / 100;
  }
  return capCache[id];
}

// A series style: { bg, text, accent, font }. Anything invalid means the Standard style.
const HEX6 = /^#[0-9a-f]{6}$/i;
export function normalizeTheme(t) {
  if (!t || typeof t !== 'object') return null;
  if (![t.bg, t.text, t.accent].every(c => typeof c === 'string' && HEX6.test(c))) return null;
  return { bg: t.bg.toUpperCase(), text: t.text.toUpperCase(), accent: t.accent.toUpperCase(), font: FONT_CHOICES[t.font] ? t.font : 'anton' };
}
const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
export const relLum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export const contrastRatio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const toHex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
// Nudge a color toward white (or black on a light backdrop) until it reads at the given contrast.
function ensureContrast(rgb, bgL, min) {
  if (contrastRatio(relLum(rgb), bgL) >= min) return { rgb, changed: false };
  const target = bgL < 0.4 ? [255, 255, 255] : [0, 0, 0];
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mixRgb(rgb, target, Math.min(t, 1));
    if (contrastRatio(relLum(c), bgL) >= min) return { rgb: c, changed: true };
  }
  return { rgb: target, changed: true };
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

// Starts at the size that gives the same capital height as Anton at 170, then steps down until it fits.
function fitFont(ctx, lines, id = 'anton', maxW = MAX_TEXT_W) {
  const F = fam(id);
  const start = id === 'anton' ? BASE_FONT : Math.min(280, Math.floor(BASE_FONT * capRatio('anton') / capRatio(id)));
  const floor = id === 'anton' ? 60 : 36;
  for (let size = start; size > floor; size -= 4) {
    ctx.font = `${size}px ${F}`;
    const widest = Math.max(...lines.map(l => ctx.measureText(l).width));
    const cap = Math.round(ctx.measureText('H').actualBoundingBoxAscent);
    const total = lines.length * cap + (lines.length - 1) * LINE_GAP;
    if (widest <= maxW && total <= H - 150) return { size, cap };
  }
  ctx.font = `${floor}px ${F}`;
  return { size: floor, cap: Math.round(ctx.measureText('H').actualBoundingBoxAscent) };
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
export async function compose({ photo, headline, faceX = null, nudge = 0, brand = 'city_light', theme = null }) {
  const th = normalizeTheme(theme);          // null means the Standard City Light style
  const fontId = th ? th.font : 'anton';
  ensureFont(fontId);
  const F = fam(fontId);
  const b = BRANDS[brand] || BRANDS.city_light;
  const accent = th ? hexRgb(th.accent) : hexRgb(b.accent);
  const bgRgb = th ? hexRgb(th.bg) : null;
  const lightBg = !!bgRgb && relLum(bgRgb) > 0.45;
  let effective = null;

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
  if (th) {                                   // series color over the blurred backdrop
    ctx.save();
    ctx.globalAlpha = lightBg ? 0.86 : 0.68;
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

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
  const { size, cap } = fitFont(ctx, lines, fontId, th ? FONT_CHOICES[fontId].maxW : MAX_TEXT_W);
  ctx.font = `${size}px ${F}`;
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
  const scrimRgb = !bgRgb ? [0, 0, 0] : lightBg ? bgRgb : bgRgb.map(v => Math.round(v * 0.2));
  for (let y = 0; y < H; y++) {
    const edge = interp(y, [y0, y1], [edgeHi, edgeLo]);
    const fade = interp(y, [y0, y1], [fadeHi, fadeLo]);
    const span = Math.max(fade - edge, 1);
    for (let x = 0; x < W; x++) {
      const t = Math.min(1, Math.max(0, (fade - x) / span));
      const a = Math.pow(t, 1.3) * 0.88;
      const o = (y * W + x) * 4;
      sd[o] = scrimRgb[0]; sd[o + 1] = scrimRgb[1]; sd[o + 2] = scrimRgb[2];
      sd[o + 3] = Math.round(a * 255);
    }
  }
  const scrimCanvas = createCanvas(W, H);
  scrimCanvas.getContext('2d').putImageData(scrim, 0, 0);
  ctx.drawImage(scrimCanvas, 0, 0);

  // Series colors: make sure the lettering reads against what is actually behind it.
  const warnings = [];
  let textRgb = th ? hexRgb(th.text) : [255, 255, 255];
  let lastRgb = accent;
  if (th) {
    const rx0 = Math.max(0, TEXT_LEFT - 10), ry0 = Math.max(0, top - 10);
    const rw0 = Math.min(W - rx0, Math.round(widest) + 30), rh0 = Math.min(H - ry0, total + 30);
    const px0 = ctx.getImageData(rx0, ry0, rw0, rh0).data;
    const ls = [];
    let sum = 0;
    for (let i = 0; i < px0.length; i += 16) { const l = relLum([px0[i], px0[i + 1], px0[i + 2]]); ls.push(l); sum += l; }
    ls.sort((a, c) => a - c);
    const mean = sum / ls.length;
    const bgL = mean < 0.4 ? ls[Math.floor(ls.length * 0.85)] : ls[Math.floor(ls.length * 0.15)];
    const t1 = ensureContrast(textRgb, bgL, 4.5);
    textRgb = t1.rgb;
    let changedAccent = false;
    if (lines.length > 1) { const a1 = ensureContrast(lastRgb, bgL, 4.5); lastRgb = a1.rgb; changedAccent = a1.changed; }
    if (t1.changed || changedAccent) warnings.push('SermonReach adjusted the series colors a little so the headline stays easy to read.');
    effective = { bg: th.bg, text: toHex(textRgb), accent: toHex(lastRgb), font: fontId };
  }

  // Lettering: no outline, a faint soft shadow only.
  ctx.font = `${size}px ${F}`;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.59)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 5;
  lines.forEach((line, i) => {
    const baseY = top + cap + i * (cap + LINE_GAP);
    const last = i === lines.length - 1 && lines.length > 1;
    ctx.fillStyle = last ? `rgb(${lastRgb.join(',')})` : `rgb(${textRgb.join(',')})`;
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

  if (fontId === 'anton' ? size < 100 : cap < Math.round(capRatio('anton') * 100)) warnings.push('This headline is long, so the lettering is small. A shorter headline reads better on a phone.');
  if (!faceFound) warnings.push('Could not find the speaker\'s face, so the photo is placed by default. Use Move speaker if needed.');
  if (jpeg.length >= 2_000_000) warnings.push('The file is over 2 MB, which is YouTube\'s limit.');

  return {
    jpeg,
    meta: {
      lines, fontSize: size, halo, faceFound, photoShift: L, bytes: jpeg.length, quality: q,
      theme: effective, font: fontId,
      logoBox: { x: px, y: py, w: lw, h: lh },
      textBox: { x: TEXT_LEFT, y: top, w: Math.round(widest), h: total },
      warnings
    }
  };
}
