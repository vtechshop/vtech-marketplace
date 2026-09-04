/**
 * Dispute presentation.
 *
 * Lives outside the component file so a reason or a status never means one
 * thing on the list and another on the detail view — and so neither file has to
 * export a non-component, which breaks React Fast Refresh. Same arrangement as
 * `features/orders/orderStatus.js`.
 *
 * Mirror of `DISPUTE_REASON` and `DISPUTE_STATUS` in
 * `server/src/constants/status.js`. When the backend list changes, change this
 * file in the same commit.
 */

export const REASON_LABELS = Object.freeze({
  NOT_DELIVERED: 'Never arrived',
  DAMAGED: 'Arrived damaged',
  WRONG_ITEM: 'Wrong item sent',
  QUANTITY_SHORT: 'Short delivery',
  QUALITY: 'Quality problem',
  LATE: 'Delivered late',
  OTHER: 'Other',
});

export const STATUS_TONES = Object.freeze({
  OPEN: 'warning',
  SELLER_RESPONDED: 'brand',
  UNDER_REVIEW: 'brand',
  RESOLVED: 'success',
  REJECTED: 'danger',
  CLOSED: 'neutral',
});

/** SELLER_RESPONDED -> "Seller Responded". Falls back rather than rendering blank. */
export function disputeStatusLabel(status) {
  return String(status ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** The options a buyer picks from when opening a case. */
export const DISPUTE_REASON_OPTIONS = Object.freeze(
  Object.entries(REASON_LABELS).map(([value, label]) => ({ value, label })),
);
