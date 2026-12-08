import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  THE DELIVERY JOB'S OWN CONTRACT
 * ==========================================================================
 *
 * What `runNotificationDeliveries` promises the scheduler, independent of any
 * database: recovery runs before sending; a failed recovery never stops the
 * sending, and is still reported; a failed send is never swallowed. What the
 * two service calls DO is `notificationDeliverySchedule.api.test.js`'s
 * business, against a real database.
 */

const calls = vi.hoisted(() => []);

vi.mock('../../src/services/notificationDelivery.service.js', () => ({
  notificationDeliveryService: {
    recoverStale: vi.fn(async (args) => {
      calls.push(['recoverStale', args]);
      return { recovered: 0, examined: 0 };
    }),
    processDue: vi.fn(async (args) => {
      calls.push(['processDue', args]);
      return { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, skipped: 0 };
    }),
  },
}));

const { notificationDeliveryService } = await import('../../src/services/notificationDelivery.service.js');
const { runNotificationDeliveries, isInteresting, DEFAULT_LIMIT, DEFAULT_RECOVER_LIMIT } = await import(
  '../../src/maintenance/notificationDeliveries.js'
);

const NOTHING = { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, skipped: 0 };

beforeEach(() => {
  calls.length = 0;
  notificationDeliveryService.recoverStale.mockClear();
  notificationDeliveryService.processDue.mockClear();
});

describe('runNotificationDeliveries', () => {
  it('recovers stale deliveries first, then sends, on one clock and bounded batches', async () => {
    const now = new Date('2026-10-28T10:00:00Z');
    await runNotificationDeliveries({ now });

    expect(calls.map(([name]) => name)).toEqual(['recoverStale', 'processDue']);
    expect(calls[0][1]).toEqual({ now, limit: DEFAULT_RECOVER_LIMIT });
    expect(calls[1][1]).toEqual({ now, limit: DEFAULT_LIMIT });
  });

  it('reports what it recovered beside what it sent', async () => {
    notificationDeliveryService.recoverStale.mockResolvedValueOnce({ recovered: 2, examined: 2 });
    notificationDeliveryService.processDue.mockResolvedValueOnce({ ...NOTHING, claimed: 3, sent: 2, retrying: 1 });

    expect(await runNotificationDeliveries()).toEqual({
      recovered: 2,
      claimed: 3,
      sent: 2,
      retrying: 1,
      failed: 0,
      unknown: 0,
      skipped: 0,
    });
  });

  it('still sends when recovery fails, and then reports the recovery failure', async () => {
    notificationDeliveryService.recoverStale.mockRejectedValueOnce(new Error('database unavailable'));
    notificationDeliveryService.processDue.mockResolvedValueOnce({ ...NOTHING, claimed: 1, sent: 1 });

    const failure = await runNotificationDeliveries().catch((error) => error);

    expect(notificationDeliveryService.processDue, 'a recovery failure stopped the sending').toHaveBeenCalledTimes(1);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/recovery failed: database unavailable/);
    // What did happen is kept on the error, for the log line.
    expect(failure.result).toMatchObject({ recovered: 0, claimed: 1, sent: 1 });
  });

  it('does not swallow a sending failure', async () => {
    notificationDeliveryService.processDue.mockRejectedValueOnce(new Error('connection reset'));

    await expect(runNotificationDeliveries()).rejects.toThrow('connection reset');
  });
});

describe('isInteresting', () => {
  it('is worth a log line only when a delivery was touched', () => {
    expect(isInteresting({ recovered: 0, ...NOTHING })).toBe(false);
    expect(isInteresting({ recovered: 0, ...NOTHING, claimed: 1, failed: 1 })).toBe(true);
    expect(isInteresting({ recovered: 1, ...NOTHING })).toBe(true);
    expect(isInteresting(undefined)).toBe(false);
  });
});
