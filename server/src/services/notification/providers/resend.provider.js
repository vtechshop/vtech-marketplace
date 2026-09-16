import env from '../../../config/env.js';
import { FAILURE_KIND } from '../../../constants/notifications.js';
import { SEND_STATUS } from '../provider.contract.js';
import { providerRequest, providerFailureMessage, CALL_OUTCOME } from '../../providerHttp.js';

/**
 * ==========================================================================
 *  RESEND — email provider adapter
 * ==========================================================================
 *
 * An ADAPTER. `notificationDelivery.service.js` owns every rule — who is told,
 * whether a preference suppresses it, how many attempts are allowed, when the
 * next one happens — and none of it is touched here.
 *
 * ---------------------------------------------------------------------------
 * ⚠  NOT YET VERIFIED AGAINST RESEND
 * ---------------------------------------------------------------------------
 * Written against Resend's published API; nobody has run it against a real key.
 * `config/productionSafety.js` refuses to boot production on it until
 * `PROVIDER_SANDBOX_VERIFIED` contains `email`.
 *
 * ---------------------------------------------------------------------------
 * IT RETURNS RESULTS. IT DOES NOT THROW.
 * ---------------------------------------------------------------------------
 * The contract is explicit about this and it is the most important rule in the
 * file. A rejected address, a rate limit and a bounced domain are RESULTS, and
 * returning them as results is what lets the service classify them:
 *
 *   FAILED + PERMANENT   never retried. The address is wrong; trying again
 *                        wastes an attempt and damages sender reputation
 *   FAILED + TRANSIENT   retried on the service's schedule
 *   UNKNOWN              parked for a human. NEVER retried automatically
 *
 * Throwing collapses all three into UNKNOWN, and UNKNOWN is the most expensive
 * of the three because nothing recovers it without a person.
 *
 * ---------------------------------------------------------------------------
 * WHY THERE IS NO `verify()`
 * ---------------------------------------------------------------------------
 * The contract makes it optional, and Resend has no endpoint that answers "did
 * the message I sent under this idempotency key actually go?" — its retrieve
 * endpoint needs the id that a timed-out request never returned. Omitting it is
 * honest: an UNKNOWN delivery then waits for a human, which is the correct
 * outcome, rather than being resolved by a guess dressed up as a check.
 */

const API_URL = 'https://api.resend.com/emails';

/**
 * Eight seconds.
 *
 * Shorter than the payment adapter's ten, because nobody is waiting on a
 * screen: this runs inside the delivery worker, and a slow provider should free
 * the worker to drain the rest of the queue rather than hold it. A message that
 * times out is UNKNOWN and stays for a human either way.
 */
const TIMEOUT_MS = 8_000;

function apiKey() {
  const key = env.EMAIL_API_KEY;

  if (!key) {
    /**
     * A RESULT, not a throw. An unconfigured transport is a permanent failure
     * for this delivery — retrying cannot conjure a key — and the service needs
     * to record that rather than see an exception it maps to UNKNOWN.
     */
    return null;
  }

  return key;
}

/**
 * Resend's rejections, sorted into "never try again" and "try again later".
 *
 * The default is TRANSIENT, and that asymmetry is deliberate: an unclassified
 * failure is more often a blip than a permanent rejection, and the service's
 * bounded attempt count stops the assumption from costing anything. Getting it
 * wrong the other way — calling a blip permanent — silently drops a real email.
 */
const PERMANENT_ERROR_NAMES = new Set([
  'validation_error',
  'invalid_parameter',
  'missing_required_field',
  'invalid_from_address',
  'invalid_to_address',
  'invalid_attachment',
  'restricted_api_key',
  'not_found',
]);

function classifyPermanentBody(body) {
  const name = body?.name ?? body?.error?.name;
  return typeof name === 'string' && PERMANENT_ERROR_NAMES.has(name);
}

