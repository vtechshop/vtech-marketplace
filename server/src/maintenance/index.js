import env from '../config/env.js';
import logger from '../config/logger.js';
import { paymentService } from '../services/payment.service.js';
import { runB2BExpiry } from './b2bExpiry.js';
import { runMoneyReconciliation, isInteresting as moneyReconciliationChanged } from './moneyReconciliation.js';
import { processDueReviews, reconcilePendingReviews } from '../services/productAiReview.service.js';
import {
  runNotificationDeliveries,
  isInteresting as notificationDeliveriesChanged,
} from './notificationDeliveries.js';
import {
  runSettlementRelease,
  runReservationRelease,
  runAdsHousekeeping,
  runAuctionHousekeeping,
  runAffiliateHousekeeping,
  runReferralExpiry,
} from './housekeeping.js';
import { runPlatformFeeSweep, runPlatformFeeHousekeeping } from './platformFee.js';

/**
 * ==========================================================================
 *  PERIODIC MAINTENANCE
 * ==========================================================================
 *
 * WHAT THIS IS FOR
 * ----------------
 * Some state in this system changes because TIME PASSED, not because anybody
 * made a request. A payment attempt carries an `expiresAt`; when that moment
 * arrives, nothing in an HTTP handler is listening. Without something that
 * comes back on its own, the attempt stays PENDING for ever, its stock stays
 * reserved, and the payment page polls a status that will never move.
 *
 * `payment.service.js` has had `expireStaleAttempts()` all along, and
 * `.env.example` documents the TTL as the point "before the sweep fails it and
 * gives the stock back". The sweep was simply never called outside tests. This
 * module is the caller.
 *
 * WHY A TIMER, AND NOT A REQUEST HOOK
 * -----------------------------------
 * Expiring on "somebody opened the payment page" would work only for the
 * customer who stayed, which is exactly the customer whose attempt did not need
 * expiring. The abandoned tab — the case this exists for — has nobody left to
 * trigger it, and its stock is held until something sweeps.
 *
 * WHY IT LIVES IN `server.js` AND NOT IN `app.js`
 * -----------------------------------------------
 * `app.js` is imported by every integration test. A timer started there would
 * run sweeps underneath tests that are asserting on payment state, and would
 * keep test processes alive. The process entry point owns the process's
 * background work; the tests call `expireStaleAttempts()` directly.
 *
 * SAFETY PROPERTIES
 * -----------------
 *   · IDEMPOTENT — every sweep goes through `applyOutcome`, which re-reads the
 *     payment inside its transaction and returns `changed: false` if it is
 *     already terminal. Two instances sweeping the same attempt is a no-op for
 *     the second, so this needs no lock and no leader election.
 *   · NON-OVERLAPPING — a tick that arrives while the previous one is still
 *     working is skipped rather than queued. A slow database must not turn a
 *     one-minute timer into a growing pile of concurrent transactions.
 *   · CANNOT KILL THE PROCESS — a failed sweep is logged and the timer lives
 *     on. Maintenance failing is not a reason to stop serving customers.
 *   · DOES NOT BLOCK STARTUP — the first run is scheduled, not awaited.
 *   · UNREFERENCED — the timer never holds the process open by itself; the HTTP
 *     server decides how long this process lives.
 */

/** The notification job's cadence in production when nothing is configured. */
export const DEFAULT_NOTIFICATION_SWEEP_INTERVAL_MS = 60_000;

/**
 * How often email and push delivery runs, from configuration. In order:
 *
 *   1. `PAYMENT_SWEEP_INTERVAL_MS=0`             -> off (maintenance handed off)
 *   2. `NOTIFICATION_SWEEP_INTERVAL_MS` is set   -> that value; `0` is off
 *   3. unset, in production                      -> one minute
 *   4. unset, anywhere else                      -> off
 *
 * Rule 4 is the safety: a developer's machine pointed at a shared database
 * would otherwise claim that database's deliveries and mark them sent through
 * the mock provider, and the real recipients would never get them. Outside
 * production the job runs only when someone asked for it.
 */
