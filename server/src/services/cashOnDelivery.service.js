import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import ApiError from '../utils/ApiError.js';
import inventoryService from './inventory.service.js';
import orderService from './order.service.js';
import fulfillmentService from './fulfillment.service.js';
import settlementService from './settlement.service.js';
import platformSettingsService from './platformSettings.service.js';
import paymentService, { paymentStateMachine } from './payment.service.js';
import paymentRecovery from './paymentRecovery.service.js';
import { getProvider } from './payment/providers/index.js';
import { orderStateMachine } from '../domain/order.stateMachine.js';
import { isSharedRetailOrder, SHARED_ORDER_PAYMENT_REASON } from '../domain/singleSellerOrder.js';
import { DOMAIN_EVENTS, ORDER_EVENTS, emit } from '../domain/events.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../constants/status.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  CASH ON DELIVERY
 * ==========================================================================
 *
 * The buyer pays the person who hands them the parcel. That makes COD the one
 * payment method where the platform delivers BEFORE it has any money, and
 * everything in this file follows from that.
 *
 * -------------------------------------------------------------------------
 * HOW IT IS REPRESENTED — NO NEW STATES
 * -------------------------------------------------------------------------
 *   Order    PAYMENT_PENDING -> CONFIRMED          (the one edge COD adds)
 *            paymentStatus stays PENDING            (= due on delivery)
 *            payment.method = COD
 *   Payment  one record: method COD, provider 'cod', status PENDING
 *            no gateway call, no provider id, no expiry
 *   Stock    reserved at placement (unchanged), COMMITTED at confirmation —
 *            the same point a paid online order commits
 *
 * On collection the payment moves PENDING -> PAID, the order's paymentStatus
 * becomes VERIFIED, and `order.paid` is emitted — so everything that already
 * reacts to a paid order (affiliate commission, the buyer's "payment
 * received") does so then, and not before.
 *
 * -------------------------------------------------------------------------
 * WHO MAY MARK IT PAID
 * -------------------------------------------------------------------------
 * Nobody from the buyer's side. Collection requires PAYMENT_COD_COLLECT, held
 * by sellers (for their own orders only — the order is resolved through the
 * seller's scope, so another seller's order is simply not found) and by
 * administrators. There is no request field anywhere in this file that sets a
 * status, an amount or a method; the server reads all of them from the order.
 *
 * -------------------------------------------------------------------------
 * WHY THE ELIGIBILITY RULES ARE THESE AND NO OTHERS
 * -------------------------------------------------------------------------
 *   retail (B2C) only       wholesale orders carry negotiated commercial
 *                           terms and their own checkout
 *   an administrator on     COD means shipping before being paid; it is a
 *                           decision the platform takes on purpose
 *   optional value ceiling  an administrator's limit on how much can be
 *                           handed over unpaid; no ceiling unless one is set
 *   still awaiting payment  a paid or cancelled order has nothing to choose
 *   no live online attempt  a gateway payment in flight could settle too,
 *                           and the buyer would pay twice
 *
 * No pincode or per-seller rule: nothing in the data model supports one, and
 * a rule without data behind it would be an invented refusal.
 */

export const COD_PROVIDER = 'cod';

/** Online attempts that are still in play, and so rule COD out. */
const LIVE_ONLINE = Object.freeze([PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING]);

/**
 * Where the parcel has left the seller, so cash can have changed hands.
 *
 * Not CONFIRMED or PROCESSING — nothing has been handed over yet. Not the
 * refund, return or dispute states — those are unwinding a sale, and money
 * recorded there would need a decision this file cannot make.
 */
export const COD_COLLECTIBLE = Object.freeze([
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.IN_TRANSIT,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.BUYER_CONFIRMED,
  ORDER_STATUS.COMPLETED,
]);

export const isCod = (order) => order?.payment?.method === PAYMENT_METHOD.COD;

/* ========================================================================== *
 * Eligibility
 * ========================================================================== */

/**
 * Whether this order may be paid in cash on delivery, and if not, why.
 *
 * Every refusal carries a reason a buyer can read. The same function answers
 * the payment page's question and guards the confirmation, so the page can
 * never offer what the server would then refuse — and the server never trusts
 * the page's word that it may.
 *
 * `recoveryBlock` is why the order's online attempts rule out another way to pay
 * (paymentRecovery.service.js). The caller works it out, because it may call the
 * gateway and this function also runs inside a transaction.
 */
export async function eligibility(order, { config, recoveryBlock = null } = {}) {
  const policy = config ?? (await platformSettingsService.codConfig());

  if (!policy.enabled) {
    return { eligible: false, reason: 'Cash on delivery is not available right now.' };
  }
  if (order.channel !== CHANNELS.B2C) {
    return { eligible: false, reason: 'Cash on delivery is only available for retail orders.' };
  }
  if (order.status !== ORDER_STATUS.PAYMENT_PENDING) {
    return { eligible: false, reason: `An order that is ${order.status} cannot switch to cash on delivery.` };
  }
  if ([PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(order.paymentStatus)) {
    return { eligible: false, reason: 'This order has already been paid for.' };
  }
  // The same rule as online payment: a shared order cannot be delivered, so
  // it must not be confirmed for cash either (domain/singleSellerOrder.js).
  if (isSharedRetailOrder(order)) {
    return { eligible: false, reason: SHARED_ORDER_PAYMENT_REASON };
  }
  if (policy.maxOrderAmount !== null && order.totals.grandTotal > policy.maxOrderAmount) {
    return {
      eligible: false,
      reason: 'This order is above the limit for cash on delivery. Please pay online.',
      limit: policy.maxOrderAmount,
    };
  }

  // An online payment that may have gone through: cash would be a second payment.
  if (recoveryBlock) {
    return {
      eligible: false,
      reason: paymentRecovery.PAYMENT_VERIFYING_MESSAGE,
      code: paymentRecovery.RECOVERY_ERROR_CODE.UNRESOLVED,
    };
  }

  const liveOnline = await Payment.exists({
    order: order._id,
    method: { $ne: PAYMENT_METHOD.COD },
    status: { $in: LIVE_ONLINE },
  });
  if (liveOnline) {
    return {
      eligible: false,
      reason: 'An online payment for this order is still open. Cancel it before choosing cash on delivery.',
    };
  }

  return { eligible: true, reason: null };
}

/**
 * The ways this buyer can pay this order, as the server sees them.
 *
 * Online methods are whatever the configured provider accepts; COD is the
 * eligibility above. The page renders this list — it does not decide it.
 */
export async function paymentOptions(orderId, userId) {
  const order = await orderService.getForCustomer(orderId, userId);

  let online = [];
  try {
    const provider = getProvider();
    online = [PAYMENT_METHOD.UPI, PAYMENT_METHOD.CARD].filter((method) => provider.supportsMethod(method));
  } catch {
    // No usable provider: offer no online method rather than one that fails.
    online = [];
  }

  const { paymentRecovery: recovery, cancelBlocked } = await paymentRecovery.viewFor(order);
  const recoveryBlock = cancelBlocked ? recovery.retryBlockReason : null;
  const cod = await eligibility(order, { recoveryBlock });

  return {
    orderId: order._id.toString(),
    amount: order.totals.grandTotal,
    currency: order.currency,
    methods: [
      ...online.map((method) => ({
        method,
        available: !recoveryBlock,
        reason: recoveryBlock ? paymentRecovery.PAYMENT_VERIFYING_MESSAGE : null,
      })),
      { method: PAYMENT_METHOD.COD, available: cod.eligible, reason: cod.reason },
    ],
  };
}

/* ========================================================================== *
 * Confirmation — the buyer chooses COD
 * ========================================================================== */

/**
 * The body of a COD confirmation, inside a transaction the caller holds.
 *
 * Shared by `confirm` (one order) and `confirmForCheckout` (every order of a
 * multi-seller checkout, in ONE transaction, so either all of them are
 * confirmed for cash or none is). Nothing here differs between the two.
 */
async function confirmInSession(owned, { policy, recovery, userId, session }) {
  await paymentRecovery.lockOrder(owned._id, session);
  const order = await Order.findById(owned._id).session(session);
  if (!order) throw ApiError.notFound('Order not found');

  // Already COD and confirmed: a double-click or a retried request.
  if (isCod(order) && order.status === ORDER_STATUS.CONFIRMED) {
    return { order, payment: await Payment.findOne({ order: order._id, method: PAYMENT_METHOD.COD }).session(session), changed: false };
  }

  const verdict = await eligibility(order, {
    config: policy,
    recoveryBlock: recovery?.blockReason ?? null,
  });
  if (!verdict.eligible) {
    throw ApiError.conflict(verdict.reason, verdict.code ? { code: verdict.code } : {});
  }
  if (recovery && !(await paymentRecovery.attemptsUnchanged(order._id, recovery.fingerprint, session))) {
    throw paymentRecovery.cancelBlockedError(paymentRecovery.RETRY_BLOCK_REASON.PAYMENT_UNRESOLVED);
  }

  /**
   * STOCK, THROUGH THE EXISTING INVENTORY OPERATIONS ONLY.
   *
   * Placement held it. If that hold has since lapsed (an online attempt
   * failed, or the reservation expired), it is taken again here exactly as
   * `paymentService.initiate` takes it for an online retry — atomically, so
   * the last unit still goes to one buyer. Then it is COMMITTED: a confirmed
   * order must not have stock that a sweep can quietly give away.
   */
  if (!order.stockReserved || !order.reservationId) {
    const { reservationId } = await inventoryService.reserveForOrder({
      orderId: order._id,
      lines: order.items.map((item) => ({
        product: item.product,
        seller: item.seller,
        quantity: item.quantity,
      })),
      session,
      channel: order.channel,
    });
    order.reservationId = reservationId;
    order.stockReserved = true;
  }
  await inventoryService.commitReservation({ reservationId: order.reservationId, session });

  const [payment] = await Payment.create(
    [
      {
        order: order._id,
        customer: order.user,
        sellers: order.sellers,
        amount: order.totals.grandTotal,
        currency: order.currency,
        provider: COD_PROVIDER,
        method: PAYMENT_METHOD.COD,
        status: PAYMENT_TXN_STATUS.PENDING,
        statusHistory: [
          {
            status: PAYMENT_TXN_STATUS.PENDING,
            source: 'SYSTEM',
            note: 'Cash on delivery — due when the order is delivered',
          },
        ],
        // One COD record per order, by construction: the unique
        // { order, idempotencyKey } index refuses a second.
        idempotencyKey: `cod:${order._id.toString()}`,
        attempt: (await Payment.countDocuments({ order: order._id }).session(session)) + 1,
        // Deliberately none: nothing about a cash payment lapses on a timer,
        // and the attempt-expiry sweep must never fail one.
        expiresAt: null,
      },
    ],
    { session },
  );

  orderStateMachine.assertTransition(order.status, ORDER_STATUS.CONFIRMED);
  order.status = ORDER_STATUS.CONFIRMED;
  order.statusHistory.push({
    status: ORDER_STATUS.CONFIRMED,
    at: new Date(),
    by: userId,
    note: 'Confirmed for cash on delivery',
  });
  order.paymentStatus = PAYMENT_STATUS.PENDING;
  order.payment.paymentId = payment._id;
  order.payment.provider = COD_PROVIDER;
  order.payment.method = PAYMENT_METHOD.COD;
  await order.save({ session });

  return { order, payment, changed: true };
}

/**
 * Accept an order for cash on delivery.
 *
 * One transaction: eligibility re-checked inside it, stock committed, the COD
 * payment written, the order confirmed. If any step fails, none of it happened
 * and the order is still waiting to be paid online.
 *
 * NO GATEWAY IS CALLED. The payment record exists so the order has an honest
 * "due" entry to settle against later — not because a provider was asked.
 */
export async function confirm(orderId, userId, { req } = {}) {
  // Ownership first, outside the transaction: another buyer's order is a 404.
  const owned = await orderService.getForCustomer(orderId, userId);
  const policy = await platformSettingsService.codConfig({ fresh: true });
  // Outside the transaction: this may call the gateway. Re-checked inside it.
  const recovery = isCod(owned) ? null : await paymentRecovery.assessAttempts(owned);

  const result = await withTransaction(
    (session) => confirmInSession(owned, { policy, recovery, userId, session }),
    { label: 'cod.confirm' },
  );

  if (result.changed) {
    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
      resourceType: 'Order',
      resourceId: result.order._id,
      before: { status: ORDER_STATUS.PAYMENT_PENDING },
      after: { status: ORDER_STATUS.CONFIRMED, paymentMethod: PAYMENT_METHOD.COD },
      message: `Order ${result.order.orderNumber} confirmed for cash on delivery`,
    }).catch(() => {});

    // After the commit. Tells the seller work has arrived; does NOT say paid.
    await emit(DOMAIN_EVENTS.ORDER_COD_CONFIRMED, { orderId: result.order._id });
  }

  return result;
}

