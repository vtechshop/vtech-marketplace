/**
 * ==========================================================================
 *  PAYOUT PROVIDER CONTRACT
 * ==========================================================================
 *
 * `payout.service.js` owns every business rule — who is eligible, what is
 * claimable, when money is considered sent — and knows NOTHING about any
 * particular bank rail. A provider is a plain object with the five functions
 * below.
 *
 * The separation matters more here than it does for payments. A payout rail is
 * the piece most likely to be swapped or duplicated: a business may start on
 * one provider, add a second for a different bank, or move entirely when
 * pricing changes. When that happens, the code that must NOT be touched is the
 * code deciding how much a seller is owed.
 *
 * -------------------------------------------------------------------------
 * THE CONTRACT
 * -------------------------------------------------------------------------
 *
 * name: string
 *   Stored on every Payout. Must be STABLE — it is how a five-year-old transfer
 *   is reconciled against the right provider's API.
 *
 * registerBeneficiary({ accountHolderName, accountNumber, ifsc, payeeRef })
 *   -> Promise<{ beneficiaryId, status, failure? }>
 *
 *   Exchanges bank details for a TOKEN. This is the only function in the system
 *   that ever sees a full account number, and it must not return it, log it, or
 *   put it in an error message. See `models/PayoutProfile.js` for why the number
 *   is never persisted on our side.
 *
 * transfer({ payout, beneficiaryId, amount, currency, idempotencyKey })
 *   -> Promise<{ status, providerReference?, providerStatus?, failure? }>
 *
 *   Instructs the transfer. `amount` is integer minor units and has ALREADY been
 *   checked against what is claimable — a provider never decides an amount.
 *
 *   `idempotencyKey` MUST be passed through to the rail. It is derived from the
 *   payout id and is identical on every retry, which is the single thing
 *   standing between a network hiccup and paying somebody twice.
 *
 *   `status` is one of PROVIDER_PAYOUT_STATUS below.
 *
 * verify({ payout }) -> Promise<{ status, providerReference?, providerStatus?, failure? }>
 *
 *   Asks the provider what actually happened to a transfer we are unsure about.
 *   Called by reconciliation. Must consult the PROVIDER — never infer from our
 *   own records, which is the thing we are trying to check.
 *
 * cancel({ payout }) -> Promise<{ cancelled: boolean, providerStatus?, failure? }>
 *
 *   Attempts to stop a transfer that has not left. Returning `{cancelled:false}`
 *   is a legitimate answer and means "too late", NOT an error.
 *
 * -------------------------------------------------------------------------
 * WHAT A PROVIDER MUST NEVER DO
 * -------------------------------------------------------------------------
 *   - Decide an amount, a beneficiary or an eligibility.
 *   - Persist, log, or echo back a full account number.
 *   - Generate its own idempotency key.
 *   - Return SUCCEEDED unless the rail actually confirmed it. A provider that
 *     optimistically reports success turns "we think we paid you" into "our
 *     records say you were paid", and the seller has no recourse.
 *   - Throw for an ordinary business failure. Insufficient float, a closed
 *     account and a rejected beneficiary are RESULTS, not exceptions. Throw only
 *     for genuine transport failure, which the service maps to UNKNOWN.
 */

import ApiError from '../../utils/ApiError.js';

/**
 * The vocabulary a provider answers in.
 *
 * `UNKNOWN` is the one that earns its place. Every payout rail eventually
 * returns a timeout, and the only safe answer to "did the money leave?" when
 * nobody knows is to say so. Mapping it to FAILED risks a double payment;
 * mapping it to SUCCEEDED risks a seller never being paid. See the note in
 * `models/Payout.js`.
 */
export const PROVIDER_PAYOUT_STATUS = Object.freeze({
  /** The rail accepted it and it is in flight. */
  PROCESSING: 'PROCESSING',
  /** Confirmed settled at the destination bank. */
  SUCCEEDED: 'SUCCEEDED',
  /** Definitively refused. Safe to return the money to payable. */
  FAILED: 'FAILED',
  /** No answer. Money may or may not have moved. Never guess. */
  UNKNOWN: 'UNKNOWN',
});

export const PROVIDER_PAYOUT_STATUS_VALUES = Object.freeze(
  Object.values(PROVIDER_PAYOUT_STATUS),
);

/** Beneficiary registration outcomes. */
export const BENEFICIARY_STATUS = Object.freeze({
  VERIFIED: 'VERIFIED',
  PENDING: 'PENDING',
  REJECTED: 'REJECTED',
});

const REQUIRED_FUNCTIONS = Object.freeze([
  'registerBeneficiary',
  'transfer',
  'verify',
  'cancel',
]);

/**
 * Structural check at registration time.
 *
 * A provider missing `verify` would only be discovered during reconciliation —
 * which is to say, during an incident, at the worst possible moment. Failing at
 * boot instead is the cheapest place to find it.
 */
export function assertProviderShape(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new TypeError('A payout provider must be an object');
  }
  if (typeof provider.name !== 'string' || provider.name.trim().length === 0) {
    throw new TypeError('A payout provider must have a stable string name');
  }

  const missing = REQUIRED_FUNCTIONS.filter((fn) => typeof provider[fn] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(
      `Payout provider "${provider.name}" is missing: ${missing.join(', ')}`,
    );
  }

  return provider;
}

/**
 * Normalise whatever a provider returned into the contract's vocabulary.
 *
 * A provider that returns something unrecognised is treated as UNKNOWN rather
 * than as a failure: an unexpected shape means we do not know what happened,
 * and "we do not know" is exactly what UNKNOWN is for. Returning FAILED here
 * would release money that may already be in flight.
 */
export function normaliseProviderResult(result) {
  const status = result?.status;

  if (!PROVIDER_PAYOUT_STATUS_VALUES.includes(status)) {
    return {
      status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
      providerReference: result?.providerReference ?? null,
      providerStatus: typeof result?.providerStatus === 'string' ? result.providerStatus : null,
      failure: 'The payout provider returned an unrecognised result.',
    };
  }

  return {
    status,
    providerReference: result.providerReference ?? null,
    providerStatus: result.providerStatus ?? null,
    failure: result.failure ?? null,
  };
}

/** Raised when a payout is attempted with no usable provider configured. */
export function providerUnavailable(name) {
  return ApiError.serviceUnavailable(
    `The payout provider "${name}" is not available. Payouts are paused until it is configured.`,
  );
}

export default {
  PROVIDER_PAYOUT_STATUS,
  BENEFICIARY_STATUS,
  assertProviderShape,
  normaliseProviderResult,
};