export function notificationSweepIntervalMs({
  PAYMENT_SWEEP_INTERVAL_MS,
  NOTIFICATION_SWEEP_INTERVAL_MS,
  isProduction,
}) {
  if (PAYMENT_SWEEP_INTERVAL_MS === 0) return 0;
  if (NOTIFICATION_SWEEP_INTERVAL_MS !== undefined && NOTIFICATION_SWEEP_INTERVAL_MS !== null) {
    return NOTIFICATION_SWEEP_INTERVAL_MS;
  }
  return isProduction ? DEFAULT_NOTIFICATION_SWEEP_INTERVAL_MS : 0;
}

/**
 * THE MASTER SWITCH. `PAYMENT_SWEEP_INTERVAL_MS=0` is how a machine says
 * "maintenance is not mine to run" — a developer's laptop pointed at a shared
 * cluster sets it so it cannot write to somebody else's data. Every job that
 * writes state follows it, whatever its own interval says; its own interval
 * set to `0` turns just that job off.
 */
export function underMasterSwitch(intervalMs, { PAYMENT_SWEEP_INTERVAL_MS = env.PAYMENT_SWEEP_INTERVAL_MS } = {}) {
  return PAYMENT_SWEEP_INTERVAL_MS === 0 ? 0 : intervalMs;
}

/** Delay before each interval job's one catch-up run after boot. */
export const BOOT_DELAY_MS = 5_000;

/**
 * When a job on a UTC clock next runs: the first slot after `now` among
 * `HH:MM` today plus any whole number of intervals (before or after).
 *
 * Daily at 02:00 is `('02:00', 86_400_000)`; hourly on the hour from 02:00
 * would be `('02:00', 3_600_000)`. The slot is recomputed from the real clock
 * after every run, so the schedule never drifts the way a chained interval
 * would.
 */
export function nextAnchoredRunAt(now, atUtc, intervalMs) {
  const [hours, minutes] = String(atUtc).split(':').map(Number);
  const at = now instanceof Date ? now : new Date(now);
  const anchor = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), hours, minutes, 0, 0);
  const steps = Math.floor((at.getTime() - anchor) / intervalMs) + 1;
  return new Date(anchor + steps * intervalMs);
}

/** Any count in a result object above zero — "this run changed something". */
const anyAbove = (result, keys) => keys.some((key) => (result?.[key] ?? 0) > 0);

/**
 * The jobs, in the order they are started.
 *
 * Every sweep here is an existing, idempotent service function: a conditional
 * update, a transaction that re-reads what it claims, or a unique index under
 * every effect. That is what makes this safe without a lock, on one instance or
 * several, and while a Render cron runs the same function beside it.
 *
 * Adding one is a line in this table; adding one without reading what it does
 * is how a maintenance job becomes an incident.
 */