const resendProvider = {
  name: 'resend',

  /**
   * @param {object} input
   * @param {string} input.to
   * @param {string} input.subject
   * @param {string} [input.text]
   * @param {string} [input.html]
   * @param {string} input.idempotencyKey  derived from the delivery id by the
   *                                       service; IDENTICAL on every retry
   * @param {string} [input.notificationId]
   */
  async send({ to, subject, text, html, idempotencyKey, notificationId }) {
    const key = apiKey();

    if (!key) {
      return {
        status: SEND_STATUS.FAILED,
        failureKind: FAILURE_KIND.PERMANENT,
        failure: 'The email transport is not configured (EMAIL_API_KEY).',
      };
    }

    const from = env.EMAIL_FROM;

    if (!from) {
      /**
       * The service already refuses to queue email without a sender, so this is
       * a second line rather than the first. A From address is not something to
       * invent: sending from the wrong one damages a domain's deliverability
       * reputation permanently, and that damage is not reversible by fixing the
       * configuration afterwards.
       */
      return {
        status: SEND_STATUS.FAILED,
        failureKind: FAILURE_KIND.PERMANENT,
        failure: 'No sender identity is configured (EMAIL_FROM).',
      };
    }

    const response = await providerRequest({
      url: API_URL,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        /**
         * Resend honours this for de-duplication. It is derived from the
         * delivery id and is the same on every retry, which is the only thing
         * standing between a timeout and a duplicate email landing in
         * somebody's inbox.
         *
         * The contract forbids a provider generating its own; this passes
         * through what it was given and nothing else.
         */
        'Idempotency-Key': idempotencyKey,
      },
      body: {
        from,
        to: [to],
        subject,
        ...(html ? { html } : {}),
        ...(text ? { text } : {}),
      },
      provider: 'resend',
      operation: 'send',
      timeoutMs: TIMEOUT_MS,
      /**
       * ONE ATTEMPT. Retrying belongs to the delivery service, which owns the
       * schedule, the attempt ceiling and the lease — and which persists its
       * decision, so a crash between attempts does not lose the count. A retry
       * loop here would be a second, invisible retry policy multiplying with
       * the first: three service attempts × three local ones is nine messages
       * to a provider that is already rate-limiting us.
       */
      attempts: 1,
    });

    if (response.outcome === CALL_OUTCOME.SUCCESS) {
      return {
        status: SEND_STATUS.SENT,
        providerReference: response.body?.id ?? null,
      };
    }

    /**
     * A timeout or a network error. NOT a failure — nobody knows whether the
     * message was accepted, and the honest answer is the one that does not
     * double-send.
     */
    if (response.outcome === CALL_OUTCOME.UNKNOWN) {
      return {
        status: SEND_STATUS.UNKNOWN,
        failureKind: FAILURE_KIND.UNKNOWN,
        failure:
          response.error === 'timeout'
            ? 'The email provider did not answer in time.'
            : 'The email provider could not be reached.',
      };
    }

    /**
     * A 429 or a 5xx. Worth another attempt on the service's schedule.
     *
     * Note that a 429 must never become PERMANENT: being told "slow down" and
     * responding by never trying again is how a transient capacity problem
     * turns into permanently undelivered mail.
     */
    if (response.outcome === CALL_OUTCOME.TRANSIENT) {
      return {
        status: SEND_STATUS.FAILED,
        failureKind: FAILURE_KIND.TRANSIENT,
        failure: providerFailureMessage(
          response.body,
          response.status === 429
            ? 'The email provider is rate limiting this sender.'
            : 'The email provider is temporarily unavailable.',
        ),
      };
    }

    /**
     * A 4xx that is not a rate limit: our request was wrong. An invalid
     * recipient, a rejected sender, a revoked key. Retrying sends the same wrong
     * request and, for a bad address, teaches the provider that this sender
     * mails invalid addresses — which is how a domain's reputation is lost.
     *
     * The vendor's own `name` is consulted where present, because Resend
     * distinguishes cases this adapter should not have to guess about.
     */
    return {
      status: SEND_STATUS.FAILED,
      failureKind: FAILURE_KIND.PERMANENT,
      failure: providerFailureMessage(
        response.body,
        /**
         * Resend's own error name where it gave one, so a support ticket can
         * quote something specific. `notificationId` is deliberately NOT echoed
         * in here — it is already on the delivery row, and this field is the one
         * most likely to be shown to a person.
         */
        classifyPermanentBody(response.body)
          ? `The email provider rejected the message (${response.body?.name ?? response.body?.error?.name}).`
          : `The email provider rejected the message (HTTP ${response.status}).`,
      ),
    };
  },
};

export default resendProvider;
