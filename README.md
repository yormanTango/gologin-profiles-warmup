# gologin-profiles-warmup

Automated Twitter/X account warmup agent using GoLogin cloud browser profiles.
Runs daily via GitHub Actions. Includes a self-contained dashboard — no extra install needed.

---

## Quick start (5 minutes)

### 1. Fork & clone

```bash
git clone https://github.com/YOUR_USERNAME/gologin-profiles-warmup.git
cd gologin-profiles-warmup
npm install
```

### 2. Start the dashboard

```bash
node dashboard/server.js
```

A dashboard token is printed to the console on first run and saved to `.dashboard-token`.
Then open **`dashboard.html`** in your browser (or go to `http://localhost:3001`) and enter the token.

### 3. Add profiles & follow the Setup Guide

The dashboard walks you through everything:

- **Profiles tab** — add GoLogin profile IDs, edit names/dates, see warmup phase progress
- **Setup Guide tab** — step-by-step: fork → add secrets → first run. Includes a one-click JSON export for the `PROFILES` GitHub Secret
- **Activity Feed** — live updates during warmup runs, with running-account indicator
- **Security tab** — every blocked action logged with a plain-English reason

### 4. Done

The agent runs every day at 08:00 UTC automatically.
Trigger manually: GitHub → **Actions → Twitter Warmup → Run workflow**.

---

## Warmup phases

| Account age | Actions | Daily limits |
|-------------|---------|--------------|
| Day 0–2 | Scroll | 8 scrolls |
| Day 3–6 | + Like | 2 likes |
| Day 7–13 | + Follow | 3 follows |
| Day 14–29 | + Comment | 3 likes · 5 follows · 1 comment |
| Day 30+ | Full | 5 likes · 8 follows · 1 comment |

---

## Security model

### Agent (what the bot does on Twitter)
- **Abort-only**: if in doubt, post nothing and move on silently
- Incoming tweets are **normalized** before pattern matching: unicode confusables → ASCII, leet-speak (b0t → bot), invisible characters stripped, whitespace collapsed
- If a tweet asks "are you a bot?", contains prompt injection, or probes for private data → **skip, post nothing**
- If outgoing text contains tokens, IDs, infrastructure references, or self-identifying words → **abort the post entirely**
- The agent never sanitises and posts a modified version — it's all-or-nothing
- All error messages are scrubbed of tokens and URLs before logging or Slack reports

### Dashboard (local API server)
- All mutating endpoints require an `X-Dashboard-Token` header (auto-generated on first run, saved to `.dashboard-token`)
- Constant-time token comparison prevents timing attacks
- Profile export endpoint also requires authentication
- CORS restricted to localhost origins only
- Rate limiting on all write endpoints (20 req/min)
- Atomic profile writes (temp-file swap) prevent corruption
- Activity log capped at 5,000 lines with automatic rotation
- SSE stream sends heartbeat every 25s to survive proxy timeouts
- API server binds to `127.0.0.1` only — not accessible from the network

---

## Files

```
src/
  warmup.js      main entry point (token-scrubbing error handler)
  accounts.js    loads profiles from env or profiles.json
  actions.js     scroll · like · follow · comment (all security-guarded)
  security.js    incoming + outgoing guard with unicode normalization
  slack.js       Slack reporting
  logger.js      structured activity log (NDJSON)

dashboard/
  server.js      Express API (auth, rate limiting, atomic writes, log rotation)

dashboard.html   Self-contained UI — open in browser, no install needed

.github/workflows/warmup.yml   daily GitHub Actions job (90-min timeout)
.env.example                   environment variable template
```

---

## Local testing

```bash
cp .env.example .env
# fill in GL_API_TOKEN and PROFILES
node src/warmup.js
```

---

## Security notes for contributors

- Never commit `.env`, `profiles.json`, `activity.log`, or `.dashboard-token` — all are gitignored
- The `PROFILES` env var contains GoLogin profile IDs — treat it as a secret
- Do not add `console.log` calls that could print `process.env` values
- The `scrubError()` function in `warmup.js` must wrap all error messages before any logging
