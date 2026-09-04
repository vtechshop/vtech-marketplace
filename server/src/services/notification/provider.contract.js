import { FAILURE_KIND } from '../../constants/notifications.js';

/**
 * ==========================================================================
 *  EMAIL PROVIDER CONTRACT
 * ==========================================================================
 *
 * `notificationDelivery.service.js` owns every rule — who gets told, whether a
 * preference suppresses it, how many attempts are allowed, when the next one
 * happens — and knows nothing about any particular transport. A provider is a
 * plain object with the two functions below.
 *
 * Same shape as the payment and payout provider contracts, deliberately. A
 * reader who has understood one has understood all three, and the failure
 * policy is the part that must not be reinvented per provider.
 *
 * -------------------------------------------------------------------------
 * THE CONTRACT
 * -------------------------------------------------------------------------
 *
 * name: string
 *   Stored on every delivery. Must be STABLE — it is how a year-old bounce is
 *   traced back to the right provider's logs.
 *
 * send({ to, subject, text, html, idempotencyKey, notificationId })
 *   -> Promise<{ status, providerReference?, failureKind?, failure? }>
 *
 *   `status` is 'SENT', 'FAILED' or 'UNKNOWN'.
 *
 *   `idempotencyKey` MUST be passed to the transport wherever the transport
 *   supports one. It is derived from the delivery id and is identical on every
 *   retry, which is the only thing standing between a timeout and a duplicate
 *   email.
 *
 *   A provider must NOT throw for an ordinary delivery failure. A rejected
 *   address, a rate limit and a bounced domain are RESULTS, and returning them
 *   as results is what lets the service classify them. Throw only for genuine
 *   transport failure, which the service maps to UNKNOWN.
 *
 * verify?({ delivery }) -> Promise<{ status, providerReference?, failure? }>
 *   OPTIONAL. Asks the provider what happened to a send we are unsure about.
 *   A provider that cannot answer omits it, and UNKNOWN deliveries then need a
 *   human — which is the honest outcome rather than a guess.
 *
 * -------------------------------------------------------------------------
 * WHAT A PROVIDER MUST NEVER DO
 * -------------------------------------------------------------------------
 *   - Decide a recipient, a template, or whether a preference applies.
 *   - Return SENT unless the transport actually accepted the message.
 *   - Log, echo or return the message body. It may contain the recipient's
 *     order details, and a provider module is the wrong place for them.
 *   - Put an API key in a result, an error message or a log line.
 *   - Generate its own idempotency key.
 *
 * -------------------------------------------------------------------------
 * WHY THERE IS NO EXACTLY-ONCE GUARANTEE
 * -------------------------------------------------------------------------
 * There cannot be. If a provider accepts a message and the response is lost,
 * nothing on this side can distinguish that from a message that never arrived.
 * The system says UNKNOWN and stops, rather than retrying into a duplicate or
 * claiming a success it did not observe (L26).
 *
 * At-least-once with bounded attempts and an honest UNKNOWN is what email
 * actually supports. Anything stronger would be a lie in a comment.
 */

/** What a provider is allowed to answer. */
export const SEND_STATUS = Object.freeze({
  SENT: 'SENT',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
});

export const SEND_STATUS_VALUES = Object.freeze(Object.values(SEND_STATUS));

const REQUIRED_FUNCTIONS = Object.freeze(['send']);

/**
 * Structural check at registration time.
 *
 * A provider missing `send` would only be discovered when the first
 * notification tried to go out — which is to say, during whatever incident
 * prompted it. Failing at boot is the cheapest place to find it.
 */
export function assertProviderShape(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new TypeError('An email provider must be an object');
  }
  if (typeof provider.name !== 'string' || provider.name.trim().length === 0) {
    throw new TypeError('An email provider must have a stable string name');
  }

  const missing = REQUIRED_FUNCTIONS.filter((fn) => typeof provider[fn] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`Email provider "${provider.name}" is missing: ${missing.join(', ')}`);
  }

  return provider;
}

/**
 * Normalise whatever a provider returned into the contract's vocabulary.
 *
 * An unrecognised shape becomes UNKNOWN rather than FAILED. "The provider said
 * something we do not understand" is not evidence that the message failed, and
 * treating it as failure would schedule a retry that might double-send.
 *
 * The failure kind defaults to TRANSIENT only when the provider said FAILED and
 * did not classify — an unclassified failure is more often a blip than a
 * permanent rejection, and the bounded attempt count stops that assumption from
 * costing anything.
 */
export function normaliseSendResult(result) {
  const status = result?.status;

  if (!SEND_STATUS_VALUES.includes(status)) {
    return {
      status: SEND_STATUS.UNKNOWN,
      providerReference: result?.providerReference ?? null,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: 'The email provider returned an unrecognised result.',
    };
  }

  return {
    status,
    providerReference: result.providerReference ?? null,
    failureKind:
      status === SEND_STATUS.FAILED
        ? (result.failureKind ?? FAILURE_KIND.TRANSIENT)
        : status === SEND_STATUS.UNKNOWN
          ? FAILURE_KIND.UNKNOWN
          : null,
    // Truncated here rather than at every call site. A provider message can be
    // long, and the field it lands in is bounded.
    failure: result.failure ? String(result.failure).slice(0, 500) : null,
  };
}

export default { SEND_STATUS, assertProviderShape, normaliseSendResult };
