/**
 * Reading the server's payment-recovery decision.
 *
 * `paymentRecovery` arrives with the order (`GET /customer/orders/:id`):
 *
 *   { retryEligible, retryBlockReason, requiresGatewayConfirmation }
 *
 * THE SERVER DECIDES, FROM THE WHOLE ATTEMPT HISTORY AND THE GATEWAY'S OWN ANSWER.
 * Nothing here re-derives that decision: no status list, no failure code and no
 * message is examined to work out whether a retry is safe. The server also
 * enforces it when a payment is started, so a stale screen is refused there.
 *
 * Providers that do not need the gateway's confirmation (the mock) keep the
 * behaviour they always had: `requiresGatewayConfirmation` is false for them.
 */

/** The 409s the server answers with when a payment or cancellation is unsafe. */
export const PAYMENT_RETRY_BLOCKED = 'PAYMENT_RETRY_BLOCKED';
export const PAYMENT_UNRESOLVED = 'PAYMENT_UNRESOLVED';

/**
 * The providers whose attempts only the gateway can settle: a browser callback
 * proves nothing, so an attempt of theirs holds a second payment until the
 * server's decision lifts it. The mock is not one of them.
 */
export const GATEWAY_PROVIDERS = Object.freeze(['razorpay', 'cashfree']);
export const isGatewayAttempt = (attempt) => GATEWAY_PROVIDERS.includes(attempt?.provider);

export const PAYMENT_VERIFYING_MESSAGE =
  'Payment status is still being confirmed. Please check the status before trying another payment. If money has been debited, do not pay again while we verify the transaction.';

/** Is a gateway payment on this order still being established? */
export function isPaymentBeingVerified(recovery) {
  return Boolean(
    recovery?.requiresGatewayConfirmation
      && !recovery.retryEligible
      && recovery.retryBlockReason !== 'ORDER_NOT_PAYABLE',
  );
}

/**
 * Must the payment page hold off offering another way to pay?
 *
 * With no decision to read, an attempt at a gateway that needs one counts as
 * held: an answer that did not arrive is not a yes.
 */
export function isRecoveryHeld(recovery, attempts) {
  if (recovery) return isPaymentBeingVerified(recovery);
  return (attempts ?? []).some((attempt) => isGatewayAttempt(attempt));
}

/** Does the page need to ask the server again before starting anything new? */
export function needsRecoveryCheck(recovery, attempts) {
  return (
    Boolean(recovery?.requiresGatewayConfirmation)
    || (attempts ?? []).some((attempt) => isGatewayAttempt(attempt))
  );
}

/** The newest gateway attempt: the one to show while the order is held. */
export function heldAttempt(attempts) {
  return (attempts ?? []).find((attempt) => isGatewayAttempt(attempt)) ?? null;
}
