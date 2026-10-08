import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  THE SWEEPS RUN WITHOUT BEING ASKED
 * ==========================================================================
 *
 * `payment.service.js` has always known how to expire an abandoned attempt,
 * and `payment.api.test.js` has always proved that it does. What nothing
 * proved — and what was in fact false — is that anything ever CALLS it. The
 * function existed, the TTL was configured, `.env.example` described "the
 * sweep", and the only callers in the repository were tests. A customer's
 * attempt therefore sat PENDING for ever, holding its stock, while the payment
 * page polled a status that could never move.
 *
 * So these tests are about the caller, not the sweep: that a timer exists, that
 * it fires again and again with nobody watching, that a slow sweep is not
 * allowed to overlap itself, that a failing sweep does not take the process
 * down, and that shutdown stops it.
 *
 * The payment service is mocked here on purpose. This file is about WHEN the
 * sweep runs; `paymentExpiry.api.test.js` is about what it does to real
 * payments in a real database.
 */

vi.mock('../../src/services/payment.service.js', () => ({
  paymentService: {
    expireStaleAttempts: vi.fn(async () => ({ expired: 0, examined: 0 })),
  },
}));

/**
 * THE INTERVAL IS PINNED, NOT READ FROM THE DEVELOPER'S `.env`.
 *
 * It was read from the real configuration once, and this file duly went red on
 * a machine whose `.env` had the sweep switched off for an afternoon — seven
 * failures reporting a machine's settings rather than a defect in the code.
 *
 * A unit test that changes its mind when somebody edits their environment is
 * not testing the software. Everything else in `env` stays real; only this one
 * value is fixed, and `overrides` exists so the "switched off" case below can
 * re-import the module with a different one.
 */
const overrides = {
  PAYMENT_SWEEP_INTERVAL_MS: 60_000,
  B2B_EXPIRY_SWEEP_INTERVAL_MS: 300_000,
  MONEY_RECONCILIATION_INTERVAL_MS: 900_000,
};

/** The sweep itself has its own suite; here it is only a job on a timer. */
vi.mock('../../src/maintenance/moneyReconciliation.js', () => ({
  runMoneyReconciliation: vi.fn(async () => ({ examined: 0, repaired: 0, failed: 0, unrepaired: 0 })),
  isInteresting: (result) => (result?.repaired ?? 0) > 0 || (result?.failed ?? 0) > 0 || (result?.unrepaired ?? 0) > 0,
}));

/**
 * The second job: RFQs past their deadline and quotations past their validity.
 * Mocked for the same reason as the payment service — this file is about WHEN
 * it runs; `b2bExpiry.api.test.js` is about what it does to real records.
 */
vi.mock('../../src/maintenance/b2bExpiry.js', () => ({
  runB2BExpiry: vi.fn(async () => ({
    rfqs: { expired: 0, examined: 0 },
    quotations: { expired: 0, examined: 0 },
  })),
}));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  /**
   * A COPY with one live getter, not a Proxy over the original: `env` is frozen,
   * and a proxy may not report a value different from a frozen target's own
   * property — the engine throws rather than letting a test lie about it.
   */
  return {
    default: {
      ...actual.default,
      get PAYMENT_SWEEP_INTERVAL_MS() {
        return overrides.PAYMENT_SWEEP_INTERVAL_MS;
      },
      get B2B_EXPIRY_SWEEP_INTERVAL_MS() {
        return overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS;
      },
      get MONEY_RECONCILIATION_INTERVAL_MS() {
        return overrides.MONEY_RECONCILIATION_INTERVAL_MS;
      },
    },
  };
});

const { paymentService } = await import('../../src/services/payment.service.js');
const { runB2BExpiry } = await import('../../src/maintenance/b2bExpiry.js');
const { runMoneyReconciliation } = await import('../../src/maintenance/moneyReconciliation.js');
const { startMaintenance, stopMaintenance, scheduledJobs } = await import(
  '../../src/maintenance/index.js'
);

const INTERVAL = overrides.PAYMENT_SWEEP_INTERVAL_MS;
/** The catch-up run scheduled shortly after boot, in `startMaintenance`. */
const BOOT_DELAY = 5_000;

const sweeps = () => paymentService.expireStaleAttempts.mock.calls.length;

