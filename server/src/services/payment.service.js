import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Payment from '../models/Payment.js';
import PaymentEvent from '../models/PaymentEvent.js';
import Order from '../models/Order.js';
import ApiError from '../utils/ApiError.js';
import inventoryService from './inventory.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { assertMinor } from '../utils/money.js';
import { getProvider } from './payment/providers/index.js';
import { PROVIDER_OUTCOME, REFUND_OUTCOME, normalizeRefundStatus } from './payment/provider.contract.js';
import {
  ORDER_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../constants/status.js';
import { ORDER_EVENTS, emit } from '../domain/orderEvents.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import env from '../config/env.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';

/**
 * ==========================================================================
 *  PAYMENT CORE SERVICE — Person 2 (docs/MODULE_OWNERSHIP.md)
 * ==========================================================================
 *
 * Fills the seam `order.service.js` declared in A4 and left open through D:
 *
 *   initiate({ order, method }) -> { paymentId, provider, redirectUrl }
 *   verify({ paymentId, providerPayload }) -> { verified, reference }
 *
 * The signatures are unchanged, so Person 1's checkout code did not move.
 *
 * -------------------------------------------------------------------------
 * THE ONE RULE THIS FILE EXISTS TO ENFORCE
 * -------------------------------------------------------------------------
 * A browser can never make an order paid. Every path to PAID goes through a
 * provider check — either `provider.verifyPayment` (which validates a signature
 * over the amount THIS SERVER stored) or a signed webhook. There is no request
 * field anywhere that sets a status, an amount or a currency.
 *
 * -------------------------------------------------------------------------
 * TRANSACTION BOUNDARIES
 * -------------------------------------------------------------------------
 * Gateway calls are network calls to a third party and can take seconds. They
 * are made OUTSIDE any transaction. Each flow is therefore three steps:
 *
 *   1. short transaction  — write local intent
 *   2. no transaction     — talk to the gateway
 *   3. short transaction  — apply the outcome atomically
 *
 * Holding a MongoDB transaction open across step 2 would pin locks for the
 * duration of someone else's outage.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY, IN THREE LAYERS
 * -------------------------------------------------------------------------
 *   initiate   unique index on { order, idempotencyKey }, plus reuse of any
 *              live attempt on the order. A double-clicked "Pay now" resolves
 *              to one Payment.
 *   verify     `applyOutcome` re-reads state inside the transaction and returns
 *              `{ changed: false }` when the payment has already settled. Two
 *              concurrent verifications commit the reservation once.
 *   webhook    a unique PaymentEvent insert decides, in the database, which
 *              copy of a redelivered callback is the real one.
 *
 * -------------------------------------------------------------------------
 * INVENTORY
 * -------------------------------------------------------------------------
 * Never touched directly. `commitReservation` on success, `releaseReservation`
 * on failure or cancellation, both inside the same transaction that moves the
 * payment, and both already idempotent on their side (they no-op unless the
 * reservation is still HELD). Double commit and double release are therefore
 * impossible from either end.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

/**
 * A FAILED or CANCELLED attempt is terminal on purpose: retrying is a NEW
 * attempt with its own gateway reference, not a resurrection of the old one.
 * Reusing a declined payment record would destroy the evidence of the decline,
 * which is the first thing anyone asks for in a chargeback.
 */
export const paymentStateMachine = createStateMachine('Payment', {
  [PAYMENT_TXN_STATUS.INITIATED]: [
    PAYMENT_TXN_STATUS.PENDING,
    PAYMENT_TXN_STATUS.PAID,
    PAYMENT_TXN_STATUS.FAILED,
    PAYMENT_TXN_STATUS.CANCELLED,
  ],
  [PAYMENT_TXN_STATUS.PENDING]: [
    PAYMENT_TXN_STATUS.PAID,
    PAYMENT_TXN_STATUS.FAILED,
    PAYMENT_TXN_STATUS.CANCELLED,
  ],
  [PAYMENT_TXN_STATUS.PAID]: [PAYMENT_TXN_STATUS.REFUNDED],
  [PAYMENT_TXN_STATUS.FAILED]: [],
  [PAYMENT_TXN_STATUS.CANCELLED]: [],
  [PAYMENT_TXN_STATUS.REFUNDED]: [],
});

/** An attempt still in play. A second one must not be opened alongside these. */
const LIVE_STATUSES = Object.freeze([PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING]);

/** Order states from which paying is meaningful. */
const PAYABLE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.PAYMENT_PENDING,
]);

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function transition(payment, next, { note, source } = {}) {
  paymentStateMachine.assertTransition(payment.status, next);
  payment.status = next;
  payment.statusHistory.push({ status: next, at: new Date(), note: note ?? null, source: source ?? 'SYSTEM' });
}

/**
 * A caller-supplied key is preferred; an absent one is derived so the endpoint
 * still behaves idempotently for clients that do not send it. Deriving from the
 * order and attempt number — not from a timestamp or a random value — is what
 * makes the fallback do any work at all.
 */
function resolveIdempotencyKey(key, { orderId, attempt }) {
  if (typeof key === 'string' && key.trim().length >= 8) return key.trim().slice(0, 128);
  return `auto:${orderId}:${attempt}`;
}

/**
 * Cash on delivery is not a gateway payment, and no gateway path may touch it.
 *
 * A COD record has no provider behind it (`provider: 'cod'` is not in the
 * provider registry), so verifying, cancelling or refunding it here would
 * either fail obscurely or — worse — run an online state change against cash.
 * It becomes PAID only through `cashOnDelivery.service.collect`, by a seller
 * or administrator. Refused plainly, with a reason, instead.
 */
function refuseCashOnDelivery(payment, action) {
  if (payment?.method === PAYMENT_METHOD.COD) {
    throw ApiError.conflict(
      `This is a cash-on-delivery payment and cannot be ${action} online. It is settled when the cash is collected.`,
    );
  }
}

function isDuplicateKeyError(error) {
  return error?.code === 11000 || error?.code === 11001;
}

/** Sum of refunds that actually completed. Integer paise, never floats. */
function completedRefundTotal(payment) {
  return payment.refunds.reduce(
    (sum, refund) => (refund.status === 'COMPLETED' ? sum + refund.amount : sum),
    0,
  );
}

/**
 * Sum of refunds the gateway has been ASKED for and has not refused: completed
 * ones, and ones still pending.
 *
 * This — not the completed total — is what a new refund is measured against. A
 * pending refund is already with the gateway and will most likely go through;
 * if it did not count, the same money could be requested a second time under a
 * new key while the first was still on its way. A FAILED refund sent nothing
 * and frees its headroom again.
 */
function initiatedRefundTotal(payment) {
  return payment.refunds.reduce(
    (sum, refund) => (refund.status === 'COMPLETED' || refund.status === 'PENDING' ? sum + refund.amount : sum),
    0,
  );
}

/**
 * Write one refund onto a payment and bring its totals and status with it.
 *
 * ONE implementation for both directions a refund can arrive from — the
 * administrator using our endpoint, and the gateway telling us about one it
 * processed itself. They differ only in who called the provider; what a refund
 * DOES to the payment must not differ at all, or the two paths drift and the
 * money stops agreeing with itself.
 *
 * Call inside the caller's transaction, on a document read in that session.
 * Returns whether this refund completed the payment, which is what decides the
 * order's payment status and the reversal that follows.
 */
