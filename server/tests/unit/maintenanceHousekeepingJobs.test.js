import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  PHASE 1, TASK 1 — EVERY HOUSEKEEPING SWEEP IS ON THE API'S OWN SCHEDULER
 * ==========================================================================
 *
 * Six sweeps existed as idempotent service functions and ran only when
 * somebody happened to trigger them, or only from a Render cron:
 *
 *   settlement.release        — admin button / a seller opening their balance
 *   inventory.releaseExpired  — only when another retail order was placed
 *   ads.housekeeping          — a script nothing ran
 *   auctions.housekeeping     — a cron that registered no event subscribers
 *   affiliate.promotePayable  — the same, daily at 02:00 UTC
 *   affiliate.expireReferrals — never called
 *
 * This file is about WHEN they run — registration, intervals, the master
 * switch, the UTC clock, and the start/stop transitions. What one run does to
 * real records is `housekeepingJobs.api.test.js`. The original four jobs keep
 * their own suite, `maintenanceScheduler.test.js`.
 */

const overrides = {
  PAYMENT_SWEEP_INTERVAL_MS: 60_000,
  B2B_EXPIRY_SWEEP_INTERVAL_MS: 300_000,
  MONEY_RECONCILIATION_INTERVAL_MS: 900_000,
  NOTIFICATION_SWEEP_INTERVAL_MS: 120_000,
  isProduction: false,
  AI_REVIEW_PROVIDER: 'off',
  AI_REVIEW_INTERVAL_MS: 60_000,
  // The shipped defaults for the six new jobs.
  SETTLEMENT_RELEASE_INTERVAL_MS: 900_000,
  RESERVATION_RELEASE_INTERVAL_MS: 300_000,
  ADS_HOUSEKEEPING_INTERVAL_MS: 600_000,
  AUCTION_HOUSEKEEPING_INTERVAL_MS: 900_000,
  AFFILIATE_PROMOTE_INTERVAL_MS: 86_400_000,
  AFFILIATE_PROMOTE_AT_UTC: '02:00',
  REFERRAL_EXPIRY_INTERVAL_MS: 86_400_000,
  // The annual platform fee jobs, at their shipped defaults.
  PLATFORM_FEE_SWEEP_INTERVAL_MS: 300_000,
  PLATFORM_FEE_HOUSEKEEPING_INTERVAL_MS: 3_600_000,
};
const DEFAULTS = { ...overrides };

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  const live = { ...actual.default };
  for (const key of Object.keys(overrides)) {
    Object.defineProperty(live, key, { get: () => overrides[key], enumerable: true });
  }
  return { default: live, envSchema: actual.envSchema };
});

vi.mock('../../src/services/payment.service.js', () => ({
  paymentService: { expireStaleAttempts: vi.fn(async () => ({ expired: 0 })) },
}));
vi.mock('../../src/maintenance/b2bExpiry.js', () => ({
  runB2BExpiry: vi.fn(async () => ({ rfqs: { expired: 0 }, quotations: { expired: 0 } })),
}));
vi.mock('../../src/maintenance/moneyReconciliation.js', () => ({
  runMoneyReconciliation: vi.fn(async () => ({ repaired: 0 })),
  isInteresting: () => false,
}));
vi.mock('../../src/maintenance/notificationDeliveries.js', () => ({
  runNotificationDeliveries: vi.fn(async () => ({ claimed: 0 })),
  isInteresting: () => false,
}));
vi.mock('../../src/services/productAiReview.service.js', () => ({
  processDueReviews: vi.fn(async () => ({ claimed: 0 })),
  reconcilePendingReviews: vi.fn(async () => ({ queued: 0 })),
}));
vi.mock('../../src/maintenance/housekeeping.js', () => ({
  runSettlementRelease: vi.fn(async () => ({ released: 0, withheld: 0 })),
  runReservationRelease: vi.fn(async () => ({ released: 0 })),
  runAdsHousekeeping: vi.fn(async () => ({ activated: 0, ended: 0 })),
  runAuctionHousekeeping: vi.fn(async () => ({ awarded: 0 })),
  runAffiliateHousekeeping: vi.fn(async () => ({ promoted: 0, withheld: 0 })),
  runReferralExpiry: vi.fn(async () => ({ expired: 0 })),
}));
vi.mock('../../src/maintenance/platformFee.js', () => ({
  runPlatformFeeSweep: vi.fn(async () => ({ expired: 0, captured: 0 })),
  runPlatformFeeHousekeeping: vi.fn(async () => ({ reminders: 0, grace: 0, lapsed: 0 })),
}));

