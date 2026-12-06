// SermonReach YouTube thumbnail endpoint.
//   POST ?action=pick   { frames: [{ t, data }] }          Claude vision ranks candidate frames
//   POST ?action=build  { photo, headline, faceX, nudge }   composes the 1280x720 JPG
//   POST ?action=check  { image }                           Claude vision looks at the finished thumbnail
//   POST ?action=theme  { image }                           reads a series graphic: colors plus the closest font
//   POST ?action=styles                                      lists the saved series styles
//   POST ?action=style-save { name, theme }                  saves or updates a series style by name
//   POST ?action=style-delete { id }                         deletes a saved series style
// Frames and photos are processed in memory and never stored. Only the user's
// headline and chosen frame time are saved, by the History extras column.
import { compose, cleanHeadline, normalizeTheme, FONT_CHOICES } from './_thumb/compose.js';
import { extractPalette } from './_thumb/palette.js';

export const config = { maxDuration: 60 };

const MODEL = 'claude-sonnet-4-6';

function stripDataUrl(s) {
  return String(s || '').replace(/^data:image\/[a-z+]+;base64,/i, '');
}

async function claudeVision(apiKey, content, maxTokens) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'Claude API error');
  return data.content.map(b => b.text || '').join('').trim();
}

function parseJson(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('The picker did not return a result');
  return JSON.parse(m[0]);
}

const PICK_RULES = `You are choosing the best frame of a preacher for a church's YouTube thumbnail.

Each image is labeled "Frame N". Choose up to 3 frames, best first.

PREFER: one person speaking to the camera, the face large and clear, eyes open, an open and expressive moment (open hands, a natural gesture), sharp focus, good light.

REJECT any frame that has: burned-in captions or subtitles, song lyrics, slide or screen text, a lower-third name bar, a station or logo bug, a wide shot where the preacher is small, a shot of the congregation or another person instead of the preacher, closed eyes or a blink, a mouth caught mid-word in an awkward shape, motion blur, or a dark or washed-out image. A frame with no usable face must be rejected.

For each chosen frame give face_x: the horizontal centre of the preacher's face as a fraction of the image width, from 0 (left edge) to 1 (right edge), to the nearest 0.02.

Reply with JSON only, no other text, in exactly this shape:
{"picks":[{"frame":3,"face_x":0.52,"why":"short reason"}],"rejected":[{"frame":1,"why":"short reason"}]}
If no frame is usable, return "picks": [].`;