/* ========================================================================== *
 * A multi-seller checkout, for cash on delivery
 * ========================================================================== */

/** The orders of a checkout that still wait for the buyer to choose how to pay. */
function awaitingChoice(orders) {
  return orders.filter(
    (order) =>
      order.status === ORDER_STATUS.PAYMENT_PENDING
      && ![PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED].includes(order.paymentStatus)
      && !isCod(order),
  );
}

/**
 * Whether a multi-seller checkout may be paid in cash on delivery.
 *
 * EVERY ORDER BY THE SAME RULES AS ONE (`eligibility`), and one more: the
 * administrator's ceiling (`maxOrderAmount`) is about how much the platform
 * hands over unpaid to ONE buyer at once, so it is applied to the checkout's
 * combined total too. Without that, a basket over the limit would pass simply
 * because it holds several sellers' goods — a change of policy nobody decided.
 */
export async function checkoutEligibility(orders, { config, recoveryBlocks = new Map() } = {}) {
  const policy = config ?? (await platformSettingsService.codConfig());
  const awaiting = awaitingChoice(orders);
  if (awaiting.length === 0) {
    return { eligible: false, reason: 'This checkout has nothing left to pay.' };
  }

  const combined = awaiting.reduce((sum, order) => sum + order.totals.grandTotal, 0);
  if (policy.enabled && policy.maxOrderAmount !== null && combined > policy.maxOrderAmount) {
    return {
      eligible: false,
      reason: 'This checkout is above the limit for cash on delivery. Please pay online.',
      limit: policy.maxOrderAmount,
    };
  }

  for (const order of awaiting) {
    // eslint-disable-next-line no-await-in-loop
    const verdict = await eligibility(order, {
      config: policy,
      recoveryBlock: recoveryBlocks.get(String(order._id)) ?? null,
    });
    if (!verdict.eligible) return verdict;
  }
  return { eligible: true, reason: null };
}