function applyRefundToPayment(
  payment,
  { amount, reason, status, provider, providerRefundId, idempotencyKey, requestedBy, source },
) {
  payment.refunds.push({
    amount,
    reason: reason ?? null,
    status,
    provider: provider ?? payment.provider,
    providerRefundId: providerRefundId ?? null,
    idempotencyKey,
    requestedBy: requestedBy ?? null,
    completedAt: status === 'COMPLETED' ? new Date() : null,
  });

  payment.refundedAmount = completedRefundTotal(payment);

  const fullyRefunded = payment.refundedAmount >= payment.amount;
  if (fullyRefunded && payment.status === PAYMENT_TXN_STATUS.PAID) {
    transition(payment, PAYMENT_TXN_STATUS.REFUNDED, {
      note: reason ?? 'Fully refunded',
      source: source ?? 'SYSTEM',
    });
  }

  return { fullyRefunded, created: payment.refunds[payment.refunds.length - 1] };
}

/* ========================================================================== *
 * E2 — initiate
 * ========================================================================== */

/**
 * Open a payment attempt for an order.
 *
 * @param {object} args
 * @param {object} args.order        The order document, ALREADY ownership-checked
 *                                   by the caller (orderService.getForCustomer).
 * @param {string} [args.method]     A PAYMENT_METHOD value.
 * @param {string} [args.idempotencyKey]
 * @returns {Promise<{paymentId: string, provider: string, redirectUrl: string|null, ...}>}
 */
export async function initiate({ order, method = PAYMENT_METHOD.UPI, idempotencyKey, req } = {}) {
  if (!order) throw ApiError.internal('initiate requires an order');

  const provider = getProvider();

  if (method === PAYMENT_METHOD.COD) {
    throw ApiError.badRequest(
      'Cash on delivery is not supported through the payment provider. Choose it for the order instead.',
    );
  }

  if (!provider.supportsMethod(method)) {
    throw ApiError.badRequest(`${method} is not supported by the configured payment provider.`);
  }

  if (order.payment?.method === PAYMENT_METHOD.COD) {
    throw ApiError.conflict('This order is cash on delivery. It is paid when it is delivered.');
  }

  // --- Guards on the ORDER, read server-side -------------------------------
  if (order.paymentStatus === PAYMENT_STATUS.VERIFIED) {
    throw ApiError.conflict('This order has already been paid for.');
  }
  if (order.paymentStatus === PAYMENT_STATUS.REFUNDED) {
    throw ApiError.conflict('This order has been refunded and cannot be paid again.');
  }
  if (!PAYABLE_ORDER_STATUSES.includes(order.status)) {
    throw ApiError.conflict(`An order that is ${order.status} cannot be paid for.`);
  }

  // The amount comes from the order and nowhere else.
  const amount = order.totals.grandTotal;
  assertMinor(amount, 'payment amount');
  if (amount <= 0) throw ApiError.badRequest('This order has nothing to pay.');

  // --- Reuse a live attempt rather than opening a second -------------------
  // Two tabs, or a double-clicked button, must not produce two gateway
  // sessions against one order.
  const existing = await Payment.findOne({ order: order._id, status: { $in: LIVE_STATUSES } }).sort({
    createdAt: -1,
  });

  if (existing) {
    return {
      paymentId: existing._id.toString(),
      provider: existing.provider,
      redirectUrl: existing.redirectUrl,
      amount: existing.amount,
      currency: existing.currency,
      status: existing.status,
      reused: true,
    };
  }

  const attempt = (await Payment.countDocuments({ order: order._id })) + 1;
  const key = resolveIdempotencyKey(idempotencyKey, { orderId: order._id.toString(), attempt });

  // --- Step 1: local intent, in a short transaction ------------------------
  // A previous attempt that failed released the stock, so a retry has to take
  // it again. Doing that here means an order can only ever move toward CONFIRMED
  // with stock actually held behind it.
  let payment;
  try {
    payment = await withTransaction(async (session) => {
      const fresh = await Order.findById(order._id).session(session);
      if (!fresh) throw ApiError.notFound('Order not found');

      if (!fresh.stockReserved) {
        const { reservationId } = await inventoryService.reserveForOrder({
          orderId: fresh._id,
          lines: fresh.items.map((item) => ({
            product: item.product,
            seller: item.seller,
            quantity: item.quantity,
          })),
          session,
          channel: fresh.channel,
        });
        fresh.stockReserved = true;
        fresh.reservationId = reservationId;
      }

      fresh.paymentStatus = PAYMENT_STATUS.PROCESSING;
      await fresh.save({ session });

      const [created] = await Payment.create(
        [
          {
            order: fresh._id,
            customer: fresh.user,
            sellers: fresh.sellers,
            amount,
            currency: fresh.currency,
            provider: provider.name,
            method,
            status: PAYMENT_TXN_STATUS.INITIATED,
            statusHistory: [
              { status: PAYMENT_TXN_STATUS.INITIATED, source: 'SYSTEM', note: 'Attempt opened' },
            ],
            idempotencyKey: key,
            attempt,
            expiresAt: new Date(Date.now() + env.PAYMENT_ATTEMPT_TTL_MINUTES * 60 * 1000),
          },
        ],
        { session },
      );

      return created;
    }, { label: 'payment.initiate' });
  } catch (error) {
    // Two concurrent initiations with the same key: the loser reads the
    // winner's record rather than erroring at the customer.
    if (isDuplicateKeyError(error)) {
      const winner = await Payment.findOne({ order: order._id, idempotencyKey: key });
      if (winner) {
        return {
          paymentId: winner._id.toString(),
          provider: winner.provider,
          redirectUrl: winner.redirectUrl,
          amount: winner.amount,
          currency: winner.currency,
          status: winner.status,
          reused: true,
        };
      }
    }
    throw error;
  }

  // --- Step 2: the gateway. No transaction is open here. -------------------
  let opened;
  try {
    opened = await provider.createPayment({ payment, order });
  } catch (error) {
    logger.error('Payment provider failed to open an attempt', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      provider: provider.name,
      message: error.message,
    });

    await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'PROVIDER_UNAVAILABLE', message: 'The payment provider could not be reached.' },
      source: 'SYSTEM',
    });

    throw ApiError.serviceUnavailable('The payment provider is not responding. Please try again.');
  }

  // --- Step 3: record what the gateway said --------------------------------
  payment.providerPaymentId = opened.providerPaymentId ?? null;
  payment.providerOrderId = opened.providerOrderId ?? null;
  payment.redirectUrl = opened.redirectUrl ?? null;
  if (opened.expiresAt) payment.expiresAt = opened.expiresAt;
  transition(payment, PAYMENT_TXN_STATUS.PENDING, { note: 'Opened at gateway', source: 'SYSTEM' });
  await payment.save();

  await Order.updateOne(
    { _id: order._id },
    { $set: { 'payment.paymentId': payment._id, 'payment.provider': provider.name } },
  );

  await recordAudit({
    req,
    actor: payment.customer,
    action: AUDIT_ACTIONS.PAYMENT_INITIATED,
    resourceType: 'Payment',
    resourceId: payment._id,
    message: `Payment attempt ${attempt} opened via ${provider.name}`,
    after: { orderId: order._id.toString(), amount, currency: payment.currency, provider: provider.name },
  }).catch(() => {});

  return {
    paymentId: payment._id.toString(),
    provider: provider.name,
    redirectUrl: payment.redirectUrl,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    expiresAt: payment.expiresAt,
    reused: false,
  };
}

