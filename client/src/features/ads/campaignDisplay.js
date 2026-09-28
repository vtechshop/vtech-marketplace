/**
 * Sponsored campaign presentation.
 *
 * Lives outside the component files so a status never means one colour on the
 * list and another on the detail view — and so neither file has to export a
 * non-component, which breaks React Fast Refresh. Same arrangement as
 * `features/orders/orderStatus.js`.
 *
 * Mirror of `CAMPAIGN_STATUS` and `CAMPAIGN_END_REASON` in
 * `server/src/constants/status.js`. When the backend list changes, change this
 * file in the same commit.
 */

/**
 * Written for a seller reading their dashboard, not for a developer reading an
 * enum. APPROVED is "scheduled" because that is what it means to them: yes, but
 * not yet.
 */
export const CAMPAIGN_LABELS = Object.freeze({
  DRAFT: 'Draft',
  SUBMITTED: 'In review',
  APPROVED: 'Scheduled',
  ACTIVE: 'Running',
  PAUSED: 'Paused',
  ENDED: 'Ended',
  REJECTED: 'Not approved',
});

export const CAMPAIGN_TONES = Object.freeze({
  DRAFT: 'neutral',
  SUBMITTED: 'warning',
  APPROVED: 'brand',
  ACTIVE: 'success',
  PAUSED: 'warning',
  ENDED: 'neutral',
  REJECTED: 'danger',
});

/** What each state means for the seller, in one sentence. */
export const CAMPAIGN_EXPLANATIONS = Object.freeze({
  DRAFT: 'Not submitted yet. Nothing is running and nothing is being spent.',
  SUBMITTED: 'Waiting for our team to review it.',
  APPROVED: 'Approved and waiting for its start date.',
  ACTIVE: 'Running now. Clicks are being charged against the budget.',
  PAUSED: 'Not serving. Nothing is being spent while it is paused.',
  ENDED: 'Finished. It can no longer serve or spend.',
  REJECTED: 'Not approved. Reopen it as a draft to make changes and resubmit.',
});

export const END_REASON_LABELS = Object.freeze({
  BUDGET_EXHAUSTED: 'The budget ran out',
  SCHEDULE_ELAPSED: 'The end date passed',
  SELLER_ENDED: 'You ended it',
  ADMIN_ENDED: 'Ended by our team',
});

function humanise(value) {
  return String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export const campaignLabel = (status) => CAMPAIGN_LABELS[status] ?? humanise(status);
export const campaignTone = (status) => CAMPAIGN_TONES[status] ?? 'neutral';
export const endReasonLabel = (reason) => END_REASON_LABELS[reason] ?? humanise(reason);

/**
 * Basis points to a readable percentage. DISPLAY ONLY.
 *
 * The integer is what the server computes and stores; this is the one place it
 * becomes a decimal, and the result is never sent back. 2500 -> "25%".
 */
export function formatBasisPoints(bp) {
  if (!Number.isInteger(bp)) return '—';
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

/**
 * How much of the budget is gone, for a progress bar. DISPLAY ONLY.
 *
 * Clamped to 0–100 so a bar can never render past its track, and derived from
 * the integers rather than from a stored ratio.
 */
export function spendPercent({ spend = 0, budget = 0 }) {
  if (!budget) return 0;
  return Math.max(0, Math.min(100, Math.round((spend / budget) * 100)));
}
