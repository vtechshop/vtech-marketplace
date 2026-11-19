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
 * The jobs, in the order they are started.
 *
 * Other sweeps exist in this codebase — referrals, sponsorships — and they are
 * not registered here. That is deliberate: each one
 * changes state customers can see, and each needs its own decision about
 * cadence and ownership. Adding one is a line in this table; adding one without
 * reading what it does is how a maintenance job becomes an incident.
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
    intervalMs: env.B2B_EXPIRY_SWEEP_INTERVAL_MS,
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
];

/** Live timers, by job name, so `stop()` can clear exactly what `start()` set. */
const timers = new Map();

/** Jobs currently mid-run, so a slow sweep is skipped rather than overlapped. */
const inFlight = new Set();

/**
 * Run one job, swallowing its failure into a log line.
 *
 * Never throws: this is called from a timer, and an unhandled rejection inside
 * a timer callback takes the process down with it.
 */
async function runJob(job) {
  if (inFlight.has(job.name)) {
    logger.debug('Maintenance job still running, skipping this tick', { job: job.name });
    return;
  }

  inFlight.add(job.name);
  const startedAt = Date.now();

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
    inFlight.delete(job.name);
  }
}

/**
 * Start the background sweeps.
 *
 * Safe to call twice: a second call with timers already running is ignored
 * rather than doubling the cadence.
 *
 * @returns {string[]} the names of the jobs that were started
 */
export function startMaintenance() {
  if (timers.size > 0) return [...timers.keys()];

  const started = [];

  for (const job of JOBS) {
    if (!job.intervalMs) {
      logger.info('Maintenance job disabled by configuration', { job: job.name });
      continue;
    }

    const timer = setInterval(() => {
      runJob(job);
    }, job.intervalMs);
    timer.unref();
    timers.set(job.name, timer);
    started.push(job.name);

    /**
     * One catch-up run shortly after boot, so attempts that expired while the
     * process was down are not left waiting a full interval — and so a restart
     * loop cannot sweep continuously. Scheduled, never awaited: startup must
     * not wait on maintenance.
     */
    const firstRun = setTimeout(() => {
      runJob(job);
    }, 5_000);
    firstRun.unref();
  }

  if (started.length > 0) {
    logger.info('Maintenance scheduler started', {
      jobs: started,
      intervalsMs: Object.fromEntries(
        JOBS.filter((job) => started.includes(job.name)).map((job) => [job.name, job.intervalMs]),
      ),
    });
  }

  return started;
}

/**
 * Stop the sweeps.
 *
 * Called before the HTTP server drains, so a sweep does not open a transaction
 * against a database that is about to close. A run already in flight is left to
 * finish — it is a single bounded batch inside a transaction, and the drain
 * window is longer than it needs.
 */
export function stopMaintenance() {
  for (const [name, timer] of timers) {
    clearInterval(timer);
    timers.delete(name);
  }

  /**
   * The overlap guard belongs to a running scheduler, so a stopped one leaves
   * none behind. Without this, a sweep that never settled — a wedged database
   * connection, say — would leave its name marked in flight for the life of
   * the process, and a scheduler started afterwards would skip that job for
   * ever while logging nothing louder than a debug line.
   */
  inFlight.clear();
}

/** For tests and diagnostics: which jobs are scheduled right now. */
export function scheduledJobs() {
  return [...timers.keys()];
}

export const __testing = Object.freeze({ JOBS, runJob, inFlight });