/* ========================================================================== *
 * E2 — verify
 * ========================================================================== */

/**
 * Verify an attempt against the provider and apply the result.
 *
 * `providerPayload` is whatever the browser came back with. It is passed to the
 * provider as EVIDENCE to check, never as an answer to accept.
 *
 * @returns {Promise<{verified: boolean, reference: string|null, status: string}>}
 */
export async function verify({ paymentId, providerPayload, customerId, req } = {}) {
  const payment = await loadPayment(paymentId, { customerId });
  refuseCashOnDelivery(payment, 'verified');
  const provider = getProvider(payment.provider);

  // Already settled: report the settled truth rather than asking again. This is
  // what makes a browser refresh on the return page safe.
  if (payment.status === PAYMENT_TXN_STATUS.PAID) {
    return { verified: true, reference: payment.verification.reference, status: payment.status, changed: false };
  }
  if ([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED, PAYMENT_TXN_STATUS.REFUNDED].includes(payment.status)) {
    return { verified: false, reference: payment.verification.reference, status: payment.status, changed: false };
  }

  // --- The gateway call, outside any transaction ---------------------------
  const result = await provider.verifyPayment({ payment, providerPayload });

  if (!result?.verified) {
    await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: result?.failure ?? { code: 'VERIFICATION_FAILED', message: 'The payment could not be verified.' },
      source: 'CLIENT_VERIFY',
      req,
    });
    return { verified: false, reference: null, status: PAYMENT_TXN_STATUS.FAILED, changed: true };
  }

  // --- E5: amount and currency must match what WE recorded -----------------
  // A provider (or a forged response that somehow passed a signature check)
  // reporting a different amount is a reconciliation failure, not a payment.
  if (result.status === PROVIDER_OUTCOME.PAID) {
    if (Number.isInteger(result.amount) && result.amount !== payment.amount) {
      logger.error('Payment amount mismatch', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: payment.amount,
        reported: result.amount,
      });
      await applyOutcome({
        paymentId: payment._id,
        outcome: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the order.' },
        source: 'CLIENT_VERIFY',
        req,
      });
      throw ApiError.badRequest('The amount paid does not match this order. Nothing has been confirmed.');
    }

    if (result.currency && String(result.currency).toUpperCase() !== payment.currency) {
      await applyOutcome({
        paymentId: payment._id,
        outcome: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'CURRENCY_MISMATCH', message: 'The currency paid does not match the order.' },
        source: 'CLIENT_VERIFY',
        req,
      });
      throw ApiError.badRequest('The currency paid does not match this order. Nothing has been confirmed.');
    }
  }

  const applied = await applyOutcome({
    paymentId: payment._id,
    outcome: result.status,
    reference: result.reference,
    failure: result.failure,
    source: 'CLIENT_VERIFY',
    req,
  });

  return {
    verified: applied.status === PAYMENT_TXN_STATUS.PAID,
    reference: applied.reference ?? null,
    status: applied.status,
    changed: applied.changed,
  };
}

/* ========================================================================== *
 * E4 — the single atomic state application
 * ========================================================================== */

/**
 * Move a payment, its order and its stock reservation to a settled state, once.
 *
 * EVERY path that settles a payment goes through here — client verification,
 * webhook, provider failure at initiation, cancellation. One implementation
 * means the webhook and the browser return cannot disagree about what "paid"
 * does, and it means "do not double commit / do not double release" is a
 * property of one function rather than a rule four callers must remember.
 *
 * Idempotent by construction: the payment is re-read INSIDE the transaction and
 * a non-live status returns `{ changed: false }` without touching anything. Two
 * concurrent callers therefore produce exactly one commit.
 */
export async function applyOutcome({ paymentId, outcome, reference, failure, source = 'SYSTEM', req } = {}) {
  const outcomeStatus = {
    [PROVIDER_OUTCOME.PAID]: PAYMENT_TXN_STATUS.PAID,
    [PROVIDER_OUTCOME.FAILED]: PAYMENT_TXN_STATUS.FAILED,
    [PROVIDER_OUTCOME.CANCELLED]: PAYMENT_TXN_STATUS.CANCELLED,
    [PROVIDER_OUTCOME.PENDING]: PAYMENT_TXN_STATUS.PENDING,
  }[outcome];

  if (!outcomeStatus) throw ApiError.internal(`Unknown payment outcome: ${outcome}`);

  const applied = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    // Terminal already: the second copy of a redelivered webhook lands here.
    if (!LIVE_STATUSES.includes(payment.status)) {
      return {
        changed: false,
        status: payment.status,
        reference: payment.verification?.reference ?? null,
      };
    }

    if (outcomeStatus === PAYMENT_TXN_STATUS.PENDING) {
      return { changed: false, status: payment.status, reference: null };
    }

    const order = await Order.findById(payment.order).session(session);
    if (!order) throw ApiError.notFound('Order not found');

    if (outcomeStatus === PAYMENT_TXN_STATUS.PAID) {
      transition(payment, PAYMENT_TXN_STATUS.PAID, { note: 'Verified with provider', source });
      payment.paidAt = new Date();
      payment.verification.reference = reference ?? null;
      payment.verification.verifiedAt = payment.paidAt;
      payment.verification.verifiedVia = source;

      // Turn the hold into a real decrement. No-ops if it is not HELD, so a
      // second caller cannot decrement stock twice.
      if (order.reservationId) {
        await inventoryService.commitReservation({ reservationId: order.reservationId, session });
      }

      order.paymentStatus = PAYMENT_STATUS.VERIFIED;
      order.payment.paymentId = payment._id;
      order.payment.provider = payment.provider;
      order.payment.reference = reference ?? null;
      order.payment.verifiedAt = payment.paidAt;

      // PAYMENT_PENDING -> PAYMENT_VERIFIED -> CONFIRMED, each edge declared in
      // orderStateMachine. Walked rather than jumped so the history is honest.
      moveOrder(order, ORDER_STATUS.PAYMENT_VERIFIED, 'Payment verified');
      moveOrder(order, ORDER_STATUS.CONFIRMED, 'Payment received');
    } else {
      transition(payment, outcomeStatus, { note: failure?.message ?? null, source });
      payment.failure = {
        code: failure?.code ?? (outcomeStatus === PAYMENT_TXN_STATUS.CANCELLED ? 'CANCELLED' : 'FAILED'),
        message: failure?.message ?? null,
        at: new Date(),
      };
      if (outcomeStatus === PAYMENT_TXN_STATUS.CANCELLED) payment.cancelledAt = new Date();

      // Give the stock back. The order stays PAYMENT_PENDING so the customer
      // can retry; the retry re-reserves in `initiate`.
      if (order.reservationId && order.stockReserved) {
        await inventoryService.releaseReservation({
          reservationId: order.reservationId,
          session,
          reason: `Payment ${outcomeStatus.toLowerCase()}`,
        });
        order.stockReserved = false;
        order.reservationId = null;
      }

      order.paymentStatus = PAYMENT_STATUS.FAILED;
    }

    await payment.save({ session });
    await order.save({ session });

    return {
      changed: true,
      status: payment.status,
      reference: payment.verification?.reference ?? null,
      orderId: order._id.toString(),
      orderStatus: order.status,
    };
  }, { label: 'payment.applyOutcome' });

  if (applied.changed) {
    await recordAudit({
      req,
      actor: null,
      action:
        applied.status === PAYMENT_TXN_STATUS.PAID
          ? AUDIT_ACTIONS.PAYMENT_VERIFIED
          : AUDIT_ACTIONS.PAYMENT_FAILED,
      resourceType: 'Payment',
      resourceId: paymentId,
      message: `Payment ${applied.status} via ${source}`,
      after: { status: applied.status, source, orderId: applied.orderId },
    }).catch(() => {});

    /**
     * AFTER THE COMMIT, never inside it (domain/orderEvents.js).
     *
     * Downstream effects — affiliate commission today, more later — must not
     * be able to roll back a payment or hold a database lock while they run.
     * Handlers are individually guarded by the emitter, so this cannot throw.
     */
    if (applied.status === PAYMENT_TXN_STATUS.PAID) {
      await emit(ORDER_EVENTS.PAID, { orderId: applied.orderId, paymentId });
    }
  }

  return applied;
}