const housekeeping = await import('../../src/maintenance/housekeeping.js');
const { envSchema } = await import('../../src/config/env.js');

const ORIGINAL = [
  'payment.expireStaleAttempts',
  'b2b.expireRequestsAndQuotations',
  'money.reconcileOrderEffects',
  'notifications.deliver',
];

/** The six new jobs, their runner, the batch each asks for, and its interval key. */
const NEW_JOBS = [
  { name: 'settlement.release', runner: 'runSettlementRelease', args: { limit: 500 }, key: 'SETTLEMENT_RELEASE_INTERVAL_MS' },
  { name: 'inventory.releaseExpired', runner: 'runReservationRelease', args: { limit: 100 }, key: 'RESERVATION_RELEASE_INTERVAL_MS' },
  { name: 'ads.housekeeping', runner: 'runAdsHousekeeping', args: { limit: 200 }, key: 'ADS_HOUSEKEEPING_INTERVAL_MS' },
  { name: 'auctions.housekeeping', runner: 'runAuctionHousekeeping', args: { limit: 200 }, key: 'AUCTION_HOUSEKEEPING_INTERVAL_MS' },
  { name: 'affiliate.promotePayable', runner: 'runAffiliateHousekeeping', args: { limit: 200 }, key: 'AFFILIATE_PROMOTE_INTERVAL_MS', utc: true },
  { name: 'affiliate.expireReferrals', runner: 'runReferralExpiry', args: { limit: 200 }, key: 'REFERRAL_EXPIRY_INTERVAL_MS' },
];
const INTERVAL_JOBS = NEW_JOBS.filter((job) => !job.utc);
/** The annual platform fee jobs, registered after the six. Their own file mocks them. */
const FEE_JOBS = ['platformFee.expireStaleAttempts', 'platformFee.housekeeping'];
const runs = (runner) => housekeeping[runner].mock.calls.length;

/** A fresh scheduler module, built against the current overrides. */
let scheduler;
async function load() {
  vi.resetModules();
  scheduler = await import('../../src/maintenance/index.js');
  return scheduler;
}

beforeEach(async () => {
  Object.assign(overrides, DEFAULTS);
  // 01:00 UTC: an hour before the affiliate sweep's daily slot.
  vi.useFakeTimers({ now: new Date('2026-11-04T01:00:00.000Z') });
  for (const fn of Object.values(housekeeping)) {
    if (typeof fn?.mockClear === 'function') fn.mockClear();
  }
  await load();
});

afterEach(() => {
  scheduler?.stopMaintenance();
  vi.useRealTimers();
});

/* ========================================================================== */

