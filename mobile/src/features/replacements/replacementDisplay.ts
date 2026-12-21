import type { ApiError } from '../../api/client';
import type { ReplacementNotAllowedReason } from '../../api/types';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENTS — the words, shared by every screen
 * ==========================================================================
 *
 * The customer's form and request, the seller's desk and the administrator's
 * desk all say the same thing for the same status. The words are the shared
 * UI spec's and the website's own — `client/src/features/replacements/
 * replacementDisplay.js` — and `__tests__/replacementParity.test.ts` fails if
 * the two drift. The reasons are the server's codes (`REPLACEMENT_REASON_VALUES`)
 * under the server's labels, which match the Return & Replacement Policy.
 *
 * NOTHING HERE DECIDES ANYTHING. Whether a line may be requested, the window
 * and the next statuses all come from the server; this file only names them.
 */

/* ========================================================================== *
 * Statuses
 * ========================================================================== */

export const REPLACEMENT_STATUSES = [
  'REQUESTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'PICKUP_SCHEDULED',
  'REPLACEMENT_DISPATCHED',
  'COMPLETED',
] as const;

export type ReplacementStatus = (typeof REPLACEMENT_STATUSES)[number];

export const REPLACEMENT_STATUS_LABELS: Record<ReplacementStatus, string> = {
  REQUESTED: 'Requested',
  UNDER_REVIEW: 'Under review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PICKUP_SCHEDULED: 'Pickup scheduled',
  REPLACEMENT_DISPATCHED: 'Replacement dispatched',
  COMPLETED: 'Completed',
};

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

const STATUS_TONES: Record<ReplacementStatus, Tone> = {
  REQUESTED: 'warning',
  UNDER_REVIEW: 'brand',
  APPROVED: 'success',
  REJECTED: 'danger',
  PICKUP_SCHEDULED: 'brand',
  REPLACEMENT_DISPATCHED: 'brand',
  COMPLETED: 'success',
};

export const replacementStatusLabel = (status: string | null | undefined): string =>
  (status && REPLACEMENT_STATUS_LABELS[status as ReplacementStatus]) || (status ?? '');

export const replacementStatusTone = (status: string | null | undefined): Tone =>
  (status && STATUS_TONES[status as ReplacementStatus]) || 'neutral';

/** "All statuses" first, then each status — a list filter's choices. */
export const REPLACEMENT_STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  ...REPLACEMENT_STATUSES.map((status) => ({ value: status, label: REPLACEMENT_STATUS_LABELS[status] })),
];

/* ========================================================================== *
 * Reasons
 * ========================================================================== */

export const REPLACEMENT_REASONS = ['DAMAGED', 'DEFECTIVE', 'WRONG_ITEM', 'MISSING_PARTS', 'OTHER'] as const;

export type ReplacementReason = (typeof REPLACEMENT_REASONS)[number];

export const REPLACEMENT_REASON_LABELS: Record<ReplacementReason, string> = {
  DAMAGED: 'Damaged',
  DEFECTIVE: 'Defective or not working',
  WRONG_ITEM: 'Wrong item',
  MISSING_PARTS: 'Missing parts or accessories',
  OTHER: 'Other',
};

export const REPLACEMENT_REASON_OPTIONS = REPLACEMENT_REASONS.map((reason) => ({
  value: reason,
  label: REPLACEMENT_REASON_LABELS[reason],
}));

export const replacementReasonLabel = (reason: string | null | undefined): string =>
  (reason && REPLACEMENT_REASON_LABELS[reason as ReplacementReason]) || (reason ?? '');

/* ========================================================================== *
 * Why not — the server's own sentences (`NOT_ALLOWED_MESSAGES`)
 * ========================================================================== */

export const NOT_ALLOWED_MESSAGES: Record<ReplacementNotAllowedReason, string> = {
  NOT_RETAIL:
    'Replacement requests are for retail orders only. For a wholesale order, raise a dispute instead.',
  NOT_DELIVERED: 'A replacement can only be requested after the order has been delivered.',
  ORDER_NOT_ELIGIBLE:
    'This order has been returned, refunded or has a refund request, so a replacement cannot be requested.',
  DISPUTE_OPEN: 'This order has an open dispute, so a replacement cannot be requested.',
  WINDOW_EXPIRED: 'The 7-day replacement window for this order has closed.',
  ALREADY_REQUESTED: 'A replacement has already been requested for this item.',
};

export const notAllowedMessage = (reason: string | null | undefined): string | null =>
  reason ? (NOT_ALLOWED_MESSAGES[reason as ReplacementNotAllowedReason] ?? null) : null;

/* ========================================================================== *
 * Who made a change
 * ========================================================================== */

/** Who made a change, as the history shows it — "You" for the viewer's own (the website's rule). */
export function actorLabel(byType: string | null | undefined, viewer?: 'customer' | 'vendor' | 'admin'): string {
  if (byType === 'CUSTOMER') return viewer === 'customer' ? 'You' : 'Customer';
  if (byType === 'SELLER') return viewer === 'vendor' ? 'You' : 'Seller';
  if (byType === 'ADMIN') return 'Admin';
  return byType ?? '';
}

/* ========================================================================== *
 * Action buttons — what the button that moves a request to each status says
 * ========================================================================== */

