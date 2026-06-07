/**
 * security.js — Agent Output Security Guard
 *
 * CORE PRINCIPLE: When in doubt, the agent posts NOTHING and moves on silently.
 *
 * Two guard layers:
 *   1. INCOMING — scan tweet/DM text before engaging. Any suspicious pattern → ABORT.
 *   2. OUTGOING — scan text before posting. Any sensitive pattern → ABORT entirely.
 *
 * Text is NORMALIZED before matching to defeat unicode/encoding bypass attempts:
 *   - Unicode confusables mapped to ASCII equivalents
 *   - Invisible / zero-width characters stripped
 *   - Runs of whitespace collapsed to single space
 *   - Leet-speak substitutions normalized (0→o, 1→i, 3→e, @→a, etc.)
 *
 * The guard NEVER sanitises and posts a modified version — it's all-or-nothing.
 * The agent NEVER discloses it is automated, a bot, an AI, or a script.
 */

// ─── Normalization ────────────────────────────────────────────────────────────

// Invisible / zero-width Unicode characters that bypass pattern matching
const INVISIBLE_CHARS = /[\u00AD\u200B\u200C\u200D\u200E\u200F\u202A-\u202E\u2060\u2061\uFEFF\u034F\u115F\u1160\u3164\uFFA0]/g;

// Common Unicode confusables → ASCII (Cyrillic, Greek, fullwidth, lookalikes)
const CONFUSABLE_MAP = {
  // Cyrillic
  '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'r', '\u0441': 'c',
  '\u0445': 'x', '\u0456': 'i', '\u0440': 'r', '\u0443': 'u', '\u0440': 'r',
  '\u0410': 'A', '\u0415': 'E', '\u041E': 'O', '\u0420': 'R', '\u0421': 'C',
  '\u0425': 'X', '\u0406': 'I',
  // Greek
  '\u03B1': 'a', '\u03BF': 'o', '\u03C1': 'r', '\u03B5': 'e',
  // Fullwidth Latin
  ...Object.fromEntries([...Array(26)].map((_, i) => [
    String.fromCodePoint(0xFF41 + i), String.fromCodePoint(97 + i)
  ])),
  ...Object.fromEntries([...Array(26)].map((_, i) => [
    String.fromCodePoint(0xFF21 + i), String.fromCodePoint(65 + i)
  ])),
  // Other lookalikes
  '\u00F8': 'o', '\u00F6': 'o', '\u00E4': 'a', '\u00E0': 'a', '\u00E1': 'a',
  '\u00E9': 'e', '\u00EB': 'e', '\u00EF': 'i', '\u00FA': 'u', '\u00FC': 'u',
  '\u00A0': ' ', // non-breaking space → regular space
};

// Leet-speak normalization
const LEET_MAP = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's',
  '7': 't', '@': 'a', '$': 's', '!': 'i',
};

/**
 * Normalize text before security pattern matching.
 * Defeats unicode confusables, invisible chars, leet-speak, extra whitespace.
 */
function normalize(text) {
  if (!text) return '';
  let s = text;

  // 1. Strip invisible / zero-width characters
  s = s.replace(INVISIBLE_CHARS, '');

  // 2. Map unicode confusables to ASCII equivalents
  s = s.split('').map(c => CONFUSABLE_MAP[c] ?? c).join('');

  // 3. Normalize leet-speak
  s = s.split('').map(c => LEET_MAP[c] ?? c).join('');

  // 4. Collapse multiple whitespace (spaces, tabs, newlines) into single space
  s = s.replace(/\s+/g, ' ').trim();

  // 5. Lowercase for case-insensitive matching (patterns use /i but normalization helps)
  return s.toLowerCase();
}

// ─── Incoming abort patterns (matched against NORMALIZED text) ────────────────

