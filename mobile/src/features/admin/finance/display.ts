/**
 * How a payment, a payout, an affiliate and a commission READ.
 *
 * Mirrors of `features/payments/paymentStatus.js`,
 * `features/settlement/settlementDisplay.js` and
 * `features/affiliate/commissionDisplay.js` on the website, so a status is the
 * same word and the same colour in both places.
 *
 * NOTHING HERE COMPUTES MONEY. These map a server-supplied value to a label or
 * a tone, and that is the whole of their job.
 */

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

export function titleCase(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/* -------------------------------------------------------------------------- *
 * Payments
 * -------------------------------------------------------------------------- */

const IN_FLIGHT = ['INITIATED', 'PENDING'];

/** Red is for something that went WRONG. A cancellation is the customer's own decision. */
export function paymentTone(status: string | null | undefined): Tone {
  if (status === 'PAID') return 'success';
  if (status === 'FAILED') return 'danger';
  if (status && IN_FLIGHT.includes(status)) return 'warning';
  return 'neutral';
}

/**
 * The badge for a whole payment, not just its status field: an expired attempt
 * arrives as `FAILED` with `failure.code: EXPIRED`, and is not a refusal.
 */
export function paymentBadge(payment: {
  status?: string | null;
  failure?: { code?: string | null } | null;
}): { tone: Tone; label: string } {
  if (payment.status === 'FAILED' && payment.failure?.code === 'EXPIRED') {
    return { tone: 'warning', label: 'Expired' };
  }
  return { tone: paymentTone(payment.status), label: titleCase(payment.status) };
}

export const PAYMENT_STATUS_FILTERS = [
  { value: '', label: 'All payments' },
  { value: 'PAID', label: 'Paid' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'INITIATED', label: 'Initiated' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/** The statuses the server will consider a refund for at all. */
export const REFUNDABLE_STATUSES = ['PAID', 'REFUNDED'];

/* -------------------------------------------------------------------------- *
 * Payouts
 * -------------------------------------------------------------------------- */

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
  // Warning, not danger. UNKNOWN is not a failure — it is an open question, and
  // colouring it red would say the payout failed when it may well have succeeded.
  UNKNOWN: 'warning',
  CANCELLED: 'neutral',
};

export const payoutLabel = (status: string): string => PAYOUT_LABELS[status] ?? titleCase(status);
export const payoutTone = (status: string): Tone => PAYOUT_TONES[status] ?? 'neutral';

export const PAYOUT_FILTERS = [
  { value: '', label: 'All payouts' },
  { value: 'REQUESTED', label: 'Requested' },
  { value: 'PROCESSING', label: 'In progress' },
  { value: 'UNKNOWN', label: 'Needs checking' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'PAID', label: 'Paid' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export const PAYEE_FILTERS = [
  { value: '', label: 'Everyone' },
  { value: 'SELLER', label: 'Sellers' },
  { value: 'AFFILIATE', label: 'Affiliates' },
];

/* -------------------------------------------------------------------------- *
 * Affiliates and commissions
 * -------------------------------------------------------------------------- */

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

export const affiliateLabel = (status: string): string => AFFILIATE_LABELS[status] ?? titleCase(status);
export const affiliateTone = (status: string): Tone => AFFILIATE_TONES[status] ?? 'neutral';
export const commissionLabel = (status: string): string => COMMISSION_LABELS[status] ?? titleCase(status);
export const commissionTone = (status: string): Tone => COMMISSION_TONES[status] ?? 'neutral';

export const AFFILIATE_STATUS_FILTERS = [
  { value: 'PENDING', label: 'Awaiting approval' },
  { value: '', label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'REJECTED', label: 'Not approved' },
  { value: 'CLOSED', label: 'Closed' },
];

/**
 * Basis points to a readable percentage. DISPLAY ONLY.
 *
 * The integer is what travels; this is the one place it becomes a decimal, and
 * the result is never sent back. 500 -> "5%", 333 -> "3.33%".
 */
export function formatRateBasisPoints(bp: number | null | undefined): string {
  if (typeof bp !== 'number' || !Number.isInteger(bp)) return '—';
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}