/**
 * Accept every order of a multi-seller checkout still awaiting payment for
 * cash on delivery — in ONE transaction, so either all are confirmed or none
 * is, and the buyer is never left with half a checkout on cash and half
 * waiting for a payment they did not mean to make.
 *
 * Each order is confirmed exactly as `confirm` confirms one: its own COD
 * payment record for its own amount, collected later by its own seller.
 *
 * @param {object[]} orders  The checkout's orders, read by the caller after it
 *                           checked the checkout is this buyer's.
 */
export async function confirmForCheckout(orders, userId, { req } = {}) {
  const policy = await platformSettingsService.codConfig({ fresh: true });
  const awaiting = awaitingChoice(orders);
  if (awaiting.length === 0) {
    const allCod = orders.every((order) => isCod(order));
    if (allCod) return { orders, changed: false };
    throw ApiError.conflict('This checkout has nothing left to pay.');
  }

  // Outside the transaction: this may call the gateway. Re-checked inside it.
  const recoveries = new Map();
  for (const order of awaiting) {
    // eslint-disable-next-line no-await-in-loop
    recoveries.set(String(order._id), await paymentRecovery.assessAttempts(order));
  }

  const combined = awaiting.reduce((sum, order) => sum + order.totals.grandTotal, 0);
  if (policy.enabled && policy.maxOrderAmount !== null && combined > policy.maxOrderAmount) {
    throw ApiError.conflict('This checkout is above the limit for cash on delivery. Please pay online.');
  }

  // A fixed lock order, so two requests for the same checkout queue rather than collide.
  const sorted = [...awaiting].sort((a, b) => String(a._id).localeCompare(String(b._id)));
  const results = await withTransaction(async (session) => {
    const confirmed = [];
    for (const owned of sorted) {
      // eslint-disable-next-line no-await-in-loop
      confirmed.push(
        await confirmInSession(owned, {
          policy,
          recovery: recoveries.get(String(owned._id)),
          userId,
          session,
        }),
      );
    }
    return confirmed;
  }, { label: 'cod.confirmForCheckout' });

  for (const result of results) {
    if (!result.changed) continue;
    // eslint-disable-next-line no-await-in-loop
    await recordAudit({
      req,
      actor: userId,
      action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
      resourceType: 'Order',
      resourceId: result.order._id,
      before: { status: ORDER_STATUS.PAYMENT_PENDING },
      after: { status: ORDER_STATUS.CONFIRMED, paymentMethod: PAYMENT_METHOD.COD },
      message: `Order ${result.order.orderNumber} confirmed for cash on delivery`,
    }).catch(() => {});
    // After the commit. Tells each seller their work has arrived; does NOT say paid.
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.ORDER_COD_CONFIRMED, { orderId: result.order._id });
  }

  return { orders: results.map((result) => result.order), changed: results.some((result) => result.changed) };
}

