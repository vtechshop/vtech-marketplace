import crypto from 'node:crypto';
import env from '../../../config/env.js';
import logger from '../../../config/logger.js';
import { PROVIDER_OUTCOME, REFUND_OUTCOME, normalizeRefundStatus } from '../provider.contract.js';

/**
 * ==========================================================================
 *  MOCK PAYMENT PROVIDER — for development and tests. Never for production.
 * ==========================================================================
 *
 * WHAT THIS IS
 * ------------
 * A gateway stand-in that behaves like a real one in the ways that matter to
 * the code around it: it issues its own payment id, it signs its results, and
 * it refuses anything it did not sign. It is selected only when
 * `PAYMENT_PROVIDER=mock`, and `paymentService` refuses to select it in
 * production.
 *
 * WHAT THIS IS NOT
 * ----------------
 * It is NOT a pretend Razorpay or Stripe. Nothing here mimics a real gateway's
 * field names, endpoints or signature scheme, because a plausible-looking fake
 * is worse than an obvious one — it invites someone to point it at a live key
 * and believe money moved. Every identifier it issues is prefixed `mock_`.
 *
 * WHY IT STILL VERIFIES SIGNATURES
 * --------------------------------
 * The temptation with a mock is to let it return `{ verified: true }` and move
 * on. That would make every security test in this phase meaningless: the whole
 * point of E5 is that a browser cannot declare a payment successful. So this
 * provider requires an HMAC over the payment id, amount, currency and outcome,
 * keyed by a secret the browser does not have. Structurally that is the same
 * check Razorpay's `razorpay_signature` gets. A client that POSTs
 * `{ outcome: 'PAID' }` without a valid signature is rejected here, exactly as
 * it would be against a real gateway.
 *
 * The signing helper is exported so a development sandbox — or a test acting as
 * the gateway — can produce a legitimate result. Holding the secret is what
 * makes you the gateway; that is the entire model.
 */

/**
 * The shared secret.
 *
 * In production this MUST come from the environment. In development and tests
 * an absent secret produces a random per-process value rather than a hard-coded
 * default, because a hard-coded default is a credential that eventually ships.
 * Ephemeral means a restart invalidates old signatures, which is correct: they
 * were only ever valid for that process.
 */
let cachedSecret = null;

function webhookSecret() {
  if (cachedSecret) return cachedSecret;

  if (env.PAYMENT_WEBHOOK_SECRET) {
    cachedSecret = env.PAYMENT_WEBHOOK_SECRET;
    return cachedSecret;
  }

  if (env.isProduction) {
    throw new Error('PAYMENT_WEBHOOK_SECRET is required when a payment provider is configured');
  }

  cachedSecret = crypto.randomBytes(32).toString('hex');
  logger.warn(
    'PAYMENT_WEBHOOK_SECRET is not set; the mock provider generated an ephemeral one for this process only',
  );
  return cachedSecret;
}

/** HMAC-SHA256, hex. One helper so signing and checking cannot diverge. */
function hmac(message) {
  return crypto.createHmac('sha256', webhookSecret()).update(message).digest('hex');
}

/**
 * Constant-time comparison.
 *
 * `a === b` on a signature leaks how many leading bytes were right through
 * timing. `timingSafeEqual` throws on a length mismatch, so lengths are
 * compared first — that much is public anyway.
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/** The exact bytes that get signed. Order is fixed; do not reorder. */
function canonical({ providerPaymentId, amount, currency, outcome }) {
  return [providerPaymentId, String(amount), String(currency).toUpperCase(), outcome].join('|');
}

/**
 * Act as the gateway: produce a signature a verification will accept.
 *
 * Exported for the development sandbox and for tests. In a real deployment the
 * equivalent function lives inside the payment company, not here.
 */
export function signResult({ providerPaymentId, amount, currency, outcome }) {
  return hmac(canonical({ providerPaymentId, amount, currency, outcome }));
}

/** Sign a raw webhook body, the way a gateway signs its callbacks. */
export function signWebhookBody(rawBody) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  return `sha256=${hmac(body)}`;
}

/** Reset between tests that deliberately change the configured secret. */
export function __resetSecretCache() {
  cachedSecret = null;
}

const SUPPORTED_METHODS = new Set(['CARD', 'UPI', 'NETBANKING', 'WALLET']);