const JOBS = [
  {
    name: 'payment.expireStaleAttempts',
    intervalMs: env.PAYMENT_SWEEP_INTERVAL_MS,
    /**
     * A bounded batch, because an unbounded one is a transaction storm waiting
     * for the day a provider outage leaves ten thousand attempts open. If more
     * than this are due, the next tick takes the next batch.
     */
    run: () => paymentService.expireStaleAttempts({ limit: 50 }),
    /** Only worth a log line when it actually changed something. */
    // Captures the gateway confirmed, and attempts left open because it could
    // not say, are as worth a line as expiries.
    interesting: (result) => result?.expired > 0 || result?.captured > 0 || result?.deferred > 0,
  },
  {
    /**
     * RFQs past their deadline and quotations past their validity.
     *
     * One job for both, because they are one decision: the same cadence, the
     * same owner, and a reader of a request expects its quotations to be judged
     * by the same clock. Both sweeps are conditional writes with keyed
     * notifications, so a second instance running this finds nothing to do.
     */
    name: 'b2b.expireRequestsAndQuotations',
    /**
     * Under the master switch, like every other job that writes. It was the one
     * exception: a machine that set `PAYMENT_SWEEP_INTERVAL_MS=0` to stay off a
     * shared database still expired that database's RFQs and quotations and
     * told their buyers and suppliers so.
     */
    intervalMs: underMasterSwitch(env.B2B_EXPIRY_SWEEP_INTERVAL_MS),
    run: () => runB2BExpiry({ limit: 100 }),
    interesting: (result) => result?.rfqs?.expired > 0 || result?.quotations?.expired > 0,
  },
  {
    /**
     * Commission and settlement that a lost order event should have written.
     *
     * Those are written by in-process subscribers after the order's own commit,
     * so a crash or a handler error in between leaves an order paid, delivered
     * or refunded with no money following from it. This asks the same
     * idempotent services again, for a bounded batch of recent orders. A second
     * instance running it finds the unique indexes already satisfied and writes
     * nothing — see moneyReconciliation.js.
     */
    name: 'money.reconcileOrderEffects',
    /**
     * OFF WHEREVER THE PAYMENT SWEEP IS OFF.
     *
     * `PAYMENT_SWEEP_INTERVAL_MS=0` is how a machine says "maintenance is not
     * mine to run" — a developer's laptop pointed at a shared cluster sets it so
     * that it cannot write to somebody else's data. That setting predates this
     * job, and this job writes commission and ledger rows. Such a machine must
     * not start doing so merely because a new default arrived, so it follows
     * the older switch as well as its own.
     */
    intervalMs: env.PAYMENT_SWEEP_INTERVAL_MS === 0 ? 0 : env.MONEY_RECONCILIATION_INTERVAL_MS,
    run: () => runMoneyReconciliation(),
    interesting: moneyReconciliationChanged,
  },
  {
    /**
     * Email and push: send what is due, and return deliveries a crashed worker
     * left mid-send to a retryable state. Without a caller no email or push is
     * ever sent — the rows sit PENDING and nothing errors. Safe from two
     * instances: each delivery is claimed with one conditional update and
     * retried under the same provider idempotency key. See
     * notificationDeliveries.js.
     *
     * ON BY DEFAULT ONLY IN PRODUCTION, and off wherever the payment sweep is
     * off, like the money job. See notificationSweepIntervalMs above.
     */
    name: 'notifications.deliver',
    intervalMs: notificationSweepIntervalMs(env),
    run: () => runNotificationDeliveries(),
    interesting: notificationDeliveriesChanged,
  },
  /**
   * Seller product AI reviews: advisory results for administrators. Only
   * scheduled when a provider is configured (`AI_REVIEW_PROVIDER` is not
   * `off`). It writes reviews and nothing else — never a product's status.
   */
  {
    name: 'products.aiReview',
    intervalMs: env.AI_REVIEW_PROVIDER && env.AI_REVIEW_PROVIDER !== 'off' ? env.AI_REVIEW_INTERVAL_MS : 0,
    run: () => processDueReviews({ limit: 10 }),
    interesting: (result) => result?.claimed > 0,
  },
  /**
   * Every product awaiting review gets a review of its CURRENT content — one
   * submitted while reviews were off, or reviewed only in an older version.
   * At most 25 products looked at per run, carrying on where the last run
   * stopped; a product already reviewed for its current content is left
   * alone. It queues reviews and nothing else.
   */
  {
    name: 'products.aiReviewReconcile',
    intervalMs: env.AI_REVIEW_PROVIDER && env.AI_REVIEW_PROVIDER !== 'off' ? env.AI_REVIEW_INTERVAL_MS : 0,
    run: () => reconcilePendingReviews({ limit: 25 }),
    interesting: (result) => result?.queued > 0,
  },

  /* ------------------------------------------------------------------------ *
   * Phase 1, Task 1 — sweeps that ran only when somebody happened to trigger
   * them, or only from a Render cron that registered no event subscribers.
   * ------------------------------------------------------------------------ */

  {
    /**
     * Seller earnings past their hold window: HELD -> PAYABLE.
     *
     * Ran only when an admin pressed "sweep", a seller opened their balance, or
     * a seller requested a payout — so admin totals and "your earnings are
     * available" stayed stale until somebody looked. Each entry is claimed with
     * a conditional update inside its own transaction together with its balance
     * delta, so a concurrent sweep (the admin button, a seller's page) promotes
     * every entry once; the next run takes whatever a crash left HELD.
     */
    name: 'settlement.release',
    intervalMs: underMasterSwitch(env.SETTLEMENT_RELEASE_INTERVAL_MS),
    run: () => runSettlementRelease({ limit: 500 }),
    interesting: (result) => anyAbove(result, ['released', 'withheld']),
  },
  {
    /**
     * Stock holds past their expiry, back on the shelf.
     *
     * Ran only when another retail order was placed, twenty at a time, so on a
     * quiet day a hold nobody paid for — including a wholesale acceptance hold —
     * kept its units off sale. Each release is its own transaction that re-reads
     * the hold first; paying later takes the stock again through the same guard
     * as placement.
     */
    name: 'inventory.releaseExpired',
    intervalMs: underMasterSwitch(env.RESERVATION_RELEASE_INTERVAL_MS),
    run: () => runReservationRelease({ limit: 100 }),
    interesting: (result) => anyAbove(result, ['released']),
  },
  {
    /**
     * Sponsored-ad campaigns: start what is due, end what has elapsed.
     *
     * Serving and charging re-check the clock themselves, so this keeps the
     * REPORTED status honest and tells a seller their campaign ended. Both
     * passes are conditional updates; a campaign is ended once, and the
     * notification is keyed per campaign.
     */
    name: 'ads.housekeeping',
    intervalMs: underMasterSwitch(env.ADS_HOUSEKEEPING_INTERVAL_MS),
    run: () => runAdsHousekeeping({ limit: 200 }),
    interesting: (result) => anyAbove(result, ['activated', 'ended']),
  },
  {
    /**
     * Sponsored-space auctions and bookings: generate, open, remind, close,
     * award, remind the winner, expire an unpaid award, go live, end.
     *
     * Ran only from a Render cron that never registered event subscribers, so
     * none of its notifications was ever created. Here, in the API, they are.
     * Every transition is conditional, award and release are transactional, and
     * a second booking for one award is refused by a unique index.
     */
    name: 'auctions.housekeeping',
    intervalMs: underMasterSwitch(env.AUCTION_HOUSEKEEPING_INTERVAL_MS),
    run: () => runAuctionHousekeeping({ limit: 200 }),
    interesting: (result) =>
      anyAbove(result, [
        'generated',
        'opened',
        'closingSoon',
        'closed',
        'awarded',
        'unsold',
        'paymentReminders',
        'expiredUnpaid',
        'reAwarded',
        'wentLive',
        'retired',
      ]),
  },
  {
    /**
     * Affiliate commissions past their return window: APPROVED -> PAYABLE.
     *
     * ON A UTC CLOCK, not from boot: at AFFILIATE_PROMOTE_AT_UTC (02:00 by
     * default) and every AFFILIATE_PROMOTE_INTERVAL_MS (a day by default) after
     * it — the Render cron's own schedule, so nothing an affiliate sees changes.
     * No catch-up run at boot either: a deploy at noon must not become a second
     * promotion that day. The cron stays during the transition; both running at
     * 02:00 is safe, because each promotion is a conditional update and each
     * notification is keyed per commission.
     */
    name: 'affiliate.promotePayable',
    intervalMs: underMasterSwitch(env.AFFILIATE_PROMOTE_INTERVAL_MS),
    anchorUtc: env.AFFILIATE_PROMOTE_AT_UTC,
    run: () => runAffiliateHousekeeping({ limit: 200 }),
    interesting: (result) => anyAbove(result, ['promoted', 'withheld']),
  },
  {
    /**
     * Referrals whose attribution window has closed: ACTIVE -> EXPIRED.
     *
     * Housekeeping only — attribution already ignores an expired window when it
     * reads one — so daily is plenty. One bounded, conditional update.
     */
    name: 'affiliate.expireReferrals',
    intervalMs: underMasterSwitch(env.REFERRAL_EXPIRY_INTERVAL_MS),
    run: () => runReferralExpiry({ limit: 200 }),
    interesting: (result) => anyAbove(result, ['expired']),
  },
  {
    /**
     * Annual platform fee attempts left open: the gateway is asked first, a
     * capture it reports is applied, the rest are closed. Its own interval,
     * under the payment master switch like every money job.
     */
    name: 'platformFee.expireStaleAttempts',
    intervalMs: underMasterSwitch(env.PLATFORM_FEE_SWEEP_INTERVAL_MS),
    run: () => runPlatformFeeSweep({ limit: 50 }),
    interesting: (result) => anyAbove(result, ['expired', 'captured', 'lateCaptured', 'duplicatesRefunded']),
  },
  {
    /** 30/7/1-day reminders, grace and lapse notices. Nothing while the switch is off. */
    name: 'platformFee.housekeeping',
    intervalMs: underMasterSwitch(env.PLATFORM_FEE_HOUSEKEEPING_INTERVAL_MS),
    run: () => runPlatformFeeHousekeeping({ batchSize: 500 }),
    interesting: (result) => anyAbove(result, ['reminders', 'grace', 'lapsed']),
  },
];

