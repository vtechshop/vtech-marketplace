import { humanise } from '../../ui';

/**
 * Affiliate, commission, referral and payout status presentation.
 *
 * The website's words and colours for the same values —
 * `client/src/features/affiliate/commissionDisplay.js` and the payout half of
 * `client/src/features/settlement/settlementDisplay.js` — so a commission that
 * reads "Cleared" on a laptop reads "Cleared" here. When the server's status
 * lists change, this file and those two change together.
 */

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

/**
 * Written for an affiliate reading a balance, not for a developer reading an
 * enum. PENDING is money that is "earned, not yet safe"; PAYABLE is "cleared".
 */
const COMMISSION_LABELS: Record<string, string> = {
  PENDING: 'Awaiting delivery',
  APPROVED: 'Approved',
  PAYABLE: 'Cleared',
  PAID: 'Paid',
  REVERSED: 'Reversed',
  CANCELLED: 'Cancelled',
};

const COMMISSION_TONES: Record<string, Tone> = {
  PENDING: 'warning',
  APPROVED: 'brand',
  PAYABLE: 'success',
  PAID: 'success',
  REVERSED: 'danger',
  CANCELLED: 'neutral',
};

/** What each state actually means for the affiliate, in one sentence. */
export const COMMISSION_EXPLANATIONS: Record<string, string> = {
  PENDING: 'The order is paid for. This is confirmed once the goods are delivered.',
  APPROVED: 'The goods were delivered. It clears once the return window closes.',
  PAYABLE: 'The return window has closed. This is ready to be paid out.',
  PAID: 'Settled and paid.',
  REVERSED: 'The order was cancelled or refunded, so this was taken back.',
  CANCELLED: 'Voided before it was earned.',
};

/** The commission list's filter, in the website's order and words. */
export const COMMISSION_STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'PENDING', label: 'Awaiting delivery' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'PAYABLE', label: 'Cleared' },
  { value: 'PAID', label: 'Paid' },
  { value: 'REVERSED', label: 'Reversed' },
];

const AFFILIATE_LABELS: Record<string, string> = {
  PENDING: 'Awaiting approval',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  REJECTED: 'Not approved',
  CLOSED: 'Closed',
};

const AFFILIATE_TONES: Record<string, Tone> = {
  PENDING: 'warning',
  ACTIVE: 'success',
  SUSPENDED: 'danger',
  REJECTED: 'danger',
  CLOSED: 'neutral',
};

const REFERRAL_LABELS: Record<string, string> = {
  ACTIVE: 'Tracking',
  CONVERTED: 'Converted',
  EXPIRED: 'Expired',
  SUPERSEDED: 'Replaced',
};

const REFERRAL_TONES: Record<string, Tone> = {
  ACTIVE: 'brand',
  CONVERTED: 'success',
  EXPIRED: 'neutral',
  SUPERSEDED: 'neutral',
};

const PAYOUT_LABELS: Record<string, string> = {
  REQUESTED: 'Requested',
  PROCESSING: 'In progress',
  PAID: 'Paid',
  FAILED: 'Failed',
  UNKNOWN: 'Needs checking',
  CANCELLED: 'Cancelled',
};

const PAYOUT_TONES: Record<string, Tone> = {
  REQUESTED: 'neutral',
  PROCESSING: 'brand',
  PAID: 'success',
  FAILED: 'danger',
  UNKNOWN: 'warning',
  CANCELLED: 'neutral',
};

const DESTINATION_LABELS: Record<string, string> = {
  UNVERIFIED: 'Not verified',
  PENDING: 'Awaiting verification',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
};

const DESTINATION_TONES: Record<string, Tone> = {
  UNVERIFIED: 'warning',
  PENDING: 'warning',
  VERIFIED: 'success',
  REJECTED: 'danger',
};

// A value this file does not know falls back to readable words, never a blank.
export const commissionLabel = (status: string) => COMMISSION_LABELS[status] ?? humanise(status);
export const commissionTone = (status: string): Tone => COMMISSION_TONES[status] ?? 'neutral';
export const affiliateLabel = (status: string) => AFFILIATE_LABELS[status] ?? humanise(status);
export const affiliateTone = (status: string): Tone => AFFILIATE_TONES[status] ?? 'neutral';
export const referralLabel = (status: string) => REFERRAL_LABELS[status] ?? humanise(status);
export const referralTone = (status: string): Tone => REFERRAL_TONES[status] ?? 'neutral';
export const payoutLabel = (status: string) => PAYOUT_LABELS[status] ?? humanise(status);
export const payoutTone = (status: string): Tone => PAYOUT_TONES[status] ?? 'neutral';
export const destinationLabel = (status: string) => DESTINATION_LABELS[status] ?? humanise(status);
export const destinationTone = (status: string): Tone => DESTINATION_TONES[status] ?? 'neutral';

/**
 * Basis points to a readable percentage. DISPLAY ONLY.
 *
 * The integer is what travels; this is the one place it becomes a decimal, and
 * the result is never sent back. 500 -> "5%", 333 -> "3.33%".
 */
export function formatRateBasisPoints(basisPoints: number | null | undefined): string {
  if (typeof basisPoints !== 'number' || !Number.isInteger(basisPoints)) return '—';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

/** A date as the screens show it; an em dash for one the server did not send. */
export function formatDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleDateString() : '—';
}

export function formatDateTime(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString() : '—';
}

/**
 * A key for one deliberate payout request.
 *
 * Made when the confirmation opens and sent with the request, so a double tap
 * or a response lost on a bad connection asks for one payout rather than two.
 * A new key is made only when the affiliate opens the confirmation again. The
 * server accepts 8 to 128 characters.
 */
export function newPayoutIdempotencyKey(): string {
  const unique = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `affiliate-${unique}`.slice(0, 128);
}

/** The permissions the affiliate routes are guarded by — `constants/permissions.js`. */
export const AFFILIATE_PERMISSIONS = {
  commissionRead: 'commission:read:own',
  payoutRead: 'payout:read:own',
  payoutRequest: 'payout:request:own',
} as const;