/**
 * Walk ONE declared edge of the order state machine, recording it in history.
 *
 * The table is imported from `domain/order.stateMachine.js` rather than from
 * `order.service.js`, which is what keeps these two services from forming an
 * import cycle. It is the same table Person 1's order code uses - not a copy.
 */
function moveOrder(order, next, note) {
  orderStateMachine.assertTransition(order.status, next);
  order.status = next;
  order.statusHistory.push({ status: next, at: new Date(), by: order.user ?? null, note });
}

/* ========================================================================== *
 * E6 — webhook
 * ========================================================================== */

/**
 * Process a gateway callback.
 *
 * Order of operations matters and is not negotiable:
 *
 *   1. verify the signature over the RAW bytes      — is this really the gateway?
 *   2. parse into this system's vocabulary
 *   3. INSERT the PaymentEvent                      — is this the first copy?
 *   4. apply the outcome
 *   5. stamp the event `processedAt`                — it took effect
 *
 * Step 3 before step 4 is what makes redelivery safe: the unique index decides
 * which copy is the first.
 *
 * A LATER COPY IS A DUPLICATE ONLY IF THE FIRST ONE FINISHED. The event row is
 * written before the outcome is applied, so a failure in step 4 — a database
 * blip, a transaction that could not commit — used to leave a row that said
 * "seen" for an event that had changed nothing. The gateway retried, the retry
 * was answered DUPLICATE_EVENT, and a payment the customer had made was never
 * confirmed; the expiry sweep then failed it and gave the stock back.
 *
 * So a copy that finds the row already there reads `processedAt`. Stamped: it
 * is a duplicate, as before. Not stamped: the earlier copy never took effect,
 * and this one applies it. That cannot apply anything twice — `applyOutcome`
 * re-reads the payment inside its transaction and does nothing once it is
 * settled, and a gateway refund is de-duplicated on the provider's refund id —
 * so two copies racing each other still settle the payment once.
 */
export async function handleWebhook({ providerName, rawBody, headers, body } = {}) {
  const provider = getProvider(providerName);

  if (!provider.verifyWebhookSignature({ rawBody, headers: headers ?? {} })) {
    /**
     * Phase 7. Observed before the throw, then thrown exactly as before.
     *
     * Without this the event is a 401 among all the other 401s in the access
     * log, indistinguishable from a customer with an expired token. It is
     * neither: the caller claimed to be a payment gateway and could not prove
     * it. That is either the gateway's signing configuration having drifted —
     * in which case real payments are silently not being confirmed — or
     * somebody forging payment confirmations. Both need to be seen quickly and
     * neither is visible without a name.
     *
     * Nothing about the request body or the offered signature is recorded. The
     * provider name and the correlation id are enough to find the access-log
     * line; the forgery attempt itself is the attacker's data, and storing it
     * in a log drain is doing their retention for them.
     */
    logger.warn('Webhook signature verification failed', {
      failure: FAILURE.WEBHOOK,
      provider: provider.name,
    });

    // 401, not 400: this is an authentication failure. No detail is returned —
    // a probe must not learn which part of its forgery was wrong.
    throw ApiError.unauthorized('Invalid webhook signature');
  }

  const event = provider.parseWebhookEvent({ body, headers });

  if (!event.providerPaymentId || !event.status) {
    throw ApiError.badRequest('Webhook payload is missing a payment reference or status');
  }

  const payment = await Payment.findOne({
    provider: provider.name,
    providerPaymentId: event.providerPaymentId,
  });

  if (!payment) {
    // Accepted-but-unknown. Returning an error would make the gateway retry a
    // callback that can never succeed here.
    logger.warn('Webhook for an unknown payment', {
      failure: FAILURE.WEBHOOK,
      provider: provider.name,
      providerPaymentId: event.providerPaymentId,
    });
    return { processed: false, reason: 'UNKNOWN_PAYMENT' };
  }

  // Where the gateway issues no event id, derive one that still collides on a
  // genuine retry: same payment, same reported status.
  const eventId =
    event.eventId ??
    `derived:${crypto
      .createHash('sha256')
      // A refund reports REFUNDED whatever its own state, so that state is part
      // of the id: "pending" and then "processed" for one refund are two events.
      .update(`${event.providerPaymentId}|${event.status}|${event.reference ?? ''}|${event.refund?.status ?? ''}`)
      .digest('hex')
      .slice(0, 32)}`;

  try {
    await PaymentEvent.create({
      provider: provider.name,
      eventId,
      eventType: event.eventType ?? null,
      payment: payment._id,
      providerPaymentId: event.providerPaymentId,
      // The signature and any provider secret are NOT stored.
      payload: { status: event.status, reference: event.reference ?? null, amount: event.amount ?? null },
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const seen = await PaymentEvent.findOne({ provider: provider.name, eventId }).select('processedAt');

    // Applied already: a genuine duplicate. Unchanged.
    if (!seen || seen.processedAt) {
      return { processed: false, reason: 'DUPLICATE_EVENT', paymentId: payment._id.toString() };
    }

    // Recorded, never applied. This copy finishes what that one did not.
    logger.warn('Webhook event was recorded but never applied; applying it now', {
      failure: FAILURE.WEBHOOK,
      provider: provider.name,
      paymentId: payment._id.toString(),
    });
  }

  /**
   * A refund is not a payment outcome, so it does not go to `applyOutcome`.
   *
   * It used to arrive here reported as PAID, and `applyOutcome` — correctly,
   * for what it was told — found the payment already terminal and returned
   * without doing anything. The refund was filed as processed and vanished:
   * no `refundedAmount`, no `ORDER_EVENTS.REFUNDED`, no ledger reversal, and a
   * seller still credited for a sale that had been given back.
   */
  if (event.status === PROVIDER_OUTCOME.REFUNDED) {
    const recorded = await recordGatewayRefund({
      paymentId: payment._id,
      refund: event.refund,
      source: 'WEBHOOK',
    });

    await PaymentEvent.updateOne(
      { provider: provider.name, eventId },
      { $set: { processedAt: new Date(), outcome: recorded.recorded ? 'REFUNDED' : (recorded.reason ?? 'IGNORED') } },
    );

    return {
      processed: true,
      changed: Boolean(recorded.recorded),
      status: recorded.status ?? payment.status,
      paymentId: payment._id.toString(),
    };
  }

  // Amount check applies to webhooks too — a callback is not more trusted than
  // a browser just because it is signed.
  if (event.status === PROVIDER_OUTCOME.PAID && Number.isInteger(event.amount) && event.amount !== payment.amount) {
    logger.error('Webhook reported a mismatched amount', {
      failure: FAILURE.WEBHOOK,
      paymentId: payment._id.toString(),
      expected: payment.amount,
      reported: event.amount,
    });
    const failed = await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the order.' },
      source: 'WEBHOOK',
    });
    await PaymentEvent.updateOne(
      { provider: provider.name, eventId },
      { $set: { processedAt: new Date(), outcome: 'AMOUNT_MISMATCH' } },
    );
    return { processed: true, status: failed.status, paymentId: payment._id.toString() };
  }

  const applied = await applyOutcome({
    paymentId: payment._id,
    outcome: event.status,
    reference: event.reference,
    failure: event.failure,
    source: 'WEBHOOK',
  });

  await PaymentEvent.updateOne(
    { provider: provider.name, eventId },
    { $set: { processedAt: new Date(), outcome: applied.status } },
  );

  return {
    processed: true,
    changed: applied.changed,
    status: applied.status,
    paymentId: payment._id.toString(),
  };
}

