import { describe, it, expect } from 'vitest';
import {
  FEE_STATE,
  DAY_MS,
  addMonths,
  computeFeeState,
  feeSettingsOf,
  firstDueDateOf,
  reminderDue,
} from '../../src/services/platformFee/feeState.js';

/**
 * The annual platform fee's state, from dates alone. Pure: every case pins
 * `now`, so the boundaries are exact to the millisecond.
 *
 * Locked rules: ₹5,000; 12 months; 30-day renewal window; 10-day grace; early
 * renewal extends from `paidThrough`; only LAPSED takes selling away.
 */

const APPROVED = { status: 'APPROVED', approvedAt: new Date('2026-01-01T00:00:00.000Z') };
const at = (iso) => new Date(iso);
const state = ({ account = null, settings = null, now, seller = APPROVED, enabled = true }) =>
  computeFeeState({ enabled, seller, account, settings, now: at(now) });

const PAID_THROUGH = '2027-12-30T00:00:00.000Z';
const paid = { paidThrough: at(PAID_THROUGH) };

describe('the settings default to the locked business rules', () => {
  it('₹5,000 (500000 paise), 12 months, 30-day window, 10-day grace, no first due date', () => {
    expect(feeSettingsOf(null)).toEqual({
      annualAmount: 500_000,
      periodMonths: 12,
      renewalWindowDays: 30,
      graceDays: 10,
      firstDueAt: null,
      newSellerWindowDays: 7,
    });
  });

  it('reads PlatformSetting.vendorPlatformFee when given the whole settings document', () => {
    const settings = { vendorPlatformFee: { annualAmount: 600_000, graceDays: 5 } };
    expect(feeSettingsOf(settings)).toMatchObject({ annualAmount: 600_000, graceDays: 5, periodMonths: 12 });
  });
});

describe('a 12-month period', () => {
  it('30 Dec 2026 → 30 Dec 2027', () => {
    expect(addMonths(at('2026-12-30T00:00:00.000Z'), 12).toISOString()).toBe('2027-12-30T00:00:00.000Z');
  });

  it('keeps the time of day', () => {
    expect(addMonths(at('2026-12-30T10:15:00.000Z'), 12).toISOString()).toBe('2027-12-30T10:15:00.000Z');
  });

  it('clamps a day the target month lacks: 29 Feb 2028 + 12 months is 28 Feb 2029, 31 Jan + 1 is 28 Feb', () => {
    expect(addMonths(at('2028-02-29T00:00:00.000Z'), 12).toISOString()).toBe('2029-02-28T00:00:00.000Z');
    expect(addMonths(at('2027-01-31T00:00:00.000Z'), 1).toISOString()).toBe('2027-02-28T00:00:00.000Z');
  });

  it('a first payment buys 12 months from the day it is paid', () => {
    const result = state({ now: '2026-12-30T00:00:00.000Z' });
    expect(result.nextPeriod.from.toISOString()).toBe('2026-12-30T00:00:00.000Z');
    expect(result.nextPeriod.to.toISOString()).toBe('2027-12-30T00:00:00.000Z');
  });
});

describe('early renewal loses no paid day', () => {
  it('paid inside the renewal window: the new period starts at paidThrough, not today', () => {
    const result = state({ account: paid, now: '2027-12-10T00:00:00.000Z' });
    expect(result.state).toBe(FEE_STATE.RENEWAL_DUE);
    expect(result.canPay).toBe(true);
    expect(result.nextPeriod.from.toISOString()).toBe(PAID_THROUGH);
    expect(result.nextPeriod.to.toISOString()).toBe('2028-12-30T00:00:00.000Z');
  });

  it('paid during grace (after paidThrough): the new period starts today', () => {
    const result = state({ account: paid, now: '2028-01-03T00:00:00.000Z' });
    expect(result.state).toBe(FEE_STATE.GRACE);
    expect(result.nextPeriod.from.toISOString()).toBe('2028-01-03T00:00:00.000Z');
  });
});

describe('the state boundaries, to the millisecond', () => {
  const opens = at(PAID_THROUGH).getTime() - 30 * DAY_MS;
  const graceEnds = at(PAID_THROUGH).getTime() + 10 * DAY_MS;
  const iso = (ms) => new Date(ms).toISOString();

  it('ACTIVE until renewal opens; paying is closed', () => {
    const result = state({ account: paid, now: iso(opens - 1) });
    expect(result.state).toBe(FEE_STATE.ACTIVE);
    expect(result.canPay).toBe(false);
    expect(result.sellable).toBe(true);
  });

  it('RENEWAL_DUE from exactly 30 days before paidThrough', () => {
    expect(state({ account: paid, now: iso(opens) }).state).toBe(FEE_STATE.RENEWAL_DUE);
    expect(state({ account: paid, now: iso(at(PAID_THROUGH).getTime() - 1) }).state).toBe(FEE_STATE.RENEWAL_DUE);
  });

  it('GRACE from exactly paidThrough, still sellable, for 10 days', () => {
    const start = state({ account: paid, now: PAID_THROUGH });
    expect(start.state).toBe(FEE_STATE.GRACE);
    expect(start.sellable).toBe(true);
    expect(start.graceEndsAt.toISOString()).toBe(iso(graceEnds));
    expect(state({ account: paid, now: iso(graceEnds - 1) }).state).toBe(FEE_STATE.GRACE);
  });

  it('LAPSED from exactly paidThrough + 10 days: not sellable, can pay', () => {
    const result = state({ account: paid, now: iso(graceEnds) });
    expect(result.state).toBe(FEE_STATE.LAPSED);
    expect(result.sellable).toBe(false);
    expect(result.canPay).toBe(true);
  });

  it('a different grace setting moves the lapse', () => {
    const settings = { vendorPlatformFee: { graceDays: 0 } };
    expect(state({ account: paid, settings, now: PAID_THROUGH }).state).toBe(FEE_STATE.LAPSED);
  });
});

