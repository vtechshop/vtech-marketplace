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
const overrides = { PAYMENT_SWEEP_INTERVAL_MS: 60_000 };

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
    },
  };
});

const { paymentService } = await import('../../src/services/payment.service.js');
const { startMaintenance, stopMaintenance, scheduledJobs } = await import(
  '../../src/maintenance/index.js'
);

const INTERVAL = overrides.PAYMENT_SWEEP_INTERVAL_MS;
/** The catch-up run scheduled shortly after boot, in `startMaintenance`. */
const BOOT_DELAY = 5_000;

const sweeps = () => paymentService.expireStaleAttempts.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  paymentService.expireStaleAttempts.mockReset();
  paymentService.expireStaleAttempts.mockResolvedValue({ expired: 0, examined: 0 });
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

    try {
      const disabled = await import('../../src/maintenance/index.js');
      expect(disabled.startMaintenance()).toEqual([]);
      expect(disabled.scheduledJobs()).toEqual([]);

      await vi.advanceTimersByTimeAsync(BOOT_DELAY + 60_000 * 3);
      expect(sweeps(), 'a disabled sweep still ran').toBe(0);

      disabled.stopMaintenance();
    } finally {
      overrides.PAYMENT_SWEEP_INTERVAL_MS = INTERVAL;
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

    expect(scheduledJobs()).toHaveLength(1);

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