const B2B_JOB = 'b2b.expireRequestsAndQuotations';
const B2B_INTERVAL = overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS;
const NOTHING_DUE = { rfqs: { expired: 0, examined: 0 }, quotations: { expired: 0, examined: 0 } };
const b2bRuns = () => runB2BExpiry.mock.calls.length;

const MONEY_JOB = 'money.reconcileOrderEffects';
const MONEY_INTERVAL = overrides.MONEY_RECONCILIATION_INTERVAL_MS;
const NOTHING_TO_REPAIR = { examined: 0, repaired: 0, failed: 0, unrepaired: 0 };
const moneyRuns = () => runMoneyReconciliation.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  paymentService.expireStaleAttempts.mockReset();
  paymentService.expireStaleAttempts.mockResolvedValue({ expired: 0, examined: 0 });
  runB2BExpiry.mockReset();
  runB2BExpiry.mockResolvedValue(NOTHING_DUE);
  runMoneyReconciliation.mockReset();
  runMoneyReconciliation.mockResolvedValue(NOTHING_TO_REPAIR);
});

afterEach(() => {
  stopMaintenance();
  vi.useRealTimers();
});

describe('the maintenance scheduler', () => {
  it('registers the payment expiry sweep', () => {
    expect(scheduledJobs()).toEqual([]);

    const started = startMaintenance();

    expect(started).toContain('payment.expireStaleAttempts');
    expect(scheduledJobs()).toContain('payment.expireStaleAttempts');
  });

  it('schedules nothing when the sweep is switched off', async () => {
    /**
     * `PAYMENT_SWEEP_INTERVAL_MS=0` is the documented way to hand maintenance
     * to something outside this process — and it is not hypothetical: a machine
     * pointed at a shared cluster runs with exactly this setting so it cannot
     * write to somebody else's data. Switched off must mean no timer at all,
     * not a timer that fires and finds nothing to do.
     *
     * The interval is read when the jobs table is built, so this re-imports the
     * module rather than mutating a value that has already been read.
     */
    vi.resetModules();
    overrides.PAYMENT_SWEEP_INTERVAL_MS = 0;
    overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS = 0;

    try {
      const disabled = await import('../../src/maintenance/index.js');
      const b2b = await import('../../src/maintenance/b2bExpiry.js');
      expect(disabled.startMaintenance()).toEqual([]);
      expect(disabled.scheduledJobs()).toEqual([]);

      await vi.advanceTimersByTimeAsync(BOOT_DELAY + B2B_INTERVAL * 3);
      expect(sweeps(), 'a disabled sweep still ran').toBe(0);
      expect(b2b.runB2BExpiry.mock.calls.length, 'a disabled sweep still ran').toBe(0);

      disabled.stopMaintenance();
    } finally {
      overrides.PAYMENT_SWEEP_INTERVAL_MS = INTERVAL;
      overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS = B2B_INTERVAL;
      vi.resetModules();
    }
  });

  it('sweeps shortly after boot, and then on every interval, with nobody asking', async () => {
    startMaintenance();

    // Startup is not blocked: nothing has run yet.
    expect(sweeps()).toBe(0);

    // The catch-up run, for attempts that expired while the process was down.
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(sweeps()).toBe(1);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(sweeps()).toBe(2);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(sweeps(), 'the sweep stopped repeating').toBe(3);
  });

  it('skips a tick that arrives while the previous sweep is still running', async () => {
    let release;
    paymentService.expireStaleAttempts.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(sweeps()).toBe(1);

    // Three intervals pass while the first sweep is still working. A scheduler
    // that queued them would open four concurrent transaction sets against a
    // database that is evidently already struggling.
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(sweeps(), 'ticks piled up on top of a slow sweep').toBe(1);

    release({ expired: 0, examined: 0 });
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(sweeps(), 'the scheduler did not recover after the slow sweep finished').toBe(2);

    // That second sweep is still hanging when this test ends, deliberately.
    // `stopMaintenance` in afterEach clears the overlap guard, which is the
    // behaviour that stops one wedged sweep silencing the job for ever.
  });

  it('survives a sweep that throws, and tries again on the next tick', async () => {
    paymentService.expireStaleAttempts
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue({ expired: 0, examined: 0 });

    startMaintenance();

    // If the rejection escaped the timer callback, this would be an unhandled
    // rejection and the process would be gone.
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(sweeps()).toBe(1);

    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(sweeps(), 'one failed sweep stopped the schedule').toBe(2);
  });

  it('starting twice does not double the cadence', async () => {
    startMaintenance();
    startMaintenance();

    // One timer per job, however many times it is started.
    expect(scheduledJobs()).toEqual(['payment.expireStaleAttempts', B2B_JOB, MONEY_JOB]);

    await vi.advanceTimersByTimeAsync(BOOT_DELAY + INTERVAL);
    expect(sweeps(), 'a second start added a second timer').toBe(2);
  });

  it('stops when the process begins shutting down', async () => {
    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(sweeps()).toBe(1);

    stopMaintenance();
    expect(scheduledJobs()).toEqual([]);

    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(sweeps(), 'a sweep fired after shutdown began').toBe(1);
  });

  it('stopping without starting is not an error', () => {
    expect(() => stopMaintenance()).not.toThrow();
    expect(scheduledJobs()).toEqual([]);
  });
});

