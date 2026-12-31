// SermonReach History API
// Uses Supabase REST API directly via fetch — no npm package required
// SUPABASE_URL and SUPABASE_SERVICE_KEY read from Vercel environment variables

import { ORG_ID, getSignedInUser, isTeamMember } from './_auth.js';

const getHeaders = () => ({
  'Content-Type': 'application/json',
  'Authorization': 'Bearer ' + process.env.SUPABASE_SERVICE_KEY,
  'apikey': process.env.SUPABASE_SERVICE_KEY,
  'Prefer': 'return=representation'
});

const db = (path) => process.env.SUPABASE_URL + '/rest/v1/' + path;

async function dbGet(path) {
  const res = await fetch(db(path), { headers: getHeaders() });
  if (!res.ok) {
    const err = await res.text();
    throw new Error('DB GET error: ' + err);
  }
  return res.json();
}

async function dbPost(path, body) {
  const res = await fetch(db(path), {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error('DB POST error: ' + err);
  }
  return res.json();
}

async function dbPatch(path, body) {
  const res = await fetch(db(path), {
    method: 'PATCH',
    headers: { ...getHeaders(), 'Prefer': 'return=representation' },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error('DB PATCH error: ' + err);
  }
  return res.json();
}

async function dbDelete(path) {
  const res = await fetch(db(path), {
    method: 'DELETE',
    headers: getHeaders()
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error('DB DELETE error: ' + err);
  }
  return true;
}

// Display names for the people who ran the analyses: full name, or email if none
async function getNames(userIds) {
  const names = {};
  await Promise.all([...new Set(userIds)].filter(Boolean).map(async id => {
    try {
      const res = await fetch(process.env.SUPABASE_URL + '/auth/v1/admin/users/' + id, { headers: getHeaders() });
      if (!res.ok) return;
      const u = await res.json();
      const meta = u.user_metadata || {};
      names[id] = meta.full_name || meta.name || u.email || '';
    } catch (e) { /* the list still works without a name */ }
  }));
  return names;
}

const validId = (id) => typeof id === 'string' || typeof id === 'number' ? /^[0-9a-zA-Z-]+$/.test(String(id)) : false;

// Keep each person's 10 most recent
async function trimToTen(userId) {
  const all = await dbGet(`sermon_analyses?user_id=eq.${userId}&order=created_at.desc&select=id`);
  for (const r of (all || []).slice(10)) {
    await dbDelete(`sermon_analyses?id=eq.${r.id}&user_id=eq.${userId}`);
  }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    return res.status(500).json({ error: 'Supabase not configured' });
  }

  try {
    const user = await getSignedInUser(req);
    if (!user) return res.status(401).json({ error: 'Please sign in again.' });
    const userId = user.id;
    const { analysisId: bodyId } = req.body || {};
    if (bodyId != null && !validId(bodyId)) return res.status(400).json({ error: 'Bad analysisId' });

    // ── CHECK ──────────────────────────────────────────────────────────────
    if (req.method === 'GET' && action === 'check') {
      const { videoId, clipMode, slideCount } = req.query;
      if (!videoId || !clipMode || !slideCount) {
        return res.status(400).json({ error: 'Missing fields' });
      }
      // Your own analysis first, then the newest one from anyone on the team
      const same = `video_id=eq.${encodeURIComponent(videoId)}&clip_mode=eq.${encodeURIComponent(clipMode)}&slide_count=eq.${parseInt(slideCount)}&order=created_at.desc&limit=1&select=id,user_id,sermon_title,sermon_date,clip_mode,slide_count,speaker,custom_q,created_at`;
      let data = await dbGet(`sermon_analyses?user_id=eq.${userId}&${same}`);
      if (!(data && data.length) && await isTeamMember(userId)) {
        data = await dbGet(`sermon_analyses?org_id=eq.${ORG_ID}&${same}`);
      }
      const match = data && data.length > 0 ? data[0] : null;
      if (match) {
        match.mine = match.user_id === userId;
        match.author = match.mine ? '' : ((await getNames([match.user_id]))[match.user_id] || 'A teammate');
      }
      return res.status(200).json({ match });
    }

    // ── LOAD ALL ───────────────────────────────────────────────────────────
    // Default: your own last 10 (Published This Month uses this too).
    // scope=team: everyone's, with who ran each one. Team members only.
    if (req.method === 'GET' && action === 'load') {
      const cols = 'id,user_id,sermon_title,sermon_date,clip_mode,slide_count,speaker,created_at,questions,custom_q,copied_from:extras->copiedFrom';
      const team = req.query.scope === 'team';
      if (team && !(await isTeamMember(userId))) {
        return res.status(403).json({ error: 'Your account is not on the team list yet. Ask Brian to add you.' });
      }
      const data = await dbGet(team
        ? `sermon_analyses?org_id=eq.${ORG_ID}&order=created_at.desc&limit=100&select=${cols}`
        : `sermon_analyses?user_id=eq.${userId}&order=created_at.desc&limit=10&select=${cols}`
      );
      const names = team ? await getNames(data.map(r => r.user_id)) : {};
      const analyses = (data || []).map(r => ({
        ...r, mine: r.user_id === userId, author: team ? (names[r.user_id] || 'A teammate') : ''
      }));
      return res.status(200).json({ analyses });
    }

    // ── GET ONE ────────────────────────────────────────────────────────────
    // Yours, or any team analysis if you are on the team. Reading only: every
    // write below still requires the record to be your own.
    if (req.method === 'GET' && action === 'get') {
      const { id } = req.query;
      if (!validId(id)) return res.status(400).json({ error: 'Missing id' });
      const data = await dbGet(`sermon_analyses?id=eq.${id}&limit=1`);
      const row = data && data.length > 0 ? data[0] : null;
      const mine = !!row && row.user_id === userId;
      if (!row || (!mine && !(row.org_id === ORG_ID && await isTeamMember(userId)))) {
        return res.status(200).json({ analysis: null });
      }
      const author = mine ? '' : ((await getNames([row.user_id]))[row.user_id] || 'A teammate');
      return res.status(200).json({ analysis: { ...row, mine, author } });
    }

    // ── SAVE ───────────────────────────────────────────────────────────────
    if (req.method === 'POST' && action === 'save') {
      const {
        videoId, sermonTitle, sermonDate, clipMode,
        slideCount, speaker, questions, slides, summary, customQ,
        sourceType, analysisId, asCopy, extras, transcript
      } = req.body;

      if (!videoId || !sermonTitle || !clipMode) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      // Which record to update: the exact one the app has open, or else your
      // earlier run of the same sermon. A copy of a teammate's analysis is
      // always a new record, so it never replaces work of your own.
      let existing = [];
      if (!asCopy && analysisId) {
        existing = await dbGet(`sermon_analyses?id=eq.${analysisId}&user_id=eq.${userId}&limit=1&select=id`);
      }
      if (!asCopy && !existing.length) {
        const runs = await dbGet(
          `sermon_analyses?user_id=eq.${userId}&video_id=eq.${encodeURIComponent(videoId)}&clip_mode=eq.${encodeURIComponent(clipMode)}&slide_count=eq.${parseInt(slideCount)}&order=created_at.desc&select=id,copied_from:extras->copiedFrom`
        );
        existing = runs.filter(r => !r.copied_from).slice(0, 1);
      }

      let savedId;

      if (existing && existing.length > 0) {
        // Update existing
        const updated = await dbPatch(
          `sermon_analyses?id=eq.${existing[0].id}&user_id=eq.${userId}`,
          {
            sermon_title: sermonTitle,
            sermon_date: sermonDate,
            speaker: speaker || null,
            questions: questions || [],
            slides: slides || [],
            summary: summary || '',
            custom_q: customQ || null,
            source_type: sourceType || 'youtube',
            created_at: new Date().toISOString()
          }
        );
        savedId = existing[0].id;
      } else {
        // Insert new
        const inserted = await dbPost('sermon_analyses', {
          user_id: userId,
          org_id: ORG_ID,
          video_id: videoId,
          sermon_title: sermonTitle,
          sermon_date: sermonDate,
          clip_mode: clipMode,
          slide_count: parseInt(slideCount),
          speaker: speaker || null,
          questions: questions || [],
          slides: slides || [],
          summary: summary || '',
          custom_q: customQ || null,
          source_type: sourceType || 'youtube',
          ...(asCopy ? {
            extras: extras || null,
            transcript: typeof transcript === 'string' && transcript.trim() ? transcript.trim().slice(0, 400000) : null
          } : {})
        });
        savedId = inserted && inserted[0] ? inserted[0].id : null;
      }

      await trimToTen(userId);

      return res.status(200).json({ success: true, id: savedId });
    }

    // ── SAVE EXTRAS ────────────────────────────────────────────────────────
    // Devotions and Discussion Guide (with the user's edits). Stored in one JSON
    // column named "extras" so the main save above never has to change.
    // Needs: alter table sermon_analyses add column if not exists extras jsonb;
    if (req.method === 'POST' && action === 'save-extras') {
      const { analysisId, extras } = req.body;
      if (!analysisId) return res.status(400).json({ error: 'Missing analysisId' });
      const updated = await dbPatch(
        `sermon_analyses?id=eq.${encodeURIComponent(analysisId)}&user_id=eq.${userId}`,
        { extras: extras || null }
      );
      if (!updated || updated.length === 0) {
        return res.status(404).json({ error: 'Analysis not found' });
      }
      return res.status(200).json({ success: true });
    }

    // ── SAVE TRANSCRIPT ────────────────────────────────────────────────────
    // The sermon's words, so devotions, the discussion guide and caption rewrites
    // still work after a sermon is loaded from History. Own column and own action,
    // so the main save above never has to change.
    // Needs: alter table sermon_analyses add column if not exists transcript text;
    if (req.method === 'POST' && action === 'save-transcript') {
      const { analysisId, transcript } = req.body;
      if (!analysisId) return res.status(400).json({ error: 'Missing analysisId' });
      const text = typeof transcript === 'string' ? transcript.trim().slice(0, 400000) : '';
      const updated = await dbPatch(
        `sermon_analyses?id=eq.${encodeURIComponent(analysisId)}&user_id=eq.${userId}`,
        { transcript: text || null }
      );
      if (!updated || updated.length === 0) {
        return res.status(404).json({ error: 'Analysis not found' });
      }
      return res.status(200).json({ success: true });
    }

    // ── PUBLISH ────────────────────────────────────────────────────────────
    if (req.method === 'POST' && action === 'publish') {
      const { analysisId, clipIndex, platform, postId } = req.body;

      if (!analysisId || clipIndex === undefined || !platform) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      // Fetch current questions (and the custom question clip, which the
      // app shows as the clip right after the main clips)
      const records = await dbGet(
        `sermon_analyses?id=eq.${analysisId}&user_id=eq.${userId}&limit=1&select=questions,custom_q`
      );
      if (!records || records.length === 0) {
        return res.status(404).json({ error: 'Analysis not found' });
      }

      const questions = records[0].questions || [];
      const customQ = records[0].custom_q || null;
      const idx = Number(clipIndex);
      const isCustomClip = !questions[idx] && idx === questions.length && !!customQ;
      const target = isCustomClip ? customQ : questions[idx];
      if (!target) {
        return res.status(400).json({ error: 'Clip index out of range' });
      }

      if (!target.published) {
        target.published = {};
      }

      const { type, scheduledFor } = req.body;

      if (type === 'scheduled' && scheduledFor) {
        // Scheduled post — record when it was scheduled and when it will post
        target.published[platform] = {
          type: 'scheduled',
          scheduledAt: new Date().toISOString(),
          scheduledFor: new Date(scheduledFor).toISOString(),
          postId: postId || null
        };
      } else {
        // Immediate publish
        target.published[platform] = {
          type: 'immediate',
          publishedAt: new Date().toISOString(),
          postId: postId || null
        };
      }

      await dbPatch(
        `sermon_analyses?id=eq.${analysisId}&user_id=eq.${userId}`,
        isCustomClip ? { custom_q: customQ } : { questions }
      );

      return res.status(200).json({ success: true, questions });
    }

    return res.status(404).json({ error: 'Unknown action' });

  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
