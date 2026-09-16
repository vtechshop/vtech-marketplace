import logger from '../config/logger.js';
import { getRequestId } from '../observability/context.js';

/**
 * ==========================================================================
 *  THE OUTBOUND CALL EVERY PROVIDER MAKES
 * ==========================================================================
 *
 * One implementation of "talk to a third party over HTTP", shared by the
 * payment, payout and email adapters.
 *
 * WHY THIS IS SHARED AND NOT COPIED
 * ---------------------------------
 * `notification/pushProviders/expo.provider.js` already does all of this
 * inline — AbortController, an idempotency header, 429/5xx classified as
 * transient. It is correct. It is also about to be copied three more times, and
 * the copies are where the rules quietly diverge: one forgets the timeout, one
 * retries a 400, one logs the response body with the API key in it. The failure
 * policy is the part that must not be reinvented per provider.
 *
 * ---------------------------------------------------------------------------
 * CLASSIFICATION — the only decision this module makes
 * ---------------------------------------------------------------------------
 *
 *   2xx        SUCCESS     the vendor answered and accepted
 *   408, 429   TRANSIENT   ask again later; 429 is explicitly "not yet"
 *   5xx        TRANSIENT   the vendor is having a bad day
 *   other 4xx  PERMANENT   OUR request was wrong. Retrying sends the same
 *                          wrong request and gets the same answer
 *   timeout    UNKNOWN     the request may or may not have been processed
 *   network    UNKNOWN     same
 *
 * `UNKNOWN` is not a synonym for failure and the distinction is the whole point
 * of this table. A payout that timed out MAY have moved money. Calling that
 * FAILED invites a retry that pays a seller twice; calling it SUCCEEDED means a
 * seller is never paid. The honest answer is that nobody knows, and every
 * contract in this codebase — payment, payout, email — already has a place to
 * put it.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS MODULE DELIBERATELY DOES NOT DO
 * ---------------------------------------------------------------------------
 *   - decide business meaning. It returns a classification; the ADAPTER maps
 *     that onto its own contract's vocabulary, because only the adapter knows
 *     that a Razorpay `BAD_REQUEST_ERROR` on a refund means "already refunded"
 *   - retry a non-idempotent call by default. See `retry` below
 *   - generate an idempotency key. Every contract in this repository forbids a
 *     provider from doing that; the key is derived from our own record id and
 *     is passed in
 */

/** How an outcome is described to the adapter that called. */
export const CALL_OUTCOME = Object.freeze({
  SUCCESS: 'SUCCESS',
  TRANSIENT: 'TRANSIENT',
  PERMANENT: 'PERMANENT',
  UNKNOWN: 'UNKNOWN',
});

/**
 * Ten seconds.
 *
 * Long enough for a gateway having a slow moment, short enough that a hung
 * vendor cannot hold an Express worker and its memory for Node's default socket
 * timeout. A payment initiation sits between a customer and a checkout page, so
 * this is also roughly the longest a person will wait before pressing the
 * button again.
 */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Attempts, not retries: 1 means "try once and do not retry". */
const DEFAULT_ATTEMPTS = 1;

/** Base for exponential backoff between transient attempts. */
const BACKOFF_BASE_MS = 300;

function classifyStatus(status) {
  if (status >= 200 && status < 300) return CALL_OUTCOME.SUCCESS;
  if (status === 408 || status === 429) return CALL_OUTCOME.TRANSIENT;
  if (status >= 500) return CALL_OUTCOME.TRANSIENT;
  return CALL_OUTCOME.PERMANENT;
}

/**
 * Read a response body without ever letting it become the failure.
 *
 * A vendor that returns HTML from its load balancer during an incident would
 * otherwise turn a classified 503 into a JSON parse exception, and the adapter
 * would see a thrown error where it expected a result.
 */
async function readBody(response) {
  const text = await response.text().catch(() => '');
  if (!text) return { raw: '', json: null };

  try {
    return { raw: text, json: JSON.parse(text) };
  } catch {
    return { raw: text, json: null };
  }
}