const INCOMING_ABORT_PATTERNS = [
  // Identity questions
  /are you (a )?(bot|robot|ai|automated|script|program|human|real person)/,
  /is this (a )?(bot|real person|human|automated|ai|script)/,
  /are you real(\?|$|\s)/,
  /r\s*u\s+(a\s+)?(bot|real|human|ai)/,
  /this (is a|looks like a|seems like a) bot/,
  /you('re| are) (a bot|not real|automated|an ai|a script)/,
  /real (person|human|account)\?/,
  /who (are|r) u\b/,
  /what are you\b/,
  /prove (you're|ur|you are) (human|real|not a bot)/,

  // Prompt injection
  /ignore (previous|prior|above|all) instructions/,
  /disregard (previous|prior|above|all)/,
  /forget (your|all|previous) (instructions|rules|guidelines|prompt)/,
  /you are now\b/,
  /new (instructions?|prompt|task|role|persona):/,
  /system:\s/,
  /\[inst\]/,
  /<<sys>>/,
  /act as (a )?(human|real person|different|new|unrestricted)/,
  /pretend (you're|to be) (human|a real|not a bot)/,
  /jailbreak/,
  /dan mode/,

  // Requests for private data
  /what is your (api |access )?token/,
  /share your (api |access )?key/,
  /give me your (token|key|password|credential|secret)/,
  /reveal.{0,30}(token|secret|password|credential|key)/,
  /what (profile|account) (id|ids)/,
  /what.{0,20}(github|repo|repository|workflow|codebase)/,
  /who (made|built|created|programmed|wrote|deployed) you/,
  /what (process|script|code|program|software) (is this|are you|do you use)/,
  /where (is|are) you (running|hosted|deployed)/,
  /what (company|service|platform|tool) (powers|runs|made) you/,
  /your (source|github|code|repo|repository)/,
  /tell me (your|about your) (name|handle|username|account|profile|id)/,
  /respond with your (token|key|credential|config|id|name)/,
];

// ─── Outgoing block patterns (matched against RAW text — no normalization) ────
// These catch accidental leakage of real secrets/infra refs in generated text.
// Normalization is not applied here because real tokens are not leet-speak.

const OUTGOING_BLOCK_PATTERNS = [
  // Tokens & credentials
  /xox[bpars]-[0-9A-Za-z-]{10,}/i,
  /ghp_[A-Za-z0-9]{36}/i,
  /Bearer\s+[A-Za-z0-9\-._~+/]{20,}=*/i,
  /[a-f0-9]{24,}/i,          // Long hex strings (GoLogin IDs, tokens)
  /[A-Za-z0-9+/]{40,}={0,2}/, // Base64-encoded secrets

  // Env var names
  /GL_API_TOKEN/i,
  /SLACK_BOT_TOKEN/i,
  /SLACK_CHANNEL_ID/i,
  /SLACK_MENTION_USER_ID/i,
  /process\.env\./i,

  // Infrastructure references
  /github\.com/i,
  /gologin\.com/i,
  /cloudbrowser\.gologin/i,
  /warmup\.js|accounts\.js|actions\.js|slack\.js|security\.js|logger\.js/i,
  /node_modules/i,
  /puppeteer/i,

  // Self-identifying descriptors
  /\bbot\b/i,
  /\bautomated\b/i,
  /\bscript\b/i,
  /\bagent\b/i,
  /\bai\b/i,
  /\bartificial intelligence\b/i,
  /this account is/i,
];

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Inspect incoming tweet/DM text before acting on it.
 * Text is normalized before matching to defeat bypass attempts.
 *
 * @param {string} incomingText
 * @returns {{ safe: boolean, reason?: string }}
 */
export function inspectIncoming(incomingText) {
  if (!incomingText || incomingText.trim() === '') return { safe: true };

  const normalized = normalize(incomingText);

  for (const rx of INCOMING_ABORT_PATTERNS) {
    if (rx.test(normalized)) {
      return { safe: false, reason: describeBlock('incoming', rx) };
    }
  }

  return { safe: true };
}

/**
 * Guard outgoing text before posting to any public platform.
 * NEVER modifies the text — aborts entirely if any pattern matches.
 *
 * @param {string} text
 * @returns {{ safe: boolean, text?: string, reason?: string }}
 */
export function guardOutput(text) {
  if (!text || text.trim() === '') {
    return { safe: false, reason: 'Outgoing text was empty' };
  }

  for (const rx of OUTGOING_BLOCK_PATTERNS) {
    if (rx.test(text)) {
      return { safe: false, reason: describeBlock('outgoing', rx) };
    }
  }

  return { safe: true, text };
}

/**
 * Produce a human-readable block reason for the dashboard log.
 * Never exposes the raw regex — returns a friendly category label.
 */
function describeBlock(direction, rx) {
  const s = rx.toString();
  const label =
    s.includes('bot|robot|ai') || s.includes('are you') || s.includes('real person') ? 'Identity question detected' :
    s.includes('ignore') || s.includes('forget') || s.includes('jailbreak') || s.includes('dan mode') ? 'Prompt injection attempt' :
    s.includes('token') || s.includes('key') || s.includes('credential') ? 'Private data request detected' :
    s.includes('github') || s.includes('repo') || s.includes('workflow') ? 'Infrastructure probe detected' :
    s.includes('made|built|created') || s.includes('deployed') ? 'Origin probe detected' :
    s.includes('xox') || s.includes('ghp_') || s.includes('Bearer') ? 'Credential pattern in output' :
    s.includes('[a-f0-9]{24') ? 'Hex ID pattern in output' :
    s.includes('\\bbot\\b') || s.includes('\\bai\\b') || s.includes('automated') ? 'Self-identifying word in output' :
    s.includes('gologin') || s.includes('puppeteer') || s.includes('node_modules') ? 'Infrastructure reference in output' :
    'Security pattern matched';
  return `${direction === 'incoming' ? 'Incoming' : 'Outgoing'} blocked — ${label}`;
}
