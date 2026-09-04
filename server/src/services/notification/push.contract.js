/**
 * ==========================================================================
 *  PUSH PROVIDER CONTRACT  (Phase P C6)
 * ==========================================================================
 *
 * The same shape as `provider.contract.js` for email, deliberately. Push and
 * email are two transports for one notification domain, and giving them
 * different contracts would mean two delivery lifecycles, two retry policies
 * and two sets of failure semantics to keep in step.
 *
 * A provider is a TRANSPORT. It knows how to hand a message to a service and
 * report what happened. It decides nothing.
 *
 * ---------------------------------------------------------------------------
 * THE INTERFACE
 * ---------------------------------------------------------------------------
 * name: string
 *   Stable. Recorded on every delivery so a failure months later can be traced
 *   to the right provider's logs.
 *
 * send({ tokens, title, body, data, idempotencyKey, notificationId })
 *   -> Promise<{ status, providerReference?, failureKind?, failure?, invalidTokens? }>
 *
 *   `tokens` is an ARRAY. One person may have several handsets, and every push
 *   service accepts a batch — sending them one at a time would be N round
 *   trips for one notification (Phase C19).
 *
 *   `status` is 'SENT', 'FAILED' or 'UNKNOWN', exactly as for email.
 *
 *   `invalidTokens` is the push-specific addition: the subset of `tokens` the
 *   provider says are permanently dead — the app was uninstalled, or the token
 *   rotated. The service deactivates those devices. Without it a dead handset
 *   is retried on every notification for ever, and the provider eventually
 *   rate-limits the whole sender.
 *
 * ---------------------------------------------------------------------------
 * WHAT A PROVIDER MUST NEVER DO
 * ---------------------------------------------------------------------------
 *   - Decide a recipient, a preference, or whether a notification applies.
 *   - Return SENT unless the service actually accepted the message.
 *   - Log, echo or return a device token. A token is a capability: anyone
 *     holding it can push to that handset.
 *   - Put a credential in a result, an error message or a log line.
 *   - Generate its own idempotency key.
 *
 * ---------------------------------------------------------------------------
 * WHY A PARTIAL BATCH IS 'SENT'
 * ---------------------------------------------------------------------------
 * A batch to three handsets where one token is dead is a SUCCESS for the
 * notification: the person was reached. The dead token is reported through
 * `invalidTokens` and cleaned up, but it must not fail the delivery — retrying
 * would re-notify the two handsets that already received it.
 *
 * A batch fails only when NOBODY was reached.
 */

export const PUSH_RESULT = Object.freeze({
  SENT: 'SENT',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
});

/**
 * Why a send failed, in the vocabulary the delivery service already uses for
 * email. Keeping one vocabulary is what lets `notificationDelivery.service.js`
 * classify a push without knowing it is a push.
 */
export const PUSH_FAILURE_KIND = Object.freeze({
  /** Bad token, rejected payload. Retrying changes nothing. */
  PERMANENT: 'PERMANENT',
  /** Rate limit, provider outage, timeout. Worth another attempt. */
  TEMPORARY: 'TEMPORARY',
  /** The provider did not say. Never retried automatically. */
  UNKNOWN: 'UNKNOWN',
});

/**
 * Assert that a module satisfies the contract.
 *
 * Called by the registry at resolution time, so a provider missing a method
 * fails at startup rather than on the first notification of the day.
 */
export function assertPushProvider(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new TypeError('A push provider must be an object');
  }
  if (typeof provider.name !== 'string' || provider.name.length === 0) {
    throw new TypeError('A push provider must have a stable name');
  }
  if (typeof provider.send !== 'function') {
    throw new TypeError(`Push provider '${provider.name}' must implement send()`);
  }
  return provider;
}

export default { PUSH_RESULT, PUSH_FAILURE_KIND, assertPushProvider };
