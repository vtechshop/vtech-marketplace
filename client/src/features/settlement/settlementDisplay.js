/**
 * Presentation helpers for settlement and payout.
 *
 * A plain module rather than a component file: exporting a non-component
 * alongside components breaks React Fast Refresh. Same arrangement as
 * `features/b2b/disputeDisplay.js`.
 *
 * NOTHING HERE COMPUTES MONEY. These map a server-supplied value to a label or
 * a colour, and that is the whole of their job — the moment a display helper
 * starts adding two figures together, the browser has a second opinion about a
 * balance and the seller is looking at it.
 */

/**
 * Ledger entry types, in the words a seller would use.
 *
 * PLATFORM_FEE is the product commission. New sales carry none (0%), so it
 * appears only on orders settled before that rule; it is labelled for what it
 * is so an old row is not mistaken for a fee still being charged.
 * AFFILIATE_DEDUCTION is an affiliate's commission on the seller's goods —
 * paid to the affiliate, not a platform commission — and its reversal is the
 * part given back when the order is refunded. AD_SPEND is advertising.
 */
export const ENTRY_LABELS = Object.freeze({
  SELLER_EARNING: 'Sale',
  PLATFORM_FEE: 'Commission (earlier orders)',
  SELLER_REVERSAL: 'Refund',
  PLATFORM_FEE_REVERSAL: 'Commission returned',
  AFFILIATE_DEDUCTION: 'Affiliate commission',
  AFFILIATE_DEDUCTION_REVERSAL: 'Affiliate commission returned',
  AD_SPEND: 'Advertising',
});

export const ENTRY_TONES = Object.freeze({
  SELLER_EARNING: 'success',
  PLATFORM_FEE: 'neutral',
  SELLER_REVERSAL: 'danger',
  PLATFORM_FEE_REVERSAL: 'neutral',
  AFFILIATE_DEDUCTION: 'neutral',
  AFFILIATE_DEDUCTION_REVERSAL: 'neutral',
  AD_SPEND: 'neutral',
});

/** Settlement states, explained rather than merely named. */
export const STATE_LABELS = Object.freeze({
  HELD: 'On hold',
  PAYABLE: 'Available',
  PROCESSING: 'Paying out',
  PAID: 'Paid',
});

export const STATE_TONES = Object.freeze({
  HELD: 'warning',
  PAYABLE: 'success',
  PROCESSING: 'brand',
  PAID: 'neutral',
});

export const PAYOUT_LABELS = Object.freeze({
  REQUESTED: 'Requested',
  PROCESSING: 'In progress',
  PAID: 'Paid',
  FAILED: 'Failed',
  UNKNOWN: 'Needs checking',
  CANCELLED: 'Cancelled',
});

export const PAYOUT_TONES = Object.freeze({
  REQUESTED: 'neutral',
  PROCESSING: 'brand',
  PAID: 'success',
  FAILED: 'danger',
  // Warning, not danger. UNKNOWN is not a failure — it is an open question, and
  // colouring it red would tell a seller their payout failed when it may well
  // have succeeded.
  UNKNOWN: 'warning',
  CANCELLED: 'neutral',
});

export const DESTINATION_LABELS = Object.freeze({
  UNVERIFIED: 'Not verified',
  PENDING: 'Awaiting verification',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
});

export const DESTINATION_TONES = Object.freeze({
  UNVERIFIED: 'warning',
  PENDING: 'warning',
  VERIFIED: 'success',
  REJECTED: 'danger',
});

const titleCase = (value) =>
  String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** Falls back to a readable form rather than rendering blank on a new value. */
export const entryLabel = (type) => ENTRY_LABELS[type] ?? titleCase(type);
export const stateLabel = (state) => STATE_LABELS[state] ?? titleCase(state);
export const payoutLabel = (status) => PAYOUT_LABELS[status] ?? titleCase(status);
export const destinationLabel = (status) => DESTINATION_LABELS[status] ?? titleCase(status);

/**
 * A fresh idempotency key for one payout attempt.
 *
 * Generated ONCE when a page mounts its payout dialog and reused for every
 * press of the button in that dialog, so a double-click, an impatient retry, or
 * a flaky connection all resolve to the same request. A key generated per click
 * would defeat the entire mechanism it exists to feed.
 *
 * `crypto.randomUUID` where available; the fallback is only for very old
 * browsers and is still unique enough for a per-attempt token.
 */
export function newIdempotencyKey(prefix = 'payout') {
  const unique =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  return `${prefix}-${unique}`.slice(0, 128);
}
