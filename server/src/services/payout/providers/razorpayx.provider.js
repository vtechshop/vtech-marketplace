import env from '../../../config/env.js';
import ApiError from '../../../utils/ApiError.js';
import { PROVIDER_PAYOUT_STATUS, BENEFICIARY_STATUS } from '../provider.contract.js';
import { providerRequest, providerFailureMessage, CALL_OUTCOME } from '../../providerHttp.js';

/**
 * ==========================================================================
 *  RAZORPAYX — payout provider adapter
 * ==========================================================================
 *
 * An ADAPTER. `payout.service.js` decides who is owed what, claims the money
 * before this is called, and applies the outcome afterwards. None of that is
 * touched here.
 *
 * ---------------------------------------------------------------------------
 * ⚠  NOT YET VERIFIED AGAINST RAZORPAYX
 * ---------------------------------------------------------------------------
 * Written against the published API; nobody has run it against real
 * credentials. `config/productionSafety.js` refuses to boot production on it
 * until `PROVIDER_SANDBOX_VERIFIED` contains `payout`.
 *
 * This is the rail where an unverified adapter is most expensive, because the
 * failure is not symmetric: a wrong assumption that makes transfers fail is
 * annoying, and a wrong assumption that makes a timeout look like a failure
 * pays a seller twice.
 *
 * ---------------------------------------------------------------------------
 * THE ONE RULE
 * ---------------------------------------------------------------------------
 *   UNKNOWN IS NOT FAILED.
 *
 * Every payout rail eventually times out. When it does, the money may or may
 * not have moved, and there is no way to tell from here. Mapping that to FAILED
 * lets the service return the amount to payable and pay it again — twice.
 * Mapping it to SUCCEEDED means a seller is never paid and our records say they
 * were.
 *
 * So a timeout is UNKNOWN, the claim stays held, and it waits for `verify()` or
 * a human. Nothing in this file may take a shortcut around that.
 *
 * ---------------------------------------------------------------------------
 * BANK DETAILS
 * ---------------------------------------------------------------------------
 * `registerBeneficiary` is the ONLY function in the system that sees a full
 * account number. It exchanges it for a token and must never return it, log it,
 * echo it in an error, or persist it. `providerHttp` never logs a request or a
 * response body, which is what makes that guarantee hold even when a call fails.
 */

const API_BASE = 'https://api.razorpay.com/v1';

/**
 * Fifteen seconds — longer than payment or email.
 *
 * A transfer is asynchronous at the bank but the ACCEPTANCE call is not, and a
 * premature timeout here is the expensive kind: it produces an UNKNOWN that
 * needs a human, for a call that was about to succeed. Better to wait a little
 * longer than to manufacture ambiguity.
 */
const TIMEOUT_MS = 15_000;

function credentials() {
  const keyId = env.PAYOUT_KEY_ID;
  const keySecret = env.PAYOUT_KEY_SECRET;
  const accountNumber = env.PAYOUT_ACCOUNT_NUMBER;

  if (!keyId || !keySecret || !accountNumber) {
    throw ApiError.internal(
      'RazorpayX is selected but PAYOUT_KEY_ID / PAYOUT_KEY_SECRET / PAYOUT_ACCOUNT_NUMBER are not configured.',
    );
  }

  return { keyId, keySecret, accountNumber };
}

function authHeader() {
  const { keyId, keySecret } = credentials();
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
}

/**
 * RazorpayX payout states, mapped into the four this system understands.
 *
 * `reversed` is SUCCEEDED-then-returned at the bank, NOT a failure of our
 * instruction: the money left, the destination refused it, and it came back.
 * Treating it as FAILED here would return the amount to payable and pay it
 * again to an account that has already bounced it once. It is mapped to FAILED
 * only because the service's own recovery — return to payable, let a human look
 * at the destination — is the correct response, and the comment exists so the
 * next reader knows the difference was considered rather than missed.
 */
function mapTransferStatus(status) {
  switch (status) {
    case 'processed':
      return PROVIDER_PAYOUT_STATUS.SUCCEEDED;
    case 'queued':
    case 'pending':
    case 'processing':
    case 'scheduled':
      return PROVIDER_PAYOUT_STATUS.PROCESSING;
    case 'cancelled':
    case 'rejected':
    case 'failed':
    case 'reversed':
      return PROVIDER_PAYOUT_STATUS.FAILED;
    default:
      /**
       * An unrecognised state is PROCESSING, never FAILED and never SUCCEEDED.
       *
       * RazorpayX adds states over time. FAILED would return money to payable
       * for a transfer that may be in flight — the double-payment path.
       * SUCCEEDED would close a payout that never landed. PROCESSING is the
       * only answer that keeps the claim and waits.
       */
      return PROVIDER_PAYOUT_STATUS.PROCESSING;
  }
}

