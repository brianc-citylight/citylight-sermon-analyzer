// Shared sign-in check for every SermonReach server file.
// The leading underscore keeps Vercel from counting this file as a function.
//
// Supabase checks the sign-in token sent by the page. A user id sent by the
// browser is never trusted, because anyone can type one in.

export const ORG_ID = '9931cb42-e87e-42d4-b62b-156de98069e1'; // City Light Church
export const ADMIN_USER_ID = '05b384e6-7143-404b-915f-5fdb6fec818c';

// The signed-in user, or null. Throws only when Supabase cannot answer.
export async function getSignedInUser(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers['authorization'] || '');
  if (!m) return null;
  const r = await fetch(process.env.SUPABASE_URL + '/auth/v1/user', {
    headers: { 'apikey': process.env.SUPABASE_SERVICE_KEY, 'Authorization': 'Bearer ' + m[1] }
  });
  if (r.status === 429 || r.status >= 500) throw new Error('Sign-in check unavailable');
  if (!r.ok) return null;
  const user = await r.json();
  return user && user.id ? user : null;
}

// On the Team Management list? Throws when the list cannot be read.
export async function isTeamMember(userId) {
  const key = process.env.SUPABASE_SERVICE_KEY;
  const r = await fetch(
    process.env.SUPABASE_URL + '/rest/v1/org_members?org_id=eq.' + ORG_ID + '&user_id=eq.' + encodeURIComponent(userId) + '&limit=1&select=id',
    { headers: { 'apikey': key, 'Authorization': 'Bearer ' + key } }
  );
  if (!r.ok) throw new Error('Team list unavailable');
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0;
}

// Use at the top of a handler:
//   const user = await requireTeam(req, res);
//   if (!user) return;            // the refusal has already been sent
// Anything that goes wrong refuses the request. It never lets one through.
async function requireUser(req, res, allowed, refusal) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    res.status(500).json({ error: 'Supabase not configured' });
    return null;
  }
  try {
    const user = await getSignedInUser(req);
    if (!user) { res.status(401).json({ error: 'Please sign in again.' }); return null; }
    if (!(await allowed(user))) { res.status(403).json({ error: refusal }); return null; }
    return user;
  } catch (e) {
    console.error('Sign-in check failed:', e.message);
    res.status(503).json({ error: 'The sign-in check is not available right now. Please try again.' });
    return null;
  }
}
export const requireTeam = (req, res) =>
  requireUser(req, res, u => isTeamMember(u.id), 'Your account is not on the team list yet. Ask Brian to add you.');
export const requireAdmin = (req, res) =>
  requireUser(req, res, async u => u.id === ADMIN_USER_ID, 'Admin only');