/* ========================================================================== *
 * Cancellation
 * ========================================================================== */

/** A buyer abandoning an attempt. Releases the stock they were holding. */
export async function cancel({ paymentId, customerId, reason, req } = {}) {
  const payment = await loadPayment(paymentId, { customerId });
  refuseCashOnDelivery(payment, 'cancelled');

  if (payment.status === PAYMENT_TXN_STATUS.PAID) {
    throw ApiError.conflict('A completed payment cannot be cancelled. Request a refund instead.');
  }
  if (!LIVE_STATUSES.includes(payment.status)) {
    return { cancelled: false, status: payment.status };
  }

  const applied = await applyOutcome({
    paymentId: payment._id,
    outcome: PROVIDER_OUTCOME.CANCELLED,
    failure: { code: 'CANCELLED_BY_CUSTOMER', message: reason ?? 'Cancelled by the customer.' },
    source: 'CLIENT_VERIFY',
    req,
  });

  return { cancelled: applied.changed, status: applied.status };
}

/* ========================================================================== *
 * E7 — refunds
 * ========================================================================== */

/**
 * Refund all or part of a paid payment.
 *
 * THREE INVARIANTS, all enforced server-side:
 *   1. only a PAID (or partially refunded) payment can be refunded;
 *   2. the total refunded can never exceed the amount paid;
 *   3. the same `idempotencyKey` refunds once, however many times it is sent.
 *
 * The amount is validated against the STORED paid amount. There is no path by
 * which a request body decides how much money leaves the business.
 */