/**
 * Live schedules, by job name, so `stop()` can clear exactly what `start()` set.
 * An interval job holds its `setInterval`; a job on a UTC clock holds the
 * one-shot timeout for its next slot (replaced after every run).
 */
const timers = new Map();

/**
 * The boot catch-up runs not yet fired. Tracked so `stop()` can cancel them: a
 * process shutting down within five seconds of starting must not begin a sweep
 * while it drains.
 */
const pendingFirstRuns = new Set();

/**
 * Jobs currently mid-run, so a slow sweep is skipped rather than overlapped.
 * Maps the job name to the run that holds it, so a run finishing late can only
 * ever release its OWN mark — never one a later run has taken since.
 */
const inFlight = new Map();

/** Every run still settling, kept across `stop()` so shutdown can wait for it. */
const settling = new Set();

/**
 * Bumped by every start and stop. A timer callback carries the generation it
 * was created in and does nothing if the scheduler has moved on since — so no
 * callback that slipped past a `clearTimeout` can start a sweep on a stopped
 * scheduler, or on a newer one that did not schedule it.
 */
let generation = 0;
let running = false;

/**
 * Run one job, swallowing its failure into a log line.
 *
 * Never throws: this is called from a timer, and an unhandled rejection inside
 * a timer callback takes the process down with it.
 */
