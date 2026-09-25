/**
 * ==========================================================================
 *  PAYMENT PROVIDER CONTRACT
 * ==========================================================================
 *
 * `payment.service.js` is the only file that knows the business rules, and it
 * knows NOTHING about any particular gateway. A provider is a plain object with
 * the six functions below. Adding Razorpay, Stripe or PayU means writing one
 * such object and registering it — no business logic moves, and no `if
 * (provider === 'razorpay')` appears anywhere.
 *
 * That separation is not architectural neatness. Payment gateways get swapped:
 * pricing changes, a provider drops a method, a market needs a local one. When
 * that happens the code that must NOT be touched is the code that decides
 * whether an order is paid for.
 *
 * -------------------------------------------------------------------------
 * THE CONTRACT
 * -------------------------------------------------------------------------
 *
 * name: string
 *   Stored on every Payment. Must be stable — it is how historical records are
 *   reconciled years later.
 *
 * supportsMethod(method): boolean
 *   PAYMENT_METHOD value in, yes/no out.
 *
 * createPayment({ payment, order }) -> Promise<{
 *   providerPaymentId, providerOrderId?, redirectUrl?, expiresAt?, status?
 * }>
 *   Opens an attempt at the gateway. MAY be slow: it is a network call to a
 *   third party and is deliberately made OUTSIDE any database transaction.
 *
 * verifyPayment({ payment, providerPayload }) -> Promise<{
 *   verified, status, reference?, amount?, currency?, failure? }>
 *   Asks the PROVIDER what happened. The argument is called `providerPayload`
 *   rather than `result` for a reason: it is attacker-controlled data that
 *   arrived through a browser. A provider implementation must treat it as a
 *   lookup key or a signed blob, never as the answer.
 *
 * verifyWebhookSignature({ rawBody, headers }) -> boolean
 *   Authenticates a callback. Must compare in constant time and must read the
 *   RAW body — re-serialising parsed JSON changes the bytes and breaks every
 *   real gateway's signature.
 *
 * parseWebhookEvent({ body, headers }) -> {
 *   eventId, eventType, providerPaymentId, status, reference?, amount?,
 *   currency?, failure? }
 *   Normalises a callback into the vocabulary this system uses.
 *
 * refund({ payment, amount, reason, idempotencyKey }) -> Promise<{
 *   providerRefundId, status }>
 *   `amount` is integer minor units and has already been checked against what
 *   is refundable. The provider must pass `idempotencyKey` through to the
 *   gateway wherever the gateway supports one.
 *
 * -------------------------------------------------------------------------
 * WHAT A PROVIDER MUST NEVER DO
 * -------------------------------------------------------------------------
 *   - Trust an amount, currency or status supplied by the browser.
 *   - Read `process.env` directly. Configuration comes from `config/env.js`.
 *   - Log or return a secret, a signature, or full card/UPI details.
 *   - Report `verified: true` on anything it did not actually check.
 */

/** Normalised outcomes a provider may report, in this system's own words. */
export const PROVIDER_OUTCOME = Object.freeze({
  PAID: 'PAID',
  PENDING: 'PENDING',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  /**
   * Money the gateway has sent BACK — a chargeback, or a refund issued in the
   * provider's own dashboard rather than through our admin endpoint.
   *
   * It is not a payment outcome and never reaches `applyOutcome`: the payment
   * was and remains paid, and what changed is how much of it has since been
   * returned. `parseWebhookEvent` reports it, and `handleWebhook` routes it to
   * the refund recorder instead.
   *
   * An event carrying this status MUST also carry:
   *   refund: { providerRefundId: string, amount: integer minor units }
   * `providerRefundId` is the gateway's own id for the refund and is what
   * makes recording it idempotent — a redelivered callback, or a callback
   * about a refund we ourselves issued, resolves to the same row.
   *
   * Reporting it as PAID — which is what this used to do — sent it to
   * `applyOutcome`, which found the payment already terminal and discarded it.
   * The money was gone and the ledger never heard.
   */
  REFUNDED: 'REFUNDED',
});

export const PROVIDER_OUTCOME_VALUES = Object.freeze(Object.values(PROVIDER_OUTCOME));

/**
 * Fails loudly at registration if an implementation is missing a function.
 * A gateway that silently lacks `verifyWebhookSignature` would accept forged
 * callbacks, so this is checked at boot rather than discovered in production.
 */
const REQUIRED = Object.freeze([
  'supportsMethod',
  'createPayment',
  'verifyPayment',
  'verifyWebhookSignature',
  'parseWebhookEvent',
  'refund',
]);

export function assertProviderShape(provider) {
  if (!provider || typeof provider.name !== 'string' || provider.name.length === 0) {
    throw new Error('A payment provider must expose a non-empty string `name`');
  }

  const missing = REQUIRED.filter((fn) => typeof provider[fn] !== 'function');
  if (missing.length > 0) {
    throw new Error(
      `Payment provider "${provider.name}" is missing: ${missing.join(', ')}. ` +
        'See services/payment/provider.contract.js.',
    );
  }

  return provider;
}

export default { PROVIDER_OUTCOME, PROVIDER_OUTCOME_VALUES, assertProviderShape };
