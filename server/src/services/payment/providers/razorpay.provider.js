import crypto from 'node:crypto';
import env from '../../../config/env.js';
import ApiError from '../../../utils/ApiError.js';
import { PROVIDER_OUTCOME, REFUND_OUTCOME } from '../provider.contract.js';
import {
  providerRequest,
  providerFailureMessage,
  CALL_OUTCOME,
} from '../../providerHttp.js';

/**
 * ==========================================================================
 *  RAZORPAY — payment provider adapter
 * ==========================================================================
 *
 * An ADAPTER, and nothing else. It translates between Razorpay's vocabulary and
 * the six functions in `provider.contract.js`. Every rule about whether an order
 * is paid for lives in `payment.service.js` and is untouched by this file.
 *
 * ---------------------------------------------------------------------------
 * ⚠  NOT YET VERIFIED AGAINST RAZORPAY'S SANDBOX
 * ---------------------------------------------------------------------------
 * This module is written against Razorpay's published API. Nobody has run it
 * against real credentials, so no real signature, error body or webhook has
 * ever passed through it.
 *
 * That distinction matters more than it sounds. A unit test asserts the adapter
 * against the same assumptions the adapter was built on, so it cannot find the
 * class of defect that actually bites: a field nested one level deeper than the
 * example, a header in a different case, an error code the documentation does
 * not list. Only a sandbox run finds those.
 *
 * `config/productionSafety.js` therefore REFUSES TO BOOT production with
 * `PAYMENT_PROVIDER=razorpay` unless `PROVIDER_SANDBOX_VERIFIED` contains
 * `payment`. Setting that flag is a human attestation that somebody watched
 * this work. Do not set it because the tests are green.
 *
 * ---------------------------------------------------------------------------
 * MONEY
 * ---------------------------------------------------------------------------
 * Razorpay works in integer minor units (paise) and so does this platform, so
 * amounts pass through unchanged. There is no conversion here and there must
 * never be one: every rounding bug in a payment system starts with a helpful
 * unit conversion in an adapter.
 *
 * ---------------------------------------------------------------------------
 * THE TWO SIGNATURES, WHICH ARE NOT THE SAME
 * ---------------------------------------------------------------------------
 * Razorpay signs two different things with two different secrets, and confusing
 * them is the classic integration error:
 *
 *   CHECKOUT   HMAC-SHA256(`${razorpay_order_id}|${razorpay_payment_id}`)
 *              keyed by the API SECRET. Returned by the browser after checkout.
 *
 *   WEBHOOK    HMAC-SHA256(raw request body)
 *              keyed by the WEBHOOK SECRET, in `x-razorpay-signature`.
 *
 * Using the API secret to check a webhook accepts nothing; using the webhook
 * secret to check a checkout response accepts nothing. Both are handled below,
 * separately and explicitly.
 */

const API_BASE = 'https://api.razorpay.com/v1';

/**
 * Razorpay's own timeout guidance is that order creation is fast and refunds
 * can be slower. Both sit inside a customer-visible request, so neither may
 * hold a worker for long — `providerHttp` caps every call regardless.
 */
const TIMEOUT_MS = 10_000;

/** Methods Razorpay's standard checkout covers for this platform. */
const SUPPORTED_METHODS = new Set(['CARD', 'UPI', 'NETBANKING', 'WALLET']);

/**
 * Credentials are read ONCE, here, and never from `process.env` — the contract
 * forbids a provider reading the environment directly, and `config/env.js` is
 * the only file in the codebase that does.
 */
function credentials() {
  const keyId = env.PAYMENT_KEY_ID;
  const keySecret = env.PAYMENT_KEY_SECRET;

  if (!keyId || !keySecret) {
    /**
     * Thrown at USE time rather than at module load.
     *
     * Loading the module must not depend on credentials, or the registry could
     * not list `razorpay` as available for a developer to read about. But an
     * attempt to take money without a key must fail loudly and immediately —
     * never fall back to anything.
     */
    throw ApiError.internal(
      'Razorpay is selected but PAYMENT_KEY_ID / PAYMENT_KEY_SECRET are not configured.',
    );
  }

  return { keyId, keySecret };
}

function authHeader() {
  const { keyId, keySecret } = credentials();
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
}

/**
 * Constant-time HMAC comparison.
 *
 * `===` on a signature leaks how many leading bytes were correct through
 * timing, which is enough to forge one given patience. `timingSafeEqual`
 * requires equal lengths, so the length is checked first — and a length
 * mismatch is itself a rejection, not an error.
 */
