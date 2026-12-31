import crypto from 'node:crypto';
import env from '../../../config/env.js';
import logger from '../../../config/logger.js';
import ApiError from '../../../utils/ApiError.js';
import { FAILURE } from '../../../constants/observability.js';
import { PROVIDER_OUTCOME, REFUND_OUTCOME, normalizeFailure } from '../provider.contract.js';
import { providerRequest, providerFailureMessage, CALL_OUTCOME } from '../../providerHttp.js';

/**
 * ==========================================================================
 *  CASHFREE — payment provider adapter (Payment Gateway, with Easy Split)
 * ==========================================================================
 *
 * An ADAPTER, and nothing else. It translates between Cashfree's PG API and the
 * functions in `provider.contract.js`. Whether an order is paid for is decided
 * in `payment.service.js`, untouched by this file.
 *
 * ---------------------------------------------------------------------------
 * ⚠  NOT YET VERIFIED AGAINST CASHFREE'S SANDBOX
 * ---------------------------------------------------------------------------
 * Written against Cashfree's published PG API. Until someone has run it against
 * sandbox credentials, `config/productionSafety.js` refuses to boot production
 * on it unless `PROVIDER_SANDBOX_VERIFIED` contains `payment`, and also refuses
 * while Easy Split is not wired for product orders.
 *
 * ---------------------------------------------------------------------------
 * MONEY: CASHFREE TAKES RUPEES, THIS PLATFORM STORES PAISE
 * ---------------------------------------------------------------------------
 * Cashfree's amounts are decimal rupees with up to two places (`order_amount:
 * 10.15`). Everything here is integer paise. The conversion happens in exactly
 * two functions, `toGatewayAmount` and `fromGatewayAmount`, and nowhere else.
 * An amount coming back that is not a whole number of paise is reported as
 * unknown (undefined), which the service treats as a mismatch, never as paid.
 *
 * ---------------------------------------------------------------------------
 * THERE IS NO BROWSER SIGNATURE
 * ---------------------------------------------------------------------------
 * Unlike Razorpay, Cashfree's checkout hands the browser nothing signed. So a
 * verification never reads the browser's payload as evidence: it asks Cashfree
 * for the payments on the order id THIS SERVER stored. Webhooks are signed:
 * Base64(HMAC-SHA256(x-webhook-timestamp + raw body)) keyed by the client
 * SECRET.
 *
 * ---------------------------------------------------------------------------
 * EASY SPLIT
 * ---------------------------------------------------------------------------
 * `createPayment` and `refund` accept optional `splits` (vendor id + paise) and
 * send them as `order_splits` / `refund_splits`. Deciding the split is the
 * service's job; this file only carries it and checks it adds up.
 */

const BASE_URL = Object.freeze({
  sandbox: 'https://sandbox.cashfree.com/pg',
  production: 'https://api.cashfree.com/pg',
});

const TIMEOUT_MS = 10_000;

const SUPPORTED_METHODS = new Set(['CARD', 'UPI', 'NETBANKING', 'WALLET']);

/** Our order ids at Cashfree: `vt_` + the Payment's ObjectId. 27 characters. */
const ORDER_PREFIX = 'vt_';
const ORDER_ID = /^vt_[A-Za-z0-9_-]{1,42}$/;

/**
 * The annual vendor platform fee: `vt_pf_` + the PlatformFeePayment's id. The
 * same `vt_` space, so the shape check above still holds, and the order
 * webhook can tell a fee event from an order event by the prefix alone.
 */
export const PLATFORM_FEE_ORDER_PREFIX = 'vt_pf_';
const ORDER_PREFIXES = Object.freeze({ PLATFORM_FEE: PLATFORM_FEE_ORDER_PREFIX });

