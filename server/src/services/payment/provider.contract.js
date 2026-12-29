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
 * createPayment({ payment, order, customer? }) -> Promise<{
 *   providerPaymentId, providerOrderId?, providerSessionId?, redirectUrl?,
 *   expiresAt?, status?
 * }>
 *   Opens an attempt at the gateway. MAY be slow: it is a network call to a
 *   third party and is deliberately made OUTSIDE any database transaction.
 *   `customer` is the buyer's own record (name, email, phone), for gateways
 *   that require contact details on the order. `providerSessionId` is a
 *   gateway checkout session (Cashfree's payment_session_id), stored on the
 *   Payment and given back to `checkoutParams`.
 *
 * verifyPayment({ payment, providerPayload }) -> Promise<{
 *   verified, rejected?, status, reference?, amount?, currency?, failure? }>
 *   Asks the PROVIDER what happened. The argument is called `providerPayload`
 *   rather than `result` for a reason: it is attacker-controlled data that
 *   arrived through a browser. A provider implementation must treat it as a
 *   lookup key or a signed blob, never as the answer.
 *
 *   `verified: true` means the provider VOUCHES that `status` is the gateway's
 *   own answer for THIS attempt — only then does the service act on it.
 *   `verified: false` means it does not, and the service changes NOTHING: no
 *   status, no stock. A browser's callback that fails a check is not evidence
 *   that the payment failed — it is evidence of nothing — and a gateway that
 *   has not yet confirmed (authorised, pending, a timeout) has not decided.
 *   `rejected: true` additionally says the evidence itself was invalid (a bad
 *   signature, another order's response) rather than merely unconfirmed.
 *   `failure` is `{ code, message }` — see `normalizeFailure` below.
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
 *   `{ ignored: true }` instead says the callback is signed but about nothing
 *   this service acts on (a settlement notice); it is acknowledged and dropped.
 *
 * refund({ payment, amount, reason, idempotencyKey }) -> Promise<{
 *   providerRefundId, status }>
 *   `amount` is integer minor units and has already been checked against what
 *   is refundable. The provider must pass `idempotencyKey` through to the
 *   gateway wherever the gateway supports one.
 *   `status` is one of REFUND_OUTCOME below and nothing else — see there.
 *
 * getPaymentStatus({ payment }) -> Promise<{
 *   status, reference?, amount?, currency?, unresolved?, extraCaptures? }>
 *                                                                   OPTIONAL
 *   Asks the gateway, using ONLY identifiers this server stored on `payment`
 *   (never browser input), what became of an attempt. `status` is PAID,
 *   PENDING (not captured), FAILED or CANCELLED; anything else is read as
 *   unknown. Throw on a timeout or outage — the service reads a throw as
 *   "unknown", never as "failed". The payment-expiry sweep asks this before
 *   closing an attempt, so a payment captured just as it expired is applied
 *   rather than lost. Implement it ONLY where the gateway offers a reliable
 *   lookup that has been exercised against its sandbox; without it the sweep
 *   expires attempts as before, and a capture that arrives later through a
 *   signed webhook is still applied (a late capture).
 *
 *   `unresolved: true` (with PENDING) says money is in flight — authorised but
 *   not captured, or a payment still processing. The sweep then waits rather
 *   than expiring, as it does for an unknown answer. A plain PENDING means
 *   nothing was paid, and the attempt is expired as before.
 *   `extraCaptures` lists any FURTHER captured payment references under the
 *   same attempt. Only the first settles it; the rest are reported for an
 *   operator, never applied twice.
 *
 * checkoutParams({ payment, order, customer }) -> {
 *   keyId, orderId, amount, currency, name, description, prefill } | null
 *                                                                   OPTIONAL
 *   What a client needs to open the gateway's OWN checkout for a live attempt
 *   (Razorpay Standard Checkout). Built from server records only. PUBLIC values
 *   only — a key id, never a key secret or a webhook secret. `null` for a
 *   provider with no client checkout, or an attempt that cannot be opened.
 *
 * requiresGatewayConfirmedRecovery: true                            OPTIONAL
 *   Real money moves at this gateway outside this system's view, so a closed
 *   attempt is not proof that nothing was paid. An order with such an attempt
 *   can be paid again or cancelled only once `getPaymentStatus` confirms nothing
 *   was captured or is in flight (services/paymentRecovery.service.js). Absent,
 *   as on the mock, an attempt's own status is taken as before.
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
   *   refund: { providerRefundId: string, amount: integer minor units,
   *             status: a REFUND_OUTCOME value }
   * `status` is the REFUND's own state. A callback about a refund is not, by
   * being a callback, a statement that the money has arrived.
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
 * WHAT A PROVIDER MAY SAY ABOUT A REFUND. Three words, and no others.
 *
 *   COMPLETED  the gateway has processed the refund. The money is on its way
 *              back and will not be un-sent. ONLY this moves the books: the
 *              payment's refunded total, the order, the seller's settlement and
 *              the affiliate's commission.
 *   PENDING    the gateway has accepted the request and has not yet said it is
 *              done. It may still fail. Nothing is reversed on a PENDING refund
 *              — but it does count against what can still be refunded, because
 *              the request is already with the gateway.
 *   FAILED     nothing was refunded.
 *
 * A provider translates its gateway's own vocabulary into these. It must not
 * return the gateway's word (`processed`, `succeeded`, `SUCCESS`): the service
 * compares against these three, so an invented word would be read as "not
 * completed" at best — which is how a processed refund once sat PENDING for
 * ever while the seller kept the money.
 *
 * AN UNRECOGNISED STATE IS PENDING, NEVER COMPLETED. Treating an unknown word
 * as success reverses a seller for money that may never have gone back;
 * treating it as pending costs a wait for the gateway's own confirmation.
 */
export const REFUND_OUTCOME = Object.freeze({
  COMPLETED: 'COMPLETED',
  PENDING: 'PENDING',
  FAILED: 'FAILED',
});

export const REFUND_OUTCOME_VALUES = Object.freeze(Object.values(REFUND_OUTCOME));

/**
 * Read a provider's refund status as one of the three, whatever it sent.
 *
 * The service calls this on everything a provider hands it, so a provider that
 * breaks the contract cannot move money by doing so.
 */
export function normalizeRefundStatus(status) {
  return REFUND_OUTCOME_VALUES.includes(status) ? status : REFUND_OUTCOME.PENDING;
}

/**
 * A provider's failure, in the one shape the service stores: `{ code, message }`.
 *
 * Providers have answered with plain strings ("Card declined"), which the
 * service then read as `{ code: undefined, message: undefined }` — the reason
 * was lost on the way into the record. Anything a provider hands over goes
 * through here. The code is a short identifier; the message is bounded, and
 * neither ever carries a raw provider payload.
 */
const FAILURE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function normalizeFailure(failure, fallbackCode = 'FAILED') {
  const fallback = FAILURE_CODE.test(fallbackCode) ? fallbackCode : 'FAILED';
  if (failure === null || failure === undefined) return null;

  const bound = (text) => {
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    return trimmed.length ? trimmed.slice(0, 300) : null;
  };

  if (typeof failure === 'string') {
    return { code: fallback, message: bound(failure) };
  }

  if (typeof failure === 'object') {
    const code = typeof failure.code === 'string' && FAILURE_CODE.test(failure.code.trim().toUpperCase())
      ? failure.code.trim().toUpperCase()
      : fallback;
    return { code, message: bound(failure.message) };
  }

  return { code: fallback, message: null };
}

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

export default {
  PROVIDER_OUTCOME,
  PROVIDER_OUTCOME_VALUES,
  REFUND_OUTCOME,
  REFUND_OUTCOME_VALUES,
  normalizeRefundStatus,
  normalizeFailure,
  assertProviderShape,
};