function signatureMatches(expectedHex, providedHex) {
  if (typeof providedHex !== 'string' || providedHex.length !== expectedHex.length) return false;

  try {
    return crypto.timingSafeEqual(Buffer.from(expectedHex, 'hex'), Buffer.from(providedHex, 'hex'));
  } catch {
    // Not valid hex. A rejection, not a crash.
    return false;
  }
}

/**
 * Razorpay's payment states, mapped into this system's four outcomes.
 *
 * `authorized` is deliberately NOT `PAID`. An authorised payment is a hold on
 * the customer's funds that has not been captured; treating it as paid ships
 * goods against money that may never arrive. Razorpay can be configured to
 * auto-capture, in which case the state that matters — `captured` — is what
 * arrives. Until then it is PENDING, which is the truth.
 */
/**
 * A Razorpay REFUND's state, in the contract's words.
 *
 * Razorpay reports a refund as `pending`, `processed` or `failed`. Only
 * `processed` means the refund has been carried out; `pending` means Razorpay
 * has accepted it and is still trying, and can end in `failed`.
 *
 * These used to be collapsed — `processed` and `pending` both came back as one
 * invented word, which the service did not recognise as completed. So every
 * successful Razorpay refund was recorded as pending, and the seller's
 * settlement and the affiliate's commission were never reversed.
 *
 * Anything unrecognised is PENDING. Never COMPLETED: see REFUND_OUTCOME.
 */
function mapRefundStatus(razorpayStatus) {
  switch (razorpayStatus) {
    case 'processed':
      return REFUND_OUTCOME.COMPLETED;
    case 'failed':
      return REFUND_OUTCOME.FAILED;
    case 'pending':
    default:
      return REFUND_OUTCOME.PENDING;
  }
}

/**
 * The state a refund CALLBACK reports.
 *
 * `refund.processed` and `refund.failed` are named for the terminal state they
 * announce, so the event name decides. Every other refund event (`created`, a
 * speed change) says only what the entity itself says.
 */
function refundStatusOfEvent(eventName, refund) {
  if (eventName === 'refund.processed') return REFUND_OUTCOME.COMPLETED;
  if (eventName === 'refund.failed') return REFUND_OUTCOME.FAILED;
  return mapRefundStatus(refund?.status);
}

function mapStatus(razorpayStatus) {
  switch (razorpayStatus) {
    case 'captured':
      return PROVIDER_OUTCOME.PAID;
    case 'authorized':
    case 'created':
    case 'attempted':
    case 'pending':
      return PROVIDER_OUTCOME.PENDING;
    case 'failed':
      return PROVIDER_OUTCOME.FAILED;
    case 'refunded':
      // A refund is not a payment outcome; the payment was still PAID.
      return PROVIDER_OUTCOME.PAID;
    default:
      /**
       * An unrecognised state is PENDING, never FAILED.
       *
       * Razorpay adds states over time. Calling an unknown one FAILED would
       * release the customer's stock and mark their payment failed on the
       * strength of a word this code has not been taught — the more expensive
       * of the two mistakes.
       */
      return PROVIDER_OUTCOME.PENDING;
  }
}

