/**
 * dashboard/server.js
 *
 * Local API server for the dashboard.
 *
 * Security:
 *   - All mutating endpoints require X-Dashboard-Token header
 *   - Token is auto-generated on first run and saved to .dashboard-token
 *   - Export endpoint also requires the token
 *   - CORS restricted to localhost origins only
 *   - Rate limiting on all write endpoints
 *   - Profile writes use atomic temp-file swap to prevent corruption
 *   - Activity log is capped at MAX_LOG_LINES and rotated automatically
 *   - SSE stream sends heartbeat every 25s to survive proxy timeouts
 */

import express       from 'express';
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath }    from 'url';
import { randomBytes }      from 'crypto';

const __dirname      = dirname(fileURLToPath(import.meta.url));
const ROOT           = resolve(__dirname, '..');
const PROFILES_PATH  = resolve(ROOT, 'profiles.json');
const ACTIVITY_PATH  = resolve(ROOT, 'activity.log');
const TOKEN_PATH     = resolve(ROOT, '.dashboard-token');

const MAX_LOG_LINES  = 5000;   // rotate when log exceeds this
const SSE_HEARTBEAT  = 25000;  // ms between SSE keep-alive pings

// ── Dashboard auth token ──────────────────────────────────────────────────────
// Generated once on first start, saved locally, never committed (gitignored).

