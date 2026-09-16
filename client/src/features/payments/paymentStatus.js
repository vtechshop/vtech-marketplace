/**
 * Payment status presentation.
 *
 * The sibling of `features/orders/orderStatus.js`, and here for the same two
 * reasons: a status must not mean one colour on the payment page and another on
 * the order, and a page component that exports a non-component breaks React
 * Fast Refresh.
 *
 * SEMANTICS ARE NOT DECIDED HERE. The server owns what PAID, FAILED, CANCELLED,
 * PENDING and INITIATED mean and when a payment moves between them. This file
 * only decides what colour each one is and how it is spelled for a reader.
 */

const SETTLED_BADLY = ['FAILED', 'CANCELLED'];
const IN_FLIGHT = ['INITIATED', 'PENDING'];

export function paymentTone(status) {
  if (status === 'PAID') return 'success';
  if (status === 'REFUNDED') return 'neutral';
  if (SETTLED_BADLY.includes(status)) return 'danger';
  if (IN_FLIGHT.includes(status)) return 'warning';
  return 'neutral';
}

/** PENDING -> "Pending", PAID -> "Paid". */
export function paymentLabel(status) {
  return String(status)
    .toLowerCase()
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Why an attempt ended, in the reader's terms.
 *
 * An expired attempt is not a refusal and should not read like one: nobody
 * declined anything, the window simply closed while the payment was not
 * completed — and the order is still there to pay for. It arrives as a FAILED
 * payment carrying `failure.code === 'EXPIRED'`, so the page can only tell the
 * difference by looking, which is what this does.
 *
 * The server's own message is preferred wherever it sent one; these are the
 * headings above it.
 */
export function failureHeading(payment) {
  if (payment?.status === 'CANCELLED') return 'Payment cancelled';
  if (payment?.failure?.code === 'EXPIRED') return 'This payment attempt expired';
  return 'Payment failed';
}

/** What the reader should do next, given how the attempt ended. */
export function failureGuidance(payment) {
  if (payment?.status === 'CANCELLED') {
    return 'You cancelled this attempt. Your order is still waiting and nothing has been charged.';
  }
  if (payment?.failure?.code === 'EXPIRED') {
    return 'Payment attempts are held open for a limited time. Nothing was charged, and your order is still waiting — start a new attempt when you are ready.';
  }
  return 'Nothing has been charged and your order is still waiting.';
}