/* ========================================================================== *
 * Collection — the cash has been received
 * ========================================================================== */

/**
 * Record that a COD order's cash was collected. The only way it becomes PAID.
 *
 * @param {string} orderId
 * @param {object} actor
 * @param {string} actor.actorId     the user recording it
 * @param {string} [actor.sellerId]  set for a seller: the order is resolved in
 *                                   their scope, so another seller's is a 404
 */
export async function collect(orderId, { actorId, sellerId = null, req } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  const scoped = sellerId
    ? await fulfillmentService.getForSeller(orderId, sellerId)
    : await Order.findById(orderId);
  if (!scoped) throw ApiError.notFound('Order not found');

  if (!isCod(scoped)) {
    throw ApiError.conflict('This order is not cash on delivery. Its payment is settled by the payment provider.');
  }
  if (scoped.paymentStatus === PAYMENT_STATUS.VERIFIED || scoped.payment?.collectedAt) {
    throw ApiError.conflict('The cash for this order has already been recorded as collected.');
  }
  if (!COD_COLLECTIBLE.includes(scoped.status)) {
    throw ApiError.conflict(
      `Cash can be recorded once the order has been dispatched. This order is ${scoped.status}.`,
    );
  }

  /**
   * ONE SELLER CANNOT HOLD ANOTHER SELLER'S PROCEEDS.
   *
   * A seller recording cash says "I have the money". On an order with goods
   * from several sellers that money would include other sellers' sales, and
   * the settlement ledger has no way to move a sale's proceeds from one seller
   * to another — so it would either double-credit or lose them. The platform
   * can record it instead (it then holds the cash and settles each seller as
   * usual); the seller cannot.
   */
  if (sellerId && (scoped.sellers?.length ?? 0) > 1) {
    throw ApiError.conflict(
      'This order has goods from more than one seller, so its cash is recorded by the platform, not by a single seller.',
    );
  }

  // Who ends up holding the cash decides how the sale settles (see Order.payment.cashHeldBy).
  const cashHeldBy = sellerId ? 'SELLER' : 'PLATFORM';

  const collectedAt = new Date();

  const applied = await withTransaction(async (session) => {
    const payment = await Payment.findOne({
      order: scoped._id,
      method: PAYMENT_METHOD.COD,
    }).session(session);
    if (!payment) throw ApiError.conflict('This order has no cash-on-delivery payment to collect.');

    // A concurrent collection may have committed between the checks above and
    // this read (the loser's transaction re-runs and sees PAID). Say so plainly,
    // before the state machine refuses PAID -> PAID with a generic error.
    if (payment.status === PAYMENT_TXN_STATUS.PAID) {
      throw ApiError.conflict('The cash for this order has already been recorded as collected.');
    }

    paymentStateMachine.assertTransition(payment.status, PAYMENT_TXN_STATUS.PAID);

    /**
     * EXACTLY ONCE, decided by the database.
     *
     * The update only matches a payment that is still PENDING. Two people
     * pressing "Cash collected" at the same moment both reach here; one update
     * matches, the other finds nothing and is refused. Checking the status in
     * JavaScript first would leave that window open.
     */
    const claim = await Payment.updateOne(
      { _id: payment._id, status: PAYMENT_TXN_STATUS.PENDING, method: PAYMENT_METHOD.COD },
      {
        $set: {
          status: PAYMENT_TXN_STATUS.PAID,
          paidAt: collectedAt,
          'verification.verifiedAt': collectedAt,
          'verification.verifiedVia': 'COD_COLLECTION',
        },
        $push: {
          statusHistory: {
            status: PAYMENT_TXN_STATUS.PAID,
            at: collectedAt,
            source: sellerId ? 'SELLER' : 'ADMIN',
            note: 'Cash collected on delivery',
          },
        },
      },
      { session },
    );
    if (claim.matchedCount === 0) {
      throw ApiError.conflict('The cash for this order has already been recorded as collected.');
    }

    await Order.updateOne(
      { _id: scoped._id },
      {
        $set: {
          paymentStatus: PAYMENT_STATUS.VERIFIED,
          'payment.verifiedAt': collectedAt,
          'payment.collectedAt': collectedAt,
          'payment.collectedBy': actorId ?? null,
          'payment.cashHeldBy': cashHeldBy,
        },
      },
      { session },
    );

    return { paymentId: payment._id };
  }, { label: 'cod.collect' });

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId ?? null,
    action: AUDIT_ACTIONS.PAYMENT_VERIFIED,
    resourceType: 'Payment',
    resourceId: applied.paymentId,
    message: `Cash collected for order ${scoped.orderNumber}`,
    after: {
      status: PAYMENT_TXN_STATUS.PAID,
      via: 'COD_COLLECTION',
      by: sellerId ? 'SELLER' : 'ADMIN',
      cashHeldBy,
    },
  }).catch(() => {});

  // After the commit, the same event an online payment raises: commission and
  // the buyer's "payment received" follow from it, exactly once.
  await emit(ORDER_EVENTS.PAID, { orderId: scoped._id, paymentId: applied.paymentId });

  /**
   * SETTLEMENT, THROUGH THE EXISTING PIPELINE.
   *
   * `recordEarningsForOrder` credits sellers only for a DELIVERED order with a
   * PAID payment behind it. COD is usually delivered BEFORE the cash is
   * recorded, so the delivery event ran, found no paid payment and credited
   * nobody — correctly. Now there is one, so it is asked again. Idempotent: a
   * second call creates nothing. If the order is not delivered yet, it answers
   * NOT_DELIVERED and the delivery event will settle it when it comes.
   */
  let settlement = null;
  try {
    settlement = await settlementService.recordEarningsForOrder(scoped._id, { req, sourceEvent: 'cod.collected' });
  } catch (error) {
    logger.error('Settlement after COD collection failed', { orderId: scoped._id.toString(), message: error.message });
  }

  const fresh = await Order.findById(scoped._id);
  return { order: fresh, paymentId: applied.paymentId.toString(), settlement };
}