const razorpayProvider = {
  name: 'razorpay',

  supportsMethod(method) {
    return SUPPORTED_METHODS.has(method);
  },

  /**
   * Open an attempt: create a Razorpay Order.
   *
   * `receipt` carries OUR payment id, which is what makes a Razorpay dashboard
   * row traceable back to a record here without a lookup table. `notes` carries
   * the order id for the same reason.
   *
   * Called OUTSIDE any database transaction — see docs/PAYMENTS.md.
   */
  async createPayment({ payment, order }) {
    const response = await providerRequest({
      url: `${API_BASE}/orders`,
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: {
        // Integer minor units, unchanged. No conversion. Ever.
        amount: payment.amount,
        currency: payment.currency,
        receipt: String(payment._id),
        /**
         * Razorpay de-duplicates order creation on `receipt` when
         * `payment_capture` is set, but the platform does not rely on that: the
         * unique index on `{order, idempotencyKey}` already prevents a second
         * attempt being created here. This is belt and braces, in that order.
         */
        payment_capture: 1,
        notes: {
          orderId: String(order?._id ?? payment.order),
          orderNumber: order?.orderNumber ?? undefined,
        },
      },
      provider: 'razorpay',
      operation: 'createPayment',
      timeoutMs: TIMEOUT_MS,
    });

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      /**
       * THROWN, not returned as a failed payment.
       *
       * `payment.service.js` catches this and marks the attempt failed itself,
       * releasing the stock. Returning a fake success object here would be the
       * adapter deciding a business outcome, which the contract forbids.
       */
      throw ApiError.serviceUnavailable(
        providerFailureMessage(response.body, 'The payment gateway could not open a payment.'),
      );
    }

    const created = response.body ?? {};

    return {
      /**
       * Razorpay has no payment id until the customer actually pays — checkout
       * produces one. The ORDER id is what exists now, and it is what a webhook
       * and a verification are matched against, so it is stored as the provider
       * payment id AND as the provider order id.
       */
      providerPaymentId: created.id,
      providerOrderId: created.id,
      status: PROVIDER_OUTCOME.PENDING,
      /**
       * No redirect URL. Razorpay's standard integration is a browser SDK the
       * client opens with the order id, not a hosted page we redirect to.
       * Inventing a URL here would send customers somewhere that does not exist.
       */
    };
  },

  /**
   * Verify what the browser reported.
   *
   * `providerPayload` is ATTACKER-CONTROLLED — it arrived through a browser.
   * It is treated as two things and nothing else: a signature to check, and an
   * id to look up. Its `amount` and `status`, if present, are ignored entirely;
   * the amount that counts is the one Razorpay tells us when asked directly.
   */
  async verifyPayment({ payment, providerPayload }) {
    const { keySecret } = credentials();

    const orderId = providerPayload?.razorpay_order_id;
    const paymentId = providerPayload?.razorpay_payment_id;
    const signature = providerPayload?.razorpay_signature;

    if (!orderId || !paymentId || !signature) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: 'The payment response was incomplete.',
      };
    }

    /**
     * The order id must be the one WE opened.
     *
     * Without this a customer could present a valid signature for a genuine
     * ₹1 payment they made on some other order and have it applied to a ₹50,000
     * one. The signature would verify perfectly — it is a real signature. What
     * makes it an attack is that it belongs to a different order.
     */
    if (payment.providerOrderId && orderId !== payment.providerOrderId) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: 'The payment response does not belong to this payment.',
      };
    }

    const expected = crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    if (!signatureMatches(expected, signature)) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: 'The payment signature could not be verified.',
      };
    }

    /**
     * A VALID SIGNATURE IS STILL NOT PROOF OF PAYMENT.
     *
     * It proves the browser was given these two ids by Razorpay. It says
     * nothing about how much was paid, in what currency, or whether the payment
     * was later reversed. So the gateway is asked directly, and its answer —
     * not the browser's — is what `payment.service.js` compares against the
     * stored amount.
     */
    const response = await providerRequest({
      url: `${API_BASE}/payments/${encodeURIComponent(paymentId)}`,
      headers: { Authorization: authHeader() },
      provider: 'razorpay',
      operation: 'verifyPayment',
      timeoutMs: TIMEOUT_MS,
    });

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      /**
       * The signature checked out but the gateway will not confirm. NOT a
       * failure and not a success: the service leaves the attempt pending and a
       * webhook or a later verification settles it. Reporting FAILED here would
       * release stock for a payment that may have completed.
       */
      return {
        verified: false,
        status: PROVIDER_OUTCOME.PENDING,
        failure: providerFailureMessage(
          response.body,
          'The gateway could not confirm this payment yet.',
        ),
      };
    }

    const remote = response.body ?? {};

    return {
      verified: mapStatus(remote.status) === PROVIDER_OUTCOME.PAID,
      status: mapStatus(remote.status),
      reference: remote.id,
      // From the GATEWAY, never from the browser. payment.service.js re-checks
      // these against what it stored and fails the payment on a mismatch.
      amount: Number.isInteger(remote.amount) ? remote.amount : undefined,
      currency: remote.currency,
      failure: remote.error_description ?? undefined,
    };
  },

  /**
   * Authenticate a callback.
   *
   * HMAC-SHA256 over the RAW BYTES, keyed by the WEBHOOK secret — not the API
   * secret. Re-serialising parsed JSON changes key order and number formatting,
   * so a check against the parsed object fails for valid requests and invites
   * somebody to "fix" it into verifying nothing. `app.js` captures `req.rawBody`
   * for this path only.
   */
  verifyWebhookSignature({ rawBody, headers }) {
    const secret = env.PAYMENT_WEBHOOK_SECRET;

    /**
     * No secret configured means no callback can be authenticated, so every
     * callback is refused. Never the other way round: a webhook handler that
     * accepts everything when unconfigured lets anyone mark orders paid.
     */
    if (!secret) return false;
    if (typeof rawBody !== 'string' || rawBody.length === 0) return false;

    const provided = headers?.['x-razorpay-signature'] ?? headers?.['X-Razorpay-Signature'];
    if (!provided) return false;

    const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

    return signatureMatches(expected, provided);
  },

  /**
   * Normalise a callback into this system's vocabulary.
   *
   * `eventId` is what the replay guard is built on — `payment.service.js`
   * inserts a `PaymentEvent` with a unique index on `{provider, eventId}`
   * BEFORE processing, so a redelivered callback is rejected by the database
   * rather than by a check that two instances could both pass.
   *
   * Razorpay sends `x-razorpay-event-id`. Where it is absent the service
   * derives one from the payment id and status, which still collides on a
   * genuine retry.
   */
  parseWebhookEvent({ body, headers }) {
    const event = body ?? {};
    const entity = event.payload?.payment?.entity ?? {};
    const refund = event.payload?.refund?.entity ?? null;

    /**
     * A refund callback is about money coming BACK, and is reported as such.
     *
     * This used to answer `PROVIDER_OUTCOME.PAID` and drop the refund entity on
     * the floor — its id, its amount, all of it. The service then handed PAID
     * to `applyOutcome`, which sees an already-terminal payment and returns
     * without changing anything, so the refund never reached
     * `Payment.refundedAmount` and never produced a ledger reversal. The seller
     * stayed credited for a sale that had been given back.
     *
     * The amount reported here is the REFUND's, not the payment's. They differ
     * on every partial refund, and conflating them would reverse the wrong sum.
     */
    if (refund) {
      return {
        eventId: headers?.['x-razorpay-event-id'] ?? undefined,
        eventType: event.event,
        // The refund entity names its own payment; fall back to the payment
        // entity for callbacks that carry both.
        providerPaymentId: entity.order_id ?? entity.id ?? refund.payment_id,
        status: PROVIDER_OUTCOME.REFUNDED,
        reference: refund.id,
        refund: {
          providerRefundId: refund.id,
          amount: Number.isInteger(refund.amount) ? refund.amount : undefined,
          // The refund's OWN state. A callback about a refund is not proof the
          // money has gone back: `refund.created` arrives while it is pending,
          // and `refund.failed` says it never will.
          status: refundStatusOfEvent(event.event, refund),
        },
        amount: Number.isInteger(refund.amount) ? refund.amount : undefined,
        currency: refund.currency ?? entity.currency,
      };
    }

    return {
      eventId: headers?.['x-razorpay-event-id'] ?? undefined,
      eventType: event.event,
      providerPaymentId: entity.order_id ?? entity.id,
      status: mapStatus(entity.status),
      reference: entity.id,
      /**
       * The amount the CALLBACK claims. `payment.service.js` compares it with
       * the stored amount and fails the payment on a mismatch — being signed
       * does not make a callback more trustworthy than a browser about how much
       * was paid.
       */
      amount: Number.isInteger(entity.amount) ? entity.amount : undefined,
      currency: entity.currency,
      failure: entity.error_description ?? undefined,
    };
  },

  /**
   * Issue a refund.
   *
   * `amount` is integer minor units and has ALREADY been checked against the
   * refundable balance inside a transaction. This function never decides an
   * amount.
   *
   * `idempotencyKey` is passed to Razorpay's `X-Payment-Idempotency` header. It
   * is derived from our refund record and is identical on every retry, so a
   * repeated call returns the ORIGINAL refund rather than issuing a second —
   * which is the only thing standing between a timeout and paying a customer
   * back twice.
   */
  async refund({ payment, amount, reason, idempotencyKey }) {
    if (!idempotencyKey) {
      // The contract requires the caller to supply one; a provider generating
      // its own would defeat the entire mechanism.
      throw ApiError.internal('A refund idempotency key is required.');
    }

    const paymentId = payment.providerReference ?? payment.providerPaymentId;

    if (!paymentId) {
      throw ApiError.internal('This payment has no gateway reference to refund against.');
    }

    const response = await providerRequest({
      url: `${API_BASE}/payments/${encodeURIComponent(paymentId)}/refund`,
      method: 'POST',
      headers: {
        Authorization: authHeader(),
        'X-Payment-Idempotency': idempotencyKey,
      },
      body: {
        amount,
        speed: 'normal',
        notes: { reason: reason ? String(reason).slice(0, 200) : 'Refund' },
      },
      provider: 'razorpay',
      operation: 'refund',
      timeoutMs: TIMEOUT_MS,
      /**
       * Retried, unlike every other call in this file, and only because the
       * idempotency key makes it safe: Razorpay returns the original refund for
       * a repeated key rather than issuing a second one. Without the key this
       * would be the most dangerous retry in the system.
       */
      attempts: 2,
    });

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      throw ApiError.serviceUnavailable(
        providerFailureMessage(response.body, 'The gateway could not process the refund.'),
      );
    }

    const created = response.body ?? {};

    return {
      providerRefundId: created.id,
      // In the contract's words, not Razorpay's. See mapRefundStatus.
      status: mapRefundStatus(created.status),
    };
  },
};

export default razorpayProvider;