describe('every required job is registered', () => {
  it('the original four and the six housekeeping jobs, with their shipped intervals', () => {
    const started = scheduler.startMaintenance();

    expect(started).toEqual([...ORIGINAL, ...NEW_JOBS.map((job) => job.name), ...FEE_JOBS]);
    const jobs = Object.fromEntries(scheduler.__testing.JOBS.map((job) => [job.name, job]));
    expect(jobs['settlement.release'].intervalMs).toBe(15 * 60_000);
    expect(jobs['inventory.releaseExpired'].intervalMs).toBe(5 * 60_000);
    expect(jobs['ads.housekeeping'].intervalMs).toBe(10 * 60_000);
    expect(jobs['auctions.housekeeping'].intervalMs).toBe(15 * 60_000);
    expect(jobs['affiliate.promotePayable'].intervalMs).toBe(24 * 60 * 60_000);
    expect(jobs['affiliate.promotePayable'].anchorUtc).toBe('02:00');
    expect(jobs['affiliate.expireReferrals'].intervalMs).toBe(24 * 60 * 60_000);
  });

  it('the AI review jobs join them when a provider is configured', async () => {
    overrides.AI_REVIEW_PROVIDER = 'mock';
    await load();
    expect(scheduler.startMaintenance()).toEqual(
      expect.arrayContaining(['products.aiReview', 'products.aiReviewReconcile', ...NEW_JOBS.map((job) => job.name)]),
    );
  });

  it.each(INTERVAL_JOBS)('$name runs once after boot, then every interval, with its bounded batch', async (job) => {
    scheduler.startMaintenance();
    expect(runs(job.runner)).toBe(0);

    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);
    expect(runs(job.runner)).toBe(1);
    expect(housekeeping[job.runner]).toHaveBeenLastCalledWith(job.args);

    await vi.advanceTimersByTimeAsync(overrides[job.key]);
    expect(runs(job.runner)).toBe(2);
    await vi.advanceTimersByTimeAsync(overrides[job.key]);
    expect(runs(job.runner), `${job.name} stopped repeating`).toBe(3);
  });
});

describe('each job has its own switch', () => {
  it.each(NEW_JOBS)('$name can be switched off on its own, leaving every other job running', async (job) => {
    overrides[job.key] = 0;
    await load();

    const started = scheduler.startMaintenance();
    expect(started).not.toContain(job.name);
    expect(started).toEqual([
      ...ORIGINAL,
      ...NEW_JOBS.filter((other) => other !== job).map((other) => other.name),
      ...FEE_JOBS,
    ]);

    await vi.advanceTimersByTimeAsync(25 * 60 * 60_000);
    expect(runs(job.runner), `${job.name} ran while switched off`).toBe(0);
    for (const other of NEW_JOBS.filter((entry) => entry !== job)) {
      expect(runs(other.runner), `${other.name} stopped because ${job.name} was switched off`).toBeGreaterThan(0);
    }
  });

  it.each(NEW_JOBS)('$name rejects an invalid interval at boot', (job) => {
    const field = envSchema.shape[job.key];
    expect(field.safeParse(-1).success).toBe(false);
    expect(field.safeParse(1.5).success).toBe(false);
    expect(field.safeParse('soon').success).toBe(false);
    expect(field.safeParse(10 * 86_400_000).success, 'longer than a day').toBe(false);
    expect(field.safeParse(0).success, '0 is the documented off').toBe(true);
    expect(field.safeParse(undefined).data, 'the default').toBe(DEFAULTS[job.key]);
  });

  it('the affiliate UTC slot must be a real HH:MM', () => {
    const field = envSchema.shape.AFFILIATE_PROMOTE_AT_UTC;
    for (const bad of ['2:00', '24:00', '02:60', '0200', 'two', '']) {
      expect(field.safeParse(bad).success, bad).toBe(false);
    }
    for (const good of ['00:00', '02:00', '23:59']) expect(field.safeParse(good).success, good).toBe(true);
    expect(field.safeParse(undefined).data).toBe('02:00');
  });
});

describe('the master switch', () => {
  it('PAYMENT_SWEEP_INTERVAL_MS=0 schedules nothing at all — the RFQ/quotation expiry job included', async () => {
    overrides.PAYMENT_SWEEP_INTERVAL_MS = 0;
    overrides.AI_REVIEW_PROVIDER = 'off';
    await load();
    const { runB2BExpiry } = await import('../../src/maintenance/b2bExpiry.js');
    const b2bBefore = runB2BExpiry.mock.calls.length;

    expect(scheduler.startMaintenance()).toEqual([]);
    expect(scheduler.scheduledJobs()).toEqual([]);

    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
    for (const job of NEW_JOBS) expect(runs(job.runner), job.name).toBe(0);
    expect(runB2BExpiry.mock.calls.length - b2bBefore, 'RFQ/quotation expiry ran with maintenance handed off').toBe(0);
  });

  it('underMasterSwitch: 0 wins over any interval; otherwise the interval stands', () => {
    expect(scheduler.underMasterSwitch(900_000, { PAYMENT_SWEEP_INTERVAL_MS: 0 })).toBe(0);
    expect(scheduler.underMasterSwitch(900_000, { PAYMENT_SWEEP_INTERVAL_MS: 60_000 })).toBe(900_000);
    expect(scheduler.underMasterSwitch(0, { PAYMENT_SWEEP_INTERVAL_MS: 60_000 })).toBe(0);
  });
});

