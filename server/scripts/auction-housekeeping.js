/**
 * ==========================================================================
 *  SPACE AUCTION HOUSEKEEPING — the clock the auction system runs on.
 * ==========================================================================
 *
 * THIS SYSTEM IS INERT WITHOUT A SCHEDULER, and that is a design choice rather
 * than an oversight. The old pay-per-click product served APPROVED campaigns
 * whether or not a sweep had run, so a missed cron cost nothing. A monthly
 * auction is different: nothing opens, closes, awards or expires unless
 * somebody advances the clock. Without this running, vendors can bid on
 * auctions that never close and winners are never chosen.
 *
 * Seven passes, in DEPENDENCY ORDER, so one run carries a placement as far as
 * it is due to go rather than needing one run per transition:
 *
 *   1. generate  — the next months of auctions for every ACTIVE space
 *   2. open      — SCHEDULED auctions whose bidding window has arrived
 *   3. close     — OPEN auctions whose window has elapsed
 *   4. award     — CLOSED auctions decide a winner, or go UNSOLD
 *   5. remind    — AWARDED winners past the halfway point of their payment
 *                  window are asked for the money, once
 *   6. expire    — AWARDED winners who did not settle in time lose the slot,
 *                  and the next highest bidder is awarded instead
 *   7. display   — paid, approved bookings whose month has begun go LIVE, and
 *                  those whose month has passed are retired
 *
 * Every pass is idempotent and bounds its own work, so a missed run costs
 * nothing but a late status and two overlapping runs cost nothing at all —
 * each transition is a conditional update, so the second run matches nothing.
 *
 * PASS 5 IS SAFE TO RUN EVERY FIFTEEN MINUTES. It emits a reminder for every
 * winner inside the window on every run, and the notification's idempotency key
 * — auction, recipient, type — is what turns that into exactly one message. The
 * sweep deliberately keeps no "reminded" flag of its own: a second record of
 * whether somebody has been told is a second record that can be wrong.
 *
 * PASS 6 READS ONE FIELD. `SpaceAuction.winnerSettledAt` is set by the payment
 * webhook, in the same transaction that marks the booking PAID, so a winner who
 * paid cannot be expired here and a winner who did not cannot survive. The sweep
 * itself needed no change when payment arrived, which was the point of putting
 * that seam in before the money.
 *
 * PASS 7 IS NOT WHAT MAKES A PLACEMENT SERVE. The serving query re-checks the
 * clock and all five conditions itself, so a late run costs an accurate status
 * and nothing else — it never causes an expired placement to keep showing.
 */

// Since Phase 1 Task 1 the API also runs this itself (`auctions.housekeeping`
// in src/maintenance/index.js, every AUCTION_HOUSEKEEPING_INTERVAL_MS). The
// Render cron is kept during the transition; overlapping is safe — every
// transition is conditional, award and release are transactional, and every
// notification is keyed per auction and recipient.

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { HOUSEKEEPING_DEFAULT_LIMIT, runAuctionHousekeeping } from '../src/maintenance/housekeeping.js';

/** Per-pass bound. The same default the service itself uses. */
export const DEFAULT_LIMIT = HOUSEKEEPING_DEFAULT_LIMIT;

/**
 * One housekeeping pass — the function the scheduler runs too.
 *
 * It registers the domain event subscribers before it runs. This process never
 * loads `app.js`, and before it did this every event a cron pass emitted was
 * dropped: the winner was never told they had won or that payment was due, and
 * nobody heard that a placement went live or ended. The admin button, inside
 * the API, always notified; now the cron does the same.
 *
 * Opens no connection and closes none: the caller owns that lifecycle, which is
 * what lets the tests drive this against the suite's own database.
 */
export { runAuctionHousekeeping };

/**
 * `--limit=50`.
 *
 * Anything unparseable falls back to the default rather than to zero: a typo in
 * a crontab should slow the pass down at worst, never silently turn it into a
 * no-op that still exits 0.
 */
export function parseLimit(argv = []) {
  const flag = argv.find((argument) => argument.startsWith('--limit='));
  if (!flag) return DEFAULT_LIMIT;

  const value = Number.parseInt(flag.slice('--limit='.length), 10);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_LIMIT;
}

async function main() {
  const argv = process.argv.slice(2);
  const limit = parseLimit(argv);

  await connectDatabase();
  try {
    const result = await runAuctionHousekeeping({ limit });

    // One JSON line, so a log collector can read a run without parsing prose.
    console.log(JSON.stringify(result));

    if (!argv.includes('--json')) {
      console.log(
        `  generated ${result.generated} · opened ${result.opened} · ` +
          `closing soon ${result.closingSoon} · closed ${result.closed} · ` +
          `awarded ${result.awarded} · unsold ${result.unsold} · ` +
          `expired ${result.expiredUnpaid} (re-awarded ${result.reAwarded}) · ` +
          `live ${result.wentLive} · retired ${result.retired}`,
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

// Importable by the tests without touching a database.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Space auction housekeeping failed:', error.message);
    process.exit(1);
  });
}
