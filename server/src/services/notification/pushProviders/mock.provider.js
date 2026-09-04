import crypto from 'node:crypto';
import { PUSH_RESULT, PUSH_FAILURE_KIND } from '../push.contract.js';

/**
 * ==========================================================================
 *  MOCK PUSH PROVIDER — development and tests only
 * ==========================================================================
 *
 * REFUSED IN PRODUCTION, with no override flag. The registry enforces it.
 *
 * The failure a mock push provider causes is the same one a mock email
 * provider causes and is just as quiet: every delivery records SENT, nothing
 * leaves, and nobody notices until somebody asks why they never got a
 * notification.
 *
 * ---------------------------------------------------------------------------
 * DETERMINISTIC BY CONSTRUCTION
 * ---------------------------------------------------------------------------
 * The outcome is derived from the TOKEN, not from a random number and not from
 * a counter. A test asks for a permanent failure by using a token that starts
 * with `invalid-`, and gets one every single run.
 *
 * That matters more than it sounds: a flaky provider mock produces a flaky
 * retry test, and a flaky retry test gets deleted.
 *
 *   token starts 'invalid-'  -> reported in `invalidTokens` (dead handset)
 *   token starts 'temp-'     -> TEMPORARY failure (retryable)
 *   token starts 'unknown-'  -> UNKNOWN (never auto-retried)
 *   anything else            -> SENT
 */

/** Everything this provider was asked to send, for assertions. */
const outbox = [];

export function __outbox() {
  return outbox;
}

export function __resetMockPushProvider() {
  outbox.length = 0;
}

export const mockPushProvider = {
  name: 'mock',

  async send({ tokens, title, body, data, idempotencyKey, notificationId }) {
    const list = Array.isArray(tokens) ? tokens : [];

    const invalidTokens = list.filter((token) => String(token).startsWith('invalid-'));
    const temporary = list.filter((token) => String(token).startsWith('temp-'));
    const unknown = list.filter((token) => String(token).startsWith('unknown-'));
    const deliverable = list.filter(
      (token) =>
        !invalidTokens.includes(token) &&
        !temporary.includes(token) &&
        !unknown.includes(token),
    );

    /**
     * Recorded WITHOUT the tokens.
     *
     * A test asserting on the outbox must not be the thing that teaches the
     * codebase it is acceptable to keep tokens lying around. A fingerprint is
     * enough to assert "this went to two devices".
     */
    outbox.push({
      notificationId: notificationId ?? null,
      idempotencyKey,
      title,
      body,
      data,
      recipients: list.length,
      fingerprints: list.map((token) =>
        crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12),
      ),
      at: new Date(),
    });

    if (unknown.length > 0 && deliverable.length === 0) {
      return { status: PUSH_RESULT.UNKNOWN, failureKind: PUSH_FAILURE_KIND.UNKNOWN };
    }

    if (temporary.length > 0 && deliverable.length === 0) {
      return {
        status: PUSH_RESULT.FAILED,
        failureKind: PUSH_FAILURE_KIND.TEMPORARY,
        failure: 'Simulated rate limit',
      };
    }

    // Nothing left to deliver to: every token was dead.
    if (deliverable.length === 0 && invalidTokens.length > 0) {
      return {
        status: PUSH_RESULT.FAILED,
        failureKind: PUSH_FAILURE_KIND.PERMANENT,
        failure: 'No deliverable device',
        invalidTokens,
      };
    }

    if (list.length === 0) {
      return {
        status: PUSH_RESULT.FAILED,
        failureKind: PUSH_FAILURE_KIND.PERMANENT,
        failure: 'No devices',
      };
    }

    /**
     * At least one handset was reached. That is a SENT notification even if
     * some tokens were dead — retrying would re-notify the handsets that
     * already received it. The dead ones are cleaned up via `invalidTokens`.
     */
    return {
      status: PUSH_RESULT.SENT,
      providerReference: `mock_push_${idempotencyKey.slice(0, 16)}`,
      invalidTokens,
    };
  },
};

export default mockPushProvider;