/** A path on THIS API that Cashfree may notify, e.g. `/api/v1/vendor-fees/payments/webhook/cashfree`. */
const NOTIFY_PATH = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
function notifyUrlOf(path) {
  if (path === undefined || path === null) return null;
  if (typeof path !== 'string' || !NOTIFY_PATH.test(path)) {
    throw ApiError.internal('A Cashfree notify path must be a plain path on this API.');
  }
  // Without a public https base there is nowhere to send it; the order webhook
  // forwards the event instead.
  return env.publicApiUrl ? `${env.publicApiUrl}${path}` : null;
}

/** A Cashfree vendor id: letters, digits and underscores. */
const VENDOR_ID = /^[A-Za-z0-9_]{1,50}$/;

function baseUrl() {
  return BASE_URL[env.CASHFREE_ENVIRONMENT] ?? BASE_URL.sandbox;
}

function credentials() {
  const clientId = env.CASHFREE_CLIENT_ID;
  const clientSecret = env.CASHFREE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw ApiError.internal(
      'Cashfree is selected but CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET are not configured.',
    );
  }
  return { clientId, clientSecret };
}

function headers(extra = {}) {
  const { clientId, clientSecret } = credentials();
  return {
    'x-client-id': clientId,
    'x-client-secret': clientSecret,
    'x-api-version': env.CASHFREE_API_VERSION,
    ...extra,
  };
}

/* -------------------------------------------------------------------------- *
 * Money
 * -------------------------------------------------------------------------- */

/** Integer paise -> Cashfree rupees. Refuses anything that is not whole paise. */
export function toGatewayAmount(paise) {
  if (!Number.isInteger(paise) || paise < 0) {
    throw ApiError.internal('A gateway amount must be a non-negative integer number of paise.');
  }
  return Number((paise / 100).toFixed(2));
}

/**
 * Cashfree rupees -> integer paise, or undefined when the value is not a whole
 * number of paise (or not a number at all). Undefined is "unknown", which the
 * service reads as a mismatch rather than as a confirmation.
 */
export function fromGatewayAmount(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const rupees = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(rupees) || rupees < 0) return undefined;
  const paise = Math.round(rupees * 100);
  if (Math.abs(rupees * 100 - paise) > 1e-6) return undefined;
  return paise;
}

/** `[{ vendorId, amount (paise) }]` -> Cashfree's split shape, checked. */
/**
 * An app path Cashfree may send the buyer back to, or null. Only a plain path
 * on our own site — never a URL, a protocol-relative `//host`, a query or a
 * fragment — so the return can never be pointed somewhere else.
 */
const RETURN_PATH = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
function returnPathOf(path) {
  if (path === undefined || path === null) return null;
  if (typeof path !== 'string' || !RETURN_PATH.test(path)) {
    throw ApiError.internal('A Cashfree return path must be a plain path on this site.');
  }
  return path;
}

function splitsFor(splits, total) {
  if (splits === undefined || splits === null) return undefined;
  if (!Array.isArray(splits) || splits.length === 0) {
    throw ApiError.internal('Easy Split needs at least one vendor split.');
  }
  let sum = 0;
  const seen = new Set();
  const shaped = splits.map((split) => {
    if (!split || typeof split.vendorId !== 'string' || !VENDOR_ID.test(split.vendorId)) {
      throw ApiError.internal('An Easy Split vendor id is missing or malformed.');
    }
    if (seen.has(split.vendorId)) throw ApiError.internal('An Easy Split vendor appears twice.');
    seen.add(split.vendorId);
    if (!Number.isInteger(split.amount) || split.amount <= 0) {
      throw ApiError.internal('An Easy Split amount must be a positive integer number of paise.');
    }
    sum += split.amount;
    return { vendor_id: split.vendorId, amount: toGatewayAmount(split.amount) };
  });
  if (sum > total) throw ApiError.internal('Easy Split amounts add up to more than the payment.');
  return shaped;
}

/* -------------------------------------------------------------------------- *
 * Text and failures
 * -------------------------------------------------------------------------- */

