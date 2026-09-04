import crypto from 'node:crypto';
import { FAILURE_KIND } from '../../../constants/notifications.js';
import { SEND_STATUS } from '../provider.contract.js';

/**
 * ==========================================================================
 *  MOCK EMAIL PROVIDER — development and test only.
 * ==========================================================================
 *
 * REFUSED IN PRODUCTION. `providers/index.js` throws rather than resolving this
 * when NODE_ENV is production, with no override flag.
 *
 * The failure it prevents is subtle but real: a platform that records every
 * notification as SENT while no email ever leaves. Unlike a mock payment, which
 * a customer notices within minutes, nobody notices this until somebody asks
 * why they never got their order confirmation — and by then the delivery
 * records all say SENT, so there is nothing to investigate.
 *
 * -------------------------------------------------------------------------
 * DETERMINISTIC, NOT RANDOM
 * -------------------------------------------------------------------------
 * A mock that fails randomly makes tests flaky, and a flaky test is one that
 * gets deleted. Every outcome is derived from the RECIPIENT ADDRESS, which is
 * the one input a test controls end to end through the real API:
 *
 *   bounce@…      -> FAILED / PERMANENT    (invalid address; never retried)
 *   softfail@…    -> FAILED / TRANSIENT    (rate limit; retried)
 *   timeout@…     -> UNKNOWN               (no answer; parks for a human)
 *   throw@…       -> throws                (transport failure; service maps it)
 *   anything else -> SENT
 *
 * -------------------------------------------------------------------------
 * IT REMEMBERS, BECAUSE IDEMPOTENCY IS THE THING UNDER TEST
 * -------------------------------------------------------------------------
 * A real provider that supports idempotency keys refuses a duplicate and
 * returns the original send. A mock that happily accepted the same key twice
 * would let a double-send bug pass every test, so this keeps an in-process map
 * and replays the first result.
 *
 * That map is also what makes `verify()` meaningful: it can answer what "the
 * provider" thinks happened, independently of our own records, which is exactly
 * what an UNKNOWN delivery needs.
 *
 * `sent` is exposed so a spec can assert on what was actually transmitted —
 * that a script tag was escaped, that a bank detail is absent — which is the
 * only way to test the security properties of the rendered output.
 */

/** idempotencyKey -> the result the "transport" recorded first. */
const accepted = new Map();

/** Everything the mock "transmitted", for assertions. Never used in production. */
const sent = [];

function referenceFor(idempotencyKey) {
  const digest = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
  return `MOCKMSG_${digest.slice(0, 20).toUpperCase()}`;
}

function outcomeFor(to = '') {
  const address = String(to).toLowerCase();

  if (address.startsWith('bounce@')) {
    return {
      status: SEND_STATUS.FAILED,
      failureKind: FAILURE_KIND.PERMANENT,
      failure: 'The recipient address does not exist.',
    };
  }
  if (address.startsWith('softfail@')) {
    return {
      status: SEND_STATUS.FAILED,
      failureKind: FAILURE_KIND.TRANSIENT,
      failure: 'Rate limited by the provider.',
    };
  }
  if (address.startsWith('timeout@')) {
    return {
      status: SEND_STATUS.UNKNOWN,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: 'The provider did not respond in time.',
    };
  }

  return { status: SEND_STATUS.SENT };
}

export const mockEmailProvider = Object.freeze({
  name: 'mock',

  async send({ to, subject, text, html, idempotencyKey, notificationId } = {}) {
    // A genuine transport failure, so the service's throw-handling has
    // something real to exercise.
    if (String(to).toLowerCase().startsWith('throw@')) {
      throw new Error('ECONNREFUSED: could not reach the mail transport');
    }

    if (accepted.has(idempotencyKey)) {
      return { ...accepted.get(idempotencyKey), replayed: true };
    }

    const outcome = outcomeFor(to);

    const result = {
      ...outcome,
      providerReference:
        outcome.status === SEND_STATUS.FAILED ? null : referenceFor(idempotencyKey),
    };

    /**
     * An UNKNOWN outcome is recorded on the transport's side as SENT: the
     * message WAS accepted, we just did not hear the answer. That asymmetry is
     * what makes the later `verify()` able to resolve it, and what makes the
     * recovery test meaningful rather than circular.
     */
    accepted.set(idempotencyKey, {
      ...result,
      status: outcome.status === SEND_STATUS.UNKNOWN ? SEND_STATUS.SENT : outcome.status,
      providerReference: result.providerReference ?? referenceFor(idempotencyKey),
    });

    if (outcome.status !== SEND_STATUS.FAILED) {
      sent.push({ to, subject, text, html, notificationId, at: new Date() });
    }

    return result;
  },

  /**
   * What does the transport say happened?
   *
   * Answers from the accepted map, NOT from the delivery document. A verify
   * that read our own record would confirm whatever we already believed, which
   * is the opposite of what reconciliation is for.
   */
  async verify({ delivery } = {}) {
    const key = `notification-delivery:${delivery?._id?.toString()}`;
    const recorded = accepted.get(key);

    if (!recorded) {
      return { status: SEND_STATUS.FAILED, failure: 'The provider has no record of this message.' };
    }

    return { status: recorded.status, providerReference: recorded.providerReference ?? null };
  },
});

/** Test helpers. The mock is refused in production, so these never run there. */
export function __sentEmails() {
  return sent;
}

export function __resetMockEmailProvider() {
  accepted.clear();
  sent.length = 0;
}

export default mockEmailProvider;
