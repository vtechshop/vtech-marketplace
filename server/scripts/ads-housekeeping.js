/**
 * Sponsored-ads housekeeping: promote campaigns whose start has arrived, retire
 * those whose schedule has elapsed.
 *
 *   node scripts/ads-housekeeping.js              one pass, default bound
 *   node scripts/ads-housekeeping.js --limit=50   bound the work per pass
 *   node scripts/ads-housekeeping.js --json       the JSON line only
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * `sponsorship.service.js` has exported `activateDue()` and `expireElapsed()`
 * since Phase I and nothing has ever called them.
 *
 * Neither is load-bearing for serving or for money. `adServing` selects on
 * `{ status: { $in: [ACTIVE, APPROVED] }, startAt: { $lte: now }, endAt: { $gt: now } }`
 * and re-checks the clock on every selection, so a campaign begins serving the
 * moment its window opens and stops the moment it closes, swept or not. The
 * charge path applies the same test before it touches a budget.
 *
 * What drifts without these is the REPORTED status: a finished campaign keeps
 * showing as approved or active in the seller's console and in its own report,
 * and a status nobody can trust is worse than no status at all.
 *
 * ---------------------------------------------------------------------------
 * WHY A SCRIPT RATHER THAN A ROUTE
 * ---------------------------------------------------------------------------
 * The comparable sweeps hang off the admin module — `POST /admin/settlements/sweep`
 * and `POST /admin/notification-deliveries/process`. That module belongs to the
 * Super Admin lane. This is a sponsored-ads concern, so it ships as an
 * operations script beside `seed-demo.js` and `repair-legacy-vendor-roles.js`,
 * driven by the same cron that drives the others:
 *
 * The crontab entry is written below the header, where a five-minute schedule
 * can be spelled properly without ending this comment early.
 *
 * ORDER MATTERS, mildly. Activation runs first, so a campaign that fell due
 * during this interval is reported ACTIVE before anything reads it; expiry then
 * retires whatever the clock has passed. The two cannot fight over the same
 * campaign — `activateDue` requires `endAt` in the future and `expireElapsed`
 * requires it in the past.
 *
 * Both are idempotent and both bound their own work, so a missed run costs
 * nothing except a late status, and two overlapping runs cost nothing at all.
 */

// Scheduled since Phase 1 Task 1 by the API itself (`ads.housekeeping` in
// src/maintenance/index.js, every ADS_HOUSEKEEPING_INTERVAL_MS). This script is
// for a manual or emergency pass:   npm run housekeeping:ads
// Overlapping the scheduler is safe — both passes are conditional and keyed.

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { HOUSEKEEPING_DEFAULT_LIMIT, runAdsHousekeeping } from '../src/maintenance/housekeeping.js';

/** Per-pass bound. The same default the service itself uses. */
export const DEFAULT_LIMIT = HOUSEKEEPING_DEFAULT_LIMIT;

/**
 * One housekeeping pass — the same function the scheduler runs, so a manual
 * run and a scheduled run cannot drift apart. It registers the domain event
 * subscribers first, so a campaign this pass ends still tells its seller.
 *
 * Opens no connection and closes none: the caller owns that lifecycle, which is
 * what lets the tests drive this against the suite's own database.
 */
export { runAdsHousekeeping };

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
    const result = await runAdsHousekeeping({ limit });

    // One JSON line, so a log collector can read a run without parsing prose.
    console.log(JSON.stringify(result));

    if (!argv.includes('--json')) {
      console.log(
        `  activated ${result.activated}/${result.activationExamined} due · ` +
          `ended ${result.ended}/${result.expiryExamined} elapsed`,
      );
    }
  } finally {
    await disconnectDatabase();
  }
}

// Importable by the tests without touching a database.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Sponsored-ads housekeeping failed:', error.message);
    process.exit(1);
  });
}
