import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Payment from '../models/Payment.js';
import PaymentEvent from '../models/PaymentEvent.js';
import PaymentGroup from '../models/PaymentGroup.js';
import CheckoutGroup from '../models/CheckoutGroup.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { RESERVATION_STATUS } from '../models/InventoryReservation.js';
import ApiError from '../utils/ApiError.js';
import inventoryService from './inventory.service.js';
import paymentRecovery from './paymentRecovery.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { isSharedRetailOrder, sharedOrderPaymentError } from '../domain/singleSellerOrder.js';
import { withTransaction } from '../utils/withTransaction.js';
import { assertMinor } from '../utils/money.js';
import { getProvider } from './payment/providers/index.js';
import easySplitOrder from './easySplitOrder.service.js';
import { lockForPayment } from './commission.service.js';
import { syncForPaymentSafely as syncGatewaySettlement } from './gatewaySettlement.service.js';
import {
  PROVIDER_OUTCOME,
  REFUND_OUTCOME,
  normalizeRefundStatus,
  normalizeFailure,
} from './payment/provider.contract.js';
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
import platformFeeService from './platformFee.service.js';
import { isSellerFeeLapsed } from './platformFee/access.js';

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
 *
 * ONE EXCEPTION: A LATE CAPTURE. FAILED and CANCELLED are this system's view of
 * an attempt — the sweep expires one nobody finished, a customer abandons one —
 * not the gateway's. If the gateway VERIFIABLY captured the money anyway (a
 * signed webhook, or the provider's own answer), the money moved, and the record
 * must say so: FAILED/CANCELLED -> PAID. It is not a retry and nothing is erased
 * — the earlier entry and its `failure` stay in the history, and the PAID entry
 * says it was a late capture. Only `applyOutcome` makes that move, and only for
 * a verified capture (see `LATE_CAPTURABLE`).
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
  // A late capture only — see above.
  [PAYMENT_TXN_STATUS.FAILED]: [PAYMENT_TXN_STATUS.PAID],
  [PAYMENT_TXN_STATUS.CANCELLED]: [PAYMENT_TXN_STATUS.PAID],
  [PAYMENT_TXN_STATUS.REFUNDED]: [],
});

/** An attempt still in play. A second one must not be opened alongside these. */
const LIVE_STATUSES = Object.freeze([PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING]);

/** Order states from which paying is meaningful. */
const PAYABLE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.PAYMENT_PENDING,
]);

/**
 * How long a stock hold outlives the payment attempt it covers.
 *
 * The payment sweep fails an expired attempt and releases its stock itself; a
 * few minutes of grace lets it do that before the reservation sweep would, so
 * the two never race over a hold whose attempt is still being settled.
 */
const HOLD_GRACE_MINUTES = 5;

/**
 * Why a paid order was cancelled: its stock was sold while the payment was in
 * progress. Shown to the customer as the order's cancellation reason.
 */
export const STOCK_SHORTFALL_REASON =
  'An item in this order sold out before your payment was confirmed, so the order was cancelled. '
  + 'Your payment is being refunded in full to the original payment method.';

/**
 * Thrown inside the paid transaction when the stock for an order whose hold
 * lapsed can no longer be taken. Never escapes `applyOutcome`: it aborts the
 * transaction (nothing confirmed, nothing decremented) and sends the payment
 * down the shortfall path instead.
 */
class StockShortfallError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StockShortfallError';
  }
}

/**
 * Closed attempts a VERIFIED capture may still settle (a late capture). This
 * system closed them; the gateway may not have — see the state machine.
 */
const LATE_CAPTURABLE = Object.freeze([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED]);

/**
 * How long past its expiry an attempt may stay open while the provider cannot
 * say what became of it (a timeout, an outage). Within this, the sweep asks
 * again on its next run rather than guessing "failed". After it, the attempt is
 * expired as before — and a capture that still turns up later is applied as a
 * late capture, so the money is never lost either way. Its stock is not held
 * meanwhile: the hold lapses on its own (Task 3) and is re-taken, or the
 * payment refunded, if the capture comes.
 */
const UNCONFIRMED_EXPIRY_GRACE_MINUTES = 60;

/**
 * Why a captured payment is refunded although its order is fine: the order no
 * longer awaits it — another attempt already paid for it, it was switched to
 * cash on delivery, or it was cancelled before the money arrived.
 */
export const SURPLUS_CAPTURE_REASON =
  'This payment arrived after the order no longer needed it, so it is being refunded in full '
  + 'to the original payment method.';

/**
 * Thrown inside the paid transaction when the order is no longer waiting for
 * this payment. Never escapes `applyOutcome`: it aborts the transaction and the
 * money is settled by `settleSurplusCapture` — recorded and refunded, the order
 * left exactly as it is.
 */
class SurplusCaptureError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SurplusCaptureError';
  }
}

/**
 * The only order state a payment can confirm. `moveOrder` walks
 * PAYMENT_PENDING -> PAYMENT_VERIFIED -> CONFIRMED; from anywhere else the walk
 * is refused, and an order that is not PAYMENT_PENDING, or is already paid for,
 * has no use for more money.
 */
function orderAwaitsPayment(order) {
  return (
    order.status === ORDER_STATUS.PAYMENT_PENDING
    && order.paymentStatus !== PAYMENT_STATUS.VERIFIED
    && order.paymentStatus !== PAYMENT_STATUS.REFUNDED
  );
}

/**
 * Close every OTHER live attempt on an order that this payment is settling.
 *
 * A customer whose attempt had expired may have opened a new one. Once the
 * late capture settles the order, that second attempt must not stay open: a
 * capture on it would arrive for an order that is no longer waiting, and is
 * refunded (`settleSurplusCapture`). CANCELLED, not FAILED: nothing was
 * declined; the order was paid another way.
 */
async function closeSiblingAttempts(order, paymentId, session, note) {
  const siblings = await Payment.find({
    order: order._id,
    _id: { $ne: paymentId },
    status: { $in: LIVE_STATUSES },
  }).session(session);

  for (const sibling of siblings) {
    transition(sibling, PAYMENT_TXN_STATUS.CANCELLED, { note, source: 'SYSTEM' });
    sibling.cancelledAt = new Date();
    sibling.failure = { code: 'SUPERSEDED', message: note, at: new Date() };
    // eslint-disable-next-line no-await-in-loop
    await sibling.save({ session });
  }
  return siblings.length;
}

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
  { amount, reason, status, provider, providerRefundId, idempotencyKey, requestedBy, source, allocation },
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
    // Easy Split only: who funded this refund (vendors, and the platform's
    // affiliate share). See easySplitOrder.refundAllocationFor.
    ...(allocation && {
      splits: allocation.vendors,
      platformAmount: allocation.platformAmount,
    }),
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

/**
 * The vendor allocation for a refund the gateway reports that we did not ask
 * for (Easy Split payments only). An allocation that cannot be made — earlier
 * refunds that disagree with the split — is left out and logged: the refund is
 * still recorded, and a person reconciles it.
 */
function gatewayRefundAllocation(payment, amount) {
  if (!easySplitOrder.isGatewaySettled(payment)) return undefined;
  try {
    return easySplitOrder.refundAllocationFor(payment, amount);
  } catch (error) {
    logger.error('Easy Split refund could not be allocated to vendors', {
      paymentId: payment._id.toString(),
      message: error.message,
    });
    return undefined;
  }
}

/* ========================================================================== *
 * Group payments — one gateway payment for a multi-seller checkout
 * ========================================================================== */

/**
 * HOW A GROUP PAYMENT IS HANDLED, IN ONE PARAGRAPH.
 *
 * The customer of a multi-seller checkout pays once (models/PaymentGroup.js),
 * but every order still has its OWN Payment, with its own amount, its own
 * status and its own refunds — so every rule in this file keeps working order
 * by order. Only the conversation with the GATEWAY is different: the gateway
 * knows one order and one amount, the group's. So wherever this file talks to
 * a provider about an order's payment, it talks about `gatewayView(payment,
 * group)` instead, and wherever it compares the gateway's figure with ours, it
 * compares with the group's. The providers themselves are unchanged: they see
 * one payment, exactly as they always have.
 */

/** The PaymentGroup an attempt is part of, or null for an attempt of its own. */
async function groupOf(payment, session = null) {
  if (!payment?.paymentGroup) return null;
  return PaymentGroup.findById(payment.paymentGroup).session(session);
}

/**
 * The attempt as the GATEWAY knows it.
 *
 * An attempt of its own is itself. One order's part of a group payment is the
 * group: its id (Razorpay's receipt, the mock's own ids are derived from it),
 * its amount, its gateway identifiers — and the capture reference THIS payment
 * recorded, which is what a refund is issued against.
 */
export function gatewayView(payment, group) {
  if (!group) return payment;
  return {
    _id: group._id,
    order: group.checkoutGroup,
    customer: payment.customer,
    amount: group.amount,
    currency: group.currency,
    provider: group.provider,
    method: group.method,
    status: payment.status,
    providerPaymentId: group.providerPaymentId,
    providerOrderId: group.providerOrderId,
    // The GROUP's checkout session (Cashfree), so the customer opens one
    // checkout for the whole amount whichever part the client holds.
    providerSessionId: group.providerSessionId ?? null,
    redirectUrl: group.redirectUrl,
    expiresAt: group.expiresAt,
    verification: { reference: payment.verification?.reference ?? null },
  };
}

async function gatewayViewOf(payment, session = null) {
  return gatewayView(payment, await groupOf(payment, session));
}

/**
 * The one status a customer sees for a group payment, from its parts.
 *
 *   any part still open                 that part's status (INITIATED / PENDING)
 *   any part captured                   PAID — the money moved, even if one
 *                                       order's part has since been refunded
 *   every part refunded                 REFUNDED
 *   nothing captured, nothing open      FAILED, or CANCELLED if nothing failed
 */
