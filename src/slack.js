/**
 * slack.js — Slack reporting
 *
 * Posts a per-account warmup summary via the Slack Web API.
 * Requires SLACK_BOT_TOKEN and SLACK_CHANNEL_ID env vars.
 * SLACK_MENTION_USER_ID is optional — no fallback hardcoded.
 */

function fmtAccount(r) {
  if (r.status !== 'ok') {
    const why = r.error ? ` — ${r.error}` : '';
    return `• *${r.name}* ❌ failed${why}`;
  }

  const parts = [];
  if (r.allowed.includes('scroll'))  parts.push(`scroll ${r.scroll > 0 ? '✓' : '–'}`);
  if (r.allowed.includes('like'))    parts.push(`like ${r.likes}/${r.likeTarget}`);
  if (r.allowed.includes('follow'))  parts.push(`follow ${r.follows}/${r.followTarget}`);
  if (r.allowed.includes('comment')) {
    parts.push(r.comment.posted ? `comment ✓ "${r.comment.text}"` : 'comment –');
  }

  const retried = r.requeued
    ? ' _(recovered on retry)_'
    : (r.attempts > 1 ? ` _(connected on attempt ${r.attempts})_` : '');
  return `• *${r.name}* ${parts.join(' ')}${retried}`;
}

export function buildReport(results) {
  const okCount = results.filter(r => r.status === 'ok').length;
  const total   = results.length;
  const date    = new Date().toISOString().slice(0, 10);
  const allOk   = okCount === total;

  // Only mention if SLACK_MENTION_USER_ID is explicitly set — no hardcoded fallback
  const mentionId = process.env.SLACK_MENTION_USER_ID || '';
  const mention   = mentionId ? `<@${mentionId}> ` : '';

  const header = `${mention}${allOk ? '✅' : '⚠️'} *Twitter Warmup — ${date}*\n${okCount}/${total} accounts warmed`;
  const body   = results.map(fmtAccount).join('\n');

  const failedNames = results.filter(r => r.status !== 'ok').map(r => r.name);
  const footer      = failedNames.length ? `\n\n*Still failed after retry:* ${failedNames.join(', ')}` : '';

  return `${header}\n\n${body}${footer}`;
}

export async function sendSlackReport(results) {
  const token   = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_CHANNEL_ID;

  if (!token || !channel) {
    console.warn('slack: SLACK_BOT_TOKEN or SLACK_CHANNEL_ID missing — skipping report');
    return;
  }

  const text = buildReport(results);

  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ channel, text, mrkdwn: true }),
  });

  const data = await res.json();
  if (!data.ok) throw new Error(`slack api error: ${data.error}`);
  console.log('  >> slack report posted');
}
