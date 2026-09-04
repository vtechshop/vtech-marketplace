/**
 * Commission and affiliate status presentation.
 *
 * Lives outside the component files so a status never means one colour on the
 * dashboard and another on the commission list — and so neither file has to
 * export a non-component, which breaks React Fast Refresh. Same arrangement as
 * `features/orders/orderStatus.js`.
 *
 * Mirror of `COMMISSION_STATUS`, `AFFILIATE_STATUS` and `REFERRAL_STATUS` in
 * `server/src/constants/status.js`. When the backend list changes, change this
 * file in the same commit.
 */

/**
 * The labels are written for an affiliate reading a balance, not for a
 * developer reading an enum. PENDING is money that is "earned, not yet safe";
 * PAYABLE is money that is "cleared". The underlying value is unchanged.
 */
export const COMMISSION_LABELS = Object.freeze({
  PENDING: 'Awaiting delivery',
  APPROVED: 'Approved',
  PAYABLE: 'Cleared',
  PAID: 'Paid',
  REVERSED: 'Reversed',
  CANCELLED: 'Cancelled',
});

export const COMMISSION_TONES = Object.freeze({
  PENDING: 'warning',
  APPROVED: 'brand',
  PAYABLE: 'success',
  PAID: 'success',
  REVERSED: 'danger',
  CANCELLED: 'neutral',
});

/** What each state actually means for the affiliate, in one sentence. */
export const COMMISSION_EXPLANATIONS = Object.freeze({
  PENDING: 'The order is paid for. This is confirmed once the goods are delivered.',
  APPROVED: 'The goods were delivered. It clears once the return window closes.',
  PAYABLE: 'The return window has closed. This is ready to be paid out.',
  PAID: 'Settled and paid.',
  REVERSED: 'The order was cancelled or refunded, so this was taken back.',
  CANCELLED: 'Voided before it was earned.',
});

export const AFFILIATE_LABELS = Object.freeze({
  PENDING: 'Awaiting approval',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  REJECTED: 'Not approved',
  CLOSED: 'Closed',
});

export const AFFILIATE_TONES = Object.freeze({
  PENDING: 'warning',
  ACTIVE: 'success',
  SUSPENDED: 'danger',
  REJECTED: 'danger',
  CLOSED: 'neutral',
});

export const REFERRAL_LABELS = Object.freeze({
  ACTIVE: 'Tracking',
  CONVERTED: 'Converted',
  EXPIRED: 'Expired',
  SUPERSEDED: 'Replaced',
});

export const REFERRAL_TONES = Object.freeze({
  ACTIVE: 'brand',
  CONVERTED: 'success',
  EXPIRED: 'neutral',
  SUPERSEDED: 'neutral',
});

/** Falls back to a readable form of the raw value rather than rendering blank. */
function humanise(value) {
  return String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export const commissionLabel = (status) => COMMISSION_LABELS[status] ?? humanise(status);
export const commissionTone = (status) => COMMISSION_TONES[status] ?? 'neutral';
export const affiliateLabel = (status) => AFFILIATE_LABELS[status] ?? humanise(status);
export const affiliateTone = (status) => AFFILIATE_TONES[status] ?? 'neutral';
export const referralLabel = (status) => REFERRAL_LABELS[status] ?? humanise(status);
export const referralTone = (status) => REFERRAL_TONES[status] ?? 'neutral';

/**
 * Basis points to a readable percentage. DISPLAY ONLY.
 *
 * The integer is what travels; this is the one place it becomes a decimal, and
 * the result is never sent back. 500 -> "5%", 333 -> "3.33%".
 */
export function formatRateBasisPoints(bp) {
  if (!Number.isInteger(bp)) return '—';
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}
