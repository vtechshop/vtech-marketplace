import { describe, it, expect } from 'vitest';
import {
  RELEASE_SAFETY_MARGIN_MINUTES,
  HOLD_REASONS,
  HOLD_REASON_ORDER,
  retailReleaseOpensAt,
  releaseSchedule,
  effectiveReleaseAt,
  releaseBlocked,
  holdStatus,
} from '../../src/domain/sellerEarningsRelease.js';
import { replacementWindowEndsAt } from '../../src/domain/replacementWindow.js';

/**
 * Seller earnings release, at its exact edges.
 *
 * Rule: retail earnings stay HELD until the 7-day replacement window has fully
 * closed (23:59:59.999 IST on delivery date + 7) plus a 15-minute margin, i.e.
 * they may release from 00:15:00.000 IST on delivery date + 8 — or later, when
 * the configured hold ends later. B2B orders and deliveries with no time keep
 * the entry's own `releaseAt`. Times are written with an explicit +05:30 offset.
 */

const ist = (local) => new Date(`${local}+05:30`);
const DAY = 24 * 60 * 60 * 1000;
const plusDays = (date, days) => new Date(date.getTime() + days * DAY);

/** A retail entry written at delivery with the given configured hold. */
const retailEntry = (deliveredAt, holdDays = 7) => ({
  retail: true,
  deliveredAt,
  releaseAt: plusDays(deliveredAt, holdDays),
});

