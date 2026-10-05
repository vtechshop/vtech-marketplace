import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import Referral from '../models/Referral.js';
import SettlementLedgerEntry from '../models/SettlementLedgerEntry.js';
import commissionService from '../services/commission.service.js';
import settlementService from '../services/settlement.service.js';
import logger from '../config/logger.js';
import env from '../config/env.js';
import { ORDER_STATUS, PAYMENT_STATUS, REFERRAL_STATUS } from '../constants/status.js';

/**
 * ==========================================================================
 *  MONEY RECONCILIATION — what a lost order event should have done
 * ==========================================================================
 *
 * Affiliate commission and seller settlement are written by subscribers to
 * `order.paid`, `order.delivered`, `order.cancelled` and `order.refunded`. Those
 * events are in-process and fire AFTER the order's own transaction commits
 * (domain/events.js), so one can be lost: the process dies between the commit
 * and the emit, or a handler throws and the emitter — correctly — swallows it.
 * The order is then paid, delivered or refunded, and the money that should
 * follow from that never moves.
 *
 * The subscribers were written for exactly this: every function they call is
 * idempotent and reads only the order. What was missing was anything that
 * called them a second time. This is that.
 *
 * IT ADDS NO MONEY RULE. Whether a commission is due, what an order earned its
 * sellers and how much a refund takes back are decided where they always were,
 * in `commission.service.js` and `settlement.service.js`. This file decides
 * only WHICH of those to ask, from the state of the order, and asks in an order
 * that leaves the right final position:
 *
 *   1. the commission exists               (the payment is verified)
 *   2. the commission is approved          (the goods arrived)
 *   3. the sellers' earnings are recorded  (the goods arrived)
 *   4. the commission is reversed          (cancelled, or money went back)
 *   5. the settlement is reversed          (cancelled, or money went back)
 *
 * Reversal comes last on purpose. A refund whose event arrived before the
 * earnings existed found nothing to reverse; run after them, it does.
 *
 * SAFE TO RUN AGAIN, CONCURRENTLY, AND ALONGSIDE THE LIVE HANDLERS. Nothing
 * here guards against a duplicate: the unique index on a commission's order,
 * the unique reference key on every ledger entry and the conditional updates in
 * the services do, exactly as they do for a replayed event.
 *
 * WHAT IT WILL NOT DO. If a service refuses — the referral that would have
 * earned a commission has since expired, or an order has moved past DELIVERED
 * and can no longer be settled — that refusal stands. The order is reported as
 * unrepaired, by id, and nothing is invented in its place.
 *
 * BOUNDED. Orders created inside the look-back window, a batch at a time, in
 * creation order — the one order index every deployment already has. Each run
 * takes the batch after the last one and starts again at the end, so the whole
 * window is covered over several runs rather than scanned in one. Where the
 * last run stopped is kept in memory: it only decides which orders are looked
 * at next, never whether a write is correct.
 */

export const DEFAULT_LIMIT = 100;
export const DEFAULT_LOOKBACK_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Money has been taken for these. An order still awaiting payment owes nobody anything. */
const PAID_STATES = [PAYMENT_STATUS.VERIFIED, PAYMENT_STATUS.REFUNDED, PAYMENT_STATUS.SETTLED];

/** The goods arrived. Delivery, and the two states that only follow it. */
const DELIVERED_OR_LATER = [ORDER_STATUS.DELIVERED, ORDER_STATUS.BUYER_CONFIRMED, ORDER_STATUS.COMPLETED];

/** Where the previous run stopped. See the note on bounds above. */
let position = null;

/** Test isolation, and a restart: begin again from the start of the window. */
export function __resetPosition() {
  position = null;
}

/**
 * A commission the service declined to create, where a referral DID cover the
 * order when it was placed and has lapsed since. That is a commission the lost
 * event cost somebody — and not one this may hand back, because whether a
 * lapsed referral still earns is the commission rules' to say.
 */
async function lapsedReferralFor(order) {
  const placedAt = order.placedAt ?? order.createdAt;
  return Referral.exists({
    customer: order.user,
    status: { $in: [REFERRAL_STATUS.EXPIRED, REFERRAL_STATUS.SUPERSEDED] },
    attributedAt: { $lte: placedAt },
    expiresAt: { $gt: placedAt },
  });
}

/**
 * Bring one order's money into line with its state.
 *
 * Each step is tried on its own: a commission that cannot be written must not
 * stop a seller being credited. Never throws.
 *
 * @returns {{ repaired: string[], unrepaired: string[], failed: string[] }}
 */