export function groupStatus(payments) {
  const statuses = payments.map((payment) => payment.status);
  const live = statuses.find((status) => LIVE_STATUSES.includes(status));
  if (live) return statuses.includes(PAYMENT_TXN_STATUS.PENDING) ? PAYMENT_TXN_STATUS.PENDING : live;
  if (statuses.length > 0 && statuses.every((status) => status === PAYMENT_TXN_STATUS.REFUNDED)) {
    return PAYMENT_TXN_STATUS.REFUNDED;
  }
  if (statuses.some((status) => [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(status))) {
    return PAYMENT_TXN_STATUS.PAID;
  }
  return statuses.includes(PAYMENT_TXN_STATUS.FAILED) ? PAYMENT_TXN_STATUS.FAILED : PAYMENT_TXN_STATUS.CANCELLED;
}

/** A group's parts, in the group's own order. */
async function partsOf(group, session = null) {
  const payments = await Payment.find({ _id: { $in: group.payments } }).session(session);
  const byId = new Map(payments.map((payment) => [String(payment._id), payment]));
  return group.payments.map((id) => byId.get(String(id))).filter(Boolean);
}

/* ========================================================================== *
 * Client checkout details
 * ========================================================================== */

/**
 * What a client needs to open the gateway's OWN checkout for this attempt
 * (Razorpay Standard Checkout), or null.
 *
 * Only a LIVE attempt can be paid, so only a live attempt gets checkout
 * details — which is also what lets a resumed attempt (a refreshed tab, an app
 * reopened) open checkout again from `GET /customer/payments/:id`.
 *
 * Every value is built from server records by the provider
 * (provider.contract checkoutParams): its public key id, the order id it
 * opened, the amount and currency stored here, and the customer's OWN name and
 * contact for prefill. Never a secret. A provider with no client checkout (the
 * mock) answers null, and its flows are unchanged.
 *
 * Never throws: a checkout that cannot be described is null, and the attempt
 * is still reported, polled, verified and expired exactly as before.
 */
export async function checkoutFor(payment, { order, customer } = {}) {
  if (!payment || !LIVE_STATUSES.includes(payment.status)) return null;

  let provider;
  try {
    provider = getProvider(payment.provider);
  } catch {
    return null;
  }
  if (typeof provider.checkoutParams !== 'function') return null;

  try {
    /**
     * One order's part of a group payment opens the GROUP's checkout: one
     * gateway order, the checkout's whole amount, described by the checkout's
     * number. Whichever part the client holds, the customer pays once.
     */
    const group = await groupOf(payment);
    const describedBy = group
      ? CheckoutGroup.findById(group.checkoutGroup)
          .select('checkoutNumber')
          .lean()
          .then((checkout) => ({ _id: group.checkoutGroup, orderNumber: checkout?.checkoutNumber ?? null }))
      : (order ?? Order.findById(payment.order).select('orderNumber').lean());
    const [orderDoc, customerDoc] = await Promise.all([
      describedBy,
      customer ?? User.findById(payment.customer).select('firstName lastName email phone').lean(),
    ]);
    return (
      (await provider.checkoutParams({ payment: gatewayView(payment, group), order: orderDoc, customer: customerDoc }))
      ?? null
    );
  } catch (error) {
    logger.warn('Checkout details could not be prepared for a payment attempt', {
      failure: FAILURE.PAYMENT,
      paymentId: String(payment._id),
      message: error?.message ?? String(error),
    });
    return null;
  }
}

/**
 * The customer's view of an attempt: `toCustomerJSON()` plus `checkout`.
 *
 * `checkout` is the ONE place the gateway's order id reaches a buyer, and only
 * because the gateway's checkout cannot open without it. Everything else that
 * view leaves out — the provider payment id, the idempotency key, the sellers —
 * is still left out.
 */
export async function customerView(payment) {
  const own = payment.toCustomerJSON();
  const group = await groupOf(payment);
  if (!group) return { ...own, checkout: await checkoutFor(payment) };

  /**
   * ONE PAYMENT, AS THE CUSTOMER MADE IT.
   *
   * The customer paid a multi-seller checkout once, so whichever order's part
   * they ask about, they are told about that one payment: its whole amount, its
   * one status (`groupStatus`), everything refunded on it. `orderAmount` is this
   * order's share; `orderIds` the orders it paid for.
   */
  const parts = await partsOf(group);
  const status = groupStatus(parts);
  const settledPart = parts.find((part) => part.verification?.reference);
  const failedPart = parts.find((part) => part.failure?.code);
  return {
    ...own,
    amount: group.amount,
    status,
    redirectUrl: group.redirectUrl ?? own.redirectUrl,
    expiresAt: group.expiresAt ?? own.expiresAt,
    reference: settledPart?.verification?.reference ?? null,
    failure:
      [PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.CANCELLED].includes(status) && failedPart
        ? { code: failedPart.failure.code, message: failedPart.failure.message }
        : null,
    refundedAmount: parts.reduce((sum, part) => sum + (part.refundedAmount ?? 0), 0),
    orderAmount: payment.amount,
    paymentGroupId: group._id.toString(),
    checkoutId: group.checkoutGroup.toString(),
    orderIds: group.orders.map((id) => id.toString()),
    checkout: await checkoutFor(payment),
  };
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
/**
 * No NEW payment attempt for an order whose seller's annual platform fee has
 * lapsed past its grace period. The business rule: a placed-but-unpaid order
 * is not paid for while the seller cannot sell. Paid orders are untouched —
 * this is only ever asked before money is taken. Always passes while the
 * `vendorPlatformFee` switch is off.
 */
async function refuseFeeLapsedSellers(orders) {
  const sellers = new Set();
  for (const order of orders) {
    for (const seller of order?.sellers ?? []) sellers.add(String(seller?._id ?? seller));
  }
  for (const sellerId of sellers) {
    // eslint-disable-next-line no-await-in-loop
    if (await isSellerFeeLapsed(sellerId)) {
      throw ApiError.conflict(
        'This seller is not accepting payments right now. Cancel this order or try again later.',
        { code: 'SELLER_FEE_LAPSED' },
      );
    }
  }
}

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
  // A retail order carrying several sellers' goods can never ship or be
  // cancelled by a seller, so it must not be paid for. Checkout no longer
  // creates one; this refuses one placed before it stopped
  // (domain/singleSellerOrder.js). The buyer may still cancel it.
  if (isSharedRetailOrder(order)) {
    throw sharedOrderPaymentError();
  }
  await refuseFeeLapsedSellers([order]);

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

  /**
   * A live attempt that is one order's part of a group payment is reused as the
   * GROUP: paying it pays the whole checkout, so the amount the client is told
   * is the group's, as its checkout already says.
   */
  const reusedResponse = async (live) => {
    const group = await groupOf(live);
    return {
      paymentId: live._id.toString(),
      provider: live.provider,
      redirectUrl: group?.redirectUrl ?? live.redirectUrl,
      amount: group?.amount ?? live.amount,
      currency: live.currency,
      status: live.status,
      expiresAt: group?.expiresAt ?? live.expiresAt,
      // A reused attempt can be paid exactly like a fresh one.
      checkout: await checkoutFor(live, { order }),
      reused: true,
      ...(group && { paymentGroupId: group._id.toString(), checkoutId: group.checkoutGroup.toString() }),
    };
  };

  if (existing) return reusedResponse(existing);

  /**
   * MAY ANOTHER ATTEMPT BE OPENED AT ALL? Asked here, on the server, from the
   * order's whole history and the gateway's own answer — whatever the client
   * believes, and however stale its screen is. Outside the transaction because
   * it may call the gateway; the transaction below re-checks what it relied on.
   */
  const recovery = await paymentRecovery.decideRetry(order);
  if (!recovery.retryEligible) throw paymentRecovery.retryBlockedError(recovery.retryBlockReason);

  /**
   * CASHFREE EASY SPLIT: decide who is paid what BEFORE anything is opened.
   *
   * Computed here, on the server, from the order snapshot, the sellers' Easy
   * Split registrations and the affiliate attribution — never from a request.
   * A seller who is not ACTIVE, or an order that cannot be divided exactly,
   * refuses the payment (409) with nothing written and nothing opened: a
   * Cashfree payment without its split would settle the sale to the platform.
   * Each attempt is its own Cashfree order, so a retry recomputes the plan from
   * the same inputs and stores it with the new attempt.
   *
   * Every other provider gets no plan, and nothing below changes for it.
   */
  /**
   * THE AFFILIATE COMMISSION IS LOCKED HERE, with the attempt, by the existing
   * attribution rules (commission.lockForPayment). When this attempt succeeds
   * its commission is exactly this; later rate, status or referral changes do
   * not touch it. A lookup that fails leaves the attempt unlocked rather than
   * stopping the payment — except under Easy Split, where the split cannot be
   * made without knowing what to keep back for the affiliate.
   */
  let affiliateCommission = null;
  let affiliateLocked = true;
  try {
    affiliateCommission = await lockForPayment(order);
  } catch (error) {
    if (easySplitOrder.requiresSplit(provider.name)) throw error;
    affiliateLocked = false;
    logger.error('Affiliate commission could not be locked for a payment attempt', {
      orderId: order._id.toString(),
      message: error.message,
    });
  }

  const split = easySplitOrder.requiresSplit(provider.name)
    ? await easySplitOrder.planForOrder(order, { amount, affiliate: affiliateCommission })
    : null;

  const attempt = (await Payment.countDocuments({ order: order._id })) + 1;
  const key = resolveIdempotencyKey(idempotencyKey, { orderId: order._id.toString(), attempt });

  // --- Step 1: local intent, in a short transaction ------------------------
  // A previous attempt that failed released the stock, so a retry has to take
  // it again. Doing that here means an order can only ever move toward CONFIRMED
  // with stock actually held behind it.
  //
  // THE HOLD MUST OUTLIVE THE ATTEMPT. The hold was stamped when the order was
  // placed (inventory RESERVATION_TTL_MINUTES); an attempt opened late in that
  // window could otherwise still be live when the hold lapsed and the sweep gave
  // the units to the next buyer. So the hold is extended to the attempt's own
  // expiry plus a short grace — never shortened, never further — and once the
  // attempt expires the payment sweep fails it and releases the stock itself.
  const attemptExpiresAt = new Date(Date.now() + env.PAYMENT_ATTEMPT_TTL_MINUTES * 60 * 1000);
  const holdUntil = new Date(attemptExpiresAt.getTime() + HOLD_GRACE_MINUTES * 60 * 1000);
  let payment;
  let openedByAnother = null;
  try {
    payment = await withTransaction(async (session) => {
      openedByAnother = null;
      /**
       * ONE ATTEMPT AT A TIME, DECIDED UNDER THE ORDER'S LOCK.
       *
       * Two requests with different keys both pass the checks above. The lock
       * makes the later transaction re-run after the earlier commits, so it
       * finds that attempt and reuses it instead of opening a second. A capture
       * that landed since the decision above is caught the same way.
       */
      await paymentRecovery.lockOrder(order._id, session);
      const fresh = await Order.findById(order._id).session(session);
      if (!fresh) throw ApiError.notFound('Order not found');

      const liveAttempt = await Payment.findOne({ order: fresh._id, status: { $in: LIVE_STATUSES } })
        .sort({ createdAt: -1 })
        .session(session);
      if (liveAttempt) {
        openedByAnother = liveAttempt;
        return null;
      }

      if (
        !PAYABLE_ORDER_STATUSES.includes(fresh.status)
        || [PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(fresh.paymentStatus)
        || fresh.payment?.method === PAYMENT_METHOD.COD
      ) {
        throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.ORDER_NOT_PAYABLE);
      }
      if (!(await paymentRecovery.attemptsUnchanged(fresh._id, recovery.fingerprint, session))) {
        throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
      }

      // A hold the order still has is kept alive for this attempt. One that is
      // gone — released, expired, or a flag left pointing at nothing — is taken
      // again, through the same atomic guard as placement.
      const live =
        fresh.stockReserved &&
        (await inventoryService.extendReservation({
          reservationId: fresh.reservationId,
          until: holdUntil,
          session,
        }));

      if (!live) {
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
        await inventoryService.extendReservation({ reservationId, until: holdUntil, session });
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
            expiresAt: attemptExpiresAt,
            ...(split && { split }),
            ...(affiliateLocked && { affiliateCommission, affiliateLockedAt: new Date() }),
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
          expiresAt: winner.expiresAt,
          checkout: await checkoutFor(winner, { order }),
          reused: true,
        };
      }
    }
    throw error;
  }

  // Another request opened it first: that attempt is this one.
  if (openedByAnother) return reusedResponse(openedByAnother);

  // --- Step 2: the gateway. No transaction is open here. -------------------
  let opened;
  try {
    // The buyer's own contact details, for gateways that require them on the
    // order (Cashfree's customer_details). Server records only.
    const customer = await User.findById(payment.customer).select('firstName lastName email phone').lean();
    opened = await provider.createPayment({
      payment,
      order,
      customer,
      ...(split && { splits: easySplitOrder.providerSplits(split) }),
    });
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

    // Something the customer can fix (a provider's own 4xx, such as a missing
    // phone number) is passed on as it is; anything else is an outage.
    if (error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500) throw error;
    throw ApiError.serviceUnavailable('The payment provider is not responding. Please try again.');
  }

  // --- Step 3: record what the gateway said --------------------------------
  payment.providerPaymentId = opened.providerPaymentId ?? null;
  payment.providerOrderId = opened.providerOrderId ?? null;
  payment.redirectUrl = opened.redirectUrl ?? null;
  payment.providerSessionId = opened.providerSessionId ?? null;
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
    checkout: await checkoutFor(payment, { order }),
    reused: false,
  };
}