const razorpayxProvider = {
  name: 'razorpayx',

  /**
   * Exchange bank details for a token.
   *
   * RazorpayX models this as a contact plus a fund account. Both are created
   * here; only the fund account id is returned, and it is the only thing this
   * platform ever stores about a destination.
   */
  async registerBeneficiary({ accountHolderName, accountNumber, ifsc, payeeRef }) {
    const contact = await providerRequest({
      url: `${API_BASE}/contacts`,
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: {
        name: accountHolderName,
        type: 'vendor',
        // Our own payee id, so a RazorpayX dashboard row is traceable back here.
        reference_id: payeeRef ? String(payeeRef) : undefined,
      },
      provider: 'razorpayx',
      operation: 'createContact',
      timeoutMs: TIMEOUT_MS,
    });

    if (contact.outcome !== CALL_OUTCOME.SUCCESS) {
      return {
        beneficiaryId: null,
        /**
         * A transport problem is PENDING, not REJECTED. REJECTED is a statement
         * about the seller's bank details and it is shown to them; saying it
         * because our network hiccuped would tell a seller their account is
         * invalid when it is fine.
         */
        status:
          contact.outcome === CALL_OUTCOME.PERMANENT
            ? BENEFICIARY_STATUS.REJECTED
            : BENEFICIARY_STATUS.PENDING,
        failure: providerFailureMessage(contact.body, 'The payout rail could not register a contact.'),
      };
    }

    const fundAccount = await providerRequest({
      url: `${API_BASE}/fund_accounts`,
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: {
        contact_id: contact.body?.id,
        account_type: 'bank_account',
        bank_account: {
          name: accountHolderName,
          ifsc,
          account_number: accountNumber,
        },
      },
      provider: 'razorpayx',
      operation: 'createFundAccount',
      timeoutMs: TIMEOUT_MS,
    });

    if (fundAccount.outcome !== CALL_OUTCOME.SUCCESS) {
      return {
        beneficiaryId: null,
        status:
          fundAccount.outcome === CALL_OUTCOME.PERMANENT
            ? BENEFICIARY_STATUS.REJECTED
            : BENEFICIARY_STATUS.PENDING,
        /**
         * The vendor's message, bounded. It says things like "invalid IFSC",
         * which is exactly what a seller needs to know — and it is the vendor's
         * own text about details the seller supplied, not a credential of ours.
         */
        failure: providerFailureMessage(
          fundAccount.body,
          'The account details could not be registered with the bank.',
        ),
      };
    }

    return {
      // The TOKEN. The account number is not returned, not logged, not stored.
      beneficiaryId: fundAccount.body?.id ?? null,
      /**
       * VERIFIED means "the rail accepted these details", not "a penny-drop
       * confirmed the account exists". RazorpayX offers a separate validation
       * product for that; claiming a verification we did not perform would be
       * the adapter asserting something it does not know.
       */
      status: BENEFICIARY_STATUS.VERIFIED,
    };
  },

  /**
   * Instruct the transfer.
   *
   * `amount` is integer minor units and has ALREADY been checked against what
   * is claimable — this never decides an amount. `payout.service.js` has also
   * already CLAIMED the money, so nothing else can spend it while this runs.
   *
   * `idempotencyKey` is `Payout.providerIdempotencyKey()`, derived from the
   * payout `_id` and never regenerated. It goes to RazorpayX in
   * `X-Payout-Idempotency`, which is what makes a retry return the original
   * transfer instead of sending a second one.
   */
  async transfer({ payout, beneficiaryId, amount, currency, idempotencyKey }) {
    if (!idempotencyKey) {
      // A provider generating its own key would defeat the whole mechanism.
      throw ApiError.internal('A payout idempotency key is required.');
    }

    if (!beneficiaryId) {
      return {
        status: PROVIDER_PAYOUT_STATUS.FAILED,
        failure: 'No registered payout destination for this payee.',
      };
    }

    const { accountNumber } = credentials();

    const response = await providerRequest({
      url: `${API_BASE}/payouts`,
      method: 'POST',
      headers: {
        Authorization: authHeader(),
        'X-Payout-Idempotency': idempotencyKey,
      },
      body: {
        // OUR account, the source of funds — not a beneficiary's.
        account_number: accountNumber,
        fund_account_id: beneficiaryId,
        amount,
        currency: currency ?? 'INR',
        mode: 'IMPS',
        purpose: 'payout',
        queue_if_low_balance: true,
        reference_id: String(payout?._id ?? ''),
        narration: 'Marketplace payout',
      },
      provider: 'razorpayx',
      operation: 'transfer',
      timeoutMs: TIMEOUT_MS,
      /**
       * ONE ATTEMPT. NEVER RETRIED HERE.
       *
       * The idempotency key would make a retry safe in principle, and it is
       * still not done: `providerHttp` cannot distinguish "the rail refused"
       * from "the rail accepted and the response was lost", and a retry loop
       * inside the call that moves money is the wrong place to be clever.
       * Recovery belongs to `verify()`, which ASKS the rail what happened
       * instead of guessing.
       */
      attempts: 1,
    });

    if (response.outcome === CALL_OUTCOME.SUCCESS) {
      const created = response.body ?? {};
      return {
        status: mapTransferStatus(created.status),
        providerReference: created.id,
        providerStatus: created.status,
      };
    }

    /**
     * A TIMEOUT OR A NETWORK ERROR. The money may have moved.
     *
     * UNKNOWN keeps the claim held so nothing else can spend it, and stops any
     * automatic retry. This single branch is the difference between a rail that
     * occasionally needs a human and one that occasionally pays twice.
     */
    if (response.outcome === CALL_OUTCOME.UNKNOWN) {
      return {
        status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
        failure:
          response.error === 'timeout'
            ? 'The payout rail did not answer in time. Whether the money moved is unknown.'
            : 'The payout rail could not be reached. Whether the money moved is unknown.',
      };
    }

    /**
     * A 5xx or a 429 is ALSO UNKNOWN, not FAILED.
     *
     * This differs from the email adapter deliberately. A 500 from a mail API
     * means the message was not queued; a 500 from a payment rail can arrive
     * after the instruction was accepted and before the response was written.
     * The cost of being wrong is an email nobody got versus a seller paid
     * twice, so the two rails classify the same status code differently and
     * that is correct.
     */
    if (response.outcome === CALL_OUTCOME.TRANSIENT) {
      return {
        status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
        providerStatus: response.status ? String(response.status) : undefined,
        failure: providerFailureMessage(
          response.body,
          'The payout rail returned an error. Whether the money moved is unknown.',
        ),
      };
    }

    /**
     * A 4xx that is not a rate limit: the rail definitively refused. A bad fund
     * account, an amount below the minimum, a closed destination. Nothing moved,
     * so the service can safely return the amount to payable.
     */
    return {
      status: PROVIDER_PAYOUT_STATUS.FAILED,
      providerStatus: response.status ? String(response.status) : undefined,
      failure: providerFailureMessage(response.body, 'The payout rail refused the transfer.'),
    };
  },

  /**
   * Ask the rail what actually happened.
   *
   * This is how an UNKNOWN is resolved, and it must consult the PROVIDER — never
   * infer from our own records, which are the thing being checked.
   *
   * Looked up by the payout's own reference where one was recorded. Where the
   * transfer timed out before returning an id, there is nothing to look up, and
   * that is reported as UNKNOWN rather than guessed at: RazorpayX has no
   * endpoint that resolves an idempotency key to a payout, so a human with the
   * dashboard is genuinely the next step.
   */
  async verify({ payout }) {
    const reference = payout?.providerReference;

    if (!reference) {
      return {
        status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
        failure:
          'No provider reference was recorded, so the rail cannot be asked. This payout needs a human.',
      };
    }

    const response = await providerRequest({
      url: `${API_BASE}/payouts/${encodeURIComponent(reference)}`,
      headers: { Authorization: authHeader() },
      provider: 'razorpayx',
      operation: 'verify',
      timeoutMs: TIMEOUT_MS,
      // Safe to retry: a read moves nothing.
      attempts: 2,
    });

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      /**
       * Failing to CHECK is not evidence about the payout. It stays UNKNOWN, and
       * reconciliation asks again later.
       */
      return {
        status: PROVIDER_PAYOUT_STATUS.UNKNOWN,
        failure: providerFailureMessage(response.body, 'The payout rail could not be asked.'),
      };
    }

    const remote = response.body ?? {};

    return {
      status: mapTransferStatus(remote.status),
      providerReference: remote.id ?? reference,
      providerStatus: remote.status,
      failure: remote.failure_reason ?? undefined,
    };
  },

  /**
   * Try to stop a transfer that has not left.
   *
   * `{ cancelled: false }` is a legitimate answer meaning "too late", NOT an
   * error — RazorpayX only cancels a payout still queued. Anything other than a
   * clean success is reported as not cancelled, because the safe assumption
   * about a cancellation we could not confirm is that it did not happen.
   */
  async cancel({ payout }) {
    const reference = payout?.providerReference;

    if (!reference) return { cancelled: false, failure: 'No provider reference to cancel.' };

    const response = await providerRequest({
      url: `${API_BASE}/payouts/${encodeURIComponent(reference)}/cancel`,
      method: 'POST',
      headers: { Authorization: authHeader() },
      provider: 'razorpayx',
      operation: 'cancel',
      timeoutMs: TIMEOUT_MS,
    });

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      return {
        cancelled: false,
        providerStatus: response.status ? String(response.status) : undefined,
        failure: providerFailureMessage(response.body, 'The payout could not be cancelled.'),
      };
    }

    const remote = response.body ?? {};

    return {
      cancelled: remote.status === 'cancelled',
      providerStatus: remote.status,
    };
  },
};

export default razorpayxProvider;