export async function refund({ paymentId, amount, reason, idempotencyKey, actorId, req } = {}) {
  if (!idempotencyKey || String(idempotencyKey).trim().length < 8) {
    throw ApiError.badRequest('A refund requires an idempotencyKey of at least 8 characters.');
  }
  const key = String(idempotencyKey).trim().slice(0, 128);

  const payment = await Payment.findById(paymentId);
  if (!payment) throw ApiError.notFound('Payment not found');
  refuseCashOnDelivery(payment, 'refunded');

  // Idempotent replay: the same key returns the refund it already made.
  const priorRefund = payment.refunds.find((entry) => entry.idempotencyKey === key);
  if (priorRefund) {
    return {
      refunded: false,
      duplicate: true,
      refundId: priorRefund._id.toString(),
      amount: priorRefund.amount,
      // What became of it: the same key is never sent to the gateway twice,
      // so this is the only answer a retry gets.
      refundStatus: priorRefund.status,
      pending: priorRefund.status === REFUND_OUTCOME.PENDING,
      status: payment.status,
      refundedAmount: payment.refundedAmount,
    };
  }

  if (![PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(payment.status)) {
    throw ApiError.conflict(`A payment that is ${payment.status} cannot be refunded.`);
  }

  // Measured against everything already asked of the gateway, pending included.
  const refundable = payment.amount - initiatedRefundTotal(payment);
  const requested = amount === undefined || amount === null ? refundable : amount;

  assertMinor(requested, 'refund amount');
  if (requested <= 0) throw ApiError.badRequest('A refund must be greater than zero.');
  if (requested > refundable) {
    throw ApiError.badRequest(
      `A refund cannot exceed what remains refundable on this payment (${refundable}).`,
    );
  }

  // The gateway call happens outside the transaction, as everywhere else.
  const provider = getProvider(payment.provider);
  const providerResult = await provider.refund({ payment, amount: requested, reason, idempotencyKey: key });

  /**
   * WHAT THE GATEWAY SAID, IN THREE WORDS (provider.contract REFUND_OUTCOME).
   *
   * Only COMPLETED moves anything. This used to read `=== 'COMPLETED'` against
   * a provider that answered with a word of its own, so a refund the gateway
   * had processed was written down as pending — and stayed there: the seller's
   * earning was never reversed and the affiliate kept the commission.
   */
  const refundStatus = normalizeRefundStatus(providerResult?.status);

  const result = await withTransaction(async (session) => {
    const fresh = await Payment.findById(paymentId).session(session);

    // Re-check inside the transaction: a concurrent refund may have consumed
    // the headroom between the check above and here.
    const raced = fresh.refunds.find((entry) => entry.idempotencyKey === key);
    if (raced) {
      return {
        refunded: false,
        duplicate: true,
        refundStatus: raced.status,
        pending: raced.status === REFUND_OUTCOME.PENDING,
        status: fresh.status,
        refundedAmount: fresh.refundedAmount,
      };
    }

    // A refused refund sent nothing, so it is recorded whatever the headroom.
    const remaining = fresh.amount - initiatedRefundTotal(fresh);
    if (refundStatus !== REFUND_OUTCOME.FAILED && requested > remaining) {
      throw ApiError.conflict('Another refund used the remaining balance on this payment.');
    }

    const { fullyRefunded, created } = applyRefundToPayment(fresh, {
      amount: requested,
      reason,
      status: refundStatus,
      providerRefundId: providerResult.providerRefundId ?? null,
      idempotencyKey: key,
      requestedBy: actorId ?? null,
      source: 'ADMIN',
    });

    await fresh.save({ session });

    if (fullyRefunded) {
      await Order.updateOne(
        { _id: fresh.order },
        { $set: { paymentStatus: PAYMENT_STATUS.REFUNDED } },
        { session },
      );
    }

    return {
      // TRUE ONLY WHEN THE MONEY HAS GONE BACK. A pending refund is a request,
      // and a caller that reads this as "refunded" would tell a customer so.
      refunded: refundStatus === REFUND_OUTCOME.COMPLETED,
      pending: refundStatus === REFUND_OUTCOME.PENDING,
      refundStatus,
      duplicate: false,
      refundId: created._id.toString(),
      amount: requested,
      status: fresh.status,
      refundedAmount: fresh.refundedAmount,
    };
  }, { label: 'payment.refund' });

  if (result.duplicate) return result;

  if (refundStatus === REFUND_OUTCOME.FAILED) {
    await recordAudit({
      req,
      actor: actorId ?? null,
      action: AUDIT_ACTIONS.REFUND_FAILED,
      resourceType: 'Payment',
      resourceId: payment._id,
      message: `Refund of ${requested} was refused by the payment provider. Nothing was refunded.`,
      after: { amount: requested, reason: reason ?? null, refundStatus, refundedTotal: result.refundedAmount },
    }).catch(() => {});

    // The same answer a gateway error gives: nothing happened, and say so.
    throw ApiError.serviceUnavailable(
      'The payment provider refused the refund. Nothing was refunded; the payment is unchanged.',
    );
  }

  await recordAudit({
    req,
    actor: actorId ?? null,
    action: AUDIT_ACTIONS.REFUND_ISSUED,
    resourceType: 'Payment',
    resourceId: payment._id,
    message:
      refundStatus === REFUND_OUTCOME.COMPLETED
        ? `Refund of ${requested} issued`
        : `Refund of ${requested} sent to the payment provider; awaiting its confirmation`,
    after: { amount: requested, reason: reason ?? null, refundStatus, refundedTotal: result.refundedAmount },
  }).catch(() => {});

  /**
   * ONLY ONCE THE MONEY HAS GONE BACK. `order.refunded` is what reverses the
   * seller's settlement and the affiliate's commission, and a pending refund
   * can still fail. When it completes — the gateway's callback, in
   * `recordGatewayRefund` — the event is raised there, once.
   */
  if (refundStatus === REFUND_OUTCOME.COMPLETED) {
    // After the commit. See the note in applyOutcome.
    await emit(ORDER_EVENTS.REFUNDED, {
      orderId: payment.order,
      paymentId: payment._id,
      refundedAmount: result.refundedAmount,
      reason,
    });
  }

  return result;
}

/**
 * Record a refund the GATEWAY performed, and let the ledger hear about it.
 *
 * The counterpart to `refund()` above. That one decides to send money back and
 * asks the provider to do it; this one is told, after the fact, that money has
 * already gone — a chargeback, or a refund an operator issued in the provider's
 * own dashboard. Both end in the same place: a COMPLETED refund on the payment,
 * a truthful `refundedAmount`, and `ORDER_EVENTS.REFUNDED`, which is what
 * `settlement.subscribers` and `affiliate.subscribers` are already listening
 * for. The reversal arithmetic is theirs and is not duplicated here.
 *
 * NO PROVIDER CALL. The refund has happened; calling `provider.refund()` would
 * issue a second one.
 *
 * IDEMPOTENT ON THE GATEWAY'S OWN REFUND ID. That is what makes the two paths
 * safe together: an administrator refunds through our endpoint, the gateway
 * then calls back about that same refund, and the callback finds it already
 * written down rather than reversing the seller twice.
 *
 * AND IT IS HOW A PENDING REFUND FINISHES. A refund we issued that the gateway
 * had only accepted is on the payment as PENDING, carrying the gateway's refund
 * id. The callback that says it was processed completes THAT row — it is not a
 * second refund, and it is not "already recorded". This used to answer
 * ALREADY_RECORDED for any row with a matching id, so a pending refund could
 * never be completed by anything.
 *
 *   row PENDING   + callback COMPLETED  -> that row COMPLETED, books moved, once
 *   row PENDING   + callback FAILED     -> that row FAILED, nothing moved
 *   row PENDING   + callback PENDING    -> nothing to do yet
 *   row COMPLETED + anything            -> already done
 *   row FAILED    + anything            -> stays failed; a refund that failed is
 *                                          not revived by a later message
 *   no row        + COMPLETED / PENDING -> recorded as such (a refund made at the
 *                                          gateway itself)
 *   no row        + FAILED              -> nothing happened; nothing is written
 */
export async function recordGatewayRefund({ paymentId, refund, source = 'WEBHOOK', req } = {}) {
  const providerRefundId = refund?.providerRefundId ?? null;

  // Without the gateway's id there is nothing to be idempotent ON, and a
  // redelivery would reverse a second time. Refuse rather than risk it.
  if (!providerRefundId) {
    logger.error('Refund callback carried no gateway refund id', {
      failure: FAILURE.WEBHOOK,
      paymentId: String(paymentId),
    });
    return { recorded: false, reason: 'NO_REFUND_REFERENCE' };
  }

  const idempotencyKey = `gateway:${providerRefundId}`.slice(0, 128);
  // The refund's own state. Missing or unrecognised is PENDING, never COMPLETED.
  const reported = normalizeRefundStatus(refund?.status);

  const result = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    // Nothing was ever captured, so nothing can come back. Never invent a
    // refund against a payment that did not succeed.
    if (![PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(payment.status)) {
      return { recorded: false, reason: 'NOT_SETTLED', status: payment.status };
    }

    const existing = payment.refunds.find(
      (entry) => entry.providerRefundId === providerRefundId || entry.idempotencyKey === idempotencyKey,
    );

    if (existing) {
      const unchanged = (reason) => ({
        recorded: false,
        duplicate: true,
        reason,
        refundStatus: existing.status,
        status: payment.status,
        refundedAmount: payment.refundedAmount,
      });

      if (existing.status === REFUND_OUTCOME.COMPLETED) return unchanged('ALREADY_RECORDED');

      if (existing.status === REFUND_OUTCOME.FAILED) {
        if (reported === REFUND_OUTCOME.COMPLETED) {
          // Not acted on, and not quiet: the gateway and our record disagree
          // about whether money left, and a person has to look.
          logger.error('Gateway reports a refund completed that is recorded as failed', {
            failure: FAILURE.WEBHOOK,
            paymentId: payment._id.toString(),
          });
        }
        return unchanged('REFUND_ALREADY_FAILED');
      }

      // PENDING from here.
      if (reported === REFUND_OUTCOME.PENDING) return unchanged('STILL_PENDING');

      if (reported === REFUND_OUTCOME.FAILED) {
        existing.status = REFUND_OUTCOME.FAILED;
        await payment.save({ session });
        return {
          recorded: false,
          failed: true,
          reason: 'REFUND_FAILED',
          refundStatus: REFUND_OUTCOME.FAILED,
          amount: existing.amount,
          status: payment.status,
          refundedAmount: payment.refundedAmount,
          orderId: payment.order,
        };
      }

      // COMPLETED: the same row, finished. The amount is the one WE asked for.
      existing.status = REFUND_OUTCOME.COMPLETED;
      existing.completedAt = new Date();
      payment.refundedAmount = completedRefundTotal(payment);

      const completesPayment = payment.refundedAmount >= payment.amount;
      if (completesPayment && payment.status === PAYMENT_TXN_STATUS.PAID) {
        transition(payment, PAYMENT_TXN_STATUS.REFUNDED, { note: 'Fully refunded', source });
      }

      await payment.save({ session });

      await Order.updateOne(
        { _id: payment.order },
        {
          $set: {
            refundedAmount: payment.refundedAmount,
            ...(completesPayment && { paymentStatus: PAYMENT_STATUS.REFUNDED }),
          },
        },
        { session },
      );

      return {
        recorded: true,
        completedPending: true,
        refundStatus: REFUND_OUTCOME.COMPLETED,
        amount: existing.amount,
        status: payment.status,
        refundedAmount: payment.refundedAmount,
        orderId: payment.order,
      };
    }

    // No row of ours: a refund made at the gateway itself.
    if (reported === REFUND_OUTCOME.FAILED) {
      return { recorded: false, reason: 'REFUND_FAILED', refundStatus: reported, status: payment.status };
    }

    const refundable = payment.amount - initiatedRefundTotal(payment);
    if (refundable <= 0) {
      return { recorded: false, reason: 'NOTHING_REFUNDABLE', status: payment.status };
    }

    /**
     * The callback's number is checked against what was actually paid.
     *
     * A signed callback is not more trustworthy than a browser about amounts —
     * the same principle the PAID path applies. A figure larger than what
     * remains refundable means the callback and our records disagree about
     * which payment this is, so it is capped at the truth and reported loudly
     * rather than written down as fact.
     */
    const claimed = refund?.amount;
    const amount = Number.isInteger(claimed) && claimed > 0 ? Math.min(claimed, refundable) : refundable;

    if (Number.isInteger(claimed) && claimed > refundable) {
      logger.error('Refund callback claimed more than was refundable', {
        failure: FAILURE.WEBHOOK,
        paymentId: payment._id.toString(),
        claimed,
        refundable,
      });
    }

    const { fullyRefunded } = applyRefundToPayment(payment, {
      amount,
      reason: 'Refunded at the gateway',
      status: reported,
      providerRefundId,
      idempotencyKey,
      requestedBy: null,
      source,
    });

    await payment.save({ session });

    if (fullyRefunded) {
      await Order.updateOne(
        { _id: payment.order },
        { $set: { paymentStatus: PAYMENT_STATUS.REFUNDED } },
        { session },
      );
    }

    return {
      // Recorded AS REFUNDED. A pending one is on the payment and holds its
      // headroom, and moves nothing until the gateway says it is done.
      recorded: reported === REFUND_OUTCOME.COMPLETED,
      pending: reported === REFUND_OUTCOME.PENDING,
      ...(reported === REFUND_OUTCOME.PENDING && { reason: 'PENDING' }),
      refundStatus: reported,
      amount,
      status: payment.status,
      refundedAmount: payment.refundedAmount,
      orderId: payment.order,
    };
  }, { label: 'payment.recordGatewayRefund' });

  if (result.failed) {
    await recordAudit({
      req,
      actor: null,
      action: AUDIT_ACTIONS.REFUND_FAILED,
      resourceType: 'Payment',
      resourceId: paymentId,
      message: `Refund of ${result.amount} failed at the payment provider. Nothing was refunded.`,
      after: { amount: result.amount, providerRefundId, refundedTotal: result.refundedAmount, source },
    }).catch(() => {});
  }

  if (result.recorded) {
    await recordAudit({
      req,
      actor: null,
      action: AUDIT_ACTIONS.REFUND_ISSUED,
      resourceType: 'Payment',
      resourceId: paymentId,
      message: `Gateway refund of ${result.amount} recorded`,
      after: {
        amount: result.amount,
        providerRefundId,
        refundedTotal: result.refundedAmount,
        source,
      },
    }).catch(() => {});

    // After the commit, exactly as the admin path does. This is the line the
    // ledger has been waiting for.
    await emit(ORDER_EVENTS.REFUNDED, {
      orderId: result.orderId,
      paymentId,
      refundedAmount: result.refundedAmount,
      reason: 'Refunded at the gateway',
    });
  }

  return result;
}