/* ========================================================================== *
 * E2 — initiate, for a multi-seller checkout
 * ========================================================================== */

/** An order a payment of the checkout would pay for: waiting, and not cash on delivery. */
function awaitsOnlinePayment(order) {
  return (
    PAYABLE_ORDER_STATUSES.includes(order.status)
    && ![PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(order.paymentStatus)
    && order.payment?.method !== PAYMENT_METHOD.COD
  );
}

/** The same fallback as `resolveIdempotencyKey`, keyed by the checkout. */
function resolveGroupKey(key, { checkoutId, attempt }) {
  if (typeof key === 'string' && key.trim().length >= 8) return key.trim().slice(0, 120);
  return `auto:${checkoutId}:${attempt}`;
}

/** What the client is told about a group attempt — the shape `initiate` answers with. */
async function groupResponse(group, { reused }) {
  const lead = await Payment.findById(group.payments[0]);
  return {
    paymentId: lead._id.toString(),
    provider: group.provider,
    redirectUrl: group.redirectUrl,
    amount: group.amount,
    currency: group.currency,
    status: groupStatus(await partsOf(group)),
    expiresAt: group.expiresAt,
    checkout: await checkoutFor(lead),
    reused,
    paymentGroupId: group._id.toString(),
    checkoutId: group.checkoutGroup.toString(),
    orderIds: group.orders.map((id) => id.toString()),
  };
}

/**
 * Open ONE payment for every order of a multi-seller checkout still waiting
 * to be paid.
 *
 * WHAT IT CREATES. One PaymentGroup — one gateway order for the sum — and,
 * under it, one Payment per order with that order's own amount, exactly the
 * Payment `initiate` would open for it. Everything downstream works on those
 * Payments, order by order (see "Group payments" above).
 *
 * THE SAME GUARDS AS `initiate`, FOR EVERY ORDER, ALL AT ONCE. Each order must
 * be waiting for payment, have no attempt in flight, and be cleared by
 * paymentRecovery — so a payment that may already have been taken for one of
 * them is never asked for again. Under every order's lock, in one transaction,
 * the orders are re-read and their stock is held or re-taken, as `initiate`
 * does for one. If any order fails a check, nothing is opened for any of them.
 *
 * ONE ORDER LEFT. When only one order of the checkout still owes anything (the
 * others were paid, or cancelled), this is simply `initiate` for that order.
 *
 * IDEMPOTENT like `initiate`: a live group attempt covering the same orders is
 * reused, and a resent key resolves to the group it already opened.
 *
 * @param {object} args
 * @param {object} args.checkout  The CheckoutGroup, ALREADY ownership-checked by the caller.
 * @param {object[]} args.orders  Its orders, read by the caller.
 */
export async function initiateForCheckout({
  checkout,
  orders,
  method = PAYMENT_METHOD.UPI,
  idempotencyKey,
  req,
} = {}) {
  if (!checkout || !Array.isArray(orders)) throw ApiError.internal('initiateForCheckout requires a checkout and its orders');

  const provider = getProvider();

  if (method === PAYMENT_METHOD.COD) {
    throw ApiError.badRequest(
      'Cash on delivery is not supported through the payment provider. Choose it for the checkout instead.',
    );
  }
  if (!provider.supportsMethod(method)) {
    throw ApiError.badRequest(`${method} is not supported by the configured payment provider.`);
  }

  const awaiting = orders.filter(awaitsOnlinePayment);
  if (awaiting.length === 0) {
    const paid = orders.some((order) => order.paymentStatus === PAYMENT_STATUS.VERIFIED);
    throw ApiError.conflict(paid ? 'This checkout has already been paid for.' : 'This checkout has nothing left to pay.');
  }
  await refuseFeeLapsedSellers(awaiting);

  if (awaiting.length === 1) {
    const single = await initiate({ order: awaiting[0], method, idempotencyKey, req });
    return { ...single, checkoutId: checkout._id.toString(), orderIds: [awaiting[0]._id.toString()] };
  }

  const awaitingIds = awaiting.map((order) => String(order._id));
  const sameOrders = (group) =>
    group.orders.length === awaitingIds.length
    && group.orders.every((id) => awaitingIds.includes(String(id)));

  /**
   * ANY ATTEMPT ALREADY IN FLIGHT ON ANY OF THESE ORDERS.
   *
   * A live group attempt for exactly these orders is this one: reused, as
   * `initiate` reuses a live attempt. Anything else in flight — one of the
   * orders being paid on its own, or an older attempt for a different set —
   * may still be captured, and opening another payment beside it is how a
   * customer is charged twice. Refused; the client shows the attempt instead.
   */
  const liveAttempts = await Payment.find({
    order: { $in: awaiting.map((order) => order._id) },
    status: { $in: LIVE_STATUSES },
    method: { $ne: PAYMENT_METHOD.COD },
  }).select('paymentGroup');
  if (liveAttempts.length > 0) {
    const liveGroupIds = [...new Set(liveAttempts.map((attempt) => String(attempt.paymentGroup ?? '')))];
    if (liveGroupIds.length === 1 && liveGroupIds[0]) {
      const liveGroup = await PaymentGroup.findById(liveGroupIds[0]);
      if (liveGroup && String(liveGroup.checkoutGroup) === String(checkout._id) && sameOrders(liveGroup)) {
        return groupResponse(liveGroup, { reused: true });
      }
    }
    throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.ATTEMPT_IN_PROGRESS);
  }

  // May another attempt be opened for EACH of them? Outside the transaction,
  // because it may call the gateway; re-checked under the locks below.
  const decisions = new Map();
  for (const order of awaiting) {
    // eslint-disable-next-line no-await-in-loop
    const decision = await paymentRecovery.decideRetry(order);
    if (!decision.retryEligible) throw paymentRecovery.retryBlockedError(decision.retryBlockReason);
    decisions.set(String(order._id), decision);
  }

  const amount = awaiting.reduce((sum, order) => sum + order.totals.grandTotal, 0);
  assertMinor(amount, 'payment amount');
  if (amount <= 0) throw ApiError.badRequest('This checkout has nothing to pay.');

  /**
   * THE AFFILIATE COMMISSION, LOCKED PER ORDER — exactly as `initiate` locks it
   * for an order paid on its own (commission.lockForPayment): each order's
   * Payment carries its own, and later rate, status or referral changes do not
   * touch it. A lookup that fails leaves that order unlocked rather than
   * stopping the payment — except under Easy Split, where the split cannot be
   * made without knowing what to keep back for the affiliate.
   */
  const splitting = easySplitOrder.requiresSplit(provider.name);
  const locks = new Map();
  for (const order of awaiting) {
    const id = String(order._id);
    try {
      // eslint-disable-next-line no-await-in-loop
      locks.set(id, { locked: true, commission: await lockForPayment(order) });
    } catch (error) {
      if (splitting) throw error;
      locks.set(id, { locked: false, commission: null });
      logger.error('Affiliate commission could not be locked for a checkout payment attempt', {
        orderId: id,
        checkoutId: checkout._id.toString(),
        message: error.message,
      });
    }
  }

  /**
   * CASHFREE EASY SPLIT, PER ORDER (easySplitOrder.planForCheckout). Each
   * order's one-vendor plan goes on that order's Payment — refunds, the gateway
   * settlement record and the ledger read it there, as for a single order —
   * and Cashfree is sent the plans combined, checked to add up to exactly the
   * group's amount. Every seller must be ACTIVE; one that is not refuses the
   * whole payment here, before any stock or payment is touched.
   */
  let plans = null;
  let combined = null;
  if (splitting) {
    plans = await easySplitOrder.planForCheckout(
      awaiting,
      new Map([...locks].map(([id, lock]) => [id, lock.commission])),
    );
    combined = easySplitOrder.combineCheckoutSplits(
      awaiting.map((order) => plans.get(String(order._id))),
      amount,
    );
  }

  const attempt = (await PaymentGroup.countDocuments({ checkoutGroup: checkout._id })) + 1;
  const key = resolveGroupKey(idempotencyKey, { checkoutId: checkout._id.toString(), attempt });

  const attemptExpiresAt = new Date(Date.now() + env.PAYMENT_ATTEMPT_TTL_MINUTES * 60 * 1000);
  const holdUntil = new Date(attemptExpiresAt.getTime() + HOLD_GRACE_MINUTES * 60 * 1000);

  // A fixed lock order, so two requests for the same checkout queue rather than collide.
  const lockOrder = [...awaiting].sort((a, b) => String(a._id).localeCompare(String(b._id)));

  let group;
  let openedByAnother = null;
  try {
    group = await withTransaction(async (session) => {
      openedByAnother = null;
      for (const order of lockOrder) {
        // eslint-disable-next-line no-await-in-loop
        await paymentRecovery.lockOrder(order._id, session);
      }

      const fresh = [];
      for (const order of awaiting) {
        // eslint-disable-next-line no-await-in-loop
        const current = await Order.findById(order._id).session(session);
        if (!current) throw ApiError.notFound('Order not found');

        // eslint-disable-next-line no-await-in-loop
        const liveAttempt = await Payment.findOne({
          order: current._id,
          status: { $in: LIVE_STATUSES },
          method: { $ne: PAYMENT_METHOD.COD },
        }).session(session);
        if (liveAttempt) {
          // Another request opened it first. If it is this checkout's group for
          // these orders, that is this attempt; anything else is refused.
          // eslint-disable-next-line no-await-in-loop
          const other = liveAttempt.paymentGroup ? await PaymentGroup.findById(liveAttempt.paymentGroup).session(session) : null;
          if (other && String(other.checkoutGroup) === String(checkout._id) && sameOrders(other)) {
            openedByAnother = other;
            return null;
          }
          throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.ATTEMPT_IN_PROGRESS);
        }

        if (!awaitsOnlinePayment(current)) {
          throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.ORDER_NOT_PAYABLE);
        }
        const decision = decisions.get(String(current._id));
        // eslint-disable-next-line no-await-in-loop
        if (!(await paymentRecovery.attemptsUnchanged(current._id, decision.fingerprint, session))) {
          throw paymentRecovery.retryBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
        }

        // The stock, exactly as `initiate` keeps it: the hold is extended to
        // outlive the attempt, or taken again if it has gone.
        const live =
          current.stockReserved
          // eslint-disable-next-line no-await-in-loop
          && (await inventoryService.extendReservation({
            reservationId: current.reservationId,
            until: holdUntil,
            session,
          }));
        if (!live) {
          // eslint-disable-next-line no-await-in-loop
          const { reservationId } = await inventoryService.reserveForOrder({
            orderId: current._id,
            lines: current.items.map((item) => ({
              product: item.product,
              seller: item.seller,
              quantity: item.quantity,
            })),
            session,
            channel: current.channel,
          });
          // eslint-disable-next-line no-await-in-loop
          await inventoryService.extendReservation({ reservationId, until: holdUntil, session });
          current.stockReserved = true;
          current.reservationId = reservationId;
        }

        current.paymentStatus = PAYMENT_STATUS.PROCESSING;
        // eslint-disable-next-line no-await-in-loop
        await current.save({ session });
        fresh.push(current);
      }

      const groupId = new mongoose.Types.ObjectId();
      const parts = [];
      for (const current of fresh) {
        // eslint-disable-next-line no-await-in-loop
        const partAttempt = (await Payment.countDocuments({ order: current._id }).session(session)) + 1;
        // eslint-disable-next-line no-await-in-loop
        const [part] = await Payment.create(
          [
            {
              order: current._id,
              paymentGroup: groupId,
              customer: current.user,
              sellers: current.sellers,
              amount: current.totals.grandTotal,
              currency: current.currency,
              provider: provider.name,
              method,
              status: PAYMENT_TXN_STATUS.INITIATED,
              statusHistory: [
                {
                  status: PAYMENT_TXN_STATUS.INITIATED,
                  source: 'SYSTEM',
                  note: `Attempt opened as part of checkout ${checkout.checkoutNumber}`,
                },
              ],
              // Per order, and never the bare key: a key the client also used
              // to pay one of these orders on its own stays that attempt's.
              idempotencyKey: `group:${key}`.slice(0, 128),
              attempt: partAttempt,
              expiresAt: attemptExpiresAt,
              // This order's own Easy Split plan and affiliate lock, as `initiate`
              // stores them for an order paid on its own.
              ...(plans && { split: plans.get(String(current._id)) }),
              ...(locks.get(String(current._id))?.locked && {
                affiliateCommission: locks.get(String(current._id)).commission,
                affiliateLockedAt: new Date(),
              }),
            },
          ],
          { session },
        );
        parts.push(part);
      }

      const [created] = await PaymentGroup.create(
        [
          {
            _id: groupId,
            checkoutGroup: checkout._id,
            customer: checkout.user,
            payments: parts.map((part) => part._id),
            orders: fresh.map((current) => current._id),
            amount,
            currency: fresh[0].currency,
            provider: provider.name,
            method,
            idempotencyKey: key,
            attempt,
            expiresAt: attemptExpiresAt,
            ...(combined && { split: combined.summary }),
          },
        ],
        { session },
      );
      return created;
    }, { label: 'payment.initiateForCheckout' });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const winner = await PaymentGroup.findOne({ checkoutGroup: checkout._id, idempotencyKey: key });
      if (winner) return groupResponse(winner, { reused: true });
    }
    throw error;
  }

  if (openedByAnother) return groupResponse(openedByAnother, { reused: true });

  const parts = await partsOf(group);

  // --- Step 2: the gateway, once, for the whole checkout. No transaction. ---
  let opened;
  try {
    // The buyer's own contact details and the checkout's delivery address, for
    // gateways that require them on the order (Cashfree's customer_details);
    // and the checkout's own payment page to come back to. Server records only.
    const lead = awaiting[0];
    const customer = await User.findById(checkout.user).select('firstName lastName email phone').lean();
    opened = await provider.createPayment({
      payment: gatewayView(parts[0], group),
      order: {
        _id: checkout._id,
        orderNumber: checkout.checkoutNumber,
        shippingAddress: lead.shippingAddress,
        billingAddress: lead.billingAddress,
        returnPath: `/checkouts/${checkout._id}/pay`,
      },
      customer,
      ...(combined && { splits: combined.splits }),
    });
  } catch (error) {
    logger.error('Payment provider failed to open a checkout payment', {
      failure: FAILURE.PAYMENT,
      paymentGroupId: group._id.toString(),
      provider: provider.name,
      message: error.message,
    });
    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop
      await applyOutcome({
        paymentId: part._id,
        outcome: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'PROVIDER_UNAVAILABLE', message: 'The payment provider could not be reached.' },
        source: 'SYSTEM',
      });
    }
    // Under Easy Split, something the customer can fix (Cashfree's own 4xx,
    // such as a missing phone number) is passed on as it is, as `initiate`
    // does; anything else is an outage.
    if (splitting && error instanceof ApiError && error.statusCode >= 400 && error.statusCode < 500) throw error;
    throw ApiError.serviceUnavailable('The payment provider is not responding. Please try again.');
  }

  // --- Step 3: record what the gateway said, on the group and every part ----
  group.providerPaymentId = opened.providerPaymentId ?? null;
  group.providerOrderId = opened.providerOrderId ?? null;
  group.redirectUrl = opened.redirectUrl ?? null;
  group.providerSessionId = opened.providerSessionId ?? null;
  if (opened.expiresAt) group.expiresAt = opened.expiresAt;
  await group.save();

  for (const part of parts) {
    // The gateway's ids live on the GROUP (they are unique to it); each part
    // keeps the gateway order only as a pointer, for an operator reading it.
    part.providerOrderId = opened.providerOrderId ?? null;
    if (opened.expiresAt) part.expiresAt = opened.expiresAt;
    transition(part, PAYMENT_TXN_STATUS.PENDING, { note: 'Opened at gateway', source: 'SYSTEM' });
    // eslint-disable-next-line no-await-in-loop
    await part.save();
    // eslint-disable-next-line no-await-in-loop
    await Order.updateOne(
      { _id: part.order },
      { $set: { 'payment.paymentId': part._id, 'payment.provider': provider.name } },
    );
  }

  await recordAudit({
    req,
    actor: checkout.user,
    action: AUDIT_ACTIONS.PAYMENT_INITIATED,
    resourceType: 'Payment',
    resourceId: parts[0]._id,
    message: `Payment attempt ${attempt} for checkout ${checkout.checkoutNumber} (${parts.length} orders) opened via ${provider.name}`,
    after: {
      checkoutId: checkout._id.toString(),
      paymentGroupId: group._id.toString(),
      orderIds: group.orders.map((id) => id.toString()),
      amount,
      currency: group.currency,
      provider: provider.name,
    },
  }).catch(() => {});

  return groupResponse(group, { reused: false });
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
  // One order's part of a group payment: the gateway is asked about the group.
  if (payment.paymentGroup) return verifyGroup({ payment, providerPayload, req });
  const provider = getProvider(payment.provider);

  // Already settled: report the settled truth rather than asking again. This is
  // what makes a browser refresh on the return page safe.
  if (payment.status === PAYMENT_TXN_STATUS.PAID) {
    return { verified: true, reference: payment.verification.reference, status: payment.status, changed: false };
  }
  if (payment.status === PAYMENT_TXN_STATUS.REFUNDED) {
    return { verified: false, reference: payment.verification.reference, status: payment.status, changed: false };
  }

  /**
   * CLOSED HERE IS NOT "NOT PAID" AT THE GATEWAY.
   *
   * The sweep may have expired this attempt while the customer was still on the
   * gateway's page; they paid, and came back. Their browser brings the
   * gateway's evidence, which the PROVIDER checks — exactly as for a live
   * attempt. Verified as paid, with the stored amount and currency: applied as a
   * late capture (applyOutcome). Anything else changes nothing: the attempt was
   * already closed, so there is no failure to record twice.
   */
  if (LATE_CAPTURABLE.includes(payment.status)) {
    const late = await provider.verifyPayment({ payment, providerPayload });
    const amountOk = !Number.isInteger(late?.amount) || late.amount === payment.amount;
    const currencyOk = !late?.currency || String(late.currency).toUpperCase() === payment.currency;

    if (late?.verified && late.status === PROVIDER_OUTCOME.PAID && amountOk && currencyOk) {
      const applied = await applyOutcome({
        paymentId: payment._id,
        outcome: PROVIDER_OUTCOME.PAID,
        reference: late.reference,
        source: 'CLIENT_VERIFY',
        req,
      });
      const fresh = await Payment.findById(payment._id).select('status verification');
      return {
        verified: fresh.status === PAYMENT_TXN_STATUS.PAID || fresh.status === PAYMENT_TXN_STATUS.REFUNDED,
        reference: fresh.verification?.reference ?? null,
        status: fresh.status,
        changed: Boolean(applied?.changed),
      };
    }

    if (late?.verified && late.status === PROVIDER_OUTCOME.PAID) {
      logger.error('A late capture reported a mismatched amount or currency; not applied', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: payment.amount,
        reported: late.amount ?? null,
      });
    }
    return { verified: false, reference: payment.verification.reference, status: payment.status, changed: false };
  }

  // --- The gateway call, outside any transaction ---------------------------
  const result = await provider.verifyPayment({ payment, providerPayload });

  /**
   * NOT VOUCHED FOR: NOTHING CHANGES.
   *
   * This used to mark the attempt FAILED and give its stock back on ANY answer
   * the provider did not vouch for. Two very different things land here, and
   * neither is evidence that the payment failed:
   *
   *   rejected     the browser's callback was invalid — a forged or missing
   *                signature, another order's response, an attempt we never
   *                opened. That proves nothing about the payment; failing it
   *                let a single bad request cancel a buyer's live checkout.
   *   unconfirmed  the gateway has not decided — authorised but not captured,
   *                still processing, or unreachable. Failing it released stock
   *                for money that was about to be captured.
   *
   * Either way the attempt stays as it is, its stock hold with it. Only an
   * authoritative outcome settles it: a verified capture here, a signed
   * webhook, or the expiry sweep after asking the gateway itself.
   */
  if (!result?.verified) {
    const failure = normalizeFailure(
      result?.failure,
      result?.rejected ? 'VERIFICATION_REJECTED' : 'PAYMENT_UNCONFIRMED',
    );
    logger.warn(
      result?.rejected
        ? 'A payment verification was rejected; the attempt is unchanged'
        : 'The payment provider has not confirmed this payment; the attempt is unchanged',
      {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        provider: payment.provider,
        code: failure?.code ?? null,
      },
    );
    return {
      verified: false,
      rejected: Boolean(result?.rejected),
      reason: failure?.code ?? null,
      reference: null,
      status: payment.status,
      changed: false,
    };
  }

  // --- E5: amount and currency must match what WE recorded -----------------
  // A provider (or a forged response that somehow passed a signature check)
  // reporting a different amount is a reconciliation problem, not a payment.
  // Refused WITHOUT touching the attempt: a callback that does not match is no
  // more proof of failure than it is of payment. A capture the gateway really
  // made reaches the record through its signed webhook, which re-checks the
  // amount itself.
  if (result.status === PROVIDER_OUTCOME.PAID) {
    if (Number.isInteger(result.amount) && result.amount !== payment.amount) {
      logger.error('Payment amount mismatch; nothing was confirmed and the attempt is unchanged', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: payment.amount,
        reported: result.amount,
      });
      throw ApiError.badRequest('The amount paid does not match this order. Nothing has been confirmed.');
    }

    if (result.currency && String(result.currency).toUpperCase() !== payment.currency) {
      logger.error('Payment currency mismatch; nothing was confirmed and the attempt is unchanged', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: payment.currency,
        reported: String(result.currency).toUpperCase(),
      });
      throw ApiError.badRequest('The currency paid does not match this order. Nothing has been confirmed.');
    }
  }

  const applied = await applyOutcome({
    paymentId: payment._id,
    outcome: result.status,
    reference: result.reference,
    failure: normalizeFailure(result.failure, result.status === PROVIDER_OUTCOME.CANCELLED ? 'CANCELLED' : 'FAILED'),
    source: 'CLIENT_VERIFY',
    req,
  });

  return {
    verified: applied.status === PAYMENT_TXN_STATUS.PAID,
    rejected: false,
    reason: null,
    reference: applied.reference ?? null,
    status: applied.status,
    changed: applied.changed,
  };
}