export async function reconcileOrder(order) {
  const repaired = [];
  const unrepaired = [];
  const failed = [];
  const orderId = order._id;

  const step = async (name, run) => {
    try {
      return await run();
    } catch (error) {
      failed.push(name);
      // The message only: a database error can carry a connection string.
      logger.error('Money reconciliation step failed', {
        orderId: String(orderId),
        step: name,
        message: error?.message ?? String(error),
      });
      return null;
    }
  };

  const cancelled = order.status === ORDER_STATUS.CANCELLED;
  const delivered = DELIVERED_OR_LATER.includes(order.status);

  // 1 · The commission. Not for a cancelled order: it would be created only to
  //     be reversed in full two steps down.
  if (order.paymentStatus === PAYMENT_STATUS.VERIFIED && !cancelled) {
    const ensured = await step('commission.ensure', () => commissionService.ensureForOrder(orderId));
    if (ensured?.created) repaired.push('commission.created');
    if (ensured?.reason === 'NOT_ATTRIBUTED') {
      const lapsed = await step('commission.ensure', () => lapsedReferralFor(order));
      if (lapsed) unrepaired.push('commission.referral_lapsed');
    }
  }

  if (delivered) {
    // 2 · Delivery approves it.
    const approved = await step('commission.approve', () => commissionService.approveForOrder(orderId));
    if (approved?.changed) repaired.push('commission.approved');

    // 3 · And earns the sellers their share.
    const earned = await step('settlement.earnings', () =>
      settlementService.recordEarningsForOrder(orderId, { sourceEvent: 'reconciliation' }),
    );
    if (earned?.created) repaired.push('settlement.recorded');
    if (earned?.reason === 'NOT_DELIVERED') {
      // Past DELIVERED, where settlement no longer accepts it. Only a problem
      // if nothing was ever recorded.
      const settled = await step('settlement.earnings', () => SettlementLedgerEntry.exists({ order: orderId }));
      if (settled === null && !failed.includes('settlement.earnings')) {
        unrepaired.push('settlement.past_delivery');
      }
    }
  }

  // 4, 5 · What came back. In full for a cancellation; otherwise in proportion
  //        to what was refunded — which the services read for themselves.
  const refunded =
    !cancelled &&
    ((order.refundedAmount ?? 0) > 0 ||
      order.paymentStatus === PAYMENT_STATUS.REFUNDED ||
      Boolean(await step('refund.lookup', () => Payment.exists({ order: orderId, refundedAmount: { $gt: 0 } }))));

  if (cancelled || refunded) {
    const options = cancelled ? { full: true, reason: 'Order cancelled' } : { reason: 'Order refunded' };

    const commission = await step('commission.reverse', () => commissionService.reverseForOrder(orderId, options));
    if (commission?.changed) repaired.push('commission.reversed');

    const settlement = await step('settlement.reverse', () =>
      settlementService.reverseForOrder(orderId, { ...options, sourceEvent: 'reconciliation' }),
    );
    if (settlement?.changed) repaired.push('settlement.reversed');
  }

  return { repaired, unrepaired, failed: [...new Set(failed)] };
}

/**
 * One bounded pass.
 *
 * @param {object}  [options]
 * @param {number}  [options.limit]         orders examined this run
 * @param {number}  [options.lookbackDays]  how far back an order may have been created
 * @param {Date}    [options.now]
 * @param {object|null} [options.after]     `{ createdAt, _id }` to start after; defaults to
 *                                          where the previous run stopped
 */
export async function runMoneyReconciliation({
  limit = env.MONEY_RECONCILIATION_BATCH_SIZE ?? DEFAULT_LIMIT,
  lookbackDays = env.MONEY_RECONCILIATION_LOOKBACK_DAYS ?? DEFAULT_LOOKBACK_DAYS,
  now = new Date(),
  after,
} = {}) {
  const since = new Date(now.getTime() - lookbackDays * DAY_MS);
  const from = after === undefined ? position : after;

  const filter = {
    createdAt: { $gte: since },
    $or: [{ paymentStatus: { $in: PAID_STATES } }, { status: ORDER_STATUS.CANCELLED }],
  };
  // Only a position still inside the window is worth resuming from.
  if (from && from.createdAt >= since) {
    filter.$and = [
      { $or: [{ createdAt: { $gt: from.createdAt } }, { createdAt: from.createdAt, _id: { $gt: from._id } }] },
    ];
  }

  const orders = await Order.find(filter)
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit)
    .select('_id user status paymentStatus refundedAmount placedAt createdAt orderNumber')
    .lean();

  const summary = {
    examined: orders.length,
    repaired: 0,
    skipped: 0,
    unrepaired: 0,
    failed: 0,
    repairs: {},
    unrepairedOrders: [],
    failedOrders: [],
  };

  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await reconcileOrder(order);

    for (const repair of outcome.repaired) summary.repairs[repair] = (summary.repairs[repair] ?? 0) + 1;

    if (outcome.failed.length > 0) {
      summary.failed += 1;
      summary.failedOrders.push({ orderId: String(order._id), steps: outcome.failed });
    }
    if (outcome.unrepaired.length > 0) {
      summary.unrepaired += 1;
      summary.unrepairedOrders.push({ orderId: String(order._id), reasons: outcome.unrepaired });
      logger.warn('Money reconciliation could not repair an order', {
        orderId: String(order._id),
        reasons: outcome.unrepaired,
      });
    }
    if (outcome.repaired.length > 0) summary.repaired += 1;
    if (outcome.repaired.length === 0 && outcome.failed.length === 0 && outcome.unrepaired.length === 0) {
      summary.skipped += 1;
    }
  }

  // A short batch reached the end of the window: the next run starts over.
  const last = orders[orders.length - 1];
  const next = orders.length < limit || !last ? null : { createdAt: last.createdAt, _id: last._id };
  if (after === undefined) position = next;

  return { ...summary, next };
}

/** Whether a run is worth a log line: it changed something, or could not. */
export const isInteresting = (result) =>
  (result?.repaired ?? 0) > 0 || (result?.failed ?? 0) > 0 || (result?.unrepaired ?? 0) > 0;

export default runMoneyReconciliation;