describe('the release instant for a retail delivery', () => {
  it('has a 15-minute safety margin', () => {
    expect(RELEASE_SAFETY_MARGIN_MINUTES).toBe(15);
  });

  it('opens at 00:15 IST on the 8th calendar day after the delivery date', () => {
    const deliveredAt = ist('2026-12-01T18:30:00.000');
    expect(retailReleaseOpensAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
    // Exactly one millisecond plus fifteen minutes after the window closes.
    expect(retailReleaseOpensAt(deliveredAt).getTime()).toBe(
      replacementWindowEndsAt(deliveredAt).getTime() + 1 + 15 * 60 * 1000,
    );
  });

  it('is null with no delivery time', () => {
    expect(retailReleaseOpensAt(null)).toBeNull();
    expect(retailReleaseOpensAt(undefined)).toBeNull();
    expect(retailReleaseOpensAt('not a date')).toBeNull();
  });

  it('counts a delivery at 00:05 IST as that IST day', () => {
    const deliveredAt = ist('2026-12-02T00:05:00.000'); // 2026-12-01T18:35Z
    expect(retailReleaseOpensAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-10T00:15:00.000').toISOString(),
    );
  });

  it('counts a delivery at 23:55 IST as that IST day', () => {
    const deliveredAt = ist('2026-12-01T23:55:00.000');
    expect(retailReleaseOpensAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
  });

  it('counts the date in IST, not UTC (20:00 UTC is already the next IST day)', () => {
    const deliveredAt = new Date('2026-12-01T20:00:00.000Z'); // 2026-12-02 01:30 IST
    expect(retailReleaseOpensAt(deliveredAt).toISOString()).toBe(
      ist('2026-12-10T00:15:00.000').toISOString(),
    );
    // And 18:29:59.999 UTC is still the same IST day.
    expect(retailReleaseOpensAt(new Date('2026-12-01T18:29:59.999Z')).toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
  });

  it('accepts an ISO string as well as a Date', () => {
    expect(retailReleaseOpensAt('2026-12-01T13:00:00.000Z').toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
  });
});

describe('whether a retail entry is still held (7-day hold configured)', () => {
  const deliveredAt = ist('2026-12-01T18:30:00.000');
  const entry = retailEntry(deliveredAt, 7);

  it.each([1, 2, 3, 4, 5, 6])('is held on day %i after delivery', (day) => {
    expect(releaseBlocked(entry, ist(`2026-12-0${1 + day}T12:00:00.000`))).toBe(true);
  });

  it('is held at 23:59:59.999 IST on day 7 (the last instant of the window)', () => {
    expect(releaseBlocked(entry, ist('2026-12-08T23:59:59.999'))).toBe(true);
  });

  it('is held at 00:00 IST on day 8 (window closed, margin not yet passed)', () => {
    expect(releaseBlocked(entry, ist('2026-12-09T00:00:00.000'))).toBe(true);
  });

  it('is held at 00:14:59.999 IST on day 8', () => {
    expect(releaseBlocked(entry, ist('2026-12-09T00:14:59.999'))).toBe(true);
  });

  it('is releasable at 00:15:00.000 IST on day 8, and after', () => {
    expect(releaseBlocked(entry, ist('2026-12-09T00:15:00.000'))).toBe(false);
    expect(releaseBlocked(entry, ist('2026-12-20T00:00:00.000'))).toBe(false);
  });

  it('holds a delivery at 00:05 IST until 00:15 IST eight days later', () => {
    const early = retailEntry(ist('2026-12-02T00:05:00.000'), 7);
    expect(releaseBlocked(early, ist('2026-12-10T00:14:59.999'))).toBe(true);
    expect(releaseBlocked(early, ist('2026-12-10T00:15:00.000'))).toBe(false);
  });

  it('holds a delivery at 23:55 IST until 00:15 IST eight days later', () => {
    const late = retailEntry(ist('2026-12-01T23:55:00.000'), 7);
    // The 7-day hold alone would end 2026-12-08 23:55 IST — still inside the window.
    expect(releaseBlocked(late, ist('2026-12-08T23:55:00.000'))).toBe(true);
    expect(releaseBlocked(late, ist('2026-12-09T00:14:59.999'))).toBe(true);
    expect(releaseBlocked(late, ist('2026-12-09T00:15:00.000'))).toBe(false);
  });

  it('uses the IST date for a delivery at 20:00 UTC (= 01:30 IST next day)', () => {
    const utcEvening = retailEntry(new Date('2026-12-01T20:00:00.000Z'), 7);
    expect(releaseBlocked(utcEvening, ist('2026-12-09T00:15:00.000'))).toBe(true);
    expect(releaseBlocked(utcEvening, ist('2026-12-10T00:14:59.999'))).toBe(true);
    expect(releaseBlocked(utcEvening, ist('2026-12-10T00:15:00.000'))).toBe(false);
  });
});

describe('the configured hold days, for retail', () => {
  const deliveredAt = ist('2026-12-01T18:30:00.000');
  const windowRelease = ist('2026-12-09T00:15:00.000');

  it.each([0, 3, 7])('%i days: the window decides (7-day minimum enforced)', (holdDays) => {
    const schedule = releaseSchedule(retailEntry(deliveredAt, holdDays));
    expect(schedule.releaseAt.toISOString()).toBe(windowRelease.toISOString());
    expect(schedule.decidedBy).toBe(HOLD_REASONS.REPLACEMENT_WINDOW);
    expect(releaseBlocked(retailEntry(deliveredAt, holdDays), deliveredAt)).toBe(true);
  });

  it('10 days: the later configured hold decides', () => {
    const entry = retailEntry(deliveredAt, 10);
    const schedule = releaseSchedule(entry);
    expect(schedule.releaseAt.toISOString()).toBe(ist('2026-12-11T18:30:00.000').toISOString());
    expect(schedule.decidedBy).toBe(HOLD_REASONS.HOLD_PERIOD);
    expect(releaseBlocked(entry, ist('2026-12-09T00:15:00.000'))).toBe(true);
    expect(releaseBlocked(entry, ist('2026-12-11T18:30:00.000'))).toBe(false);
  });

  it('an equal configured hold and window release count as the window', () => {
    const schedule = releaseSchedule({ retail: true, deliveredAt, releaseAt: windowRelease });
    expect(schedule.decidedBy).toBe(HOLD_REASONS.REPLACEMENT_WINDOW);
    expect(schedule.releaseAt.toISOString()).toBe(windowRelease.toISOString());
  });
});

describe('what the window does not apply to', () => {
  const deliveredAt = ist('2026-12-01T18:30:00.000');

  it('B2B ignores the window, whatever the hold', () => {
    for (const holdDays of [0, 3, 7, 10]) {
      const releaseAt = plusDays(deliveredAt, holdDays);
      const input = { retail: false, deliveredAt, releaseAt };
      expect(effectiveReleaseAt(input).toISOString()).toBe(releaseAt.toISOString());
      expect(releaseSchedule(input).decidedBy).toBe(HOLD_REASONS.HOLD_PERIOD);
      expect(releaseBlocked(input, releaseAt)).toBe(false);
    }
  });

  it('a retail entry with no delivery time falls back to its own releaseAt', () => {
    const releaseAt = plusDays(deliveredAt, 3);
    for (const missing of [null, undefined]) {
      const input = { retail: true, deliveredAt: missing, releaseAt };
      expect(effectiveReleaseAt(input).toISOString()).toBe(releaseAt.toISOString());
      expect(releaseBlocked(input, releaseAt)).toBe(false);
      expect(releaseBlocked(input, new Date(releaseAt.getTime() - 1))).toBe(true);
    }
  });

  it('an entry with no releaseAt has no release date and stays blocked', () => {
    const input = { retail: true, deliveredAt, releaseAt: null };
    expect(effectiveReleaseAt(input)).toBeNull();
    expect(releaseBlocked(input, ist('2027-06-01T00:00:00.000'))).toBe(true);
  });

  it('protects an old early-dated entry without needing its stored date changed', () => {
    // Written under the old rule with a 3-day hold: releaseAt = 2026-12-04.
    const old = { retail: true, deliveredAt, releaseAt: ist('2026-12-04T18:30:00.000') };
    expect(releaseBlocked(old, ist('2026-12-05T00:00:00.000'))).toBe(true);
    expect(releaseBlocked(old, ist('2026-12-09T00:15:00.000'))).toBe(false);
    // The input was not mutated.
    expect(old.releaseAt.toISOString()).toBe(ist('2026-12-04T18:30:00.000').toISOString());
  });
});

describe('hold status for the seller dashboard', () => {
  const deliveredAt = ist('2026-12-01T18:30:00.000');
  const base = { held: true, retail: true, deliveredAt, releaseAt: plusDays(deliveredAt, 7) };

  it('lists reasons in a fixed order', () => {
    expect(HOLD_REASON_ORDER).toEqual(['REPLACEMENT_REQUEST', 'REPLACEMENT_WINDOW', 'HOLD_PERIOD']);
  });

  it('is empty for an entry that is not held', () => {
    expect(holdStatus({ ...base, held: false }, deliveredAt)).toEqual({
      holdReason: null,
      expectedReleaseAt: null,
    });
  });

  it('an active replacement request wins, with no date', () => {
    expect(holdStatus({ ...base, activeRequest: true }, deliveredAt)).toEqual({
      holdReason: 'REPLACEMENT_REQUEST',
      expectedReleaseAt: null,
    });
  });

  it('the replacement window, with the window release date, while it is in the future', () => {
    const status = holdStatus(base, ist('2026-12-05T00:00:00.000'));
    expect(status.holdReason).toBe('REPLACEMENT_WINDOW');
    expect(status.expectedReleaseAt.toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
  });

  it('the hold period once the window date has passed, or when it decides', () => {
    expect(holdStatus(base, ist('2026-12-09T00:15:00.000')).holdReason).toBe('HOLD_PERIOD');
    const longer = { ...base, releaseAt: plusDays(deliveredAt, 10) };
    const status = holdStatus(longer, ist('2026-12-05T00:00:00.000'));
    expect(status.holdReason).toBe('HOLD_PERIOD');
    expect(status.expectedReleaseAt.toISOString()).toBe(
      ist('2026-12-11T18:30:00.000').toISOString(),
    );
  });

  it('the hold period for B2B and for retail with no delivery time', () => {
    const releaseAt = plusDays(deliveredAt, 3);
    for (const input of [
      { held: true, retail: false, deliveredAt, releaseAt },
      { held: true, retail: true, deliveredAt: null, releaseAt },
    ]) {
      const status = holdStatus(input, deliveredAt);
      expect(status.holdReason).toBe('HOLD_PERIOD');
      expect(status.expectedReleaseAt.toISOString()).toBe(releaseAt.toISOString());
    }
  });

  it('shows the corrected date for an old early-dated entry', () => {
    const old = { ...base, releaseAt: plusDays(deliveredAt, 3) };
    const status = holdStatus(old, ist('2026-12-02T00:00:00.000'));
    expect(status.holdReason).toBe('REPLACEMENT_WINDOW');
    expect(status.expectedReleaseAt.toISOString()).toBe(
      ist('2026-12-09T00:15:00.000').toISOString(),
    );
  });
});