/**
 * `verify`, for one order's part of a group payment.
 *
 * The same rules, asked once of the GATEWAY about the group and then applied
 * to every part through `applyOutcome`, the one function that settles a
 * payment — so each order is confirmed, or its stock released, or its money
 * refunded because its stock sold out, exactly as a single order would be.
 *
 *   nothing vouched for        nothing changes, on any part (see `verify`)
 *   a capture                  amount and currency checked against the GROUP;
 *                              then every part not yet paid is settled with it
 *                              — a part whose attempt this system had closed is
 *                              a late capture, as for a single attempt
 *   a failure or cancellation  applied to the parts still open, never to one
 *                              already closed
 *
 * Each part is its own transaction, as each order's payment always was. If
 * the process stops halfway, the rest are settled by the webhook or by the
 * expiry sweep, which ask the gateway the same question.
 */
async function verifyGroup({ payment, providerPayload, req }) {
  const group = await groupOf(payment);
  if (!group) throw ApiError.notFound('Payment not found');
  const parts = await partsOf(group);
  const answer = async (extra = {}) => {
    const now = await partsOf(group);
    const status = groupStatus(now);
    return {
      verified: status === PAYMENT_TXN_STATUS.PAID || status === PAYMENT_TXN_STATUS.REFUNDED,
      reference: now.find((part) => part.verification?.reference)?.verification.reference ?? null,
      status,
      changed: false,
      ...extra,
    };
  };

  const open = parts.filter((part) => ![PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(part.status));
  if (open.length === 0) return answer();

  const provider = getProvider(group.provider);
  const result = await provider.verifyPayment({ payment: gatewayView(payment, group), providerPayload });

  if (!result?.verified) {
    const failure = normalizeFailure(
      result?.failure,
      result?.rejected ? 'VERIFICATION_REJECTED' : 'PAYMENT_UNCONFIRMED',
    );
    logger.warn(
      result?.rejected
        ? 'A checkout payment verification was rejected; the attempt is unchanged'
        : 'The payment provider has not confirmed this checkout payment; the attempt is unchanged',
      { failure: FAILURE.PAYMENT, paymentGroupId: group._id.toString(), code: failure?.code ?? null },
    );
    const unchanged = await answer({ verified: false, reference: null });
    return { ...unchanged, rejected: Boolean(result?.rejected), reason: failure?.code ?? null };
  }

  if (result.status === PROVIDER_OUTCOME.PAID) {
    if (Number.isInteger(result.amount) && result.amount !== group.amount) {
      logger.error('Checkout payment amount mismatch; nothing was confirmed and the attempt is unchanged', {
        failure: FAILURE.PAYMENT,
        paymentGroupId: group._id.toString(),
        expected: group.amount,
        reported: result.amount,
      });
      throw ApiError.badRequest('The amount paid does not match this checkout. Nothing has been confirmed.');
    }
    if (result.currency && String(result.currency).toUpperCase() !== group.currency) {
      logger.error('Checkout payment currency mismatch; nothing was confirmed and the attempt is unchanged', {
        failure: FAILURE.PAYMENT,
        paymentGroupId: group._id.toString(),
        expected: group.currency,
        reported: String(result.currency).toUpperCase(),
      });
      throw ApiError.badRequest('The currency paid does not match this checkout. Nothing has been confirmed.');
    }
  }

  let changed = false;
  for (const part of open) {
    // Only a capture may reach a part this system has already closed.
    if (result.status !== PROVIDER_OUTCOME.PAID && !LIVE_STATUSES.includes(part.status)) continue;
    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: part._id,
      outcome: result.status,
      reference: result.reference,
      failure: normalizeFailure(result.failure, result.status === PROVIDER_OUTCOME.CANCELLED ? 'CANCELLED' : 'FAILED'),
      source: 'CLIENT_VERIFY',
      req,
    });
    changed = changed || Boolean(applied?.changed);
  }

  const settled = await answer({ changed });
  return { ...settled, rejected: false, reason: null, reference: settled.reference ?? result.reference ?? null };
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

  let applied;
  try {
    applied = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    /**
     * Terminal already: the second copy of a redelivered webhook lands here —
     * EXCEPT a capture of an attempt this system closed itself (expired by the
     * sweep, abandoned). Callers only pass PAID here for a capture they have
     * verified (a signed webhook, the provider's own answer), so the money did
     * move, whatever this record said. Ignoring it is how a customer ended up
     * charged for an order that stayed unpaid. A PAID or REFUNDED payment still
     * lands here as before, so duplicates change nothing.
     */
    const lateCapture =
      outcomeStatus === PAYMENT_TXN_STATUS.PAID && LATE_CAPTURABLE.includes(payment.status);
    if (!LIVE_STATUSES.includes(payment.status) && !lateCapture) {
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
      // Money for an order that no longer awaits it — paid by another attempt,
      // switched to cash on delivery, or cancelled meanwhile. It cannot confirm
      // anything; it is recorded and refunded (settleSurplusCapture).
      if (!orderAwaitsPayment(order)) {
        throw new SurplusCaptureError(`Order ${order._id} is ${order.status} / ${order.paymentStatus}`);
      }

      const closedAs = payment.status;
      transition(payment, PAYMENT_TXN_STATUS.PAID, {
        note: lateCapture
          ? `Late capture verified with provider; this attempt had been ${closedAs}`
          : 'Verified with provider',
        source,
      });
      if (lateCapture) {
        await closeSiblingAttempts(order, payment._id, session, 'Superseded: an earlier attempt for this order was captured');
      }
      payment.paidAt = new Date();
      payment.verification.reference = reference ?? null;
      payment.verification.verifiedAt = payment.paidAt;
      payment.verification.verifiedVia = source;

      // Turn the hold into a real decrement — or, if the hold lapsed while the
      // payment was in progress, take the stock again or refuse to confirm.
      // Never confirmed on stock that is not there (secureStockForPayment).
      await secureStockForPayment(order, session);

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
      // `{ code, message }`, whatever shape the caller or provider handed over:
      // a plain-string failure used to be stored as no code and no message.
      const shaped = normalizeFailure(
        failure,
        outcomeStatus === PAYMENT_TXN_STATUS.CANCELLED ? 'CANCELLED' : 'FAILED',
      ) ?? { code: outcomeStatus === PAYMENT_TXN_STATUS.CANCELLED ? 'CANCELLED' : 'FAILED', message: null };
      transition(payment, outcomeStatus, { note: shaped.message ?? null, source });
      payment.failure = {
        code: shaped.code,
        message: shaped.message ?? null,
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
  } catch (error) {
    // The transaction above was aborted — nothing confirmed, nothing
    // decremented — because the money cannot settle this order as it stands.
    // Settle it honestly instead.
    if (error instanceof StockShortfallError) {
      return settlePaidWithoutStock({ paymentId, reference, source, req });
    }
    if (error instanceof SurplusCaptureError) {
      return settleSurplusCapture({ paymentId, reference, source, req });
    }
    throw error;
  }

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
      // Easy Split: the vendors' record of the sale Cashfree settles to them.
      await syncGatewaySettlement(paymentId);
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

/** The refusal `reserveForOrder` gives when a line does not have the units. */
function isInsufficientStock(error) {
  return (
    error?.statusCode === 400 &&
    (error.errors ?? []).some((entry) => entry?.field === 'quantity' && /insufficient stock/i.test(entry?.message ?? ''))
  );
}

/**
 * Make sure a paid order's stock is taken off the shelf — inside the paid
 * transaction, before the order is confirmed.
 *
 *   1. The order still holds its reservation: commit it (the normal case). A
 *      reservation already COMMITTED is left alone, so a second caller cannot
 *      decrement twice.
 *   2. The hold is gone — it lapsed and the sweep released it while the payment
 *      was in progress, or a flag points at nothing: take the stock AGAIN,
 *      through the same atomic guard placement uses, and commit it. Two buyers
 *      still cannot both get the last unit.
 *   3. The units have been sold to someone else meanwhile: throw
 *      StockShortfallError. That aborts the whole transaction — no
 *      confirmation, no decrement — and `applyOutcome` settles the payment
 *      through `settlePaidWithoutStock` instead.
 *
 * Anything else that goes wrong is rethrown as it was.
 */
async function secureStockForPayment(order, session) {
  if (order.reservationId) {
    const result = await inventoryService.commitReservation({ reservationId: order.reservationId, session });
    if (result.committed || result.status === RESERVATION_STATUS.COMMITTED) return { reacquired: false };
  }

  let reservationId;
  try {
    ({ reservationId } = await inventoryService.reserveForOrder({
      orderId: order._id,
      lines: order.items.map((item) => ({
        product: item.product,
        seller: item.seller,
        quantity: item.quantity,
      })),
      session,
      channel: order.channel,
    }));
  } catch (error) {
    if (isInsufficientStock(error)) throw new StockShortfallError(error.message);
    throw error;
  }

  await inventoryService.commitReservation({ reservationId, session });
  order.stockReserved = true;
  order.reservationId = reservationId;

  logger.warn('Stock re-taken for a payment whose hold had lapsed', {
    failure: FAILURE.INVENTORY_RESERVATION,
    orderId: order._id.toString(),
    reservationId: String(reservationId),
  });
  return { reacquired: true };
}

/**
 * The gateway took the money, but the order's stock was sold to someone else
 * while the payment was in progress.
 *
 * The order is NEVER confirmed on stock it does not have. Instead, using only
 * states and operations that already exist:
 *
 *   - the payment is recorded as PAID, because it was — the money moved, and
 *     pretending otherwise would lose track of it;
 *   - the order walks PAYMENT_PENDING -> PAYMENT_VERIFIED -> CANCELLED (both
 *     edges declared in the order state machine), with the reason the customer
 *     sees; no stock moves, because none was taken;
 *   - `order.cancelled` is raised — not `order.paid`, so no seller is told of
 *     work and no commission is created;
 *   - the payment is refunded in full through `refund()`, under one fixed
 *     idempotency key, exactly as a cancelled paid order is refunded.
 *
 * Idempotent: the payment is re-read inside the transaction, so a duplicate
 * callback finds it settled and changes nothing. If the refund itself fails it
 * is not hidden: logged as a payment failure and left PAID and unrefunded on a
 * CANCELLED order, which an administrator can refund from the console.
 */
async function settlePaidWithoutStock({ paymentId, reference, source, req }) {
  const settled = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    // A duplicate callback, or a concurrent one that won: nothing to do. A
    // closed attempt is still settled here — a late capture (applyOutcome).
    const late = LATE_CAPTURABLE.includes(payment.status);
    if (!LIVE_STATUSES.includes(payment.status) && !late) {
      return { changed: false, status: payment.status, reference: payment.verification?.reference ?? null };
    }

    const order = await Order.findById(payment.order).session(session);
    if (!order) throw ApiError.notFound('Order not found');

    // The order moved on meanwhile (another attempt paid it, it was cancelled):
    // nothing to cancel here — the money is surplus, and refunded as such.
    if (!orderAwaitsPayment(order)) return { surplus: true };

    const closedAs = payment.status;
    transition(payment, PAYMENT_TXN_STATUS.PAID, {
      note: late
        ? `Late capture verified with provider (this attempt had been ${closedAs}); the stock had sold out, so it is refunded`
        : 'Verified with provider; the stock had sold out, so it is refunded',
      source,
    });
    // The order is being cancelled: no other attempt on it may still be paid.
    await closeSiblingAttempts(order, payment._id, session, 'Superseded: the order was cancelled because its stock sold out');
    payment.paidAt = new Date();
    payment.verification.reference = reference ?? null;
    payment.verification.verifiedAt = payment.paidAt;
    payment.verification.verifiedVia = source;

    order.paymentStatus = PAYMENT_STATUS.VERIFIED;
    order.payment.paymentId = payment._id;
    order.payment.provider = payment.provider;
    order.payment.reference = reference ?? null;
    order.payment.verifiedAt = payment.paidAt;
    moveOrder(order, ORDER_STATUS.PAYMENT_VERIFIED, 'Payment verified');
    moveOrder(order, ORDER_STATUS.CANCELLED, 'Cancelled: an item sold out before the payment was confirmed');
    order.cancelledAt = new Date();
    order.cancellationReason = STOCK_SHORTFALL_REASON;
    order.stockReserved = false;
    order.reservationId = null;

    await payment.save({ session });
    await order.save({ session });

    return {
      changed: true,
      status: payment.status,
      reference: payment.verification?.reference ?? null,
      orderId: order._id.toString(),
      orderStatus: order.status,
      stockShortfall: true,
    };
  }, { label: 'payment.applyOutcome.stockShortfall' });

  if (settled.surplus) return settleSurplusCapture({ paymentId, reference, source, req });
  if (!settled.changed) return settled;

  logger.warn('A paid order was cancelled: its stock sold out while the payment was in progress', {
    failure: FAILURE.INVENTORY_RESERVATION,
    orderId: settled.orderId,
    paymentId: String(paymentId),
  });

  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.PAYMENT_VERIFIED,
    resourceType: 'Payment',
    resourceId: paymentId,
    message: `Payment PAID via ${source}; the order's stock had sold out, so the order is cancelled and refunded`,
    after: { status: settled.status, source, orderId: settled.orderId, stockShortfall: true },
  }).catch(() => {});
  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
    resourceType: 'Order',
    resourceId: settled.orderId,
    before: { status: ORDER_STATUS.PAYMENT_PENDING },
    after: { status: ORDER_STATUS.CANCELLED },
    message: STOCK_SHORTFALL_REASON,
  }).catch(() => {});

  // After the commit, as everywhere: the customer and seller are told, and any
  // commission is reversed (there is none — `order.paid` was never raised).
  await emit(ORDER_EVENTS.CANCELLED, { orderId: settled.orderId, reason: STOCK_SHORTFALL_REASON });

  let refunded = null;
  try {
    refunded = await refund({
      paymentId,
      reason: STOCK_SHORTFALL_REASON,
      idempotencyKey: `order:${settled.orderId}:stock-shortfall`,
      actorId: null,
      source: 'SYSTEM',
      req,
    });
  } catch (error) {
    // Not swallowed silently: the payment stays PAID and unrefunded on a
    // CANCELLED order, visible in the console, and this is the alert.
    logger.error('Automatic refund after a stock shortfall did not complete — refund it from the admin console', {
      failure: FAILURE.PAYMENT,
      orderId: settled.orderId,
      paymentId: String(paymentId),
      message: error?.message ?? String(error),
    });
    refunded = { error: error?.message ?? String(error) };
  }

  return { ...settled, refund: refunded };
}

