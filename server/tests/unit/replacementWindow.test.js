import { describe, it, expect } from 'vitest';
import {
  REPLACEMENT_WINDOW_DAYS,
  replacementWindow,
  replacementWindowEndsAt,
} from '../../src/domain/replacementWindow.js';

/**
 * The 7-day replacement window, at its exact edges.
 *
 * Rule: requests are accepted until the END of the 7th calendar day after the
 * delivery date, counted in Asia/Kolkata (UTC+05:30). Times below are written
 * with an explicit +05:30 offset so the intent is readable.
 */

const ist = (local) => new Date(`${local}+05:30`);

describe('replacement window', () => {
  it('is seven calendar days', () => {
    expect(REPLACEMENT_WINDOW_DAYS).toBe(7);
  });

  it('ends at 23:59:59.999 IST on the 7th calendar day after the delivery date', () => {
    const deliveredAt = ist('2026-12-01T18:30:00.000');
    expect(replacementWindowEndsAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-08T23:59:59.999').toISOString(),
    );
  });

  it('counts the delivery date in IST, not UTC (delivered 00:10 IST = previous day in UTC)', () => {
    const deliveredAt = ist('2026-12-02T00:10:00.000'); // 2026-12-01T18:40Z
    expect(replacementWindowEndsAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-09T23:59:59.999').toISOString(),
    );
  });

  it('counts a delivery at 23:59 IST as that IST day', () => {
    const deliveredAt = ist('2026-12-01T23:59:00.000');
    expect(replacementWindowEndsAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-08T23:59:59.999').toISOString(),
    );
  });

  it('is open on the delivery date itself (day 0)', () => {
    const deliveredAt = ist('2026-12-01T18:30:00.000');
    expect(replacementWindow(deliveredAt, deliveredAt).open).toBe(true);
    expect(replacementWindow(deliveredAt, ist('2026-12-01T23:59:59.999')).open).toBe(true);
  });

  it('is open in the last minute and the last millisecond of day 7', () => {
    const deliveredAt = ist('2026-12-01T18:30:00.000');
    expect(replacementWindow(deliveredAt, ist('2026-12-08T23:59:00.000')).open).toBe(true);
    const lastMs = replacementWindow(deliveredAt, ist('2026-12-08T23:59:59.999'));
    expect(lastMs).toMatchObject({ open: true, expired: false });
  });

  it('is closed from the first moment and the first minute of day 8', () => {
    const deliveredAt = ist('2026-12-01T18:30:00.000');
    expect(replacementWindow(deliveredAt, ist('2026-12-09T00:00:00.000'))).toMatchObject({
      open: false,
      expired: true,
    });
    expect(replacementWindow(deliveredAt, ist('2026-12-09T00:01:00.000')).open).toBe(false);
  });

  it('has no window without a delivery time', () => {
    for (const missing of [null, undefined, 'not a date']) {
      expect(replacementWindowEndsAt(missing)).toBeNull();
      expect(replacementWindow(missing)).toEqual({
        deliveredAt: null,
        windowEndsAt: null,
        open: false,
        expired: false,
      });
    }
  });
});