/**
 * RFQ and quotation expiry.
 *
 * `rfq.expireOverdue` and `quotation.expireLapsed` existed, were tested, and
 * were called by nothing: a request past its deadline went on reading
 * "waiting" and the notifications saying it had expired never fired. The job
 * below is the caller, and it is one job for both sweeps.
 */
describe('RFQ and quotation expiry is scheduled', () => {
  it('registers the job beside the payment sweep', () => {
    const started = startMaintenance();

    expect(started).toContain(B2B_JOB);
    expect(scheduledJobs()).toContain(B2B_JOB);
  });

  it('runs shortly after boot, and then on its own interval, with nobody asking', async () => {
    startMaintenance();
    expect(b2bRuns()).toBe(0);

    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(b2bRuns(), 'no catch-up run after boot').toBe(1);

    // Its own cadence, not the payment sweep's: a minute later it has not run again.
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(b2bRuns()).toBe(1);

    await vi.advanceTimersByTimeAsync(B2B_INTERVAL - INTERVAL);
    expect(b2bRuns()).toBe(2);

    await vi.advanceTimersByTimeAsync(B2B_INTERVAL);
    expect(b2bRuns(), 'the job stopped repeating').toBe(3);
  });

  it('asks for a bounded batch, and leaves the clock to the entry point', async () => {
    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);

    expect(runB2BExpiry).toHaveBeenCalledWith({ limit: 100 });
  });

  it('can be switched off on its own, leaving the payment sweep running', async () => {
    vi.resetModules();
    overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS = 0;

    try {
      const partial = await import('../../src/maintenance/index.js');
      const b2b = await import('../../src/maintenance/b2bExpiry.js');
      const payments = await import('../../src/services/payment.service.js');

      expect(partial.startMaintenance()).toEqual(['payment.expireStaleAttempts', MONEY_JOB]);

      await vi.advanceTimersByTimeAsync(BOOT_DELAY + B2B_INTERVAL * 2);
      expect(b2b.runB2BExpiry.mock.calls.length, 'a disabled job still ran').toBe(0);
      expect(payments.paymentService.expireStaleAttempts.mock.calls.length).toBeGreaterThan(0);

      partial.stopMaintenance();
    } finally {
      overrides.B2B_EXPIRY_SWEEP_INTERVAL_MS = B2B_INTERVAL;
      vi.resetModules();
    }
  });

  it('a run that throws does not stop the schedule, or the payment sweep beside it', async () => {
    runB2BExpiry.mockRejectedValueOnce(new Error('B2B expiry failed in rfq.expireOverdue')).mockResolvedValue(NOTHING_DUE);

    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(b2bRuns()).toBe(1);
    expect(sweeps()).toBe(1);

    await vi.advanceTimersByTimeAsync(B2B_INTERVAL);
    expect(b2bRuns(), 'one failed run stopped the schedule').toBe(2);
    expect(sweeps(), 'a failing job took the payment sweep with it').toBeGreaterThan(1);
  });

  it('skips a tick that arrives while the previous run is still working', async () => {
    let release;
    runB2BExpiry.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(b2bRuns()).toBe(1);

    await vi.advanceTimersByTimeAsync(B2B_INTERVAL * 3);
    expect(b2bRuns(), 'ticks piled up on top of a slow run').toBe(1);

    release(NOTHING_DUE);
    await vi.advanceTimersByTimeAsync(B2B_INTERVAL);
    expect(b2bRuns()).toBe(2);
  });

  it('stops with the scheduler', async () => {
    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(b2bRuns()).toBe(1);

    stopMaintenance();
    await vi.advanceTimersByTimeAsync(B2B_INTERVAL * 3);
    expect(b2bRuns(), 'the job fired after shutdown began').toBe(1);
  });
});

