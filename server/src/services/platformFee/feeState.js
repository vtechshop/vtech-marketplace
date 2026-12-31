/**
 * ==========================================================================
 *  ANNUAL VENDOR PLATFORM FEE — the state, computed from dates.
 * ==========================================================================
 *
 * PURE. No database, no clock of its own: every function is handed `now`.
 * That is what lets the boundary tests pin a millisecond either side of a due
 * date, and what keeps a lapse from ever needing a job to "flip" a status.
 *
 * THE STATES
 * ----------
 *   NOT_REQUIRED  the switch is off, or the seller is not APPROVED
 *   WAIVED        an admin waiver is running (now < waivedUntil)
 *   DUE           never paid; the first due date has not passed (or none set)
 *   ACTIVE        paid; renewal has not opened yet
 *   RENEWAL_DUE   paid; within `renewalWindowDays` of `paidThrough`
 *   GRACE         `dueAt <= now < dueAt + graceDays`
 *   LAPSED        past the grace period, nothing paid
 *
 * Only LAPSED takes selling away. Everything an existing order needs is never
 * affected by any state here.
 *
 * THE PERIOD
 * ----------
 * A payment buys `periodMonths` calendar months starting from
 * `max(paidThrough, now)`. 30 Dec 2026 → 30 Dec 2027. Paying early therefore
 * loses no paid day: the new period starts where the old one ends.
 */

export const FEE_STATE = Object.freeze({
  NOT_REQUIRED: 'NOT_REQUIRED',
  WAIVED: 'WAIVED',
  DUE: 'DUE',
  ACTIVE: 'ACTIVE',
  RENEWAL_DUE: 'RENEWAL_DUE',
  GRACE: 'GRACE',
  LAPSED: 'LAPSED',
});

export const DAY_MS = 86_400_000;

/** The defaults the business locked, used whenever settings are missing. */
export const FEE_DEFAULTS = Object.freeze({
  annualAmount: 500_000,
  periodMonths: 12,
  renewalWindowDays: 30,
  graceDays: 10,
  firstDueAt: null,
  newSellerWindowDays: 7,
});

/** The reminder days, largest first. */
export const REMINDER_DAYS = Object.freeze([30, 7, 1]);

