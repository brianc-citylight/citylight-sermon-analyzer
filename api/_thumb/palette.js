// Reads a series graphic and picks three colors: the backdrop, the main lettering, and one accent.
// Works on a small copy of the picture. No AI is needed for colors.
import sharp from 'sharp';
import { relLum, contrastRatio } from './compose.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hex = c => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
function sat(c) {
  const mx = Math.max(...c), mn = Math.min(...c);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

export async function extractPalette(buf) {
  const { data, info } = await sharp(buf).rotate().resize(80, 80, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;

  // Count colors in coarse bins (16 levels per channel).
  const bins = new Map();
  for (let i = 0; i < n; i++) {
    const r = data[i * 3], g = data[i * 3 + 1], b = data[i * 3 + 2];
    const k = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    const e = bins.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b;
    bins.set(k, e);
  }
  const list = [...bins.values()].map(e => ({ c: [e.r / e.n, e.g / e.n, e.b / e.n], pop: e.n / n })).sort((a, b) => b.pop - a.pop);

  // Backdrop: the most common color, averaged with its close neighbors so a soft gradient counts as one color.
  const top = list[0].c;
  let sum = [0, 0, 0], cnt = 0;
  for (let i = 0; i < n; i++) {
    const p = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]];
    if (dist(p, top) < 60) { sum[0] += p[0]; sum[1] += p[1]; sum[2] += p[2]; cnt++; }
  }
  const bg = sum.map(v => v / cnt);
  const bgL = relLum(bg);

  // Merge similar colors into clusters, biggest first.
  const clusters = [];
  for (const b of list) {
    if (b.pop < 0.0008) continue;
    const hit = clusters.find(k => dist(k.c, b.c) < 44);
    if (hit) {
      const t = hit.pop + b.pop;
      hit.c = hit.c.map((v, i) => (v * hit.pop + b.c[i] * b.pop) / t);
      hit.pop = t;
    } else clusters.push({ c: b.c.slice(), pop: b.pop });
  }
  const far = clusters.filter(k => dist(k.c, bg) > 85 && k.pop >= 0.004);

  // Headline color: the largest clearly readable color other than the backdrop.
  const readable = far.filter(k => contrastRatio(relLum(k.c), bgL) >= 3.5).sort((a, b) => b.pop - a.pop);
  let text = readable.length ? readable[0].c : (bgL < 0.4 ? [255, 255, 255] : [20, 20, 20]);

  // Accent: the most vivid readable color that differs from the headline color.
  const accents = far
    .filter(k => dist(k.c, text) > 55 && contrastRatio(relLum(k.c), bgL) >= 3.0 && sat(k.c) >= 0.35)
    .sort((a, b) => (sat(b.c) * Math.sqrt(b.pop)) - (sat(a.c) * Math.sqrt(a.pop)));
  let accent = accents.length ? accents[0].c : null;
  if (!accent) accent = [252, 191, 40]; // the City Light gold, when the graphic has no second color

  return { bg: hex(bg), text: hex(text), accent: hex(accent), clusters: far.length };
}