async function runJob(job, runGeneration = generation) {
  if (!running || runGeneration !== generation) {
    logger.debug('Maintenance tick from a stopped scheduler ignored', { job: job.name });
    return;
  }

  if (inFlight.has(job.name)) {
    logger.debug('Maintenance job still running, skipping this tick', { job: job.name });
    return;
  }

  const mark = Symbol(job.name);
  inFlight.set(job.name, mark);
  const startedAt = Date.now();

  const work = (async () => {
    try {
      const result = await job.run();
      if (job.interesting?.(result)) {
        logger.info('Maintenance job made a change', {
          job: job.name,
          durationMs: Date.now() - startedAt,
          ...result,
        });
      }
    } catch (error) {
      // The message only. A sweep failure is usually a database error, and those
      // carry connection strings in some drivers.
      logger.error('Maintenance job failed', {
        job: job.name,
        durationMs: Date.now() - startedAt,
        message: error?.message ?? String(error),
      });
    } finally {
      if (inFlight.get(job.name) === mark) inFlight.delete(job.name);
    }
  })();

  settling.add(work);
  try {
    await work;
  } finally {
    settling.delete(work);
  }
}

/** Schedule a UTC-clock job's next slot, and the one after that from inside it. */
function scheduleAnchored(job, runGeneration) {
  const nextRunAt = nextAnchoredRunAt(new Date(), job.anchorUtc, job.intervalMs);
  const timeout = setTimeout(() => {
    if (!running || runGeneration !== generation) return;
    // The next slot first, then this run: a slow or wedged run must not cost
    // the schedule its future, and the overlap guard skips the next slot if
    // this one is somehow still going.
    scheduleAnchored(job, runGeneration);
    runJob(job, runGeneration);
  }, Math.max(0, nextRunAt.getTime() - Date.now()));
  timeout.unref();
  timers.set(job.name, { kind: 'anchored', handle: timeout, nextRunAt });
}

/**
 * Start the background sweeps.
 *
 * Safe to call twice: a second call while running is ignored rather than
 * doubling the cadence.
 *
 * @returns {string[]} the names of the jobs that were started
 */
