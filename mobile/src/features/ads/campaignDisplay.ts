/**
 * ==========================================================================
 *  SPONSORED CAMPAIGN PRESENTATION — `features/ads/campaignDisplay.js`
 * ==========================================================================
 *
 * The website's words and tones for each campaign state, so a campaign reads
 * the same on the phone as on the seller's dashboard. Mirror of
 * `CAMPAIGN_STATUS` and `CAMPAIGN_END_REASON` in the server's
 * `constants/status.js`.
 */

export type CampaignTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

/**
 * Written for a seller, not for a developer reading an enum. APPROVED is
 * "Scheduled" because that is what it means to them: yes, but not yet.
 */
export const CAMPAIGN_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'In review',
  APPROVED: 'Scheduled',
  ACTIVE: 'Running',
  PAUSED: 'Paused',
  ENDED: 'Ended',
  REJECTED: 'Not approved',
};

export const CAMPAIGN_TONES: Record<string, CampaignTone> = {
  DRAFT: 'neutral',
  SUBMITTED: 'warning',
  APPROVED: 'brand',
  ACTIVE: 'success',
  PAUSED: 'warning',
  ENDED: 'neutral',
  REJECTED: 'danger',
};

/** What each state means for the seller, in one sentence. */
export const CAMPAIGN_EXPLANATIONS: Record<string, string> = {
  DRAFT: 'Not submitted yet. Nothing is running and nothing is being spent.',
  SUBMITTED: 'Waiting for our team to review it.',
  APPROVED: 'Approved and waiting for its start date.',
  ACTIVE: 'Running now. Clicks are being charged against the budget.',
  PAUSED: 'Not serving. Nothing is being spent while it is paused.',
  ENDED: 'Finished. It can no longer serve or spend.',
  REJECTED: 'Not approved. Reopen it as a draft to make changes and resubmit.',
};

export const END_REASON_LABELS: Record<string, string> = {
  BUDGET_EXHAUSTED: 'The budget ran out',
  SCHEDULE_ELAPSED: 'The end date passed',
  SELLER_ENDED: 'You ended it',
  ADMIN_ENDED: 'Ended by our team',
};

/** The list filter, in the website's order and wording. */
export const CAMPAIGN_STATUS_FILTERS = [
  { value: '', label: 'All campaigns' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'SUBMITTED', label: 'In review' },
  { value: 'APPROVED', label: 'Scheduled' },
  { value: 'ACTIVE', label: 'Running' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'ENDED', label: 'Ended' },
  { value: 'REJECTED', label: 'Not approved' },
];

function titleCase(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export const campaignLabel = (status: string) => CAMPAIGN_LABELS[status] ?? titleCase(status);
export const campaignTone = (status: string): CampaignTone => CAMPAIGN_TONES[status] ?? 'neutral';
export const endReasonLabel = (reason: string) => END_REASON_LABELS[reason] ?? titleCase(reason);

/**
 * Basis points to a readable percentage. DISPLAY ONLY.
 *
 * The integer is what the server computes and stores; this is the one place it
 * becomes a decimal, and the result is never sent back. 2500 -> "25%".
 */
export function formatBasisPoints(bp: number | null | undefined): string {
  if (typeof bp !== 'number' || !Number.isInteger(bp)) return '—';
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

/**
 * How much of the budget is gone, for a progress bar. DISPLAY ONLY.
 *
 * Clamped to 0–100 so a bar can never draw past its track. The figures beside
 * the bar are the server's own `spend`, `budget` and `remainingBudget`.
 */
export function spendPercent({ spend = 0, budget = 0 }: { spend?: number; budget?: number }): number {
  if (!budget) return 0;
  return Math.max(0, Math.min(100, Math.round((spend / budget) * 100)));
}

/** A date as the seller's dashboard shows it. */
export function dateLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function dateTimeLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
}
