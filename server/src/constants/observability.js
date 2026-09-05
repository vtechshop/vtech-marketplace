/**
 * ==========================================================================
 *  THE FAILURE TAXONOMY (Phase 7)
 * ==========================================================================
 *
 * Six kinds of failure this platform must never lose track of. Each one is a
 * place where the system can fail QUIETLY — the request returns, the log line
 * is one of thousands, and nobody finds out until a seller asks where their
 * money went.
 *
 * Why a closed vocabulary rather than free-text log messages:
 *
 *   - a message gets reworded and the alert that matched it stops firing
 *   - "payment failed" and "Payment provider threw" are the same incident to a
 *     human and two different incidents to a dashboard
 *   - an error tracker groups by fingerprint; a stable `failure` attribute is
 *     the fingerprint that survives a copy edit
 *
 * These strings are therefore part of the operational contract, exactly like
 * `ERROR_CODES` is part of the API contract. Rewording one breaks an alert
 * somewhere, so they are treated as append-only.
 */
export const FAILURE = Object.freeze({
  /** A gateway refused, threw, or reported an amount we did not ask for. */
  PAYMENT: 'PAYMENT_FAILURE',

  /**
   * A gateway callback that could not be trusted or could not be applied —
   * a bad signature, an unknown payment, a mismatched amount. Distinct from
   * PAYMENT because the caller is the gateway, not a customer: nobody is
   * watching a screen, and the only evidence is this record.
   */
  WEBHOOK: 'WEBHOOK_FAILURE',

  /** Money leaving the platform did not leave, or its outcome is UNKNOWN. */
  PAYOUT: 'PAYOUT_FAILURE',

  /** A notification was not created, not queued, or not delivered. */
  NOTIFICATION: 'NOTIFICATION_FAILURE',

  /**
   * Stock could not be held for an order.
   *
   * Usually legitimate — someone else bought the last unit — which is exactly
   * why it needs a name. A steady trickle is a marketplace working; a spike is
   * either a stock-sync bug or a counter that has drifted, and the two are
   * indistinguishable without a rate to look at.
   */
  INVENTORY_RESERVATION: 'INVENTORY_RESERVATION_FAILURE',

  /**
   * A 5xx nobody predicted: a thrown TypeError, a null dereference, anything
   * that reached the error handler without being an `ApiError` we raised.
   * `isOperational: false` is the marker; see middleware/errorHandler.js.
   */
  UNEXPECTED: 'UNEXPECTED_ERROR',
});

export const FAILURE_VALUES = Object.freeze(Object.values(FAILURE));

/**
 * Severity, in the vocabulary both Sentry and OpenTelemetry understand.
 *
 * Sentry calls it `level`, OTel calls it `severityText`; the words below are
 * the intersection, so an adapter for either maps them without a lookup table.
 */
export const SEVERITY = Object.freeze({
  ERROR: 'error',
  WARN: 'warn',
  INFO: 'info',
  DEBUG: 'debug',
});

export default { FAILURE, FAILURE_VALUES, SEVERITY };
