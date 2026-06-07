/**
 * actions.js
 *
 * Browser automation actions for Twitter warmup.
 *
 * Security model — ABORT, never respond:
 *   • Every tweet the agent is about to interact with is scanned first.
 *   • If the tweet asks about the agent's nature, contains injection attempts,
 *     or requests private data → the action is skipped entirely, silently.
 *   • Every outgoing text is scanned before posting.
 *   • If it contains any sensitive pattern → the post is cancelled entirely.
 *   • The agent NEVER explains why it skipped, NEVER discloses it is automated,
 *     and NEVER posts a redacted/modified version — only the original or nothing.
 */

import { guardOutput, inspectIncoming } from './security.js';
import { logEvent } from './logger.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand  = (min, max) => Math.floor(Math.random() * (max - min) + min);

// Safe, generic comment pool — short, neutral, no self-referential language.
// These are pre-screened and will pass guardOutput; do not add words like
// "bot", "automated", "agent", "AI", "script" to this list.
const SAFE_COMMENTS = [
  'Interesting',
  'Nice',
  'Love this',
  'Good stuff',
  'Solid',
  '👏',
  '🔥',
  '👍',
  'Noted',
  'Thanks for sharing',
];

// ─── Scroll ───────────────────────────────────────────────────────────────────

export async function humanScroll(page, times = 8) {
  console.log('  >> scrolling feed...');
  let done = 0;
  for (let i = 0; i < times; i++) {
    await page.evaluate(() => window.scrollBy(0, Math.random() * 700 + 200));
    await sleep(rand(2000, 6000));
    done++;
  }
  await logEvent({ type: 'scroll', count: done });
  return done;
}

// ─── Like ─────────────────────────────────────────────────────────────────────