function scrub(text) {
  if (typeof text !== 'string') return null;
  let safe = text;
  for (const secret of [env.CASHFREE_CLIENT_SECRET]) {
    if (typeof secret === 'string' && secret.length >= 8) safe = safe.split(secret).join('[redacted]');
  }
  safe = safe.trim();
  return safe.length ? safe.slice(0, 300) : null;
}

function failureMessage(body, fallback) {
  return scrub(providerFailureMessage(body, fallback)) ?? fallback;
}

function failureOf(code, message, fallbackCode) {
  return normalizeFailure(
    { code: typeof code === 'string' ? code : fallbackCode, message: scrub(message) },
    fallbackCode,
  );
}

const rejected = (code, message) => ({
  verified: false,
  rejected: true,
  status: PROVIDER_OUTCOME.FAILED,
  failure: failureOf(code, message, code),
});

const unconfirmed = (code, message, status = PROVIDER_OUTCOME.PENDING) => ({
  verified: false,
  rejected: false,
  status,
  failure: failureOf(code, message, code),
});

/* -------------------------------------------------------------------------- *
 * Status vocabularies
 * -------------------------------------------------------------------------- */

/** A payment that ended without money moving. One try; the customer may retry. */
const FAILED_PAYMENT = new Set(['FAILED', 'USER_DROPPED', 'CANCELLED', 'VOID']);

function mapPaymentStatus(status) {
  if (status === 'SUCCESS') return PROVIDER_OUTCOME.PAID;
  if (FAILED_PAYMENT.has(status)) return PROVIDER_OUTCOME.FAILED;
  // PENDING, NOT_ATTEMPTED and anything new: undecided, never failed.
  return PROVIDER_OUTCOME.PENDING;
}

/** Cashfree refund_status -> the contract's three words. Unknown is PENDING. */
export function mapRefundStatus(status) {
  switch (status) {
    case 'SUCCESS':
      return REFUND_OUTCOME.COMPLETED;
    case 'CANCELLED':
    case 'REJECTED':
      return REFUND_OUTCOME.FAILED;
    default:
      return REFUND_OUTCOME.PENDING;
  }
}

/* -------------------------------------------------------------------------- *
 * Identifiers
 * -------------------------------------------------------------------------- */

const hasOrderId = (payment) => typeof payment?.providerOrderId === 'string' && ORDER_ID.test(payment.providerOrderId);

/** Cashfree's refund_id (3-40, alphanumeric): derived from our key, stable on retry. */
export function gatewayRefundId(idempotencyKey) {
  return `rf${crypto.createHash('sha256').update(String(idempotencyKey), 'utf8').digest('hex').slice(0, 38)}`;
}