async function pick(req, res, apiKey) {
  const frames = Array.isArray(req.body?.frames) ? req.body.frames.slice(0, 12) : [];
  if (!frames.length) return res.status(400).json({ error: 'No frames sent' });
  const lenient = !!req.body.lenient; // a single user photo: only find the face, skip the caption rules
  const content = [];
  frames.forEach((f, i) => {
    content.push({ type: 'text', text: `Frame ${i + 1}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: stripDataUrl(f.data) } });
  });
  content.push({
    type: 'text',
    text: lenient
      ? 'This is a photo the user chose. Do not reject it. Return it as a pick with face_x if a face is visible, or "picks": [] if no face is visible.\n\n' + PICK_RULES
      : PICK_RULES
  });
  const out = parseJson(await claudeVision(apiKey, content, 700));
  const picks = (out.picks || [])
    .filter(p => Number.isInteger(p.frame) && p.frame >= 1 && p.frame <= frames.length)
    .slice(0, 3)
    .map(p => ({
      index: p.frame - 1,
      t: typeof frames[p.frame - 1].t === 'number' ? frames[p.frame - 1].t : null,
      faceX: typeof p.face_x === 'number' ? Math.min(1, Math.max(0, p.face_x)) : null,
      why: String(p.why || '').slice(0, 160)
    }));
  const rejected = (out.rejected || []).slice(0, 12).map(r => ({ index: (r.frame || 0) - 1, why: String(r.why || '').slice(0, 160) }));
  return res.status(200).json({ picks, rejected });
}

async function build(req, res) {
  const { photo, headline, faceX, nudge } = req.body || {};
  if (!photo) return res.status(400).json({ error: 'No photo sent' });
  if (!cleanHeadline(headline)) return res.status(400).json({ error: 'Type a headline first' });
  const out = await compose({
    photo: Buffer.from(stripDataUrl(photo), 'base64'),
    theme: req.body.theme || null,
    headline,
    faceX: typeof faceX === 'number' ? faceX : null,
    nudge: Number.isFinite(nudge) ? Math.max(-400, Math.min(400, nudge)) : 0
  });
  return res.status(200).json({
    image: 'data:image/jpeg;base64,' + out.jpeg.toString('base64'),
    meta: out.meta
  });
}

async function check(req, res, apiKey) {
  const { image, logoBox, textBox } = req.body || {};
  if (!image) return res.status(400).json({ error: 'No image sent' });
  const content = [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: stripDataUrl(image) } },
    {
      type: 'text',
      text: `This is a finished 1280x720 YouTube thumbnail. The gold logo mark is in the bottom right corner${logoBox ? ` (about x ${logoBox.x} to ${logoBox.x + logoBox.w}, y ${logoBox.y} to ${logoBox.y + logoBox.h})` : ''}. The headline is on the left.
Answer these as JSON only:
{"logo_touches_person":true/false,"text_covers_face":true/false,"headline_readable":true/false,"face_clear":true/false,"unwanted_text_in_photo":true/false}
logo_touches_person: the logo overlaps or sits tight against a hand, wrist, arm or face.
text_covers_face: any headline letters cover the speaker's face.
headline_readable: every headline word is easy to read at phone size.
face_clear: the speaker's face is visible and well placed.
unwanted_text_in_photo: captions, lyrics, a name bar or slide text show in the photo itself.`
    }
  ];
  const r = parseJson(await claudeVision(apiKey, content, 200));
  const warnings = [];
  if (r.logo_touches_person) warnings.push('The logo is close to the speaker\'s hand or arm. Try Move speaker, or pick another frame.');
  if (r.text_covers_face) warnings.push('The lettering covers the speaker\'s face. Try Move speaker or a shorter headline.');
  if (r.headline_readable === false) warnings.push('Part of the headline may be hard to read on a phone.');
  if (r.face_clear === false) warnings.push('The speaker\'s face is not clear in this frame. Try another frame.');
  if (r.unwanted_text_in_photo) warnings.push('This frame shows captions or screen text. Try another frame.');
  return res.status(200).json({ warnings, raw: r });
}


// ── Series graphic: colors from the picture, closest font from Claude ──
async function theme(req, res, apiKey) {
  const { image } = req.body || {};
  if (!image) return res.status(400).json({ error: 'No image sent' });
  const buf = Buffer.from(stripDataUrl(image), 'base64');
  const pal = await extractPalette(buf);
  let font = 'anton', why = '';
  if (apiKey) {
    try {
      const list = Object.entries(FONT_CHOICES).map(([id, f]) => `- ${id}: ${f.label}, ${f.desc}`).join('\n');
      const content = [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: stripDataUrl(image) } },
        { type: 'text', text: `This is a church sermon series graphic. Look at its main lettering (the big title words). Choose the closest match from this list of fonts:\n${list}\n\nJudge the letter shapes only: width, weight, serif or sans-serif, and mood. Reply with JSON only, in exactly this shape:\n{"font":"montserrat","why":"short reason, under 15 words"}\nIf the graphic has no lettering, choose "anton".` }
      ];
      const r = parseJson(await claudeVision(apiKey, content, 150));
      if (FONT_CHOICES[r.font]) { font = r.font; why = String(r.why || '').slice(0, 120); }
    } catch (e) { /* keep the Standard font */ }
  }
  const t = normalizeTheme({ bg: pal.bg, text: pal.text, accent: pal.accent, font });
  return res.status(200).json({ theme: t, why, fontLabel: FONT_CHOICES[font].label });
}

// ── Saved series styles: one small shared table, reached with the same service key as History ──
const dbHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': 'Bearer ' + process.env.SUPABASE_SERVICE_KEY,
  'apikey': process.env.SUPABASE_SERVICE_KEY,
  'Prefer': 'return=representation'
});
const dbUrl = p => process.env.SUPABASE_URL + '/rest/v1/series_styles' + p;
function tableMissing(status, text) {
  return status === 404 || /PGRST205|PGRST200|42P01|does not exist|schema cache/i.test(text || '');
}
function cleanStyleName(n) {
  return String(n || '').replace(/[–—]/g, '-').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);
}
async function stylesList(req, res) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return res.status(200).json({ styles: [], setup: true });
  const r = await fetch(dbUrl('?select=id,name,theme&order=name.asc'), { headers: dbHeaders() });
  if (!r.ok) {
    const t = await r.text();
    if (tableMissing(r.status, t)) return res.status(200).json({ styles: [], setup: true });
    throw new Error('Could not load saved styles');
  }
  const rows = await r.json();
  const styles = rows.map(x => ({ id: x.id, name: x.name, theme: normalizeTheme(x.theme) })).filter(x => x.theme);
  return res.status(200).json({ styles });
}
async function styleSave(req, res) {
  const name = cleanStyleName(req.body && req.body.name);
  const t = normalizeTheme(req.body && req.body.theme);
  if (!name) return res.status(400).json({ error: 'Type a name for this style first' });
  if (!t) return res.status(400).json({ error: 'There is no style to save yet' });
  const setupMsg = 'Saved styles are not set up yet. Run the series styles SQL in Supabase first.';
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return res.status(400).json({ error: setupMsg });
  const uid = String(req.headers['x-user-id'] || '');
  const userId = /^[0-9a-f-]{36}$/i.test(uid) ? uid : null;
  const find = await fetch(dbUrl('?select=id&name=ilike.' + encodeURIComponent(name.replace(/[%*_]/g, ''))), { headers: dbHeaders() });
  if (!find.ok) {
    const tx = await find.text();
    if (tableMissing(find.status, tx)) return res.status(400).json({ error: setupMsg });
    throw new Error('Could not save the style');
  }
  const found = (await find.json())[0];
  const row = { name, theme: t, updated_at: new Date().toISOString() };
  const w = found
    ? await fetch(dbUrl('?id=eq.' + found.id), { method: 'PATCH', headers: dbHeaders(), body: JSON.stringify(row) })
    : await fetch(dbUrl(''), { method: 'POST', headers: dbHeaders(), body: JSON.stringify({ ...row, created_by: userId || null }) });
  if (!w.ok) throw new Error('Could not save the style');
  const saved = (await w.json())[0];
  return res.status(200).json({ style: { id: saved.id, name: saved.name, theme: t }, updated: !!found });
}
async function styleDelete(req, res) {
  const id = String((req.body && req.body.id) || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Unknown style' });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) return res.status(400).json({ error: 'Saved styles are not set up yet.' });
  const r = await fetch(dbUrl('?id=eq.' + id), { method: 'DELETE', headers: dbHeaders() });
  if (!r.ok) throw new Error('Could not delete the style');
  return res.status(200).json({ ok: true });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!req.headers['x-user-id']) return res.status(401).json({ error: 'Unauthorized' });
  const apiKey = process.env.ANTHROPIC_API_KEY;
  try {
    const action = req.query.action;
    if (action === 'build') return await build(req, res);
    if (action === 'styles') return await stylesList(req, res);
    if (action === 'style-save') return await styleSave(req, res);
    if (action === 'style-delete') return await styleDelete(req, res);
    if (action === 'theme') return await theme(req, res, apiKey);
    if (!apiKey) return res.status(500).json({ error: 'Anthropic API key not configured in environment variables' });
    if (action === 'pick') return await pick(req, res, apiKey);
    if (action === 'check') return await check(req, res, apiKey);
    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Thumbnail error' });
  }
}
