/** SaaS S5. A store's status as administrators read it: label and badge tone. Same words as the seller's screen. */
export const STORE_STATUS_LABELS = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PUBLISHED: { label: 'Open', tone: 'success' },
  PAUSED: { label: 'Paused', tone: 'warning' },
  SUSPENDED: { label: 'Suspended', tone: 'danger' },
};

export const statusOf = (status) => STORE_STATUS_LABELS[status] ?? { label: status, tone: 'neutral' };

export function formatDay(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The server's limits for a moderation reason (constants/stores.js). */
export const REASON_MIN = 5;
export const REASON_MAX = 500;
