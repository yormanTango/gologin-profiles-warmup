/**
 * warmup.js — Main entry point
 *
 * Security: all error messages are scrubbed before logging or reporting
 * to prevent accidental token/URL leakage via exception messages.
 */

import puppeteer from 'puppeteer-core';
import dotenv from 'dotenv';
import { accounts, getActionPlan, logAccount } from './accounts.js';
import { humanScroll, likeTweets, followAccounts, commentOnTweet } from './actions.js';
import { sendSlackReport } from './slack.js';
import { setCurrentAccount, logEvent } from './logger.js';

dotenv.config();

const token = process.env.GL_API_TOKEN;
if (!token) {
  console.error('FATAL: GL_API_TOKEN is not set. Exiting.');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

const MAX_ATTEMPTS = 5;
const BACKOFF_MS   = [5000, 15000, 45000, 90000, 180000];

// ── Token-scrubbing error sanitiser ──────────────────────────────────────────
// Removes the API token, profile IDs, and any full URLs from error messages
// before they reach logs, console output, or Slack reports.
function scrubError(message) {
  if (!message) return 'unknown error';
  return message
    // Remove the token value wherever it appears
    .replace(new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '[TOKEN]')
    // Remove GoLogin cloud browser URLs entirely (they contain token + profile ID)
    .replace(/https?:\/\/cloudbrowser\.gologin\.com[^\s]*/g, '[GOLOGIN_URL]')
    // Remove GoLogin API URLs
    .replace(/https?:\/\/api\.gologin\.com[^\s]*/g, '[GOLOGIN_API_URL]')
    // Remove any remaining 24-char hex strings (profile IDs)
    .replace(/[a-f0-9]{24,}/gi, '[ID]')
    // Remove WebSocket URLs
    .replace(/wss?:\/\/[^\s]*/g, '[WS_URL]')
    // Remove bearer tokens in any remaining text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [TOKEN]');
}

async function stopProfile(profileId) {
  try {
    await fetch(`https://api.gologin.com/browser/${profileId}/web`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    console.log('  >> cloud session stopped');
  } catch (err) {
    // Scrub before logging — the error may reference the API URL + token
    console.log(`  >> stopProfile failed: ${scrubError(err.message)}`);
  }
}

async function connectWithRetry(profileId, name) {
  // Build URL in a local variable — never log or expose this string
  const cloudUrl = `https://cloudbrowser.gologin.com/connect?token=${token}&profile=${profileId}`;
  let lastErr;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let browser;
    try {
      const res = await fetch(cloudUrl);
      if (!res.ok) {
        // Don't include the response body — it may echo back the URL or token
        const reason = res.headers.get('X-Error-Reason') || `HTTP ${res.status}`;
        throw new Error(`start failed: ${reason}`);
      }

      browser = await puppeteer.connect({
        browserWSEndpoint: cloudUrl,
        ignoreHTTPSErrors: true,
        defaultViewport: null,
      });

      const pages = await browser.pages();
      const page  = pages[0] || await browser.newPage();
      for (const extra of pages.slice(1)) { try { await extra.close(); } catch {} }

      await page.goto('https://twitter.com/home', { waitUntil: 'networkidle2', timeout: 60000 });
      await sleep(3000);

      if (attempt > 1) console.log(`  >> connected on attempt ${attempt}/${MAX_ATTEMPTS}`);
      return { browser, page, attempts: attempt };
    } catch (err) {
      // CRITICAL: scrub before any logging — puppeteer errors often include the WS URL
      const safeMsg = scrubError(err.message);
      lastErr = { message: safeMsg }; // store scrubbed version only
      console.error(`  >> connect attempt ${attempt}/${MAX_ATTEMPTS} failed: ${safeMsg}`);

      if (browser) { try { await browser.close(); } catch {} }
      await stopProfile(profileId);

      if (attempt < MAX_ATTEMPTS) {
        const wait = BACKOFF_MS[attempt - 1];
        console.log(`  >> retrying in ${wait / 1000}s...`);
        await sleep(wait);
      }
    }
  }

  throw new Error(`all ${MAX_ATTEMPTS} connect attempts failed for ${name}: ${lastErr?.message}`);
}

async function runAccount(account) {
  const { profileId, name, createdAt } = account;
  const plan    = getActionPlan(createdAt);
  const allowed = plan.actions;
  logAccount(profileId, name, plan);
  setCurrentAccount(name);

  const result = {
    name,
    profileId,
    allowed,
    likeTarget:   plan.likeTarget,
    followTarget: plan.followTarget,
    attempts:     0,
    status:       'failed',
    scroll:       0,
    likes:        0,
    follows:      0,
    comment:      { posted: false, text: null },
    error:        null,
  };

  let browser;
  try {
    await logEvent({ type: 'run_start' });
    const session   = await connectWithRetry(profileId, name);
    browser         = session.browser;
    const page      = session.page;
    result.attempts = session.attempts;

    if (allowed.includes('scroll'))  result.scroll  = await humanScroll(page);
    if (allowed.includes('like'))    result.likes   = await likeTweets(page, plan.likeTarget);
    if (allowed.includes('follow'))  result.follows = await followAccounts(page, plan.followTarget);
    if (allowed.includes('comment')) result.comment = await commentOnTweet(page);

    result.status = 'ok';
    await logEvent({ type: 'run_end', status: 'ok' });
    console.log(`  >> ${name} done`);
  } catch (err) {
    // Scrub error before storing — result.error goes into the Slack report
    result.error = scrubError(err.message);
    await logEvent({ type: 'run_end', status: 'failed', error: result.error });
    console.error(`  >> ${name} unrecoverable: ${result.error}`);
  } finally {
    if (browser) { try { await browser.close(); } catch {} }
    await stopProfile(profileId);
  }

  return result;
}

// ── Main ──────────────────────────────────────────────────────────────────────

if (accounts.length === 0) {
  console.error('No accounts configured. Add profiles via the dashboard or set PROFILES env var.');
  process.exit(1);
}

console.log(`Starting warmup for ${accounts.length} account(s)\n`);

const results = [];
const failed  = [];

for (const account of accounts) {
  const result = await runAccount(account);
  results.push(result);
  if (result.status !== 'ok') failed.push(account);
  await sleep(60000);
}

if (failed.length) {
  console.log(`\nRetry pass for ${failed.length} failed account(s)`);
  for (const account of failed) {
    const retry    = await runAccount(account);
    retry.requeued = true;
    const idx      = results.findIndex(r => r.profileId === account.profileId);
    if (idx !== -1) results[idx] = retry;
    await sleep(60000);
  }
}

try {
  await sendSlackReport(results);
} catch (err) {
  console.error(`Slack report failed: ${scrubError(err.message)}`);
}

console.log('\nAll accounts done');
