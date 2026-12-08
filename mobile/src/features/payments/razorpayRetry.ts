import type { PaymentDTO, PaymentRecovery } from '../../api/types';

/**
 * ==========================================================================
 *  READING THE SERVER'S PAYMENT-RECOVERY DECISION
 * ==========================================================================
 *
 * `paymentRecovery` arrives with the order (`GET /customer/orders/:id`):
 *
 *   { retryEligible, retryBlockReason, requiresGatewayConfirmation }
 *
 * THE SERVER DECIDES, from the order's whole attempt history and the gateway's
 * own answer. Nothing here re-derives that decision: no status list, failure code
 * or message is examined to work out whether a retry is safe. The server enforces
 * the same decision when a payment is started, so a stale screen is refused there.
 *
 * Providers that do not need the gateway's confirmation (the mock) keep the
 * behaviour they always had: `requiresGatewayConfirmation` is false for them.
 * The same helpers live on the website (`features/payments/paymentRecovery.js`).
 */

/** How many of an order's attempts the screen reads. The server reads them all. */
export const ATTEMPT_PAGE_SIZE = 20;

/** The 409 the server answers with when a new payment is unsafe. */
export const PAYMENT_RETRY_BLOCKED = 'PAYMENT_RETRY_BLOCKED';

export const UNRESOLVED_PAYMENT_MESSAGE =
  'Payment status is still being confirmed. Please check the status before trying another payment. If money has been debited, do not pay again while we verify the transaction.';

const isRazorpay = (attempt: PaymentDTO) => attempt.provider === 'razorpay';

/** Is a gateway payment on this order still being established? */
export function isPaymentBeingVerified(recovery: PaymentRecovery | null | undefined): boolean {
  return Boolean(
    recovery?.requiresGatewayConfirmation &&
      !recovery.retryEligible &&
      recovery.retryBlockReason !== 'ORDER_NOT_PAYABLE',
  );
}

/**
 * Must the payment screen hold off offering another way to pay?
 *
 * With no decision to read, an attempt at a gateway that needs one counts as
 * held: an answer that did not arrive is not a yes.
 */
export function isRecoveryHeld(
  recovery: PaymentRecovery | null | undefined,
  attempts: PaymentDTO[] | undefined,
): boolean {
  if (recovery) return isPaymentBeingVerified(recovery);
  return (attempts ?? []).some(isRazorpay);
}

/** Does the screen need to ask the server again before starting anything new? */
export function needsRecoveryCheck(
  recovery: PaymentRecovery | null | undefined,
  attempts: PaymentDTO[] | undefined,
): boolean {
  return Boolean(recovery?.requiresGatewayConfirmation) || (attempts ?? []).some(isRazorpay);
}

/** The newest gateway attempt: the one to show while the order is held. */
export function heldAttempt(attempts: PaymentDTO[] | undefined): PaymentDTO | null {
  return (attempts ?? []).find(isRazorpay) ?? null;
}
