import { humanise } from '../../../ui';
import type { DisputeOutcome } from './types';

/**
 * Dispute presentation — `client/src/features/b2b/disputeDisplay.js` and the
 * constants of `pages/admin/AdminDisputes.jsx`, in one place so a status never
 * means one thing on the list and another on the case.
 */

type Tone = 'warning' | 'brand' | 'success' | 'danger' | 'neutral';

const STATUS_TONES: Record<string, Tone> = {
  OPEN: 'warning',
  SELLER_RESPONDED: 'brand',
  UNDER_REVIEW: 'brand',
  RESOLVED: 'success',
  REJECTED: 'danger',
  CLOSED: 'neutral',
};

export const disputeStatusTone = (status: string): Tone => STATUS_TONES[status] ?? 'neutral';

/** SELLER_RESPONDED -> "Seller Responded". */
export const disputeStatusLabel = (status: string) => humanise(status);

/**
 * The status filter.
 *
 * The server's own list (`DISPUTE_STATUS`): a value outside it is refused with
 * a validation error rather than answered with an empty list, so only its
 * values are offered.
 */
export const DISPUTE_STATUS_FILTERS = [
  { value: '', label: 'All cases' },
  { value: 'OPEN', label: 'Open' },
  { value: 'SELLER_RESPONDED', label: 'Seller responded' },
  { value: 'UNDER_REVIEW', label: 'Under review' },
  { value: 'RESOLVED', label: 'Resolved' },
  { value: 'REJECTED', label: 'Declined' },
  { value: 'CLOSED', label: 'Closed' },
];

/** The three decisions an adjudicator can record, with what each does to the money. */
export const DISPUTE_OUTCOMES: { value: DisputeOutcome; label: string; consequence: string }[] = [
  {
    value: 'BUYER_FAVOURED',
    label: 'Find for the buyer — refund in full',
    consequence:
      'The full remaining refundable amount is returned to the buyer. With nothing left to refund, the order is closed as Refunded.',
  },
  {
    value: 'PARTIAL',
    label: 'Partial allowance',
    consequence:
      'An agreed amount is returned. The server caps it at what remains refundable. The order returns to the state it was in — unless this refunds everything that was left, which closes it as Refunded.',
  },
  {
    value: 'SELLER_FAVOURED',
    label: 'Find for the seller — no refund',
    consequence: 'No money moves. The order returns to the state it was in.',
  },
];