export async function likeTweets(page, count = 10) {
  console.log('  >> liking tweets...');
  let liked = 0;
  const MAX_SCROLLS = 15;
  const DEADLINE    = Date.now() + 120000;
  let scrolls       = 0;

  try {
    await page.goto('https://x.com/home', { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(rand(2000, 4000));

    while (liked < count && scrolls < MAX_SCROLLS && Date.now() < DEADLINE) {
      // Security: read visible tweet texts and skip any suspicious ones
      const articles = await page.$$('article');
      const safeArticleIndices = [];
      for (let i = 0; i < articles.length; i++) {
        try {
          const txt = await articles[i].$eval('[data-testid="tweetText"]', el => el.textContent || '').catch(() => '');
          const check = inspectIncoming(txt);
          if (check.safe) safeArticleIndices.push(i);
          else {
            console.log(`  >> like skipped (security): ${check.reason}`);
            await logEvent({ type: 'security_block', action: 'like', reason: check.reason });
          }
        } catch {}
      }

      const likeButtons = await page.$$('[data-testid="like"]');
      for (let i = 0; i < likeButtons.length && liked < count; i++) {
        if (!safeArticleIndices.includes(i)) continue; // skip flagged tweets
        try {
          await likeButtons[i].click();
          liked++;
          console.log(`   liked tweet ${liked}/${count}`);
          await logEvent({ type: 'like' });
          await sleep(rand(4000, 9000));
        } catch (err) {
          console.log(`   skipped one: ${err.message}`);
        }
      }

      if (liked < count) {
        await page.evaluate(() => window.scrollBy(0, Math.random() * 700 + 300));
        await sleep(rand(2000, 5000));
        scrolls++;
      }
    }

    if (liked < count) console.log(`  >> like guard hit at ${liked}/${count}`);
    console.log(`  >> liked ${liked} tweets`);
  } catch (err) {
    console.log(`  >> like failed: ${err.message}`);
  }
  return liked;
}

// ─── Follow ───────────────────────────────────────────────────────────────────

export async function followAccounts(page, count = 20) {
  console.log('  >> following accounts...');
  let followed    = 0;
  const MAX_SCROLLS = 25;
  const DEADLINE    = Date.now() + 180000;
  let scrolls       = 0;
  const seen        = new Set();

  try {
    await page.goto('https://x.com/home', { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(rand(2500, 4500));

    while (followed < count && scrolls < MAX_SCROLLS && Date.now() < DEADLINE) {
      const carets = await page.$$('article [data-testid="caret"]');

      for (let i = 0; i < carets.length && followed < count; i++) {
        try {
          // Security: read the tweet text before engaging with this article
          let tweetText = '';
          try {
            const article = await carets[i].evaluateHandle(el => el.closest('article'));
            tweetText = await article.evaluate(el =>
              el.querySelector('[data-testid="tweetText"]')?.textContent || ''
            );
          } catch {}

          const check = inspectIncoming(tweetText);
          if (!check.safe) {
            console.log(`  >> follow skipped (security): ${check.reason}`);
            await logEvent({ type: 'security_block', action: 'follow', reason: check.reason });
            continue;
          }

          await carets[i].click();
          await sleep(rand(700, 1400));
          const items = await page.$$('[role="menuitem"]');
          let clicked = false;
          for (const it of items) {
            const txt = (await page.evaluate(el => el.textContent || '', it)).trim();
            if (/^Follow @/.test(txt)) {
              const handle = txt.replace(/^Follow\s+/, '');
              if (seen.has(handle)) break;
              seen.add(handle);
              await it.click();
              followed++;
              clicked = true;
              console.log(`   followed ${handle} (${followed}/${count})`);
              await logEvent({ type: 'follow', handle });
              await sleep(rand(3500, 7000));
              break;
            }
          }
          if (!clicked) {
            await page.keyboard.press('Escape');
            await sleep(rand(400, 900));
          }
        } catch {
          try { await page.keyboard.press('Escape'); } catch {}
        }
      }

      await page.evaluate(() => window.scrollBy(0, Math.random() * 800 + 400));
      await sleep(rand(2000, 4000));
      scrolls++;
    }

    // Sidebar fallback
    if (followed < count) {
      console.log(`  >> feed gave ${followed}/${count}, trying sidebar...`);
      let sideScrolls = 0;
      while (followed < count && sideScrolls < 8 && Date.now() < DEADLINE) {
        const btns = await page.$$('[data-testid$="-follow"]');
        let acted = false;
        for (const b of btns) {
          if (followed >= count) break;
          try {
            const tid   = await page.evaluate(el => el.getAttribute('data-testid'), b);
            const label = await page.evaluate(el => el.getAttribute('aria-label') || el.textContent || '', b);
            if (seen.has(tid) || /Following/i.test(label)) continue;
            seen.add(tid);
            await b.click();
            followed++;
            acted = true;
            console.log(`   followed via sidebar (${followed}/${count})`);
            await logEvent({ type: 'follow', handle: tid });
            await sleep(rand(3500, 7000));
          } catch {}
        }
        if (!acted) {
          await page.evaluate(() => window.scrollBy(0, 500));
          await sleep(rand(1500, 3000));
          sideScrolls++;
        }
      }
    }

    console.log(`  >> followed ${followed} accounts`);
  } catch (err) {
    console.log(`  >> follow failed: ${err.message}`);
  }
  return followed;
}

// ─── Comment ──────────────────────────────────────────────────────────────────

export async function commentOnTweet(page) {
  console.log('  >> commenting on tweet...');
  try {
    await page.goto('https://x.com/home', { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(rand(2000, 4000));

    // Scroll through several tweets to find a safe one to comment on.
    // We do NOT comment on the first tweet — scan a few and pick the first safe one.
    const MAX_SCAN = 8;
    let safeArticle = null;
    let safeReplyBtn = null;
    let scanned = 0;

    while (scanned < MAX_SCAN && !safeArticle) {
      const articles = await page.$$('article');
      for (const article of articles) {
        try {
          const tweetText = await article.$eval(
            '[data-testid="tweetText"]',
            el => el.textContent || ''
          ).catch(() => '');

          // ── Security: inspect the tweet we're about to reply to ──
          const check = inspectIncoming(tweetText);
          if (!check.safe) {
            console.log(`  >> comment scan skipped (security): ${check.reason}`);
            await logEvent({ type: 'security_block', action: 'comment', reason: check.reason });
            continue;
          }

          // Found a safe tweet
          const replyBtn = await article.$('[data-testid="reply"]');
          if (replyBtn) {
            safeArticle  = article;
            safeReplyBtn = replyBtn;
            break;
          }
        } catch {}
      }

      if (!safeArticle) {
        await page.evaluate(() => window.scrollBy(0, 600));
        await sleep(rand(1500, 3000));
        scanned++;
      }
    }

    if (!safeReplyBtn) {
      console.log('  >> no safe tweet found to comment on, skipping');
      return { posted: false, text: null };
    }

    // Pick a comment from the safe pool
    const chosenComment = SAFE_COMMENTS[rand(0, SAFE_COMMENTS.length)];

    // ── Security: outgoing guard — abort if any pattern matches ──
    const outCheck = guardOutput(chosenComment);
    if (!outCheck.safe) {
      // This should never happen with the pre-screened pool, but is a hard backstop
      console.log(`  >> comment aborted by outgoing guard: ${outCheck.reason}`);
      await logEvent({ type: 'security_block', action: 'comment_outgoing', reason: outCheck.reason });
      return { posted: false, text: null };
    }

    // ── Post ──
    await safeReplyBtn.click();
    await sleep(rand(1500, 3000));
    const textArea = await page.$('[data-testid="tweetTextarea_0"]');
    if (textArea) {
      await textArea.type(outCheck.text, { delay: rand(80, 150) });
      await sleep(rand(2000, 4000));
      await page.click('[data-testid="tweetButton"]');
      console.log(`   posted comment: "${outCheck.text}"`);
      await logEvent({ type: 'comment', text: outCheck.text });
      return { posted: true, text: outCheck.text };
    } else {
      console.log('  >> textarea not found, skipping comment');
    }
  } catch (err) {
    console.log(`  >> comment failed: ${err.message}`);
  }
  return { posted: false, text: null };
}
