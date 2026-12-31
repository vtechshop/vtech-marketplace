import { isGatewayAttempt } from '@/features/payments/paymentRecovery';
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

const IN_FLIGHT = ['INITIATED', 'PENDING'];

/**
 * Red is for something that went WRONG.
 *
 * CANCELLED used to share FAILED's danger tone, so a customer who deliberately
 * backed out of a payment saw the same alarming red as a refused one — two
 * different outcomes rendered identically. A cancellation is the customer's own
 * decision; it is neutral, not an error.
 */
export function paymentTone(status) {
  if (status === 'PAID') return 'success';
  if (status === 'FAILED') return 'danger';
  if (status === 'CANCELLED' || status === 'REFUNDED') return 'neutral';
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
 * The badge for a whole payment, not just its status field.
 *
 * An expired attempt arrives as `status: FAILED` with `failure.code: EXPIRED`.
 * Reading the status alone put a red "Failed" badge directly above the amber
 * "This payment attempt expired" alert — the header and the body telling the
 * customer two different things about the same attempt. The server's status is
 * unchanged; the badge simply reads the same fact the alert already reads.
 */
export function paymentBadge(payment) {
  if (payment?.status === 'FAILED' && payment?.failure?.code === 'EXPIRED') {
    return { tone: 'warning', label: 'Expired' };
  }
  return { tone: paymentTone(payment?.status), label: paymentLabel(payment?.status) };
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
  // Closed by the server because another payment for the order went through.
  if (payment?.failure?.code === 'SUPERSEDED') return 'This attempt was not needed';
  if (payment?.status === 'CANCELLED') return 'Payment cancelled';
  if (payment?.failure?.code === 'EXPIRED') return 'This payment attempt expired';
  return 'Payment failed';
}

/**
 * What the reader should do next, given how the attempt ended.
 *
 * AN EXPIRED ATTEMPT DOES NOT PROMISE "NOTHING WAS CHARGED". The window can
 * close while the customer is still paying, and the gateway may take the money
 * a moment later. The server then matches it to the order, or refunds it in
 * full — so that is what is said. The app says the same (checkout/payment.tsx).
 *
 * A GATEWAY (RAZORPAY OR CASHFREE) ATTEMPT reaches this only once the server has confirmed with the
 * gateway that nothing was captured or is in flight, so it promises nothing
 * either way. While that is unconfirmed the page shows the verifying message.
 */
export function failureGuidance(payment) {
  if (isGatewayAttempt(payment)) {
    return 'This attempt is closed and your order is still waiting. You can start a new payment.';
  }
  if (payment?.failure?.code === 'SUPERSEDED') {
    return 'Another payment for this order went through, so this attempt was closed. If you are charged for this one as well, it is refunded in full automatically.';
  }
  if (payment?.status === 'CANCELLED') {
    return 'You cancelled this attempt. Your order is still waiting and nothing has been charged.';
  }
  if (payment?.failure?.code === 'EXPIRED') {
    return 'Payment attempts are held open for a limited time, and this one closed before the payment was confirmed. Your order is still waiting — start a new attempt when you are ready. If your bank shows this payment as taken, it is matched to your order automatically, or refunded in full.';
  }
  return 'Nothing has been charged and your order is still waiting.';
}
