/**
 * accounts.js
 *
 * Profile definitions are loaded from the PROFILES environment variable
 * (JSON array), so no sensitive IDs ever live in source code.
 *
 * Expected format in .env / GitHub Secrets:
 *   PROFILES=[{"profileId":"abc123","name":"Account 1","createdAt":"2026-01-01T00:00:00.000Z"}]
 *
 * The dashboard writes to profiles.json (gitignored) as a local override
 * when running locally without env vars.
 */

import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCAL_PROFILES_PATH = resolve(__dirname, '../profiles.json');

function loadProfiles() {
  // 1. Env var takes priority (used in GitHub Actions / production)
  if (process.env.PROFILES) {
    try {
      const parsed = JSON.parse(process.env.PROFILES);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      console.error('PROFILES env var is not valid JSON — falling back to profiles.json');
    }
  }

  // 2. Local file (used when running the dashboard locally)
  if (existsSync(LOCAL_PROFILES_PATH)) {
    try {
      const raw = readFileSync(LOCAL_PROFILES_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      console.error('profiles.json is not valid JSON');
    }
  }

  console.warn('No profiles found. Add them via the dashboard or set the PROFILES env var.');
  return [];
}

export const accounts = loadProfiles();

function ageDays(createdAt) {
  return Math.floor((Date.now() - new Date(createdAt)) / 86400000);
}

/**
 * Returns an age-ramped action plan.
 * Young accounts get fewer actions to avoid spam detection.
 */
export function getActionPlan(createdAt) {
  const days = ageDays(createdAt);

  const actions = ['scroll'];
  if (days >= 3)  actions.push('like');
  if (days >= 7)  actions.push('follow');
  if (days >= 14) actions.push('comment');

  let likeTarget = 0;
  if (days >= 3) likeTarget = days < 14 ? 2 : days < 30 ? 3 : 5;

  let followTarget = 0;
  if (days >= 7) followTarget = days < 14 ? 3 : days < 30 ? 5 : 8;

  return { days, actions, likeTarget, followTarget };
}

export function logAccount(profileId, name, plan) {
  // Never log the full profileId to stdout — truncate to last 6 chars for traceability
  const safeId = `...${profileId.slice(-6)}`;
  console.log(`\n[${name}] (${safeId}) — ${plan.days}d old`);
  console.log(`  allowed: ${plan.actions.join(', ')} | like ${plan.likeTarget} | follow ${plan.followTarget}`);
}