export function startMaintenance() {
  if (running) return [...timers.keys()];
  running = true;
  generation += 1;
  const runGeneration = generation;

  const started = [];

  for (const job of JOBS) {
    if (!job.intervalMs) {
      logger.info('Maintenance job disabled by configuration', { job: job.name });
      continue;
    }

    started.push(job.name);

    if (job.anchorUtc) {
      scheduleAnchored(job, runGeneration);
      continue;
    }

    const timer = setInterval(() => {
      runJob(job, runGeneration);
    }, job.intervalMs);
    timer.unref();
    timers.set(job.name, { kind: 'interval', handle: timer });

    /**
     * One catch-up run shortly after boot, so attempts that expired while the
     * process was down are not left waiting a full interval — and so a restart
     * loop cannot sweep continuously. Scheduled, never awaited: startup must
     * not wait on maintenance. Tracked, so a stop before it fires cancels it.
     */
    const firstRun = setTimeout(() => {
      pendingFirstRuns.delete(firstRun);
      runJob(job, runGeneration);
    }, BOOT_DELAY_MS);
    firstRun.unref();
    pendingFirstRuns.add(firstRun);
  }

  if (started.length > 0) {
    const scheduled = JOBS.filter((job) => started.includes(job.name));
    logger.info('Maintenance scheduler started', {
      jobs: started,
      intervalsMs: Object.fromEntries(scheduled.map((job) => [job.name, job.intervalMs])),
      utcClock: Object.fromEntries(
        scheduled
          .filter((job) => job.anchorUtc)
          .map((job) => [job.name, { at: job.anchorUtc, nextRunAt: timers.get(job.name)?.nextRunAt }]),
      ),
    });
  }

  return started;
}

/**
 * Stop the sweeps.
 *
 * Called before the HTTP server drains, so no new sweep opens a transaction
 * against a database that is about to close. Every interval, every UTC-clock
 * slot and every boot catch-up run not yet fired is cancelled, and any timer
 * callback already queued finds the scheduler stopped and does nothing. A run
 * already in flight is left to finish — `waitForMaintenanceIdle` is how
 * shutdown waits for it before closing the database.
 */
export function stopMaintenance() {
  running = false;
  generation += 1;

  for (const [name, timer] of timers) {
    if (timer.kind === 'interval') clearInterval(timer.handle);
    else clearTimeout(timer.handle);
    timers.delete(name);
  }

  for (const firstRun of pendingFirstRuns) clearTimeout(firstRun);
  pendingFirstRuns.clear();

  /**
   * The overlap guard belongs to a running scheduler, so a stopped one leaves
   * none behind. Without this, a sweep that never settled — a wedged database
   * connection, say — would leave its name marked in flight for the life of
   * the process, and a scheduler started afterwards would skip that job for
   * ever while logging nothing louder than a debug line. A run that does finish
   * later releases only its own mark (see `runJob`).
   */
  inFlight.clear();
}

/**
 * Wait, at most `timeoutMs`, for runs already in flight to settle.
 *
 * Shutdown calls this after `stopMaintenance` and before closing the database,
 * so a sweep mid-batch finishes its current transaction rather than having the
 * connection pulled from under it. Bounded, because a wedged run must never
 * hold a deploy hostage; every sweep is idempotent, so one cut short is simply
 * picked up again by the next process.
 *
 * @returns {Promise<{ idle: boolean, pending: number }>}
 */
export async function waitForMaintenanceIdle(timeoutMs = 10_000) {
  if (settling.size === 0) return { idle: true, pending: 0 };

  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
  });
  const idle = await Promise.race([Promise.allSettled([...settling]).then(() => true), timedOut]);
  clearTimeout(timer);

  return { idle, pending: idle ? 0 : settling.size };
}

/** For tests and diagnostics: which jobs are scheduled right now. */
export function scheduledJobs() {
  return [...timers.keys()];
}

/** For diagnostics: the next slot of each job on a UTC clock. */
export function nextRunTimes() {
  return Object.fromEntries(
    [...timers.entries()]
      .filter(([, timer]) => timer.kind === 'anchored')
      .map(([name, timer]) => [name, timer.nextRunAt]),
  );
}

export const __testing = Object.freeze({ JOBS, runJob, inFlight, pendingFirstRuns, settling });