describe('the affiliate sweep keeps the cron’s 02:00 UTC schedule', () => {
  const PROMOTE = 'runAffiliateHousekeeping';

  it('does not run at boot; runs at 02:00 UTC, and again at 02:00 the next day', async () => {
    scheduler.startMaintenance();
    expect(scheduler.nextRunTimes()['affiliate.promotePayable'].toISOString()).toBe('2026-11-04T02:00:00.000Z');

    // Boot catch-up passes for the interval jobs; not for this one.
    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);
    expect(runs(PROMOTE), 'a deploy became an extra promotion').toBe(0);

    await vi.advanceTimersByTimeAsync(60 * 60_000 - scheduler.BOOT_DELAY_MS - 1);
    expect(runs(PROMOTE)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs(PROMOTE), 'it did not run at 02:00').toBe(1);
    expect(housekeeping[PROMOTE]).toHaveBeenLastCalledWith({ limit: 200 });
    expect(scheduler.nextRunTimes()['affiliate.promotePayable'].toISOString()).toBe('2026-11-05T02:00:00.000Z');

    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(runs(PROMOTE), 'not daily').toBe(2);
  });

  it('booted after 02:00, it waits for tomorrow’s slot', async () => {
    vi.setSystemTime(new Date('2026-11-04T09:30:00.000Z'));
    scheduler.startMaintenance();
    expect(scheduler.nextRunTimes()['affiliate.promotePayable'].toISOString()).toBe('2026-11-05T02:00:00.000Z');

    await vi.advanceTimersByTimeAsync(16 * 60 * 60_000);
    expect(runs(PROMOTE)).toBe(0);
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(runs(PROMOTE)).toBe(1);
  });

  it('honours a configured slot', async () => {
    overrides.AFFILIATE_PROMOTE_AT_UTC = '04:15';
    await load();
    scheduler.startMaintenance();
    expect(scheduler.nextRunTimes()['affiliate.promotePayable'].toISOString()).toBe('2026-11-04T04:15:00.000Z');
  });

  it('nextAnchoredRunAt: the first slot strictly after now, before or after the anchor', () => {
    const day = 86_400_000;
    const at = (iso) => scheduler.nextAnchoredRunAt(new Date(iso), '02:00', day).toISOString();
    expect(at('2026-11-04T01:59:59.999Z')).toBe('2026-11-04T02:00:00.000Z');
    expect(at('2026-11-04T02:00:00.000Z')).toBe('2026-11-05T02:00:00.000Z');
    expect(at('2026-11-04T23:00:00.000Z')).toBe('2026-11-05T02:00:00.000Z');
    expect(at('2026-12-31T03:00:00.000Z')).toBe('2027-01-01T02:00:00.000Z');
    // A shorter cadence stays aligned to the anchor.
    expect(scheduler.nextAnchoredRunAt(new Date('2026-11-04T05:10:00Z'), '02:00', 3_600_000).toISOString()).toBe(
      '2026-11-04T06:00:00.000Z',
    );
  });
});

