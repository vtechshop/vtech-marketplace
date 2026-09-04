/**
 * Display mapping for procurement statuses.
 *
 * Mirror of the RFQ_STATUS and QUOTE_STATUS vocabularies in
 * `server/src/constants/status.js`. When the backend list changes, change this
 * file in the same commit.
 *
 * The labels are written for a buyer or a supplier reading a screen, not for a
 * developer reading an enum: NEW is a request that has been "Sent", QUOTED is a
 * request that has been "Answered". The underlying value is unchanged — only
 * the wording differs, and the wording is the whole point of this file.
 */

const RFQ_LABELS = Object.freeze({
  DRAFT: 'Draft',
  NEW: 'Sent',
  VIEWED: 'Seen by supplier',
  CLARIFICATION_REQUESTED: 'Question from supplier',
  RESPONDING: 'Supplier is preparing a quote',
  QUOTED: 'Answered',
  NEGOTIATING: 'Negotiating',
  WITHDRAWN: 'Withdrawn',
  WON: 'Ordered',
  LOST: 'Closed',
  EXPIRED: 'Expired',
  REJECTED: 'Declined by supplier',
});

const RFQ_TONES = Object.freeze({
  DRAFT: 'neutral',
  NEW: 'brand',
  VIEWED: 'brand',
  CLARIFICATION_REQUESTED: 'warning',
  RESPONDING: 'brand',
  QUOTED: 'success',
  NEGOTIATING: 'warning',
  WITHDRAWN: 'neutral',
  WON: 'success',
  LOST: 'neutral',
  EXPIRED: 'neutral',
  REJECTED: 'danger',
});

const QUOTE_LABELS = Object.freeze({
  DRAFT: 'Draft',
  SUBMITTED: 'Received',
  VIEWED: 'Opened',
  NEGOTIATING: 'Negotiating',
  REVISED: 'Revised',
  ACCEPTED: 'Accepted',
  REJECTED: 'Declined',
  EXPIRED: 'Expired',
  WITHDRAWN: 'Withdrawn',
});

const QUOTE_TONES = Object.freeze({
  DRAFT: 'neutral',
  SUBMITTED: 'brand',
  VIEWED: 'brand',
  NEGOTIATING: 'warning',
  REVISED: 'warning',
  ACCEPTED: 'success',
  REJECTED: 'danger',
  EXPIRED: 'neutral',
  WITHDRAWN: 'neutral',
});

/** Falls back to a readable form of the raw value rather than rendering blank. */
function humanise(value) {
  return String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

export const rfqLabel = (status) => RFQ_LABELS[status] ?? humanise(status);
export const rfqTone = (status) => RFQ_TONES[status] ?? 'neutral';
export const quoteLabel = (status) => QUOTE_LABELS[status] ?? humanise(status);
export const quoteTone = (status) => QUOTE_TONES[status] ?? 'neutral';

/** Who authored a negotiation version, in words. */
export const authorLabel = (authorType, kind) => {
  const who = authorType === 'BUYER' ? 'You' : 'Supplier';
  if (kind === 'FINAL') return `${who} · final offer`;
  if (kind === 'COUNTER') return `${who} · counter-offer`;
  return `${who} · quotation`;
};