function getOrCreateDashboardToken() {
  if (existsSync(TOKEN_PATH)) {
    return readFileSync(TOKEN_PATH, 'utf8').trim();
  }
  const tok = randomBytes(24).toString('hex');
  writeFileSync(TOKEN_PATH, tok, { mode: 0o600 });
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('Dashboard token generated:');
  console.log(`  ${tok}`);
  console.log('Add this to dashboard.html when prompted, or set it in');
  console.log(`  ${TOKEN_PATH}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
  return tok;
}

const DASHBOARD_TOKEN = getOrCreateDashboardToken();

// ── App setup ─────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: '64kb' }));

// ── CORS — localhost only ─────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'null', // file:// origins appear as "null"
];

app.use((req, res, next) => {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin) || origin === '') {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Dashboard-Token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// ── Auth middleware ───────────────────────────────────────────────────────────
// Applied to all mutating endpoints and the export endpoint.

function requireAuth(req, res, next) {
  const provided = req.headers['x-dashboard-token'] || req.query.token || '';
  // Constant-time comparison to prevent timing attacks
  if (!timingSafeEqual(provided, DASHBOARD_TOKEN)) {
    return res.status(401).json({ error: 'Unauthorized — invalid or missing X-Dashboard-Token header' });
  }
  next();
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ── Rate limiting (simple in-memory) ─────────────────────────────────────────
const rateLimits = new Map(); // ip → { count, resetAt }

function rateLimit(maxPerMinute) {
  return (req, res, next) => {
    const ip  = req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const rec = rateLimits.get(ip) || { count: 0, resetAt: now + 60000 };
    if (now > rec.resetAt) { rec.count = 0; rec.resetAt = now + 60000; }
    rec.count++;
    rateLimits.set(ip, rec);
    if (rec.count > maxPerMinute) {
      return res.status(429).json({ error: 'Too many requests' });
    }
    next();
  };
}

// ── Profile helpers ───────────────────────────────────────────────────────────

function readProfiles() {
  if (!existsSync(PROFILES_PATH)) return [];
  try { return JSON.parse(readFileSync(PROFILES_PATH, 'utf8')); }
  catch { return []; }
}

// Atomic write: write to temp file then rename to avoid corruption
function writeProfiles(profiles) {
  const tmp = PROFILES_PATH + '.tmp';
  writeFileSync(tmp, JSON.stringify(profiles, null, 2), 'utf8');
  renameSync(tmp, PROFILES_PATH);
}

// ── Routes ────────────────────────────────────────────────────────────────────

// GET /api/profiles — list with masked IDs (public, no auth needed)
app.get('/api/profiles', (req, res) => {
  const profiles = readProfiles().map(p => ({
    name:      p.name,
    createdAt: p.createdAt,
    profileId: `...${p.profileId.slice(-6)}`,
  }));
  res.json(profiles);
});

// GET /api/profiles/export — full unmasked data for GitHub Secrets (auth required)
app.get('/api/profiles/export', requireAuth, (req, res) => {
  const profiles = readProfiles().map(({ profileId, name, createdAt }) => ({ profileId, name, createdAt }));
  res.json(profiles);
});

// POST /api/profiles — add profile (auth + rate limit)
app.post('/api/profiles', requireAuth, rateLimit(20), (req, res) => {
  const { profileId, name, createdAt } = req.body || {};
  if (!profileId || !name || !createdAt) {
    return res.status(400).json({ error: 'profileId, name, and createdAt are required' });
  }
  if (!/^[a-f0-9]{24}$/.test(profileId)) {
    return res.status(400).json({ error: 'profileId must be a 24-character lowercase hex string' });
  }
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 100) {
    return res.status(400).json({ error: 'name must be a non-empty string (max 100 chars)' });
  }
  if (isNaN(Date.parse(createdAt))) {
    return res.status(400).json({ error: 'createdAt must be a valid ISO date string' });
  }

  const profiles = readProfiles();
  if (profiles.find(p => p.profileId === profileId)) {
    return res.status(409).json({ error: 'A profile with this ID already exists' });
  }
  if (profiles.length >= 50) {
    return res.status(400).json({ error: 'Maximum 50 profiles allowed' });
  }

  profiles.push({ profileId, name: name.trim(), createdAt });
  writeProfiles(profiles);
  res.status(201).json({ ok: true, name: name.trim() });
});

// PATCH /api/profiles/:profileId — edit name or createdAt (auth required)
app.patch('/api/profiles/:profileId', requireAuth, rateLimit(20), (req, res) => {
  const { profileId } = req.params;
  if (!/^[a-f0-9]{24}$/.test(profileId)) {
    return res.status(400).json({ error: 'Invalid profile ID' });
  }
  const profiles = readProfiles();
  const idx = profiles.findIndex(p => p.profileId === profileId);
  if (idx === -1) return res.status(404).json({ error: 'Profile not found' });

  const { name, createdAt } = req.body || {};
  if (name !== undefined) {
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > 100) {
      return res.status(400).json({ error: 'name must be a non-empty string (max 100 chars)' });
    }
    profiles[idx].name = name.trim();
  }
  if (createdAt !== undefined) {
    if (isNaN(Date.parse(createdAt))) {
      return res.status(400).json({ error: 'createdAt must be a valid ISO date string' });
    }
    profiles[idx].createdAt = createdAt;
  }

  writeProfiles(profiles);
  res.json({ ok: true });
});

// DELETE /api/profiles/:profileId — delete by FULL profileId (auth required)
// Using full ID prevents suffix-collision bugs
app.delete('/api/profiles/:profileId', requireAuth, rateLimit(20), (req, res) => {
  const { profileId } = req.params;
  if (!/^[a-f0-9]{24}$/.test(profileId)) {
    return res.status(400).json({ error: 'Invalid profile ID format' });
  }
  const profiles = readProfiles();
  const idx = profiles.findIndex(p => p.profileId === profileId);
  if (idx === -1) return res.status(404).json({ error: 'Profile not found' });
  const removed = profiles.splice(idx, 1)[0];
  writeProfiles(profiles);
  res.json({ ok: true, name: removed.name });
});

// ── Activity log ──────────────────────────────────────────────────────────────

function readActivityLines(limit = 300) {
  if (!existsSync(ACTIVITY_PATH)) return [];
  try {
    return readFileSync(ACTIVITY_PATH, 'utf8')
      .split('\n').filter(Boolean).slice(-limit).map(l => JSON.parse(l));
  } catch { return []; }
}

function rotateLogIfNeeded() {
  if (!existsSync(ACTIVITY_PATH)) return;
  try {
    const lines = readFileSync(ACTIVITY_PATH, 'utf8').split('\n').filter(Boolean);
    if (lines.length > MAX_LOG_LINES) {
      const kept = lines.slice(-MAX_LOG_LINES).join('\n') + '\n';
      const tmp  = ACTIVITY_PATH + '.tmp';
      writeFileSync(tmp, kept, 'utf8');
      renameSync(tmp, ACTIVITY_PATH);
      console.log(`  >> activity.log rotated (kept last ${MAX_LOG_LINES} lines)`);
    }
  } catch {}
}

// Rotate on startup and every hour
rotateLogIfNeeded();
setInterval(rotateLogIfNeeded, 3600000);

app.get('/api/activity', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '300', 10), 1000);
  res.json(readActivityLines(limit));
});

app.get('/api/stats', (req, res) => {
  const lines = readActivityLines(MAX_LOG_LINES);
  const stats = { likes: 0, follows: 0, comments: 0, scrolls: 0, securityBlocks: 0 };
  for (const e of lines) {
    if (e.type === 'like')           stats.likes++;
    if (e.type === 'follow')         stats.follows++;
    if (e.type === 'comment')        stats.comments++;
    if (e.type === 'scroll')         stats.scrolls += (e.count || 1);
    if (e.type === 'security_block') stats.securityBlocks++;
  }
  res.json(stats);
});

// SSE live stream with heartbeat to survive proxy timeouts
app.get('/api/activity/stream', (req, res) => {
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.flushHeaders();

  let lastSize = existsSync(ACTIVITY_PATH)
    ? readFileSync(ACTIVITY_PATH).length : 0;

  // Poll for new log lines every 3s
  const poll = setInterval(() => {
    if (!existsSync(ACTIVITY_PATH)) return;
    try {
      const content = readFileSync(ACTIVITY_PATH, 'utf8');
      if (content.length > lastSize) {
        const newPart = content.slice(lastSize);
        lastSize = content.length;
        for (const line of newPart.split('\n').filter(Boolean)) {
          res.write(`data: ${line}\n\n`);
        }
      }
    } catch {}
  }, 3000);

  // Heartbeat comment every 25s — prevents proxy/firewall from closing idle SSE
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, SSE_HEARTBEAT);

  req.on('close', () => { clearInterval(poll); clearInterval(heartbeat); });
});

// ── Dashboard token endpoint — lets the UI fetch the token hint ───────────────
// Returns only whether auth is needed (never returns the token itself)
app.get('/api/auth/check', (req, res) => {
  const provided = req.headers['x-dashboard-token'] || req.query.token || '';
  res.json({ authenticated: timingSafeEqual(provided, DASHBOARD_TOKEN) });
});

// ── Serve dashboard.html ──────────────────────────────────────────────────────
app.get('/', (req, res) => {
  const htmlPath = resolve(ROOT, 'dashboard.html');
  if (existsSync(htmlPath)) res.sendFile(htmlPath);
  else res.send('dashboard.html not found in repo root.');
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '3001', 10);
app.listen(PORT, '127.0.0.1', () => {
  console.log(`Dashboard API: http://localhost:${PORT}`);
  console.log(`Dashboard UI:  http://localhost:${PORT}  or open dashboard.html`);
});