/* ========================================================================== *
 * E7b — cash refunds (cash on delivery)
 * ========================================================================== */

/**
 * CASH CANNOT BE SENT BACK DOWN A WIRE.
 *
 * `refund()` above asks the gateway to reverse a transfer it made. A
 * cash-on-delivery order has no such transfer: the buyer handed notes to a
 * courier, and returning them is a physical act by whoever is holding them. The
 * gateway has never heard of the order, so calling it would fail — which is
 * exactly what `refuseCashOnDelivery` has always said, and why a collected COD
 * order simply could not be refunded at all.
 *
 * So a COD refund is recorded in TWO steps, and the difference between them is
 * the difference between owing money and having returned it:
 *
 *   recordCashRefundDue   the sale is undone and cash is OWED to the buyer.
 *                         A refund entry is written with status PENDING.
 *                         `refundedAmount` counts COMPLETED refunds only, so it
 *                         stays where it was — the system does not claim the
 *                         buyer has their money back, because they do not.
 *
 *   confirmCashRefund     somebody with the cash states they have returned it.
 *                         NOW the entry completes, `refundedAmount` moves, and
 *                         ORDER_EVENTS.REFUNDED is emitted — the one event the
 *                         settlement and commission reversals listen for.
 *
 * The seller's ENTITLEMENT is unwound separately and earlier, by the existing
 * ORDER_EVENTS.CANCELLED reversal: a cancelled sale earns nothing the moment it
 * is cancelled, whatever date the notes change hands.
 */