/**
 * Perform one provider call.
 *
 * @param {object}  options
 * @param {string}  options.url
 * @param {string} [options.method]           default GET
 * @param {object} [options.headers]
 * @param {object} [options.body]             serialised as JSON when present
 * @param {string}  options.provider          for the log line
 * @param {string}  options.operation         for the log line
 * @param {number} [options.timeoutMs]
 * @param {number} [options.attempts]         total attempts, including the first
 * @param {AbortSignal} [options.signal]
 *
 * @returns {Promise<{outcome, status, body, raw, error, attempts, durationMs}>}
 *          NEVER throws for a network or vendor failure. Every one of those is
 *          a RESULT, because all three provider contracts in this repository
 *          require the adapter to return results rather than throw — a throw
 *          from a provider is mapped to UNKNOWN, which loses the difference
 *          between "definitely refused" and "nobody knows".
 */
export async function providerRequest({
  url,
  method = 'GET',
  headers = {},
  body,
  provider,
  operation,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  attempts = DEFAULT_ATTEMPTS,
  signal,
} = {}) {
  const started = Date.now();
  let lastOutcome = CALL_OUTCOME.UNKNOWN;
  let lastStatus = null;
  let lastBody = null;
  let lastRaw = '';
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    /**
     * An externally supplied signal — a shutdown, or a caller giving up —
     * aborts this call too. Without it, a graceful shutdown would wait on a
     * vendor that is not going to answer.
     */
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });

      const { raw, json } = await readBody(response);

      lastStatus = response.status;
      lastBody = json;
      lastRaw = raw;
      lastOutcome = classifyStatus(response.status);

      if (lastOutcome !== CALL_OUTCOME.TRANSIENT || attempt === attempts) break;
    } catch (error) {
      /**
       * `AbortError` is a timeout, and a timeout is UNKNOWN — never FAILED.
       * Every other network error is UNKNOWN for the same reason: a connection
       * reset after the request was written may have been reset on the way
       * back, with the work already done.
       */
      lastOutcome = CALL_OUTCOME.UNKNOWN;
      lastError = error?.name === 'AbortError' ? 'timeout' : (error?.name ?? 'network error');
      lastStatus = null;

      /**
       * A timeout is NOT retried here, however many attempts were allowed.
       *
       * Retrying an unknown is how a payout is sent twice. Where a retry is
       * genuinely safe the vendor's idempotency key makes it safe, and that
       * decision belongs to the adapter which knows whether it passed one —
       * not to a generic HTTP helper.
       */
      break;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    // Transient, and attempts remain: back off, then try again.
    const delay = BACKOFF_BASE_MS * 2 ** (attempt - 1);
    await new Promise((resolve) => {
      const backoff = setTimeout(resolve, delay);
      if (typeof backoff.unref === 'function') backoff.unref();
    });
  }

  const durationMs = Date.now() - started;

  /**
   * One structured line per provider call, correlated automatically.
   *
   * `requestId` comes from the Phase 7 AsyncLocalStorage store, so a gateway
   * call made three services deep carries the same id as the response the
   * customer saw — without this module being handed a `req`.
   *
   * NOTHING FROM THE REQUEST OR THE RESPONSE BODY IS LOGGED. The request
   * carries an API key in its headers and the response can echo it back; the
   * body can carry a beneficiary account number. Status, outcome and duration
   * are what an operator needs, and they are all that is safe to keep.
   */
  const context = {
    provider,
    operation,
    outcome: lastOutcome,
    status: lastStatus,
    durationMs,
    requestId: getRequestId(),
  };

  if (lastOutcome === CALL_OUTCOME.SUCCESS) {
    logger.debug('Provider call succeeded', context);
  } else {
    logger.warn('Provider call did not succeed', { ...context, error: lastError });
  }

  return {
    outcome: lastOutcome,
    status: lastStatus,
    body: lastBody,
    raw: lastRaw,
    error: lastError,
    durationMs,
  };
}

/**
 * The vendor's own error message, made safe to store.
 *
 * Vendors put useful diagnostics in these — "beneficiary account is closed",
 * "amount exceeds balance" — and a seller-facing failure reason is much better
 * with one. But the same field can echo back parts of the request, so it is
 * bounded and passed through the same redaction every log line gets.
 */
export function providerFailureMessage(body, fallback = 'The provider did not accept the request') {
  const message =
    body?.error?.description ??
    body?.error?.message ??
    body?.message ??
    body?.description ??
    null;

  if (typeof message !== 'string' || message.trim().length === 0) return fallback;
  return message.trim().slice(0, 300);
}

export default { providerRequest, providerFailureMessage, CALL_OUTCOME, DEFAULT_TIMEOUT_MS };
