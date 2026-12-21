/**
 * Retail replacement requests — presentation.
 *
 * A plain module so a status or a reason never means one thing on a list and
 * another on a detail page, and so no component file exports a non-component
 * (that breaks React Fast Refresh). Same arrangement as
 * `features/b2b/disputeDisplay.js`.
 *
 * Mirror of `REPLACEMENT_STATUS`, `REPLACEMENT_REASON` (server/src/constants/
 * status.js), the labels and refusal sentences in
 * server/src/services/replacement.service.js and the limits in
 * server/src/modules/replacements/replacements.validation.js. The wording is
 * shared with the mobile app: change both together. Contract:
 * docs/REPLACEMENTS_API.md.
 */

export const REPLACEMENT_STATUSES = Object.freeze([
  'REQUESTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'PICKUP_SCHEDULED',
  'REPLACEMENT_DISPATCHED',
  'COMPLETED',
]);

export const STATUS_LABELS = Object.freeze({
  REQUESTED: 'Requested',
  UNDER_REVIEW: 'Under review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PICKUP_SCHEDULED: 'Pickup scheduled',
  REPLACEMENT_DISPATCHED: 'Replacement dispatched',
  COMPLETED: 'Completed',
});

export const STATUS_TONES = Object.freeze({
  REQUESTED: 'warning',
  UNDER_REVIEW: 'brand',
  APPROVED: 'success',
  REJECTED: 'danger',
  PICKUP_SCHEDULED: 'brand',
  REPLACEMENT_DISPATCHED: 'brand',
  COMPLETED: 'success',
});

export const replacementStatusLabel = (status) => STATUS_LABELS[status] ?? status ?? '';
export const replacementStatusTone = (status) => STATUS_TONES[status] ?? 'neutral';

/** The server's reason labels (REASON_LABELS in replacement.service.js), sentence case. */
export const REASON_LABELS = Object.freeze({
  DAMAGED: 'Damaged',
  DEFECTIVE: 'Defective or not working',
  WRONG_ITEM: 'Wrong item',
  MISSING_PARTS: 'Missing parts or accessories',
  OTHER: 'Other',
});

export const replacementReasonLabel = (reason) => REASON_LABELS[reason] ?? reason ?? '';

export const REASON_OPTIONS = Object.freeze(
  Object.entries(REASON_LABELS).map(([value, label]) => ({ value, label })),
);

/** The status filter on the seller and admin lists. */
export const STATUS_FILTER_OPTIONS = Object.freeze([
  { value: '', label: 'All statuses' },
  ...REPLACEMENT_STATUSES.map((status) => ({ value: status, label: STATUS_LABELS[status] })),
]);

/** Why a replacement cannot be asked for — the server's own sentences. */
export const NOT_ALLOWED_MESSAGES = Object.freeze({
  NOT_RETAIL:
    'Replacement requests are for retail orders only. For a wholesale order, raise a dispute instead.',
  NOT_DELIVERED: 'A replacement can only be requested after the order has been delivered.',
  ORDER_NOT_ELIGIBLE:
    'This order has been returned, refunded or has a refund request, so a replacement cannot be requested.',
  DISPUTE_OPEN: 'This order has an open dispute, so a replacement cannot be requested.',
  WINDOW_EXPIRED: 'The 7-day replacement window for this order has closed.',
  ALREADY_REQUESTED: 'A replacement has already been requested for this item.',
});

export const notAllowedMessage = (reason) => NOT_ALLOWED_MESSAGES[reason] ?? null;

/** What the button that moves a request to each status says. */
export const ACTION_LABELS = Object.freeze({
  UNDER_REVIEW: 'Mark under review',
  APPROVED: 'Approve',
  REJECTED: 'Reject',
  PICKUP_SCHEDULED: 'Mark pickup scheduled',
  REPLACEMENT_DISPATCHED: 'Mark replacement dispatched',
  COMPLETED: 'Mark completed',
});

export const actionLabel = (status) => ACTION_LABELS[status] ?? replacementStatusLabel(status);

/** Who made a change, as the history shows it. */
export function actorLabel(byType, viewer) {
  if (byType === 'CUSTOMER') return viewer === 'customer' ? 'You' : 'Customer';
  if (byType === 'SELLER') return viewer === 'vendor' ? 'You' : 'Seller';
  if (byType === 'ADMIN') return 'Admin';
  return byType ?? '';
}

/** Server limits (replacements.validation.js). */
export const LIMITS = Object.freeze({
  DESCRIPTION_MIN: 10,
  DESCRIPTION_MAX: 2000,
  NOTE_MAX: 1000,
  ADMIN_NOTE_MIN: 5,
  REJECTION_REASON_MIN: 5,
  REJECTION_REASON_MAX: 1000,
  MAX_PHOTOS: 5,
});

export const SUCCESS_MESSAGE = 'Replacement request sent. The seller will review it.';
export const PHOTOS_UNAVAILABLE_MESSAGE =
  'Photo upload is not available yet. You can still send your request without photos.';
export const CONCURRENT_CHANGE_MESSAGE =
  'This request was just updated by someone else. Refreshing…';

/**
 * A date as a day in India, e.g. "8 Dec 2026". The window ends at 23:59:59.999
 * IST, so the day alone is exact. The SERVER computes the window; this only
 * formats what it sent.
 */
export function formatIndianDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** A moment in India, e.g. "8 Dec 2026, 3:15 pm". */
export function formatIndianDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/**
 * Field errors from a 422, keyed by form field. `body.evidence.2` lands on
 * `evidence`, `body.quantity` on `quantity`.
 */
export function fieldErrorsOf(error) {
  if (!error || !Array.isArray(error.errors)) return {};
  return error.errors.reduce((acc, item) => {
    const field = String(item.field ?? '')
      .replace(/^body\./, '')
      .split('.')[0];
    if (field && !acc[field]) acc[field] = item.message;
    return acc;
  }, {});
}