describe('the money reconciliation job', () => {
  it('is registered, runs once after boot and then on its own interval', async () => {
    expect(startMaintenance()).toContain(MONEY_JOB);
    expect(scheduledJobs()).toContain(MONEY_JOB);
    expect(moneyRuns()).toBe(0);

    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(moneyRuns()).toBe(1);

    await vi.advanceTimersByTimeAsync(MONEY_INTERVAL);
    expect(moneyRuns()).toBe(2);
  });

  it('leaves the batch, the window and the clock to the sweep', async () => {
    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);

    expect(runMoneyReconciliation).toHaveBeenCalledWith();
  });

  it('a run that throws does not stop it, or the jobs beside it', async () => {
    runMoneyReconciliation.mockRejectedValueOnce(new Error('database unavailable')).mockResolvedValue(NOTHING_TO_REPAIR);

    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY);
    expect(moneyRuns()).toBe(1);

    await vi.advanceTimersByTimeAsync(MONEY_INTERVAL);
    expect(moneyRuns(), 'one failed run stopped the schedule').toBe(2);
    expect(sweeps(), 'a failing job took the payment sweep with it').toBeGreaterThan(1);
    expect(b2bRuns()).toBeGreaterThan(1);
  });

  it('skips a tick that arrives while the previous run is still working', async () => {
    let release;
    runMoneyReconciliation.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    startMaintenance();
    await vi.advanceTimersByTimeAsync(BOOT_DELAY + MONEY_INTERVAL * 3);
    expect(moneyRuns(), 'runs piled up on top of a slow one').toBe(1);

    release(NOTHING_TO_REPAIR);
    await vi.advanceTimersByTimeAsync(MONEY_INTERVAL);
    expect(moneyRuns()).toBe(2);
  });

  it('is off wherever the payment sweep is off, whatever its own interval says', async () => {
    // A machine that set PAYMENT_SWEEP_INTERVAL_MS=0 so as not to write to a
    // shared database must not start writing money rows on a new default.
    vi.resetModules();
    overrides.PAYMENT_SWEEP_INTERVAL_MS = 0;

    try {
      const partial = await import('../../src/maintenance/index.js');
      const money = await import('../../src/maintenance/moneyReconciliation.js');

      expect(partial.startMaintenance()).toEqual([B2B_JOB]);

      await vi.advanceTimersByTimeAsync(BOOT_DELAY + MONEY_INTERVAL * 2);
      expect(money.runMoneyReconciliation.mock.calls.length, 'it ran with maintenance handed off').toBe(0);

      partial.stopMaintenance();
    } finally {
      overrides.PAYMENT_SWEEP_INTERVAL_MS = INTERVAL;
      vi.resetModules();
    }
  });

  it('can be switched off on its own, leaving the others running', async () => {
    vi.resetModules();
    overrides.MONEY_RECONCILIATION_INTERVAL_MS = 0;

    try {
      const partial = await import('../../src/maintenance/index.js');
      const money = await import('../../src/maintenance/moneyReconciliation.js');

      expect(partial.startMaintenance()).toEqual(['payment.expireStaleAttempts', B2B_JOB]);

      await vi.advanceTimersByTimeAsync(BOOT_DELAY + MONEY_INTERVAL * 2);
      expect(money.runMoneyReconciliation.mock.calls.length, 'a disabled job still ran').toBe(0);

      partial.stopMaintenance();
    } finally {
      overrides.MONEY_RECONCILIATION_INTERVAL_MS = MONEY_INTERVAL;
      vi.resetModules();
    }
  });
});
