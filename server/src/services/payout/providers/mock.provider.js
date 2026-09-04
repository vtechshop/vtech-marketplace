import crypto from 'node:crypto';
import { BENEFICIARY_STATUS, PROVIDER_PAYOUT_STATUS } from '../provider.contract.js';

/**
 * ==========================================================================
 *  MOCK PAYOUT PROVIDER — development and test only.
 * ==========================================================================
 *
 * REFUSED IN PRODUCTION. `providers/index.js` throws rather than resolving this
 * when NODE_ENV is production, and no configuration flag overrides that. The
 * failure mode it prevents is the worst one this codebase has: a marketplace
 * that marks sellers PAID, shows them a payout reference, and never sends a
 * rupee — silently, for as long as nobody checks their bank.
 *
 * -------------------------------------------------------------------------
 * DETERMINISTIC, NOT RANDOM
 * -------------------------------------------------------------------------
 * A mock that fails randomly makes tests flaky, and a flaky financial test is
 * one that gets deleted. Every outcome here is derived from the input, so the
 * same payout always produces the same result and a test can ask for a failure
 * by construction rather than by luck.
 *
 * The trigger is the ACCOUNT HOLDER NAME on the destination, because that is
 * the one field a test controls end-to-end through the real API:
 *
 *   name contains 'PAYOUTFAIL'     -> FAILED     (a definitive refusal)
 *   name contains 'PAYOUTTIMEOUT'  -> UNKNOWN    (no answer; money in limbo)
 *   name contains 'PAYOUTPENDING'  -> PROCESSING (accepted, not yet settled)
 *   name contains 'BENEFREJECT'    -> beneficiary registration rejected
 *   anything else                  -> SUCCEEDED
 *
 * -------------------------------------------------------------------------
 * IT REMEMBERS, BECAUSE IDEMPOTENCY IS THE THING UNDER TEST
 * -------------------------------------------------------------------------
 * A real rail refuses a duplicate instruction carrying an idempotency key it
 * has already seen, and returns the ORIGINAL transfer. A mock that happily
 * accepts the same key twice would let a double-payment bug pass every test.
 *
 * So this keeps an in-process map keyed by idempotency key and replays the
 * first result. That map is also what makes `verify()` meaningful: it can
 * answer what "the provider" thinks happened, independently of our records,
 * which is precisely what reconciliation needs to check.
 *
 * The map is process-local and deliberately not persisted — it is a stand-in
 * for a third party, not a database.
 */

/** idempotencyKey -> the result the "rail" recorded first. */
const transfers = new Map();

/** Deterministic pseudo-reference, stable for a given key. */
function referenceFor(idempotencyKey) {
  const digest = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
  return `MOCKPO_${digest.slice(0, 20).toUpperCase()}`;
}

function outcomeFor(accountHolderName = '') {
  const name = String(accountHolderName).toUpperCase();

  if (name.includes('PAYOUTFAIL')) {
    return {
      status: PROVIDER_PAYOUT_STATUS.FAILED,
      providerStatus: 'rejected_by_bank',
      failure: 'The destination bank rejected the transfer.',
    };
  }
  if (name.includes('PAYOUTTIMEOUT')) {
    return {
      status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
      providerStatus: 'timeout',
      failure: 'The provider did not respond in time.',
    };
  }
  if (name.includes('PAYOUTPENDING')) {
    return { status: PROVIDER_PAYOUT_STATUS.PROCESSING, providerStatus: 'queued' };
  }

  return { status: PROVIDER_PAYOUT_STATUS.SUCCEEDED, providerStatus: 'processed' };
}

export const mockPayoutProvider = Object.freeze({
  name: 'mock',

  /**
   * Exchange bank details for a token.
   *
   * NOTE WHAT IS NOT HERE: `accountNumber` is read to derive the token and is
   * never returned, never logged and never attached to the result. That is the
   * contract every real implementation must also honour, and modelling it in
   * the mock is what makes a violation visible in review.
   */
  async registerBeneficiary({ accountHolderName, accountNumber, ifsc, payeeRef } = {}) {
    if (String(accountHolderName ?? '').toUpperCase().includes('BENEFREJECT')) {
      return {
        beneficiaryId: null,
        status: BENEFICIARY_STATUS.REJECTED,
        failure: 'The account details could not be verified with the bank.',
      };
    }

    const digest = crypto
      .createHash('sha256')
      .update(`${payeeRef}:${ifsc}:${accountNumber}`)
      .digest('hex');

    return {
      beneficiaryId: `MOCKBENE_${digest.slice(0, 16).toUpperCase()}`,
      status: BENEFICIARY_STATUS.VERIFIED,
    };
  },

  /**
   * Instruct a transfer.
   *
   * The idempotency replay is the important part. A retry with the same key
   * gets the first answer back rather than a second transfer, exactly as a real
   * rail behaves — so a test that retries can actually prove the money moved
   * once.
   */
  async transfer({ payout, beneficiaryId, amount, currency, idempotencyKey } = {}) {
    if (transfers.has(idempotencyKey)) {
      return { ...transfers.get(idempotencyKey), replayed: true };
    }

    const outcome = outcomeFor(payout?.destination?.accountHolderName);

    const result = {
      ...outcome,
      providerReference:
        outcome.status === PROVIDER_PAYOUT_STATUS.FAILED ? null : referenceFor(idempotencyKey),
      beneficiaryId: beneficiaryId ?? null,
      amount,
      currency: currency ?? 'INR',
    };

    // An UNKNOWN outcome is recorded as PROCESSING on the rail's side: the
    // instruction WAS received, we just did not hear the answer. That is what
    // makes the later `verify()` able to resolve it, and it is what makes the
    // reconciliation test meaningful rather than circular.
    transfers.set(idempotencyKey, {
      ...result,
      status:
        outcome.status === PROVIDER_PAYOUT_STATUS.UNKNOWN
          ? PROVIDER_PAYOUT_STATUS.SUCCEEDED
          : outcome.status,
    });

    return result;
  },

  /**
   * What does the rail say happened?
   *
   * Answers from the transfer map, NOT from the payout document. A verify that
   * read our own record would confirm whatever we already believed, which is
   * the opposite of reconciliation.
   */
  async verify({ payout } = {}) {
    const key = payout?.providerIdempotencyKey?.();
    const recorded = key ? transfers.get(key) : null;

    if (!recorded) {
      // The rail has never heard of it — so nothing was sent.
      return {
        status: PROVIDER_PAYOUT_STATUS.FAILED,
        providerStatus: 'not_found',
        failure: 'The provider has no record of this transfer.',
      };
    }

    return {
      status: recorded.status,
      providerReference: recorded.providerReference ?? null,
      providerStatus: recorded.providerStatus ?? null,
    };
  },

  /** A transfer that already settled cannot be recalled — a truthful `false`. */
  async cancel({ payout } = {}) {
    const key = payout?.providerIdempotencyKey?.();
    const recorded = key ? transfers.get(key) : null;

    if (!recorded) return { cancelled: true, providerStatus: 'not_submitted' };
    if (recorded.status === PROVIDER_PAYOUT_STATUS.SUCCEEDED) {
      return { cancelled: false, providerStatus: 'already_processed' };
    }

    transfers.delete(key);
    return { cancelled: true, providerStatus: 'cancelled' };
  },
});

/** Test isolation only. Never called in production — the mock is refused there. */
export function __resetMockPayoutProvider() {
  transfers.clear();
}

export default mockPayoutProvider;