export async function recordCashRefundDue({
  paymentId,
  amount,
  reason,
  idempotencyKey,
  actorId,
  req,
} = {}) {
  if (!idempotencyKey || String(idempotencyKey).trim().length < 8) {
    throw ApiError.badRequest('A cash refund requires an idempotencyKey of at least 8 characters.');
  }
  const key = String(idempotencyKey).trim().slice(0, 128);

  const result = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    if (payment.method !== PAYMENT_METHOD.COD) {
      throw ApiError.conflict('This is not a cash-on-delivery payment.');
    }

    /**
     * Cash that was never collected is not owed back — there is nothing to
     * return. Cancelling such an order closes the payment instead, which
     * `cancelB2BOrder` already does.
     */
    if (![PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(payment.status)) {
      return { refunded: false, pending: false, reason: 'CASH_NOT_COLLECTED', status: payment.status };
    }

    // Idempotent replay: the same key names the refund already recorded.
    const prior = payment.refunds.find((entry) => entry.idempotencyKey === key);
    if (prior) {
      return {
        refunded: false,
        pending: prior.status === 'PENDING',
        duplicate: true,
        reason: 'CASH_REFUND_ALREADY_RECORDED',
        refundId: prior._id.toString(),
        amount: prior.amount,
        status: payment.status,
      };
    }

    // Outstanding cash counts against the ceiling too: two pending refunds must
    // not together promise back more than was collected.
    const promised = payment.refunds.reduce(
      (sum, entry) => (entry.status === 'FAILED' ? sum : sum + entry.amount),
      0,
    );
    const refundable = payment.amount - promised;
    if (refundable <= 0) {
      return { refunded: false, pending: false, reason: 'NOTHING_REFUNDABLE', status: payment.status };
    }

    const requested = amount === undefined || amount === null ? refundable : amount;
    assertMinor(requested, 'refund amount');
    if (requested <= 0) throw ApiError.badRequest('A refund must be greater than zero.');
    if (requested > refundable) {
      throw ApiError.badRequest(
        `A refund cannot exceed what remains refundable on this payment (${refundable}).`,
      );
    }

    payment.refunds.push({
      amount: requested,
      reason: reason ?? null,
      // PENDING is the whole point: the money is owed, not returned.
      status: 'PENDING',
      provider: payment.provider,
      providerRefundId: null,
      idempotencyKey: key,
      requestedBy: actorId ?? null,
      completedAt: null,
    });

    await payment.save({ session });

    // The buyer-facing record that a refund is owed. `refundedAmount` is
    // deliberately NOT touched — nothing has been handed back yet.
    await Order.updateOne(
      { _id: payment.order },
      { $set: { refundRequestedAt: new Date(), refundReason: reason ?? null } },
      { session },
    );

    const created = payment.refunds[payment.refunds.length - 1];
    return {
      refunded: false,
      pending: true,
      reason: 'COD_CASH_REFUND_PENDING',
      refundId: created._id.toString(),
      amount: requested,
      status: payment.status,
      orderId: payment.order,
    };
  }, { label: 'payment.recordCashRefundDue' });

  if (result.pending && !result.duplicate) {
    await recordAudit({
      req,
      actor: actorId ?? null,
      action: AUDIT_ACTIONS.REFUND_ISSUED,
      resourceType: 'Payment',
      resourceId: paymentId,
      message: `Cash refund of ${result.amount} recorded as owed to the buyer`,
      after: { amount: result.amount, reason: reason ?? null, cash: true, status: 'PENDING' },
    }).catch(() => {});
  }

  return result;
}

/**
 * The cash actually went back to the buyer.
 *
 * Stated by whoever was holding it — the seller who collected it, or an
 * administrator when the platform did. Completing the entry is what makes
 * `refundedAmount` move and what emits ORDER_EVENTS.REFUNDED, so no reversal
 * anywhere downstream can run on a promise that was never kept.
 */
export async function confirmCashRefund({ paymentId, refundId, actorId, source = 'ADMIN', req } = {}) {
  const result = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    if (payment.method !== PAYMENT_METHOD.COD) {
      throw ApiError.conflict('This is not a cash-on-delivery payment.');
    }

    const pending = payment.refunds.filter(
      (entry) => entry.status === 'PENDING' && (!refundId || entry._id.toString() === refundId),
    );

    if (pending.length === 0) {
      return {
        confirmed: false,
        reason: 'NO_PENDING_CASH_REFUND',
        status: payment.status,
        refundedAmount: payment.refundedAmount,
      };
    }

    const completedAt = new Date();
    for (const entry of pending) {
      entry.status = 'COMPLETED';
      entry.completedAt = completedAt;
    }

    payment.refundedAmount = completedRefundTotal(payment);

    const fullyRefunded = payment.refundedAmount >= payment.amount;
    if (fullyRefunded && payment.status === PAYMENT_TXN_STATUS.PAID) {
      transition(payment, PAYMENT_TXN_STATUS.REFUNDED, {
        note: 'Cash returned to the buyer',
        source,
      });
    }

    await payment.save({ session });

    await Order.updateOne(
      { _id: payment.order },
      {
        $set: {
          refundedAmount: payment.refundedAmount,
          ...(fullyRefunded && { paymentStatus: PAYMENT_STATUS.REFUNDED }),
        },
      },
      { session },
    );

    return {
      confirmed: true,
      amount: pending.reduce((sum, entry) => sum + entry.amount, 0),
      refundedAmount: payment.refundedAmount,
      status: payment.status,
      orderId: payment.order,
    };
  }, { label: 'payment.confirmCashRefund' });

  if (result.confirmed) {
    await recordAudit({
      req,
      actor: actorId ?? null,
      action: AUDIT_ACTIONS.REFUND_ISSUED,
      resourceType: 'Payment',
      resourceId: paymentId,
      message: `Cash refund of ${result.amount} confirmed returned to the buyer`,
      after: { amount: result.amount, cash: true, status: 'COMPLETED', refundedTotal: result.refundedAmount },
    }).catch(() => {});

    // After the commit. Only now has money actually gone back.
    await emit(ORDER_EVENTS.REFUNDED, {
      orderId: result.orderId,
      paymentId,
      refundedAmount: result.refundedAmount,
      reason: 'Cash returned to the buyer',
    });
  }

  return result;
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/**
 * Load one payment, scoped to its owner when a customer is asking.
 *
 * Answers 404 rather than 403 for someone else's payment: a 403 confirms the id
 * exists, which is enough to enumerate them.
 */
export async function loadPayment(paymentId, { customerId } = {}) {
  if (!mongoose.isValidObjectId(paymentId)) throw ApiError.notFound('Payment not found');

  const filter = { _id: paymentId };
  if (customerId) filter.customer = customerId;

  const payment = await Payment.findOne(filter);
  if (!payment) throw ApiError.notFound('Payment not found');
  return payment;
}

export async function listForCustomer(customerId, { page = 1, limit = 20, orderId } = {}) {
  const filter = { customer: customerId };
  if (orderId && mongoose.isValidObjectId(orderId)) filter.order = orderId;

  const [items, total] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Payment.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/** The payment a customer should currently be looking at for an order. */
export async function getForOrder(orderId, customerId) {
  return Payment.findOne({ order: orderId, customer: customerId }).sort({ createdAt: -1 });
}

/* ========================================================================== *
 * Maintenance
 * ========================================================================== */

/**
 * Fail attempts nobody came back to.
 *
 * Without this, an abandoned tab leaves an INITIATED payment forever and — more
 * importantly — leaves its stock reserved until the inventory sweep expires it.
 * Running it through `applyOutcome` means abandonment releases stock by exactly
 * the same code path as a decline.
 */
export async function expireStaleAttempts({ limit = 50 } = {}) {
  const stale = await Payment.find({
    status: { $in: LIVE_STATUSES },
    expiresAt: { $lt: new Date() },
    // Cash on delivery has no expiry to lapse; excluded by name, not by luck.
    method: { $ne: PAYMENT_METHOD.COD },
  })
    .select('_id')
    .limit(limit);

  let expired = 0;
  for (const { _id } of stale) {
    // Sequential on purpose: each one opens a transaction, and a burst of
    // concurrent transactions on a sweep is how a maintenance job takes down
    // the checkout path it is meant to protect.
    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: _id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'EXPIRED', message: 'The payment attempt expired.' },
      source: 'SYSTEM',
    }).catch(() => ({ changed: false }));
    if (applied.changed) expired += 1;
  }

  return { expired, examined: stale.length };
}

export const paymentService = Object.freeze({
  initiate,
  verify,
  applyOutcome,
  handleWebhook,
  cancel,
  refund,
  recordGatewayRefund,
  recordCashRefundDue,
  confirmCashRefund,
  loadPayment,
  listForCustomer,
  getForOrder,
  expireStaleAttempts,
  paymentStateMachine,
});

export default paymentService;