describe('start and stop transitions never run a job twice, or after stop', () => {
  it('a stop before the boot catch-up fires cancels it — nothing runs while the process drains', async () => {
    scheduler.startMaintenance();
    // Every interval job: the original four, five of the six (one is on a UTC
    // clock) and the two annual platform fee jobs.
    expect(scheduler.__testing.pendingFirstRuns.size).toBe(11);

    await vi.advanceTimersByTimeAsync(1_000);
    scheduler.stopMaintenance();
    expect(scheduler.__testing.pendingFirstRuns.size).toBe(0);
    expect(scheduler.scheduledJobs()).toEqual([]);

    await vi.advanceTimersByTimeAsync(3 * 24 * 60 * 60_000);
    for (const job of NEW_JOBS) expect(runs(job.runner), `${job.name} ran after stop`).toBe(0);
  });

  it('a tick from a stopped generation is ignored', async () => {
    scheduler.startMaintenance();
    const job = scheduler.__testing.JOBS.find((entry) => entry.name === 'settlement.release');
    scheduler.stopMaintenance();

    await scheduler.__testing.runJob(job, 1);
    expect(runs('runSettlementRelease')).toBe(0);
  });

  it('stop then start runs each job once after boot — no leftover timer from the first start', async () => {
    scheduler.startMaintenance();
    scheduler.stopMaintenance();
    scheduler.startMaintenance();

    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);
    for (const job of INTERVAL_JOBS) expect(runs(job.runner), job.name).toBe(1);
  });

  it('starting twice does not double any cadence', async () => {
    scheduler.startMaintenance();
    scheduler.startMaintenance();

    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS + overrides.RESERVATION_RELEASE_INTERVAL_MS);
    expect(runs('runReservationRelease')).toBe(2);
  });

  it('a slow run is never overlapped; a run finishing after a restart cannot release the newer run’s guard', async () => {
    let releaseFirst;
    let releaseSecond;
    housekeeping.runReservationRelease
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseSecond = resolve)));

    scheduler.startMaintenance();
    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS + overrides.RESERVATION_RELEASE_INTERVAL_MS * 3);
    expect(runs('runReservationRelease'), 'ticks piled onto a slow run').toBe(1);

    // A restart while the first run is still going.
    scheduler.stopMaintenance();
    scheduler.startMaintenance();
    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);
    expect(runs('runReservationRelease')).toBe(2);

    // The OLD run finishes: it must not clear the NEW run's mark.
    releaseFirst({ released: 0 });
    await vi.advanceTimersByTimeAsync(overrides.RESERVATION_RELEASE_INTERVAL_MS);
    expect(runs('runReservationRelease'), 'the new run was overlapped').toBe(2);

    releaseSecond({ released: 0 });
    await vi.advanceTimersByTimeAsync(overrides.RESERVATION_RELEASE_INTERVAL_MS);
    expect(runs('runReservationRelease')).toBe(3);
  });

  it('a run that throws does not stop its schedule, or the jobs beside it', async () => {
    housekeeping.runAuctionHousekeeping.mockRejectedValueOnce(new Error('database unavailable'));
    scheduler.startMaintenance();

    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);
    expect(runs('runAuctionHousekeeping')).toBe(1);
    expect(runs('runSettlementRelease')).toBe(1);

    await vi.advanceTimersByTimeAsync(overrides.AUCTION_HOUSEKEEPING_INTERVAL_MS);
    expect(runs('runAuctionHousekeeping'), 'one failure stopped the schedule').toBe(2);
  });
});

describe('graceful shutdown waits for a run in flight, but not for ever', () => {
  it('idle immediately when nothing is running', async () => {
    await expect(scheduler.waitForMaintenanceIdle(1_000)).resolves.toEqual({ idle: true, pending: 0 });
  });

  it('waits for the run to finish its batch', async () => {
    let finish;
    housekeeping.runSettlementRelease.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    scheduler.startMaintenance();
    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);

    scheduler.stopMaintenance();
    const idle = scheduler.waitForMaintenanceIdle(10_000);
    finish({ released: 3, withheld: 0 });
    await expect(idle).resolves.toEqual({ idle: true, pending: 0 });
  });

  it('gives up after its bound on a wedged run, and says how many are left', async () => {
    housekeeping.runSettlementRelease.mockImplementationOnce(() => new Promise(() => {}));
    scheduler.startMaintenance();
    await vi.advanceTimersByTimeAsync(scheduler.BOOT_DELAY_MS);

    scheduler.stopMaintenance();
    const idle = scheduler.waitForMaintenanceIdle(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(idle).resolves.toEqual({ idle: false, pending: 1 });
  });
});