describe('sellers who never paid', () => {
  it('with no first due date anywhere: DUE, sellable, never lapsed', () => {
    const result = state({ now: '2099-01-01T00:00:00.000Z' });
    expect(result.state).toBe(FEE_STATE.DUE);
    expect(result.dueAt).toBeNull();
    expect(result.sellable).toBe(true);
    expect(result.canPay).toBe(true);
  });

  it('existing sellers use the admin first due date, then the 10-day grace, then LAPSED', () => {
    const settings = { vendorPlatformFee: { firstDueAt: '2027-03-01T00:00:00.000Z' } };
    expect(state({ settings, now: '2027-02-28T00:00:00.000Z' }).state).toBe(FEE_STATE.DUE);
    expect(state({ settings, now: '2027-03-01T00:00:00.000Z' }).state).toBe(FEE_STATE.GRACE);
    expect(state({ settings, now: '2027-03-11T00:00:00.000Z' }).state).toBe(FEE_STATE.LAPSED);
  });

  it('a seller approved after the first due date gets the new-seller window from approval', () => {
    const settings = { vendorPlatformFee: { firstDueAt: '2027-03-01T00:00:00.000Z', newSellerWindowDays: 7 } };
    const late = { status: 'APPROVED', approvedAt: at('2027-06-01T00:00:00.000Z') };
    expect(firstDueDateOf({ account: null, seller: late, settings: feeSettingsOf(settings) }).toISOString()).toBe(
      '2027-06-08T00:00:00.000Z',
    );
    expect(state({ seller: late, settings, now: '2027-06-05T00:00:00.000Z' }).state).toBe(FEE_STATE.DUE);
  });

  it("a seller's own first due date wins over the settings", () => {
    const settings = { vendorPlatformFee: { firstDueAt: '2027-03-01T00:00:00.000Z' } };
    const account = { firstDueAt: at('2027-09-01T00:00:00.000Z') };
    expect(state({ settings, account, now: '2027-04-01T00:00:00.000Z' }).state).toBe(FEE_STATE.DUE);
  });
});

describe('waivers and the switch', () => {
  it('WAIVED while a waiver runs, even past grace; LAPSED again once it ends', () => {
    const account = { ...paid, waivedUntil: at('2028-03-01T00:00:00.000Z') };
    const during = state({ account, now: '2028-02-01T00:00:00.000Z' });
    expect(during.state).toBe(FEE_STATE.WAIVED);
    expect(during.sellable).toBe(true);
    expect(state({ account, now: '2028-03-01T00:00:00.000Z' }).state).toBe(FEE_STATE.LAPSED);
  });

  it('switch OFF: NOT_REQUIRED and sellable, however overdue', () => {
    const result = state({ account: paid, enabled: false, now: '2099-01-01T00:00:00.000Z' });
    expect(result.state).toBe(FEE_STATE.NOT_REQUIRED);
    expect(result.sellable).toBe(true);
    expect(result.canPay).toBe(false);
  });

  it('a seller who is not APPROVED: NOT_REQUIRED, and the fee never makes them sellable', () => {
    const result = state({ seller: { status: 'SUSPENDED' }, now: '2027-01-01T00:00:00.000Z' });
    expect(result.state).toBe(FEE_STATE.NOT_REQUIRED);
    expect(result.sellable).toBe(false);
  });
});

describe('reminders: 30, 7 and 1 day before the due date', () => {
  const remind = (now) => reminderDue(state({ account: paid, now }));
  it('none before the window, then 30, 7 and 1', () => {
    expect(remind('2027-11-29T00:00:00.000Z')).toBeNull();
    expect(remind('2027-11-30T00:00:00.000Z')).toBe(30);
    expect(remind('2027-12-22T00:00:00.000Z')).toBe(30);
    expect(remind('2027-12-23T00:00:00.000Z')).toBe(7);
    expect(remind('2027-12-29T00:00:00.000Z')).toBe(1);
  });
  it('none once the due date has passed (grace has its own notice)', () => {
    expect(remind(PAID_THROUGH)).toBeNull();
  });
});