const toDate = (value) => {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** The settings sub-document, with every missing field filled from the defaults. */
export function feeSettingsOf(settings) {
  const source = settings?.vendorPlatformFee ?? settings ?? {};
  const pick = (key) =>
    source[key] === undefined || source[key] === null ? FEE_DEFAULTS[key] : source[key];
  return {
    annualAmount: pick('annualAmount'),
    periodMonths: pick('periodMonths'),
    renewalWindowDays: pick('renewalWindowDays'),
    graceDays: pick('graceDays'),
    firstDueAt: toDate(source.firstDueAt),
    newSellerWindowDays: pick('newSellerWindowDays'),
  };
}

/**
 * `date` plus `months` calendar months, keeping the time of day. A day that
 * does not exist in the target month is clamped to its last day, so 31 Jan + 1
 * month is 28 (or 29) Feb, never 3 Mar.
 */
export function addMonths(date, months) {
  const source = toDate(date);
  if (!source) throw new TypeError('addMonths needs a date');
  const day = source.getUTCDate();
  const target = new Date(source.getTime());
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target;
}

export const addDays = (date, days) => new Date(toDate(date).getTime() + days * DAY_MS);

/**
 * When a seller who has never paid must first pay.
 *
 *   1. the seller's own `firstDueAt`, set by an admin, wins;
 *   2. otherwise the settings' `firstDueAt`, but never sooner than
 *      `newSellerWindowDays` after the seller was approved — a seller approved
 *      after the platform-wide date still gets their window;
 *   3. no date anywhere: null. Nobody is lapsed until an admin sets one.
 */
export function firstDueDateOf({ account, seller, settings }) {
  const own = toDate(account?.firstDueAt);
  if (own) return own;
  const platform = settings.firstDueAt;
  if (!platform) return null;
  const approvedAt = toDate(seller?.approvedAt);
  const windowEnd = approvedAt ? addDays(approvedAt, settings.newSellerWindowDays) : null;
  return windowEnd && windowEnd > platform ? windowEnd : platform;
}

/**
 * The full state of one seller's fee at `now`.
 *
 * @param {object} args
 * @param {boolean} args.enabled      the `vendorPlatformFee` switch
 * @param {object}  args.seller       `{ status, approvedAt }`
 * @param {object}  [args.account]    the VendorPlatformFee document, or null
 * @param {object}  [args.settings]   PlatformSetting or its `vendorPlatformFee`
 * @param {Date}    [args.now]
 */
export function computeFeeState({ enabled, seller, account = null, settings = null, now = new Date() }) {
  const config = feeSettingsOf(settings);
  const at = toDate(now);
  const paidThrough = toDate(account?.paidThrough);
  const waivedUntil = toDate(account?.waivedUntil);
  const approved = seller?.status === 'APPROVED';

  const base = {
    enabled: Boolean(enabled),
    amount: config.annualAmount,
    currency: 'INR',
    periodMonths: config.periodMonths,
    renewalWindowDays: config.renewalWindowDays,
    graceDays: config.graceDays,
    paidThrough,
    waivedUntil: waivedUntil && waivedUntil > at ? waivedUntil : null,
    lastPaidAt: toDate(account?.lastPaidAt),
  };

  if (!enabled || !approved) {
    return {
      ...base,
      state: FEE_STATE.NOT_REQUIRED,
      sellable: approved,
      canPay: false,
      dueAt: null,
      graceEndsAt: null,
      renewalOpensAt: null,
      daysUntilDue: null,
      nextPeriod: null,
    };
  }

  const dueAt = paidThrough ?? firstDueDateOf({ account, seller, settings: config });
  const graceEndsAt = dueAt ? addDays(dueAt, config.graceDays) : null;
  const renewalOpensAt = dueAt ? addDays(dueAt, -config.renewalWindowDays) : null;
  const periodFrom = paidThrough && paidThrough > at ? paidThrough : at;
  const nextPeriod = { from: periodFrom, to: addMonths(periodFrom, config.periodMonths) };
  const daysUntilDue = dueAt ? Math.ceil((dueAt.getTime() - at.getTime()) / DAY_MS) : null;

  let state;
  if (base.waivedUntil) state = FEE_STATE.WAIVED;
  else if (!dueAt) state = FEE_STATE.DUE;
  else if (at >= graceEndsAt) state = FEE_STATE.LAPSED;
  else if (at >= dueAt) state = FEE_STATE.GRACE;
  else if (!paidThrough) state = FEE_STATE.DUE;
  else if (at >= renewalOpensAt) state = FEE_STATE.RENEWAL_DUE;
  else state = FEE_STATE.ACTIVE;

  return {
    ...base,
    state,
    sellable: state !== FEE_STATE.LAPSED,
    // Paying is open whenever renewal is: never paid, inside the window, in
    // grace, lapsed, or under a waiver. A seller paid well ahead cannot pay a
    // second year early.
    canPay: state !== FEE_STATE.ACTIVE,
    dueAt,
    graceEndsAt,
    renewalOpensAt,
    daysUntilDue,
    nextPeriod,
  };
}

/**
 * Which reminder applies right now, or null. The SMALLEST threshold the due
 * date is within: 30 days out sends the 30-day one, 6 days out the 7-day one.
 * One per threshold per due date: the notification key makes a repeat a no-op.
 */
export function reminderDue(feeState) {
  if (!feeState?.dueAt || feeState.daysUntilDue === null) return null;
  if (![FEE_STATE.DUE, FEE_STATE.RENEWAL_DUE].includes(feeState.state)) return null;
  const days = feeState.daysUntilDue;
  if (days <= 0) return null;
  let chosen = null;
  for (const threshold of REMINDER_DAYS) if (days <= threshold) chosen = threshold;
  return chosen;
}

export default Object.freeze({
  FEE_STATE,
  FEE_DEFAULTS,
  REMINDER_DAYS,
  DAY_MS,
  addMonths,
  addDays,
  feeSettingsOf,
  firstDueDateOf,
  computeFeeState,
  reminderDue,
});
