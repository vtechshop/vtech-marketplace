/**
 * Order status presentation.
 *
 * Lives outside the page components so a status never means one colour on the
 * list and another on the detail view — and so neither file has to export a
 * non-component, which breaks React Fast Refresh.
 */

const DANGER = ['CANCELLED', 'REFUNDED', 'DISPUTED'];
const SUCCESS = ['COMPLETED', 'DELIVERED', 'BUYER_CONFIRMED'];
const PENDING = ['PENDING', 'PAYMENT_PENDING', 'REFUND_REQUESTED', 'RETURNED'];

export function statusTone(status) {
  if (DANGER.includes(status)) return 'danger';
  if (SUCCESS.includes(status)) return 'success';
  if (PENDING.includes(status)) return 'warning';
  return 'brand';
}

/** PAYMENT_PENDING -> "Payment Pending" */
export function statusLabel(status) {
  return String(status)
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