export const ACTION_LABELS: Record<string, string> = {
  UNDER_REVIEW: 'Mark under review',
  APPROVED: 'Approve',
  REJECTED: 'Reject',
  PICKUP_SCHEDULED: 'Mark pickup scheduled',
  REPLACEMENT_DISPATCHED: 'Mark replacement dispatched',
  COMPLETED: 'Mark completed',
};

export const actionLabel = (status: string): string => ACTION_LABELS[status] ?? replacementStatusLabel(status);

/* ========================================================================== *
 * Fixed sentences (the shared UI spec)
 * ========================================================================== */

export const REPLACEMENT_COPY = {
  requestButton: 'Request replacement',
  submit: 'Send request',
  success: 'Replacement request sent. The seller will review it.',
  photosUnavailable: 'Photo upload is not available yet. You can still send your request without photos.',
  concurrent: 'This request was just updated by someone else. Refreshing…',
  policyLink: 'Return & Replacement Policy',
  profileRow: 'Replacement requests',
  menu: 'Replacements',
} as const;

/** "Replacement available until 8 Dec 2026" — the server's `windowEndsAt`, in India. */
export const windowUntilText = (windowEndsAt: string | null | undefined): string | null => {
  const day = istDate(windowEndsAt);
  return day ? `Replacement available until ${day}` : null;
};

/* ========================================================================== *
 * Dates — always Indian time (Asia/Kolkata, UTC+05:30, no daylight saving)
 * ========================================================================== */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_OFFSET_MS = 330 * 60_000;

/**
 * The moment as India's wall clock, read from the UTC fields of a shifted
 * Date. Worked out by hand rather than with `Intl` time zones, which not every
 * JavaScript engine on a phone carries; India has had no daylight saving since
 * 1945, so the fixed offset is exact.
 */
function inIndia(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : new Date(time + IST_OFFSET_MS);
}

/** "8 Dec 2026". */
export function istDate(value: string | Date | null | undefined): string | null {
  const date = inIndia(value);
  return date ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}` : null;
}

/** "8 Dec 2026, 11:59 pm". */
export function istDateTime(value: string | Date | null | undefined): string | null {
  const date = inIndia(value);
  if (!date) return null;
  const hours = date.getUTCHours();
  const minutes = String(date.getUTCMinutes()).padStart(2, '0');
  const clock = `${hours % 12 === 0 ? 12 : hours % 12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
  return `${istDate(value)}, ${clock}`;
}

/* ========================================================================== *
 * Limits — the server's (`replacements.validation.js`)
 * ========================================================================== */

export const LIMITS = {
  descriptionMin: 10,
  descriptionMax: 2000,
  noteMax: 1000,
  rejectReasonMin: 5,
  rejectReasonMax: 1000,
  adminNoteMin: 5,
} as const;

/**
 * The form's own check before anything is sent: the same rules as the server,
 * in the server's words. The server checks again regardless.
 */
export function validateRequestForm(input: {
  reason: string;
  description: string;
  quantity: number;
  maxQuantity: number;
}): Partial<Record<'reason' | 'description' | 'quantity', string>> {
  const errors: Partial<Record<'reason' | 'description' | 'quantity', string>> = {};
  if (!input.reason) errors.reason = 'Choose a reason';

  const description = input.description.trim();
  if (!description) errors.description = 'Description is required';
  else if (description.length < LIMITS.descriptionMin) {
    errors.description = `Description must be at least ${LIMITS.descriptionMin} characters`;
  } else if (description.length > LIMITS.descriptionMax) {
    errors.description = `Description must be at most ${LIMITS.descriptionMax} characters`;
  }

  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    errors.quantity = 'Quantity must be at least 1';
  } else if (input.quantity > input.maxQuantity) {
    errors.quantity = `You can request a replacement for at most ${input.maxQuantity} (the quantity delivered)`;
  }
  return errors;
}

/** A status change's own check: a reason to reject, and — for an administrator — a note. */
export function validateStatusChange(input: {
  status: string;
  reason: string;
  note: string;
  noteRequired: boolean;
}): Partial<Record<'reason' | 'note', string>> {
  const errors: Partial<Record<'reason' | 'note', string>> = {};
  if (input.status === 'REJECTED' && input.reason.trim().length < LIMITS.rejectReasonMin) {
    errors.reason = `Give a reason for rejecting (at least ${LIMITS.rejectReasonMin} characters)`;
  }
  const note = input.note.trim();
  if (input.noteRequired && note.length < LIMITS.adminNoteMin) {
    errors.note = note ? `Note must be at least ${LIMITS.adminNoteMin} characters` : 'Note is required';
  }
  return errors;
}

/* ========================================================================== *
 * The server's answers
 * ========================================================================== */

export const isConcurrentChange = (error: unknown): boolean =>
  (error as ApiError | null)?.code === 'REPLACEMENT_CHANGED_CONCURRENTLY';

export const isPhotoStorageOff = (error: unknown): boolean =>
  (error as ApiError | null)?.code === 'MEDIA_STORAGE_UNAVAILABLE';

/** The server's message for one field (`body.quantity` or `quantity`). Prefix matches `evidence.0`. */
export function serverFieldError(error: unknown, field: string, { prefix = false } = {}): string | undefined {
  const entries = (error as ApiError | null)?.fieldErrors ?? [];
  return entries.find((entry) => {
    const name = entry.field.replace(/^body\./, '');
    return prefix ? name === field || name.startsWith(`${field}.`) : name === field;
  })?.message;
}