/**
 * The gateway captured money for an order that no longer awaits it.
 *
 * It happens when an attempt this system had closed is captured late and,
 * meanwhile, the order was paid by another attempt, switched to cash on
 * delivery, or cancelled. The order needs nothing, so it is LEFT EXACTLY AS IT
 * IS — no status, no stock, no events about it. The money is:
 *
 *   - recorded: the attempt becomes PAID (a late capture, with the reason in
 *     its history) — pretending it did not arrive is how money gets lost;
 *   - refunded in full through `refund()`, under one fixed key per payment.
 *     `refund()` touches the order only when this payment is the one that
 *     settled it, so an order paid by another attempt keeps its status and its
 *     sellers keep their earnings.
 *
 * Idempotent: a duplicate finds the payment PAID and changes nothing; a retried
 * refund finds its key already used. A refund that fails is not hidden: logged
 * as a payment failure, and the payment stays PAID with nothing refunded — what
 * the console shows — so an administrator can refund it.
 */
async function settleSurplusCapture({ paymentId, reference, source, req }) {
  const settled = await withTransaction(async (session) => {
    const payment = await Payment.findById(paymentId).session(session);
    if (!payment) throw ApiError.notFound('Payment not found');

    if (!LIVE_STATUSES.includes(payment.status) && !LATE_CAPTURABLE.includes(payment.status)) {
      return { changed: false, status: payment.status, reference: payment.verification?.reference ?? null };
    }

    const order = await Order.findById(payment.order).select('status paymentStatus').session(session);
    const closedAs = payment.status;

    transition(payment, PAYMENT_TXN_STATUS.PAID, {
      note: `Captured by the provider after the order no longer awaited it (order ${order?.status ?? 'missing'}; `
        + `this attempt had been ${closedAs}); refunded in full`,
      source,
    });
    payment.paidAt = new Date();
    payment.verification.reference = reference ?? null;
    payment.verification.verifiedAt = payment.paidAt;
    payment.verification.verifiedVia = source;
    await payment.save({ session });

    return {
      changed: true,
      status: payment.status,
      reference: payment.verification?.reference ?? null,
      orderId: String(payment.order),
      orderStatus: order?.status ?? null,
      surplusCapture: true,
    };
  }, { label: 'payment.applyOutcome.surplusCapture' });

  if (!settled.changed) return settled;

  logger.warn('A payment was captured for an order that no longer awaited it; refunding it', {
    failure: FAILURE.PAYMENT,
    orderId: settled.orderId,
    paymentId: String(paymentId),
    orderStatus: settled.orderStatus,
  });

  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.PAYMENT_VERIFIED,
    resourceType: 'Payment',
    resourceId: paymentId,
    message: `Payment captured via ${source} after its order no longer awaited it (order ${settled.orderStatus}); refunding it in full`,
    after: { status: settled.status, source, orderId: settled.orderId, surplusCapture: true },
  }).catch(() => {});

  let refunded = null;
  try {
    refunded = await refund({
      paymentId,
      reason: SURPLUS_CAPTURE_REASON,
      idempotencyKey: `payment:${String(paymentId)}:surplus-capture`,
      actorId: null,
      source: 'SYSTEM',
      req,
    });
  } catch (error) {
    logger.error('Automatic refund of a surplus capture did not complete — refund it from the admin console', {
      failure: FAILURE.PAYMENT,
      orderId: settled.orderId,
      paymentId: String(paymentId),
      message: error?.message ?? String(error),
    });
    refunded = { error: error?.message ?? String(error) };
  }

  return { ...settled, refund: refunded };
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

  // A signed callback about something this service does not act on (a
  // gateway's settlement or vendor notices). Acknowledged, so the gateway stops
  // retrying, and nothing changes.
  if (event?.ignored === true) {
    return { processed: false, reason: 'IGNORED_EVENT' };
  }

  if (!event.providerPaymentId || !event.status) {
    throw ApiError.badRequest('Webhook payload is missing a payment reference or status');
  }

  // The annual vendor platform fee (`vt_pf_<id>` at Cashfree). Cashfree sends
  // every order's events to the dashboard webhook unless the order names its
  // own notify URL, so a fee event can arrive here. The signature is already
  // verified above; the fee service checks the amount and applies it. It never
  // touches an order, a payment group or a split.
  if (platformFeeService.isPlatformFeeProviderId(event.providerPaymentId)) {
    return platformFeeService.handleVerifiedEvent({ provider, event });
  }

  // A checkout paid at once: the gateway's id is the GROUP's, not a payment's.
  const group = await PaymentGroup.findOne({
    provider: provider.name,
    providerPaymentId: event.providerPaymentId,
  });
  if (group) return handleGroupWebhook({ provider, event, headers, group });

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

  const eventId = webhookEventId(event);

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

  /**
   * ONE FAILED TRY IS NOT A FAILED ATTEMPT.
   *
   * A gateway that lets the customer retry inside its own checkout (Razorpay:
   * a declined card, then UPI, all on one order) reports each declined try.
   * Settling the attempt FAILED on the first one released the stock while the
   * customer was still paying — and the capture that followed then arrived as a
   * "late capture" for an order that had briefly looked abandoned.
   *
   * So a failure the provider marks `attemptOnly` is RECORDED — the event row,
   * its de-duplication and its reason are kept — and nothing else happens: the
   * attempt stays live and its stock stays held. When the attempt expires the
   * sweep asks the gateway about EVERY payment on it (getPaymentStatus): a
   * capture is applied, money still in flight is waited on, and only a
   * gateway that reports every payment failed — or nothing paid — closes it.
   */
  if (event.status === PROVIDER_OUTCOME.FAILED && event.attemptOnly) {
    await PaymentEvent.updateOne(
      { provider: provider.name, eventId },
      { $set: { processedAt: new Date(), outcome: 'ATTEMPT_FAILED_RECORDED' } },
    );
    logger.info('A payment try failed inside the gateway checkout; the attempt stays open', {
      paymentId: payment._id.toString(),
      provider: provider.name,
      code: normalizeFailure(event.failure, 'DECLINED')?.code ?? null,
    });
    return { processed: true, changed: false, status: payment.status, paymentId: payment._id.toString() };
  }

  /**
   * A SECOND, DIFFERENT CAPTURE ON AN ATTEMPT THAT IS ALREADY PAID.
   *
   * `applyOutcome` would (rightly) change nothing — the attempt is settled once.
   * But this is real money the gateway took a second time under the same
   * attempt, and changing nothing silently would lose it. It is not refunded
   * automatically: the surplus-refund path refunds a payment record's own
   * amount, and this money has no record of its own here. It is raised as a
   * payment failure for an operator to refund from the gateway's dashboard.
   */
  if (
    event.status === PROVIDER_OUTCOME.PAID
    && [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(payment.status)
    && event.reference
    && payment.verification?.reference
    && event.reference !== payment.verification.reference
  ) {
    logger.error('A second capture arrived for a payment that is already paid — refund it from the gateway dashboard', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      provider: provider.name,
      extraReference: event.reference,
    });
    await PaymentEvent.updateOne(
      { provider: provider.name, eventId },
      { $set: { processedAt: new Date(), outcome: 'EXTRA_CAPTURE' } },
    );
    return { processed: true, changed: false, status: payment.status, paymentId: payment._id.toString() };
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
    failure: normalizeFailure(event.failure, event.status === PROVIDER_OUTCOME.CANCELLED ? 'CANCELLED' : 'FAILED'),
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

/**
 * Where the gateway issues no event id, derive one that still collides on a
 * genuine retry: same payment, same reported status.
 */
function webhookEventId(event) {
  return (
    event.eventId
    ?? `derived:${crypto
      .createHash('sha256')
      // A refund reports REFUNDED whatever its own state, so that state is part
      // of the id: "pending" and then "processed" for one refund are two events.
      .update(`${event.providerPaymentId}|${event.status}|${event.reference ?? ''}|${event.refund?.status ?? ''}`)
      .digest('hex')
      .slice(0, 32)}`
  );
}

/**
 * Keep a refund the gateway reported that no order's payment claims (yet).
 *
 * One capture paid several orders, so a refund of it named only by the gateway
 * could belong to any of them — and reversing the wrong seller is exactly what
 * must never happen. It is written on the group instead, with no money moved
 * in our books, and logged for an operator. A refund WE asked for that this
 * callback merely overtook is picked up from here by `refund()`.
 */
async function noteUnattributedRefund(group, refund) {
  const providerRefundId = refund?.providerRefundId ?? null;
  const status = normalizeRefundStatus(refund?.status);
  if (!providerRefundId || status === REFUND_OUTCOME.FAILED) return;

  const amount = Number.isInteger(refund?.amount) && refund.amount > 0 ? refund.amount : 0;
  const updated = await PaymentGroup.updateOne(
    { _id: group._id, 'unattributedRefunds.providerRefundId': providerRefundId },
    { $set: { 'unattributedRefunds.$.status': status, 'unattributedRefunds.$.at': new Date() } },
  );
  if (updated.matchedCount === 0) {
    await PaymentGroup.updateOne(
      { _id: group._id, 'unattributedRefunds.providerRefundId': { $ne: providerRefundId } },
      { $push: { unattributedRefunds: { providerRefundId, amount, status, at: new Date() } } },
    );
  }
}

/** The part of a group payment that issued this gateway refund, if any. */
async function partClaimingRefund(group, providerRefundId) {
  if (!providerRefundId) return null;
  return Payment.findOne({ _id: { $in: group.payments }, 'refunds.providerRefundId': providerRefundId });
}

/**
 * `handleWebhook`, for a callback about a group payment.
 *
 * The same order of operations — signature already checked, the event row
 * inserted first so a redelivery is caught by the database, stamped only once
 * it took effect — and the outcome applied to EACH PART through the functions
 * a single payment uses:
 *
 *   a refund     recorded on the part that asked for it (`recordGatewayRefund`,
 *                which reverses that one order); a refund no part claims is
 *                kept on the group for an operator and reverses nobody
 *   a declined try inside the gateway's checkout   recorded, nothing else
 *   a second, different capture                    raised for an operator
 *   an amount that is not the group's              every open part failed
 *   anything else                                  `applyOutcome` per part
 *
 * A part that fails to apply leaves the event unstamped and the error thrown,
 * so the gateway retries; parts already settled are untouched by the retry.
 */
async function handleGroupWebhook({ provider, event, group }) {
  const eventId = webhookEventId(event);
  const lead = String(group.payments[0]);
  const stamp = (outcome) =>
    PaymentEvent.updateOne({ provider: provider.name, eventId }, { $set: { processedAt: new Date(), outcome } });

  try {
    await PaymentEvent.create({
      provider: provider.name,
      eventId,
      eventType: event.eventType ?? null,
      payment: group.payments[0],
      providerPaymentId: event.providerPaymentId,
      payload: {
        status: event.status,
        reference: event.reference ?? null,
        amount: event.amount ?? null,
        paymentGroup: group._id.toString(),
      },
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const seen = await PaymentEvent.findOne({ provider: provider.name, eventId }).select('processedAt');
    if (!seen || seen.processedAt) {
      return { processed: false, reason: 'DUPLICATE_EVENT', paymentId: lead };
    }
    logger.warn('Webhook event for a checkout payment was recorded but never applied; applying it now', {
      failure: FAILURE.WEBHOOK,
      provider: provider.name,
      paymentGroupId: group._id.toString(),
    });
  }

  if (event.status === PROVIDER_OUTCOME.REFUNDED) {
    const providerRefundId = event.refund?.providerRefundId ?? null;
    let owner = await partClaimingRefund(group, providerRefundId);
    if (!owner) {
      await noteUnattributedRefund(group, event.refund);
      // `refund()` may have written its row a moment ago: look once more, so
      // whichever of the two finishes second always finds the other.
      owner = await partClaimingRefund(group, providerRefundId);
      if (!owner) {
        logger.error('A refund of a checkout payment was made at the gateway and matches no order — record it against the right order from the admin console', {
          failure: FAILURE.PAYMENT,
          paymentGroupId: group._id.toString(),
          providerRefundId,
        });
        await stamp('UNATTRIBUTED_REFUND');
        return { processed: true, changed: false, status: 'UNATTRIBUTED_REFUND', paymentId: lead };
      }
    }
    const recorded = await recordGatewayRefund({ paymentId: owner._id, refund: event.refund, source: 'WEBHOOK' });
    await PaymentGroup.updateOne({ _id: group._id }, { $pull: { unattributedRefunds: { providerRefundId } } });
    await stamp(recorded.recorded ? 'REFUNDED' : (recorded.reason ?? 'IGNORED'));
    return {
      processed: true,
      changed: Boolean(recorded.recorded),
      status: recorded.status ?? owner.status,
      paymentId: owner._id.toString(),
    };
  }

  if (event.status === PROVIDER_OUTCOME.FAILED && event.attemptOnly) {
    await stamp('ATTEMPT_FAILED_RECORDED');
    return { processed: true, changed: false, status: groupStatus(await partsOf(group)), paymentId: lead };
  }

  const parts = await partsOf(group);

  if (event.status === PROVIDER_OUTCOME.PAID) {
    const settledReference = parts.find(
      (part) => [PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED].includes(part.status) && part.verification?.reference,
    )?.verification.reference;
    if (event.reference && settledReference && event.reference !== settledReference) {
      logger.error('A second capture arrived for a checkout payment that is already paid — refund it from the gateway dashboard', {
        failure: FAILURE.PAYMENT,
        paymentGroupId: group._id.toString(),
        provider: provider.name,
        extraReference: event.reference,
      });
      await stamp('EXTRA_CAPTURE');
      return { processed: true, changed: false, status: groupStatus(parts), paymentId: lead };
    }

    if (Number.isInteger(event.amount) && event.amount !== group.amount) {
      logger.error('Webhook reported a mismatched amount for a checkout payment', {
        failure: FAILURE.WEBHOOK,
        paymentGroupId: group._id.toString(),
        expected: group.amount,
        reported: event.amount,
      });
      for (const part of parts) {
        // eslint-disable-next-line no-await-in-loop
        await applyOutcome({
          paymentId: part._id,
          outcome: PROVIDER_OUTCOME.FAILED,
          failure: { code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the checkout.' },
          source: 'WEBHOOK',
        });
      }
      await stamp('AMOUNT_MISMATCH');
      return { processed: true, status: groupStatus(await partsOf(group)), paymentId: lead };
    }
  }

  let changed = false;
  for (const part of parts) {
    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: part._id,
      outcome: event.status,
      reference: event.reference,
      failure: normalizeFailure(event.failure, event.status === PROVIDER_OUTCOME.CANCELLED ? 'CANCELLED' : 'FAILED'),
      source: 'WEBHOOK',
    });
    changed = changed || Boolean(applied?.changed);
  }

  const status = groupStatus(await partsOf(group));
  await stamp(status);
  return { processed: true, changed, status, paymentId: lead };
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

  /**
   * NOT WHILE THE GATEWAY MAY STILL TAKE THE MONEY.
   *
   * Closing this attempt marks the order's payment failed and releases its
   * stock, on nobody's word but the buyer's. For a gateway whose checkout runs
   * outside this system, a live attempt may be paid at this very moment. It is
   * left alone: the expiry sweep closes it after asking the gateway.
   */
  if (paymentRecovery.isGatewayConfirmed(payment)) {
    throw paymentRecovery.cancelBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
  }

  /**
   * ONE PAYMENT FOR SEVERAL ORDERS IS ABANDONED WHOLE.
   *
   * The customer opened one gateway checkout for every order of the group;
   * walking away from it walks away from all of them. Each part still open is
   * cancelled through `applyOutcome`, releasing that order's stock. A part
   * already settled — the gateway captured it — is not touched.
   */
  const group = await groupOf(payment);
  if (group) {
    let changed = false;
    for (const part of await partsOf(group)) {
      if (!LIVE_STATUSES.includes(part.status)) continue;
      // eslint-disable-next-line no-await-in-loop
      const applied = await applyOutcome({
        paymentId: part._id,
        outcome: PROVIDER_OUTCOME.CANCELLED,
        failure: { code: 'CANCELLED_BY_CUSTOMER', message: reason ?? 'Cancelled by the customer.' },
        source: 'CLIENT_VERIFY',
        req,
      });
      changed = changed || Boolean(applied?.changed);
    }
    return { cancelled: changed, status: groupStatus(await partsOf(group)) };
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
export async function refund({ paymentId, amount, reason, idempotencyKey, actorId, req, source = 'ADMIN' } = {}) {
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

  /**
   * The gateway call happens outside the transaction, as everywhere else.
   *
   * ONE ORDER'S SHARE OF A GROUP PAYMENT is refunded as a PARTIAL refund of
   * the one capture (the gateway view carries this part's capture reference),
   * and capped above at THIS order's amount — never the group's — so refunding
   * one seller's order can never return, or reverse, another seller's money.
   */
  const provider = getProvider(payment.provider);

  /**
   * EASY SPLIT: THE VENDORS FUND THE REFUND, IN PROPORTION TO WHAT THEY GOT.
   * Each vendor's part goes to Cashfree as `refund_splits` (recovered from
   * that vendor); the platform's part is its affiliate share and is left to
   * Cashfree to take from the merchant balance. Recorded on the refund entry.
   */
  const allocation = easySplitOrder.isGatewaySettled(payment)
    ? easySplitOrder.refundAllocationFor(payment, requested)
    : null;
  const refundSplits = allocation?.vendors.length
    ? allocation.vendors.map((part) => ({ vendorId: part.cashfreeVendorId, amount: part.amount }))
    : undefined;

  const group = await groupOf(payment);
  const providerResult = await provider.refund({
    payment: gatewayView(payment, group),
    amount: requested,
    reason,
    idempotencyKey: key,
    ...(refundSplits && { splits: refundSplits }),
  });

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
      // Who decided it: an administrator by default; the system for an
      // automatic refund (a paid order whose stock sold out).
      source,
      allocation,
    });

    await fresh.save({ session });

    /**
     * THE ORDER IS ONLY TOUCHED BY THE PAYMENT THAT SETTLED IT.
     *
     * Every refund an administrator or a cancellation issues is of that payment.
     * But a payment captured after its order was already paid by another attempt
     * (a surplus capture) is refunded too, and refunding it must not mark the
     * order refunded or reverse its sellers' earnings — the order is paid, by
     * the other attempt. So the order moves, and `order.refunded` is raised,
     * only when this payment is the order's own.
     */
    const owner = await Order.findById(fresh.order).select('payment.paymentId paymentStatus').session(session);
    const settlesOrder =
      Boolean(owner)
      && String(owner.payment?.paymentId ?? '') === String(fresh._id)
      && [PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(owner.paymentStatus);

    if (fullyRefunded && settlesOrder) {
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
      settlesOrder,
    };
  }, { label: 'payment.refund' });

  if (result.duplicate) return result;

  /**
   * THE GATEWAY'S CALLBACK MAY HAVE ARRIVED FIRST.
   *
   * For a group payment, a refund callback names only the capture, and is
   * matched to an order by the gateway's refund id — which this row has only
   * now. A callback that came in between the gateway call above and the commit
   * found no order to match and was kept on the group (`noteUnattributedRefund`).
   * It is this refund: its news is applied to this row now, exactly as the
   * callback would have applied it, and it is taken off the group.
   */
  if (group && providerResult?.providerRefundId && refundStatus !== REFUND_OUTCOME.FAILED) {
    const latest = await PaymentGroup.findById(group._id).select('unattributedRefunds');
    const early = latest?.unattributedRefunds?.find(
      (entry) => entry.providerRefundId === providerResult.providerRefundId,
    );
    if (early) {
      if (early.status !== refundStatus) {
        await recordGatewayRefund({
          paymentId: payment._id,
          refund: { providerRefundId: early.providerRefundId, amount: requested, status: early.status },
          source: 'WEBHOOK',
          req,
        });
      }
      await PaymentGroup.updateOne(
        { _id: group._id },
        { $pull: { unattributedRefunds: { providerRefundId: early.providerRefundId } } },
      );
    }
  }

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
   *
   * And only for the payment that settled the order (`settlesOrder` above): a
   * surplus capture's refund gives the customer back money the order never
   * used, and must not reverse that order's earnings.
   */
  if (refundStatus === REFUND_OUTCOME.COMPLETED && result.settlesOrder) {
    // After the commit. See the note in applyOutcome.
    await emit(ORDER_EVENTS.REFUNDED, {
      orderId: payment.order,
      paymentId: payment._id,
      refundedAmount: result.refundedAmount,
      reason,
    });
  }

  // Easy Split: the vendors' settlement record shows the refund.
  await syncGatewaySettlement(payment._id);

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
      // Easy Split: who funded a refund made in Cashfree's own dashboard, by the
      // same rule as ours (what each vendor still held).
      allocation: gatewayRefundAllocation(payment, amount),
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

  // Easy Split: the vendors' settlement record shows the refund.
  await syncGatewaySettlement(paymentId);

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

/**
 * Every payment attempt of a multi-seller checkout, newest first, as the
 * customer sees them: each group attempt ONCE (its whole amount, its one
 * status — `customerView`), and any attempt one of its orders had on its own
 * (once only one order was left to pay), each as itself.
 *
 * The caller has already checked the checkout is the customer's; the filter on
 * `customer` holds that again.
 */
export async function listForCheckout(checkout, customerId) {
  const orderIds = checkout.orders ?? [];
  const attempts = await Payment.find({ order: { $in: orderIds }, customer: customerId }).sort({ createdAt: -1 });
  const seenGroups = new Set();
  const items = [];
  for (const attempt of attempts) {
    if (attempt.paymentGroup) {
      const key = String(attempt.paymentGroup);
      if (seenGroups.has(key)) continue;
      seenGroups.add(key);
    }
    // eslint-disable-next-line no-await-in-loop
    items.push(await customerView(attempt));
  }
  return items;
}

/* ========================================================================== *
 * Maintenance
 * ========================================================================== */

/** What the provider's own status lookup may answer, beyond PROVIDER_OUTCOME. */
const STATUS_UNKNOWN = 'UNKNOWN';
const STATUS_UNSUPPORTED = 'UNSUPPORTED';

/**
 * Ask the gateway what became of an attempt, using only identifiers this server
 * stored — never anything a browser sent.
 *
 * `getPaymentStatus` is OPTIONAL in the provider contract: a provider offers it
 * only where the gateway has a reliable lookup it actually implements. Without
 * one the answer is UNSUPPORTED and the caller behaves as it always has. A
 * throw, a timeout or an answer outside the vocabulary is UNKNOWN — never read
 * as "failed".
 */
async function askProviderStatus(payment) {
  let provider;
  try {
    provider = getProvider(payment.provider);
  } catch {
    return { status: STATUS_UNSUPPORTED };
  }
  if (typeof provider.getPaymentStatus !== 'function' || !payment.providerPaymentId) {
    return { status: STATUS_UNSUPPORTED };
  }

  try {
    const answer = await provider.getPaymentStatus({ payment });
    const known = [
      PROVIDER_OUTCOME.PAID,
      PROVIDER_OUTCOME.PENDING,
      PROVIDER_OUTCOME.FAILED,
      PROVIDER_OUTCOME.CANCELLED,
    ];
    if (!answer || !known.includes(answer.status)) return { status: STATUS_UNKNOWN };
    return answer;
  } catch (error) {
    logger.warn('Payment status lookup failed; the attempt is left for the next sweep', {
      failure: FAILURE.PAYMENT,
      paymentId: payment._id.toString(),
      provider: payment.provider,
      message: error?.message ?? String(error),
    });
    return { status: STATUS_UNKNOWN };
  }
}

/**
 * Close attempts nobody came back to — after asking the gateway, where it can
 * be asked.
 *
 * Without this, an abandoned tab leaves an INITIATED payment forever and — more
 * importantly — leaves its stock reserved until the inventory sweep expires it.
 * Running it through `applyOutcome` means abandonment releases stock by exactly
 * the same code path as a decline.
 *
 * "EXPIRED HERE" IS NOT "NOT PAID THERE". An attempt can pass its expiry while
 * the customer is still on the gateway's page, and be captured a moment later.
 * So, for each expired attempt, the provider is asked first (`askProviderStatus`):
 *
 *   PAID          the capture is applied (applyOutcome) — confirmed, or, if its
 *                 stock is gone or the order moved on, cancelled/refunded safely.
 *                 Amount and currency must match what was stored.
 *   FAILED, CANCELLED, PENDING
 *                 definitively not captured: expired, stock released, as before.
 *   PENDING + unresolved
 *                 money is in flight (authorised, still processing): treated
 *                 like UNKNOWN below — waited on, never expired early.
 *   UNKNOWN       the gateway did not answer: left open and asked again on the
 *                 next run — for up to UNCONFIRMED_EXPIRY_GRACE_MINUTES past
 *                 expiry; then expired as before. Nothing is assumed meanwhile.
 *   UNSUPPORTED   no reliable lookup for this provider: expired as before.
 *
 * Whatever the sweep decides, a VERIFIED capture arriving later (a signed
 * webhook, the browser's return) is still applied as a late capture.
 */
export async function expireStaleAttempts({ limit = 50 } = {}) {
  const now = Date.now();
  const stale = await Payment.find({
    status: { $in: LIVE_STATUSES },
    expiresAt: { $lt: new Date(now) },
    // Cash on delivery has no expiry to lapse; excluded by name, not by luck.
    method: { $ne: PAYMENT_METHOD.COD },
  })
    // providerOrderId: what a gateway that files payments under an order
    // (Razorpay) is asked about — stored here, never taken from a browser.
    .select('_id provider providerPaymentId providerOrderId amount currency expiresAt paymentGroup customer verification')
    .limit(limit);

  let expired = 0;
  let captured = 0;
  let deferred = 0;

  /**
   * One order's part of a group payment is asked about as the GROUP — one
   * gateway order, one amount — and the answer is read against the group's
   * amount. The gateway is asked once per group in a run, not once per part:
   * the parts of one group share one answer.
   */
  const groupAnswers = new Map();
  const ask = async (payment) => {
    if (!payment.paymentGroup) return { view: payment, answer: await askProviderStatus(payment) };
    const key = String(payment.paymentGroup);
    if (!groupAnswers.has(key)) {
      const group = await groupOf(payment);
      // A part whose group cannot be read is never asked about as if alone:
      // its own record holds no gateway id, so it would always look unpaid.
      const view = group ? gatewayView(payment, group) : null;
      groupAnswers.set(key, { view, answer: view ? await askProviderStatus(view) : { status: STATUS_UNKNOWN } });
    }
    return groupAnswers.get(key);
  };

  for (const payment of stale) {
    // Sequential on purpose: each one opens a transaction (and may call the
    // gateway), and a burst of concurrent transactions on a sweep is how a
    // maintenance job takes down the checkout path it is meant to protect.
    // eslint-disable-next-line no-await-in-loop
    const { view, answer } = await ask(payment);
    const expectedAmount = view?.amount ?? payment.amount;

    if (answer.status === PROVIDER_OUTCOME.PAID) {
      const amountOk = !Number.isInteger(answer.amount) || answer.amount === expectedAmount;
      const currencyOk = !answer.currency || String(answer.currency).toUpperCase() === payment.currency;
      if (amountOk && currencyOk) {
        // eslint-disable-next-line no-await-in-loop
        const applied = await applyOutcome({
          paymentId: payment._id,
          outcome: PROVIDER_OUTCOME.PAID,
          reference: answer.reference ?? null,
          source: 'PROVIDER_STATUS',
        }).catch((error) => {
          logger.error('Applying a capture the provider reported failed; retried on the next sweep', {
            failure: FAILURE.PAYMENT,
            paymentId: payment._id.toString(),
            message: error?.message ?? String(error),
          });
          return { changed: false };
        });
        if (applied.changed) captured += 1;
        if (Array.isArray(answer.extraCaptures) && answer.extraCaptures.length > 0) {
          // Settled ONCE, by the first capture. Any further capture under the
          // same attempt is real money with no record of its own here — raised
          // for an operator, never applied twice (see handleWebhook).
          logger.error('The gateway reports more than one capture for one payment attempt — refund the extra from the gateway dashboard', {
            failure: FAILURE.PAYMENT,
            paymentId: payment._id.toString(),
            extraReferences: answer.extraCaptures.slice(0, 10),
          });
        }
        continue;
      }
      logger.error('The provider reported a capture with a mismatched amount or currency', {
        failure: FAILURE.PAYMENT,
        paymentId: payment._id.toString(),
        expected: expectedAmount,
        reported: answer.amount ?? null,
      });
      // eslint-disable-next-line no-await-in-loop
      await applyOutcome({
        paymentId: payment._id,
        outcome: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the order.' },
        source: 'PROVIDER_STATUS',
      }).catch(() => {});
      continue;
    }

    /**
     * Not decided yet: the gateway did not answer (UNKNOWN), or it answered
     * that money is still in flight — authorised but not captured, a payment
     * still processing (`unresolved`, provider.contract getPaymentStatus).
     * Expiring either would release the stock behind money that may yet be
     * captured. Asked again on the next run, within the same grace as an
     * outage; after it, expired as before — and a capture that still arrives
     * later is applied as a late capture.
     */
    const undecided =
      answer.status === STATUS_UNKNOWN
      || (answer.status === PROVIDER_OUTCOME.PENDING && answer.unresolved === true);
    const overdueMinutes = (now - new Date(payment.expiresAt).getTime()) / 60_000;
    if (undecided && overdueMinutes < UNCONFIRMED_EXPIRY_GRACE_MINUTES) {
      deferred += 1;
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const applied = await applyOutcome({
      paymentId: payment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: {
        code: 'EXPIRED',
        message:
          undecided
            ? 'The payment attempt expired; the payment provider could not confirm it.'
            : 'The payment attempt expired.',
      },
      source: 'SYSTEM',
    }).catch(() => ({ changed: false }));
    if (applied.changed) expired += 1;
  }

  return { expired, captured, deferred, examined: stale.length };
}

export const paymentService = Object.freeze({
  initiate,
  initiateForCheckout,
  checkoutFor,
  customerView,
  gatewayView,
  groupStatus,
  listForCheckout,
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