/**
 * Record that the buyer's cash has actually been handed back.
 *
 * The other half of a COD refund. Cancelling or resolving a dispute writes the
 * refund down as OWED (`paymentService.recordCashRefundDue`); this is somebody
 * stating they have physically returned the notes, which is the only thing that
 * can truthfully complete it.
 *
 * WHO MAY SAY IT: whoever is holding the money. A seller may confirm only an
 * order whose cash they collected — `cashHeldBy === 'SELLER'` — and the scoped
 * read already refuses another seller's order entirely. An administrator may
 * confirm either, because the platform oversees both and holds the cash itself
 * on every multi-seller order.
 */
export async function confirmRefund(orderId, { actorId, sellerId = null, req } = {}) {
  if (!mongoose.isValidObjectId(orderId)) throw ApiError.notFound('Order not found');

  const scoped = sellerId
    ? await fulfillmentService.getForSeller(orderId, sellerId)
    : await Order.findById(orderId);
  if (!scoped) throw ApiError.notFound('Order not found');

  if (!isCod(scoped)) {
    throw ApiError.conflict(
      'This order is not cash on delivery. Its refund is settled by the payment provider.',
    );
  }

  if (sellerId && scoped.payment?.cashHeldBy !== 'SELLER') {
    throw ApiError.conflict(
      'The platform is holding this order’s cash, so the platform records its return.',
    );
  }

  const payment = await Payment.findOne({ order: scoped._id, method: PAYMENT_METHOD.COD });
  if (!payment) throw ApiError.conflict('This order has no cash-on-delivery payment.');

  const result = await paymentService.confirmCashRefund({
    paymentId: payment._id,
    actorId,
    source: sellerId ? 'SELLER' : 'ADMIN',
    req,
  });

  if (!result.confirmed) {
    throw ApiError.conflict('This order has no cash refund waiting to be returned.');
  }

  const fresh = await Order.findById(scoped._id);
  return { order: fresh, refund: result };
}

export const cashOnDeliveryService = Object.freeze({
  checkoutEligibility,
  confirmForCheckout,
  eligibility,
  paymentOptions,
  confirm,
  collect,
  confirmRefund,
  isCod,
  COD_PROVIDER,
  COD_COLLECTIBLE,
});

export default cashOnDeliveryService;