/** Cashfree's x-idempotency-key is a UUID; derive one deterministically from ours. */
export function gatewayIdempotencyKey(idempotencyKey) {
  const hex = crypto.createHash('sha256').update(`cashfree:${idempotencyKey}`, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** An Indian mobile number as Cashfree wants it: ten digits. Null when unusable. */
function phoneOf(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    let digits = candidate.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (/^\d{10}$/.test(digits)) return digits;
  }
  return null;
}

/** Cashfree's order_note / refund_note alphabet, bounded to 3-100 characters. */
function noteOf(text, fallback) {
  const cleaned = String(text ?? '')
    .replace(/[^A-Za-z0-9 ,.:!?_*-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned.length >= 3 ? cleaned : fallback;
}

/* -------------------------------------------------------------------------- *
 * Lookups shared by verify and the status sweep
 * -------------------------------------------------------------------------- */

/**
 * Every payment Cashfree holds against OUR order, read with the id this server
 * stored. Throws on an outage or an unreadable answer (= unknown).
 */
async function paymentsOnOrder(orderId, operation) {
  const response = await providerRequest({
    url: `${baseUrl()}/orders/${encodeURIComponent(orderId)}/payments`,
    headers: headers(),
    provider: 'cashfree',
    operation,
    timeoutMs: TIMEOUT_MS,
  });

  if (response.outcome !== CALL_OUTCOME.SUCCESS) {
    throw new Error(`The Cashfree payments lookup did not succeed (${response.outcome}).`);
  }
  if (!Array.isArray(response.body)) {
    throw new Error('The Cashfree payments lookup returned an unreadable answer.');
  }

  // Only payments filed under OUR order count.
  return response.body.filter((item) => item && (item.order_id === undefined || item.order_id === orderId));
}

const completedAt = (item) => Date.parse(item?.payment_completion_time ?? item?.payment_time ?? '') || 0;

function summarise(payments) {
  const successes = payments
    .filter((item) => item.payment_status === 'SUCCESS' && item.cf_payment_id !== undefined && item.cf_payment_id !== null)
    .sort((a, b) => completedAt(a) - completedAt(b));

  if (successes.length > 0) {
    const [first, ...rest] = successes;
    return {
      status: PROVIDER_OUTCOME.PAID,
      reference: String(first.cf_payment_id),
      amount: fromGatewayAmount(first.payment_amount),
      currency: first.payment_currency,
      extraCaptures: rest.map((item) => String(item.cf_payment_id)),
    };
  }

  if (payments.some((item) => item.payment_status === 'PENDING')) {
    return { status: PROVIDER_OUTCOME.PENDING, unresolved: true };
  }

  const attempted = payments.filter((item) => item.payment_status !== 'NOT_ATTEMPTED');
  if (attempted.length > 0 && attempted.every((item) => FAILED_PAYMENT.has(item.payment_status))) {
    const last = [...attempted].sort((a, b) => completedAt(b) - completedAt(a))[0];
    return {
      status: PROVIDER_OUTCOME.FAILED,
      failure: failureOf(
        last?.error_details?.error_code,
        last?.error_details?.error_description ?? last?.payment_message ?? 'The payment did not go through.',
        'DECLINED',
      ),
    };
  }

  return { status: PROVIDER_OUTCOME.PENDING };
}

/* -------------------------------------------------------------------------- *
 * The adapter
 * -------------------------------------------------------------------------- */

const cashfreeProvider = {
  name: 'cashfree',

  /** A closed attempt here proves nothing by itself; ask the gateway first. */
  requiresGatewayConfirmedRecovery: true,

  supportsMethod(method) {
    return SUPPORTED_METHODS.has(method);
  },

  /**
   * Open an attempt: create a Cashfree order.
   *
   * `order_id` is ours (`vt_<paymentId>`), so a webhook names our record
   * directly. A 409 (`order_already_exists`) means a previous call reached
   * Cashfree and its answer was lost; the existing order is read back and used
   * if it is the same amount.
   *
   * @param {object} args
   * @param {object} args.payment
   * @param {object} [args.order]      `returnPath` (optional): where Cashfree sends the
   *                                   buyer back, an app path such as `/checkouts/<id>/pay`
   *                                   for a multi-seller checkout; `/orders/<id>/pay` otherwise
   * @param {object} [args.customer]   the buyer's own user record
   *                                   `purpose: 'PLATFORM_FEE'` names the order `vt_pf_<id>`;
   *                                   `notifyPath` (optional) is sent as `notify_url` when
   *                                   PUBLIC_API_URL is set
   * @param {Array<{vendorId: string, amount: number}>} [args.splits]  Easy Split, paise
   */
  async createPayment({ payment, order, customer, splits } = {}) {
    if (order?.purpose !== undefined && !ORDER_PREFIXES[order.purpose]) {
      throw ApiError.internal('Unknown Cashfree order purpose.');
    }
    // The platform fee is VTECH's own revenue: it is NEVER split.
    if (order?.purpose === 'PLATFORM_FEE' && splits !== undefined && splits !== null) {
      throw ApiError.internal('A platform fee payment must not carry splits.');
    }
    const prefix = order?.purpose ? ORDER_PREFIXES[order.purpose] : ORDER_PREFIX;
    const orderId = `${prefix}${String(payment._id)}`;
    if (!ORDER_ID.test(orderId)) throw ApiError.internal('This payment cannot be given a Cashfree order id.');

    const phone = phoneOf(customer?.phone, order?.shippingAddress?.recipientPhone, order?.billingAddress?.recipientPhone);
    if (!phone) {
      // Cashfree requires a phone number on the order. Thrown, so the service
      // closes the attempt and frees the stock.
      throw ApiError.badRequest('A 10-digit mobile number is needed to pay online. Add one to your account.');
    }

    const customerId = String(payment.customer ?? customer?._id ?? '').replace(/[^A-Za-z0-9_-]/g, '');
    if (customerId.length < 3) throw ApiError.internal('This payment has no customer to name at Cashfree.');

    const name = [customer?.firstName, customer?.lastName]
      .filter((part) => typeof part === 'string' && part.trim())
      .join(' ')
      .trim()
      .slice(0, 100);

    const body = {
      order_id: orderId,
      order_amount: toGatewayAmount(payment.amount),
      order_currency: payment.currency ?? 'INR',
      customer_details: {
        customer_id: customerId.slice(0, 50),
        customer_phone: phone,
        ...(typeof customer?.email === 'string' && customer.email.length >= 3
          ? { customer_email: customer.email.slice(0, 100) }
          : {}),
        ...(name.length >= 3 ? { customer_name: name } : {}),
      },
      order_note: noteOf(
        order?.purpose === 'PLATFORM_FEE'
          ? 'Annual platform fee'
          : order?.orderNumber
            ? `Order ${order.orderNumber}`
            : 'Payment',
        'Payment',
      ),
      order_tags: {
        paymentId: String(payment._id),
        ...(payment.order && order?.purpose !== 'PLATFORM_FEE' ? { orderId: String(payment.order) } : {}),
        ...(order?.purpose === 'PLATFORM_FEE' ? { purpose: 'PLATFORM_FEE' } : {}),
      },
    };

    const orderRef = order?._id ?? payment.order;
    const returnPath = returnPathOf(order?.returnPath);
    if (returnPath) {
      body.order_meta = { return_url: `${env.appUrl}${returnPath}` };
    } else if (order && orderRef) {
      body.order_meta = { return_url: `${env.appUrl}/orders/${encodeURIComponent(String(orderRef))}/pay` };
    }
    const notifyUrl = notifyUrlOf(order?.notifyPath);
    if (notifyUrl) body.order_meta = { ...(body.order_meta ?? {}), notify_url: notifyUrl };

    const orderSplits = splitsFor(splits, payment.amount);
    if (orderSplits) body.order_splits = orderSplits;

    let response = await providerRequest({
      url: `${baseUrl()}/orders`,
      method: 'POST',
      headers: headers({ 'x-idempotency-key': gatewayIdempotencyKey(`order:${orderId}`) }),
      body,
      provider: 'cashfree',
      operation: 'createPayment',
      timeoutMs: TIMEOUT_MS,
    });

    if (response.status === 409) {
      response = await providerRequest({
        url: `${baseUrl()}/orders/${encodeURIComponent(orderId)}`,
        headers: headers(),
        provider: 'cashfree',
        operation: 'createPayment.readBack',
        timeoutMs: TIMEOUT_MS,
      });
    }

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      throw ApiError.serviceUnavailable(failureMessage(response.body, 'The payment gateway could not open a payment.'));
    }

    const created = response.body ?? {};
    if (created.order_id !== orderId || typeof created.payment_session_id !== 'string' || !created.payment_session_id) {
      throw ApiError.serviceUnavailable('The payment gateway did not return a checkout session.');
    }
    if (fromGatewayAmount(created.order_amount) !== payment.amount) {
      throw ApiError.serviceUnavailable('The payment gateway opened the order for a different amount.');
    }

    return {
      providerPaymentId: orderId,
      providerOrderId: orderId,
      providerSessionId: created.payment_session_id,
      status: PROVIDER_OUTCOME.PENDING,
    };
  },

  /**
   * Verify after checkout. The browser's payload is not evidence (Cashfree
   * signs nothing for it): at most it may name an order id, which must be ours.
   * The answer comes from Cashfree, looked up with the id we stored.
   */
  async verifyPayment({ payment, providerPayload }) {
    if (!hasOrderId(payment)) {
      return rejected('NOT_INITIATED', 'This payment was never opened at the gateway.');
    }

    const claimed = providerPayload?.order_id ?? providerPayload?.orderId;
    if (claimed !== undefined && claimed !== payment.providerOrderId) {
      return rejected('ORDER_MISMATCH', 'The payment response does not belong to this payment.');
    }

    let answer;
    try {
      answer = summarise(await paymentsOnOrder(payment.providerOrderId, 'verifyPayment'));
    } catch {
      return unconfirmed('PROVIDER_UNCONFIRMED', 'The gateway could not confirm this payment yet.');
    }

    if (answer.status !== PROVIDER_OUTCOME.PAID) {
      return unconfirmed(
        answer.failure?.code ?? 'PAYMENT_NOT_CAPTURED',
        answer.failure?.message ?? 'The gateway has not confirmed this payment.',
        answer.status,
      );
    }

    return {
      verified: true,
      rejected: false,
      status: PROVIDER_OUTCOME.PAID,
      reference: answer.reference,
      amount: answer.amount,
      currency: answer.currency,
    };
  },

  /** The contract's optional status lookup, for the expiry sweep and recovery. */
  async getPaymentStatus({ payment }) {
    if (!hasOrderId(payment)) throw new Error('This payment has no Cashfree order to look up.');
    const answer = summarise(await paymentsOnOrder(payment.providerOrderId, 'getPaymentStatus'));
    if (answer.extraCaptures?.length) {
      logger.warn('Cashfree reports more than one successful payment on one order', {
        failure: FAILURE.PAYMENT,
        paymentId: String(payment._id ?? ''),
      });
    }
    const { failure: _failure, ...status } = answer;
    return status;
  },

  /**
   * What Cashfree's browser SDK needs: the session id and the mode. PUBLIC
   * values only; the client id and secret never leave the server.
   */
  checkoutParams({ payment, order }) {
    if (!hasOrderId(payment) || typeof payment.providerSessionId !== 'string' || !payment.providerSessionId) {
      return null;
    }
    return {
      gateway: 'cashfree',
      mode: env.CASHFREE_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
      paymentSessionId: payment.providerSessionId,
      orderId: payment.providerOrderId,
      amount: payment.amount,
      currency: payment.currency,
      name: env.PAYMENT_CHECKOUT_NAME,
      description: order?.orderNumber ? `Order ${order.orderNumber}` : 'Order payment',
    };
  },

  /**
   * Base64(HMAC-SHA256(timestamp + rawBody)) keyed by the client secret,
   * compared in constant time over the RAW body.
   */
  verifyWebhookSignature({ rawBody, headers: incoming }) {
    const secret = env.CASHFREE_CLIENT_SECRET;
    if (!secret) return false;
    if (typeof rawBody !== 'string' || rawBody.length === 0) return false;

    const timestamp = incoming?.['x-webhook-timestamp'];
    const provided = incoming?.['x-webhook-signature'];
    if (typeof timestamp !== 'string' || !timestamp || typeof provided !== 'string' || !provided) return false;

    const expected = crypto.createHmac('sha256', secret).update(`${timestamp}${rawBody}`, 'utf8').digest('base64');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  },

  parseWebhookEvent({ body }) {
    const event = body ?? {};
    const type = typeof event.type === 'string' ? event.type : '';
    const data = event.data ?? {};

    if (data.refund && type.includes('REFUND')) {
      const refund = data.refund;
      const status = mapRefundStatus(refund.refund_status);
      const amount = fromGatewayAmount(refund.refund_amount);
      return {
        eventId: `cf:${type}:${refund.refund_id ?? refund.cf_refund_id}:${refund.refund_status ?? ''}`,
        eventType: type,
        providerPaymentId: refund.order_id,
        status: PROVIDER_OUTCOME.REFUNDED,
        reference: refund.refund_id ?? (refund.cf_refund_id ? String(refund.cf_refund_id) : undefined),
        refund: {
          providerRefundId: refund.refund_id ?? (refund.cf_refund_id ? String(refund.cf_refund_id) : undefined),
          amount,
          status,
        },
        amount,
        currency: refund.refund_currency,
      };
    }

    if (data.payment && data.order && type.startsWith('PAYMENT_')) {
      const status = mapPaymentStatus(data.payment.payment_status);
      return {
        eventId: `cf:${type}:${data.payment.cf_payment_id}`,
        eventType: type,
        providerPaymentId: data.order.order_id,
        status,
        reference: data.payment.cf_payment_id !== undefined ? String(data.payment.cf_payment_id) : undefined,
        // One failed try inside checkout; the customer may still pay on this order.
        attemptOnly: status === PROVIDER_OUTCOME.FAILED,
        amount: fromGatewayAmount(data.payment.payment_amount),
        currency: data.payment.payment_currency,
        failure:
          status === PROVIDER_OUTCOME.FAILED
            ? failureOf(
                data.error_details?.error_code ?? data.payment.error_details?.error_code,
                data.error_details?.error_description ?? data.payment.payment_message ?? 'The payment was declined.',
                'DECLINED',
              )
            : undefined,
      };
    }

    // Settlement, vendor and other notices: signed, but not about a payment's outcome.
    return { ignored: true, eventType: type || null };
  },

  /**
   * Refund against the Cashfree order. `refund_id` is derived from our
   * idempotency key, so a retry names the same refund; a 409 reads it back.
   *
   * @param {Array<{vendorId: string, amount: number}>} [args.splits]  refund_splits, paise
   */
  async refund({ payment, amount, reason, idempotencyKey, splits } = {}) {
    if (!idempotencyKey) throw ApiError.internal('A refund idempotency key is required.');
    if (!hasOrderId(payment)) throw ApiError.internal('This payment has no Cashfree order to refund against.');

    const refundId = gatewayRefundId(idempotencyKey);
    const body = {
      refund_amount: toGatewayAmount(amount),
      refund_id: refundId,
      refund_note: noteOf(reason, 'Refund'),
    };
    const refundSplits = splitsFor(splits, amount);
    if (refundSplits) body.refund_splits = refundSplits;

    let response = await providerRequest({
      url: `${baseUrl()}/orders/${encodeURIComponent(payment.providerOrderId)}/refunds`,
      method: 'POST',
      headers: headers({ 'x-idempotency-key': gatewayIdempotencyKey(`refund:${refundId}`) }),
      body,
      provider: 'cashfree',
      operation: 'refund',
      timeoutMs: TIMEOUT_MS,
      // Safe only because refund_id and the idempotency key are stable.
      attempts: 2,
    });

    if (response.status === 409) {
      response = await providerRequest({
        url: `${baseUrl()}/orders/${encodeURIComponent(payment.providerOrderId)}/refunds/${encodeURIComponent(refundId)}`,
        headers: headers(),
        provider: 'cashfree',
        operation: 'refund.readBack',
        timeoutMs: TIMEOUT_MS,
      });
    }

    if (response.outcome !== CALL_OUTCOME.SUCCESS) {
      throw ApiError.serviceUnavailable(failureMessage(response.body, 'The gateway could not process the refund.'));
    }

    const created = response.body ?? {};
    return {
      providerRefundId: created.refund_id ?? refundId,
      status: mapRefundStatus(created.refund_status),
    };
  },
};

/** Shared with the Easy Split vendor client: same host, same credentials, same scrubbing. */
export { baseUrl as cashfreeBaseUrl, headers as cashfreeHeaders, scrub as cashfreeScrub };

export default cashfreeProvider;