const mockProvider = {
  name: 'mock',

  supportsMethod(method) {
    return SUPPORTED_METHODS.has(method);
  },

  /**
   * Open an attempt.
   *
   * The id is derived from the payment's own `_id`, so it is deterministic:
   * re-running a test produces the same id for the same payment, and a
   * duplicate create cannot mint a second gateway reference for one attempt.
   */
  async createPayment({ payment }) {
    const providerPaymentId = `mock_pay_${crypto
      .createHash('sha256')
      .update(payment._id.toString())
      .digest('hex')
      .slice(0, 24)}`;

    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    return {
      providerPaymentId,
      providerOrderId: `mock_ord_${payment.order.toString().slice(-12)}`,
      // Points at the sandbox page when one is configured. Null is honest: no
      // hosted checkout exists unless someone deployed one.
      redirectUrl: env.PAYMENT_MOCK_CHECKOUT_URL
        ? `${env.PAYMENT_MOCK_CHECKOUT_URL}?ref=${encodeURIComponent(providerPaymentId)}`
        : null,
      expiresAt,
      status: PROVIDER_OUTCOME.PENDING,
    };
  },

  /**
   * Check a result the browser came back with.
   *
   * `providerPayload` arrived through the customer's browser and is therefore
   * hostile input. The only thing taken from it that is not re-derived here is
   * the claimed outcome, and that claim is worthless without a signature over
   * the amount and currency THIS SERVER stored.
   */
  async verifyPayment({ payment, providerPayload }) {
    const payload = providerPayload ?? {};
    const outcome = payload.outcome ?? payload.status ?? null;

    if (!Object.values(PROVIDER_OUTCOME).includes(outcome)) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'INVALID_PROVIDER_RESPONSE', message: 'The gateway response was not understood.' },
      };
    }

    if (!payment.providerPaymentId) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'NOT_INITIATED', message: 'This payment was never opened at the gateway.' },
      };
    }

    // Signed over the STORED amount and currency, not the reported ones. A
    // payload claiming a different amount produces a different canonical string
    // and therefore cannot match.
    const expected = signResult({
      providerPaymentId: payment.providerPaymentId,
      amount: payment.amount,
      currency: payment.currency,
      outcome,
    });

    if (!safeEqual(String(payload.signature ?? ''), expected)) {
      return {
        verified: false,
        status: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'SIGNATURE_MISMATCH', message: 'The payment result could not be verified.' },
      };
    }

    if (outcome !== PROVIDER_OUTCOME.PAID) {
      return {
        verified: true,
        status: outcome,
        reference: null,
        amount: payment.amount,
        currency: payment.currency,
        failure:
          outcome === PROVIDER_OUTCOME.FAILED
            ? { code: 'DECLINED', message: 'The payment was declined.' }
            : null,
      };
    }

    return {
      verified: true,
      status: PROVIDER_OUTCOME.PAID,
      reference: `mock_ref_${payment.providerPaymentId.slice(-12)}`,
      amount: payment.amount,
      currency: payment.currency,
    };
  },

  /** HMAC over the RAW bytes. Re-serialised JSON would not match. */
  verifyWebhookSignature({ rawBody, headers = {} }) {
    const provided = headers['x-mock-signature'] ?? headers['X-Mock-Signature'];
    if (!provided || rawBody === undefined || rawBody === null) return false;
    return safeEqual(String(provided), signWebhookBody(rawBody));
  },

  parseWebhookEvent({ body }) {
    const event = body ?? {};
    const status = Object.values(PROVIDER_OUTCOME).includes(event.status) ? event.status : null;

    /**
     * A refund callback carries the gateway's own refund id and the amount it
     * sent back — the shape `PROVIDER_OUTCOME.REFUNDED` promises. Mirrored here
     * so the mock can exercise the same path the real gateway drives.
     */
    const refund =
      status === PROVIDER_OUTCOME.REFUNDED && event.refund
        ? {
            providerRefundId: event.refund.providerRefundId ?? null,
            amount: Number.isInteger(event.refund.amount) ? event.refund.amount : undefined,
            // The mock's refunds complete at once unless a test says otherwise.
            status: event.refund.status
              ? normalizeRefundStatus(event.refund.status)
              : REFUND_OUTCOME.COMPLETED,
          }
        : null;

    return {
      eventId: event.id ?? null,
      eventType: event.type ?? null,
      providerPaymentId: event.paymentId ?? null,
      status,
      reference: event.reference ?? null,
      refund,
      amount: Number.isInteger(event.amount) ? event.amount : null,
      currency: event.currency ?? null,
      failure: event.failure ?? null,
    };
  },

  /**
   * Send money back.
   *
   * `idempotencyKey` is passed through the way a real gateway wants it, so a
   * retried refund resolves to the same gateway refund rather than a second
   * one. The id is derived from that key, which makes the property visible:
   * the same key always yields the same refund id.
   */
  async refund({ payment, amount, idempotencyKey }) {
    const providerRefundId = `mock_rfnd_${crypto
      .createHash('sha256')
      .update(`${payment.providerPaymentId}:${idempotencyKey}`)
      .digest('hex')
      .slice(0, 20)}`;

    return { providerRefundId, status: REFUND_OUTCOME.COMPLETED, amount };
  },
};

export default mockProvider;
