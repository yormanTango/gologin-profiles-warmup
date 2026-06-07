/**
 * logger.js
 *
 * Writes structured activity events to activity.log (NDJSON).
 * The dashboard reads this file to show real-time engagement.
 * Profile IDs are never written to the log — only account display names.
 */

import { appendFileSync, existsSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOG_PATH = resolve(__dirname, '../activity.log');

// Ensure the directory exists
try { mkdirSync(dirname(LOG_PATH), { recursive: true }); } catch {}

let _currentAccount = null; // set by warmup.js before each account run

export function setCurrentAccount(name) {
  // Only store the display name — never the profileId
  _currentAccount = name;
}

export async function logEvent(event) {
  const entry = {
    ts: new Date().toISOString(),
    account: _currentAccount || 'unknown',
    ...event,
  };
  try {
    appendFileSync(LOG_PATH, JSON.stringify(entry) + '\n', 'utf8');
  } catch (err) {
    // Never let logging errors crash the main process
    console.warn(`logger: write failed: ${err.message}`);
  }
}

export function getLogPath() {
  return LOG_PATH;
}
