/**
 * Affiliate housekeeping: promote approved commissions whose return window has
 * closed, so an affiliate can actually be paid.
 *
 *   node scripts/affiliate-housekeeping.js              one pass, default bound
 *   node scripts/affiliate-housekeeping.js --limit=50   bound the work per pass
 *   node scripts/affiliate-housekeeping.js --json       the JSON line only
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * `commission.service.js` has exported `promotePayable()` since Phase H and
 * nothing in production has ever called it. Unlike the sponsored-ads sweeps
 * beside it, this one is load-bearing for MONEY:
 *
 *   APPROVED -> PAYABLE is the only edge into PAYABLE, and
 *   `payout.service.js claimAffiliateCommissions` claims ONLY `status: PAYABLE`.
 *
 * So without this pass, every affiliate payout request fails for ever with
 * "There is nothing payable to pay out yet" — however long ago the sale
 * happened and however long the return window has been closed.
 *
 * The seller side does not have this problem, which is why it went unnoticed:
 * `requestPayout` releases a seller's own due ledger entries inline, and that
 * branch is explicitly `PAYEE_TYPE.SELLER` only. Affiliates have no equivalent,
 * and the platform-wide `POST /admin/settlements/sweep` calls
 * `settlementService.releaseDueEntries` — seller ledger entries, never
 * commissions.
 *
 * ---------------------------------------------------------------------------
 * WHY A SCRIPT RATHER THAN A ROUTE
 * ---------------------------------------------------------------------------
 * Exactly the reasoning in `ads-housekeeping.js` beside it: the comparable
 * sweeps hang off the admin module (`POST /admin/settlements/sweep`,
 * `POST /admin/notification-deliveries/process`), and that module belongs to
 * the Super Admin lane. Affiliate commission is Person 2, so this ships as an
 * operations script — and unlike the ads sweep, it is WIRED: `render.yaml`
 * declares a cron service that runs `npm run housekeeping:affiliate`.
 *
 * ---------------------------------------------------------------------------
 * WHY DAILY IS ENOUGH, AND WHY IT IS STILL BOUNDED
 * ---------------------------------------------------------------------------
 * The window this waits on is `AFFILIATE_HOLD_DAYS`, measured in DAYS (15 by
 * default). A commission that falls due at 02:00 and is promoted at 02:00 the
 * next morning has waited about 0.4% longer than configured. A five-minute
 * cron would buy nothing measurable and cost a process start every five minutes
 * for ever.
 *
 * `promotePayable` is bounded by `limit` per pass, so a backlog drains over
 * several runs rather than in one unbounded write. With the default 200 and a
 * daily schedule that is 200 commissions a day — raise `--limit` for a one-off
 * catch-up rather than removing the bound.
 *
 * ---------------------------------------------------------------------------
 * SAFETY
 * ---------------------------------------------------------------------------
 *   - IDEMPOTENT. Each promotion is a conditional update matching
 *     `status: APPROVED`, so a commission is promoted once however many times a
 *     pass sees it, and two overlapping runs cannot both claim the same row.
 *   - ONLY EXPIRED ROWS. The selection is `approvedAt <= now - holdDays`, so an
 *     unexpired commission is never selected and therefore cannot be touched.
 *   - PARTIAL FAILURE IS SAFE. Promotions are independent conditional updates,
 *     so a pass that dies half way through leaves the rows it already promoted
 *     promoted, and the rest APPROVED for the next run. There is no
 *     intermediate state to be stranded in.
 *   - IT NEVER WRITES `PAID`. Phase K owns PAID, and this sweep stops at
 *     PAYABLE — the state a payout then claims.
 */

// Suggested crontab entry, for driving this from a plain cron instead of the
// Render cron service declared in render.yaml - daily at 02:00:
//   0 2 * * *  cd /srv/marketplace/server && node scripts/affiliate-housekeeping.js --json

// Since Phase 1 Task 1 the API also runs this itself (`affiliate.promotePayable`
// in src/maintenance/index.js, at AFFILIATE_PROMOTE_AT_UTC — 02:00 by default —
// and every AFFILIATE_PROMOTE_INTERVAL_MS after). The Render cron is kept
// during the transition; the two overlapping is safe, because every promotion
// is a conditional update and every notification is keyed per commission.

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { HOUSEKEEPING_DEFAULT_LIMIT, runAffiliateHousekeeping } from '../src/maintenance/housekeeping.js';

/** Per-pass bound. The same default the service itself uses. */
export const DEFAULT_LIMIT = HOUSEKEEPING_DEFAULT_LIMIT;

/**
 * One housekeeping pass — the function the scheduler runs too.
 *
 * Opens no connection and closes none: the caller owns that lifecycle, which is
 * what lets the tests drive this against the suite's own database rather than
 * against a real one.
 *
 * It registers the domain event subscribers before it runs. This process never
 * loads `app.js`, and before it did this a commission reversed here told its
 * affiliate nothing; a commission that becomes payable now tells them so too.
 *
 * `holdDays` defaults to the CONFIGURED window rather than being hard-coded,
 * and is reported back in the result so a run's log records which window it
 * applied — beside `withheld`, the due commissions left APPROVED because their
 * order's reversal could not be confirmed first.
 */
export { runAffiliateHousekeeping };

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
    const result = await runAffiliateHousekeeping({ limit });

    // One JSON line, so a log collector can read a run without parsing prose.
    console.log(JSON.stringify(result));

    if (!argv.includes('--json')) {
      console.log(
        `  promoted ${result.promoted}/${result.examined} due ` +
          `under a ${result.holdDays}-day return window · withheld ${result.withheld}`,
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

// Importable by the tests without running or connecting to anything.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Affiliate housekeeping failed:', error.message);
    process.exit(1);
  });
}
