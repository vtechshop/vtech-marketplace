import mongoose from 'mongoose';
import Commission from '../models/Commission.js';
import Referral from '../models/Referral.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import ApiError from '../utils/ApiError.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import env from '../config/env.js';
import affiliateService from './affiliate.service.js';
import { createStateMachine } from '../utils/stateMachine.js';
import { withTransaction } from '../utils/withTransaction.js';
import { applyRate, assertMinor } from '../utils/money.js';
import {
  AFFILIATE_STATUS,
  CHANNELS,
  COMMISSION_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  REFERRAL_STATUS,
} from '../constants/status.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

/**
 * ==========================================================================
 *  COMMISSION CORE SERVICE — Person 2 (docs/MODULE_OWNERSHIP.md)
 * ==========================================================================
 *
 * Turns an attributed order into money owed, and takes it back when the order
 * comes apart. Subscribed to the order event seam
 * (`domain/orderEvents.js`) rather than called from payment or fulfilment code,
 * so the commercial path has no idea this exists.
 *
 * -------------------------------------------------------------------------
 * WHEN A COMMISSION IS EARNED, AND WHEN IT IS SAFE
 * -------------------------------------------------------------------------
 *   order PAID       -> commission CREATED as PENDING
 *   order DELIVERED  -> APPROVED   (the sale is real)
 *   + hold days      -> PAYABLE    (the return window closed)
 *   Phase K          -> PAID
 *
 * Nothing becomes payable at order creation, and nothing becomes payable at
 * delivery either. The gap between APPROVED and PAYABLE is the return window,
 * and it exists because paying commission on goods that come back is how an
 * affiliate programme funds returns fraud.
 *
 * -------------------------------------------------------------------------
 * THE BASIS: GOODS ONLY
 * -------------------------------------------------------------------------
 * Commission is calculated on the order SUBTOTAL — not tax, which the
 * marketplace collects and remits to the government and never keeps, and not
 * delivery, which pays a courier. Paying a percentage of either would mean
 * paying out a share of money the business never earned.
 *
 * -------------------------------------------------------------------------
 * ROUNDING
 * -------------------------------------------------------------------------
 * `applyRate(basis, rateBasisPoints)` — integer paise in, integer paise out,
 * HALF_UP at the half-paise. There is no float anywhere in this file: no
 * `parseFloat`, no `toFixed`, no division that is not integer-bounded.
 *
 * A partial reversal computes the refunded FRACTION in basis points first
 * (`refunded * 10000 / grandTotal`, bounded well inside a safe integer) and
 * applies it to the commission. Multiplying the commission by the refund and
 * then dividing would overflow `Number.MAX_SAFE_INTEGER` on a large order.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY
 * -------------------------------------------------------------------------
 * `ensureForOrder` is safe to call any number of times, from anywhere. The
 * unique index on `Commission.order` is the guarantee — not the `findOne`
 * above it, which two concurrent callers would both pass. That property is why
 * the same function serves as both the event handler and the recovery sweep:
 * a lost event costs nothing, because the commission is derivable from the
 * order alone.
 */

/* ========================================================================== *
 * State machine
 * ========================================================================== */

/**
 * Note the absence of PAID -> anything. Once Phase K has settled a commission,
 * correcting it is a compensating entry against the ledger, never a status
 * flip on a row somebody has already been paid against.
 */
export const commissionStateMachine = createStateMachine('Commission', {
  [COMMISSION_STATUS.PENDING]: [
    COMMISSION_STATUS.APPROVED,
    COMMISSION_STATUS.REVERSED,
    COMMISSION_STATUS.CANCELLED,
  ],
  [COMMISSION_STATUS.APPROVED]: [
    COMMISSION_STATUS.PAYABLE,
    COMMISSION_STATUS.REVERSED,
    COMMISSION_STATUS.CANCELLED,
  ],
  [COMMISSION_STATUS.PAYABLE]: [COMMISSION_STATUS.PAID, COMMISSION_STATUS.REVERSED],
  [COMMISSION_STATUS.PAID]: [],
  [COMMISSION_STATUS.REVERSED]: [],
  [COMMISSION_STATUS.CANCELLED]: [],
});

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

/**
 * The rate that applies to this affiliate on this channel.
 *
 * Read from the profile, or the platform default. NEVER from a request —
 * there is no endpoint anywhere that accepts a rate from a client.
 */
export function resolveRate(profile, channel) {
  if (channel === CHANNELS.B2B && Number.isInteger(profile.b2bCommissionRateBasisPoints)) {
    return profile.b2bCommissionRateBasisPoints;
  }
  if (Number.isInteger(profile.commissionRateBasisPoints)) {
    return profile.commissionRateBasisPoints;
  }
  return env.AFFILIATE_DEFAULT_RATE_BASIS_POINTS;
}

/**
 * Compute the commission for a basis and a rate.
 *
 * Exported so the tests can assert the arithmetic directly rather than only
 * through an order. Guards, in order of how badly each would hurt:
 *
 *   - a rate above 100% would pay out more than the sale was worth
 *   - a negative basis or rate would be a negative commission, i.e. a debt
 *     invented from a sale
 *   - the result is capped at the basis, which no valid rate can exceed but
 *     which costs nothing to assert and would catch a future rate bug
 */
export function calculate(basisAmount, rateBasisPoints) {
  assertMinor(basisAmount, 'commission basis');

  if (!Number.isInteger(rateBasisPoints) || rateBasisPoints < 0 || rateBasisPoints > 10_000) {
    throw ApiError.internal(`Invalid commission rate: ${rateBasisPoints}`);
  }

  const amount = applyRate(basisAmount, rateBasisPoints);

  if (amount < 0) throw ApiError.internal('Commission cannot be negative');
  if (amount > basisAmount) throw ApiError.internal('Commission cannot exceed the eligible amount');

  return amount;
}

/** The commissionable part of an order: goods, not tax, not delivery. */
function basisFor(order) {
  return order.totals.subtotal;
}

/* ========================================================================== *
 * H8, H9, H12 — creation
 * ========================================================================== */

/**
 * Create the commission for an order, if one is due.
 *
 * THE ONE ENTRY POINT, and it is idempotent. Called by the `order.paid` event
 * handler and usable as a reconciliation sweep for orders whose event was lost.
 *
 * Returns `{ created, commission, reason }` rather than throwing when no
 * commission is due — "this order had no referral" is the normal case, not an
 * error, and an event handler that threw on the common path would fill the log
 * with noise nobody reads.
 */
export async function ensureForOrder(orderId, { req } = {}) {
  if (!mongoose.isValidObjectId(orderId)) return { created: false, reason: 'INVALID_ORDER' };

  // Cheap idempotent exit. The unique index is the guarantee; this just avoids
  // the work when the answer is already known.
  const existing = await Commission.findOne({ order: orderId });
  if (existing) return { created: false, commission: existing, reason: 'ALREADY_EXISTS' };

  const order = await Order.findById(orderId);
  if (!order) return { created: false, reason: 'ORDER_NOT_FOUND' };

  // H8: paid, not merely created. A commission on an unpaid order is a
  // liability against money that never arrived.
  if (order.paymentStatus !== PAYMENT_STATUS.VERIFIED) {
    return { created: false, reason: 'NOT_PAID' };
  }

  /**
   * LOCKED AT PAYMENT. The payment that settled this order carries the
   * commission decided when it was opened (`Payment.affiliateCommission`, by
   * `lockForPayment`): that figure and that affiliate are the commission, and
   * nothing that changed since — the rate, the affiliate's status, the
   * referral — is consulted again. For a Cashfree Easy Split payment it is also
   * exactly the amount the split kept back from the vendors.
   *
   * A payment opened before the lock existed (or a cash-on-delivery order,
   * whose payment is recorded at collection) has no lock, and is decided now,
   * at payment, by the same rules.
   */
  const settling = await settlingPaymentFor(order);
  let referral;
  let profile;
  let rateBasisPoints;
  let basisAmount;
  let amount;

  if (settling?.affiliateLockedAt) {
    const locked = settling.affiliateCommission;
    if (!locked || !(locked.amount > 0)) return { created: false, reason: 'NOT_ATTRIBUTED_AT_PAYMENT' };
    [referral, profile] = await Promise.all([
      Referral.findById(locked.referral),
      AffiliateProfile.findById(locked.affiliate),
    ]);
    if (!profile || !referral) return { created: false, reason: 'LOCKED_AFFILIATE_MISSING' };
    ({ rateBasisPoints, basisAmount, amount } = locked);
  } else {
    const due = await commissionDueFor(order);
    if (!due.due) return { created: false, reason: due.reason };
    ({ referral, profile, rateBasisPoints, basisAmount, amount } = due);
  }

  let commission;
  try {
    commission = await withTransaction(async (session) => {
      const [created] = await Commission.create(
        [
          {
            affiliate: profile._id,
            order: order._id,
            orderNumber: order.orderNumber,
            channel: order.channel,
            referral: referral._id,
            basisAmount,
            rateBasisPoints,
            amount,
            currency: order.currency,
            status: COMMISSION_STATUS.PENDING,
            statusHistory: [
              {
                status: COMMISSION_STATUS.PENDING,
                at: new Date(),
                note: `Order ${order.orderNumber} paid`,
              },
            ],
          },
        ],
        { session },
      );

      // The referral converted. Conditional on it still being ACTIVE so a
      // second event cannot re-convert it.
      await Referral.updateOne(
        { _id: referral._id, status: REFERRAL_STATUS.ACTIVE },
        {
          $set: {
            status: REFERRAL_STATUS.CONVERTED,
            convertedOrder: order._id,
            convertedAt: new Date(),
          },
        },
        { session },
      );

      return created;
    }, { label: 'commission.create' });
  } catch (error) {
    // Lost a concurrent race on the unique index. The winner's commission is
    // the right answer — this is exactly what the index exists for.
    if (error?.code === 11000) {
      const winner = await Commission.findOne({ order: orderId });
      return { created: false, commission: winner, reason: 'ALREADY_EXISTS' };
    }
    throw error;
  }

  await affiliateService.recomputeStats(profile._id).catch(() => {});

  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.COMMISSION_CREATED,
    resourceType: 'Commission',
    resourceId: commission._id,
    message: `Commission on ${order.orderNumber} at ${rateBasisPoints} bp`,
    // The figures and the affiliate. Never the customer.
    after: { affiliateId: profile._id.toString(), basisAmount, rateBasisPoints, amount },
  }).catch(() => {});

  return { created: true, commission };
}

/**
 * Which affiliate, if any, gets this order.
 *
 * Prefers a referral that has ALREADY converted this exact order — that is the
 * idempotent path, where an event is being replayed. Otherwise the customer's
 * live attribution.
 *
 * The window is re-checked here rather than trusted from the status: a referral
 * whose `expiresAt` has passed but which the sweep has not reached yet must not
 * attribute an order. Housekeeping is not the rule.
 */
async function activeAttributionForOrder(order) {
  const converted = await Referral.findOne({ convertedOrder: order._id });
  if (converted) {
    const profile = await AffiliateProfile.findById(converted.affiliate);
    return profile ? { referral: converted, profile } : null;
  }

  const referral = await Referral.findOne({
    customer: order.user,
    status: REFERRAL_STATUS.ACTIVE,
    expiresAt: { $gt: order.placedAt ?? order.createdAt },
  });
  if (!referral) return null;

  const profile = await AffiliateProfile.findById(referral.affiliate);
  if (!profile || profile.status !== AFFILIATE_STATUS.ACTIVE) return null;

  return { referral, profile };
}

/**
 * Whether an order earns an affiliate commission, and how much — every rule
 * `ensureForOrder` applies except "the order is paid".
 *
 * Shared with the Cashfree Easy Split plan, which must know the commission
 * BEFORE the payment (it is deducted from the vendors' shares), so the two
 * can never disagree about the attribution, the channel, self-referral, the
 * rate or the basis.
 *
 * @returns {Promise<{due: false, reason: string}
 *   | {due: true, referral, profile, rateBasisPoints, basisAmount, amount}>}
 */
export async function commissionDueFor(order) {
  const attribution = await activeAttributionForOrder(order);
  if (!attribution) return { due: false, reason: 'NOT_ATTRIBUTED' };

  const { referral, profile } = attribution;

  // H19: wholesale commission is opt-in per affiliate.
  if (!profile.eligibleChannels.includes(order.channel)) {
    return { due: false, reason: 'CHANNEL_NOT_ELIGIBLE' };
  }

  // H23: SELF-REFERRAL. Checked again here, not only at attribution — an
  // account can become an affiliate after it was attributed.
  if (profile.user.toString() === order.user.toString()) {
    return { due: false, reason: 'SELF_REFERRAL' };
  }

  const rateBasisPoints = resolveRate(profile, order.channel);
  const basisAmount = basisFor(order);
  const amount = calculate(basisAmount, rateBasisPoints);

  if (amount === 0) return { due: false, reason: 'ZERO_COMMISSION' };

  return { due: true, referral, profile, rateBasisPoints, basisAmount, amount };
}

/**
 * The commission to lock on a payment attempt as it is opened: the figures
 * `commissionDueFor` decides, or null when none is due. Stored on the Payment
 * (`affiliateCommission`, `affiliateLockedAt`) and read back by
 * `ensureForOrder` when that payment succeeds.
 */
export async function lockForPayment(order) {
  const due = await commissionDueFor(order);
  if (!due.due) return null;
  return {
    affiliate: due.profile._id,
    referral: due.referral._id,
    rateBasisPoints: due.rateBasisPoints,
    basisAmount: due.basisAmount,
    amount: due.amount,
  };
}

/** The payment that settled the order: the order's own, else its latest paid one. */
async function settlingPaymentFor(order) {
  const settled = ['PAID', 'REFUNDED'];
  if (order.payment?.paymentId) {
    const own = await Payment.findById(order.payment.paymentId);
    if (own && settled.includes(own.status)) return own;
  }
  return Payment.findOne({ order: order._id, status: { $in: settled } }).sort({ createdAt: -1 });
}

/* ========================================================================== *
 * H10 — lifecycle
 * ========================================================================== */

/**
 * The sale is real: goods were delivered.
 *
 * Conditional update, so two delivery events cannot both append a history
 * entry. Idempotent: an already-approved commission returns unchanged.
 */
export async function approveForOrder(orderId, { req } = {}) {
  const commission = await Commission.findOne({ order: orderId });
  if (!commission) return { changed: false, reason: 'NO_COMMISSION' };

  if (commission.status !== COMMISSION_STATUS.PENDING) {
    return { changed: false, commission, reason: 'NOT_PENDING' };
  }

  commissionStateMachine.assertTransition(COMMISSION_STATUS.PENDING, COMMISSION_STATUS.APPROVED);

  const now = new Date();
  const claim = await Commission.updateOne(
    { _id: commission._id, status: COMMISSION_STATUS.PENDING },
    {
      $set: { status: COMMISSION_STATUS.APPROVED, approvedAt: now, eligibleAt: now },
      $push: {
        statusHistory: {
          status: COMMISSION_STATUS.APPROVED,
          at: now,
          note: 'Order delivered',
        },
      },
    },
  );

  const fresh = await Commission.findById(commission._id);
  if (claim.matchedCount === 0) return { changed: false, commission: fresh, reason: 'RACED' };

  await affiliateService.recomputeStats(fresh.affiliate).catch(() => {});

  await recordAudit({
    req,
    actor: null,
    action: AUDIT_ACTIONS.COMMISSION_APPROVED,
    resourceType: 'Commission',
    resourceId: fresh._id,
    message: `Commission on ${fresh.orderNumber} approved`,
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.COMMISSION_APPROVED, { commissionId: fresh._id });

  return { changed: true, commission: fresh };
}

/**
 * Promote approved commissions past the return window.
 *
 * A SWEEP, not an event: nothing happens at the moment a window closes, so
 * there is nothing to react to. Run on a schedule; safe to run at any interval,
 * because the conditional update means a commission is promoted once however
 * many times the sweep sees it.
 *
 * PAYABLE is as far as Phase H goes. Phase K owns PAID.
 */
/**
 * Before a commission becomes payable: take back whatever its order has had
 * cancelled or refunded and this commission has not yet given up.
 *
 * Reversal normally arrives as an `order.cancelled` or `order.refunded` event,
 * and an in-process event can be lost. Promotion looks only at how long ago the
 * commission was approved, so without this a commission on a refunded order
 * would become payable on schedule and be paid. `reverseForOrder` is the same
 * cumulative, capped function the event calls; asked again it does nothing.
 *
 * Answers false when the order cannot be read or the reversal could not be
 * applied. The caller then leaves the commission where it is — nothing is
 * guessed, and nothing is promoted on the strength of a check that did not run.
 */
async function reversalSettledBeforePayable(commission) {
  try {
    const order = await Order.findById(commission.order).select('status');
    if (!order) return false;

    await reverseForOrder(
      commission.order,
      order.status === ORDER_STATUS.CANCELLED
        ? { full: true, reason: 'Order cancelled' }
        : { reason: 'Order refunded' },
    );
    return true;
  } catch {
    return false;
  }
}

export async function promotePayable({ limit = 200, holdDays = env.AFFILIATE_HOLD_DAYS } = {}) {
  const cutoff = new Date(Date.now() - holdDays * 24 * 60 * 60 * 1000);

  const due = await Commission.find({
    status: COMMISSION_STATUS.APPROVED,
    approvedAt: { $lte: cutoff },
  })
    .select('_id affiliate order orderNumber')
    .limit(limit);

  let promoted = 0;
  let withheld = 0;
  const touched = new Set();

  for (const commission of due) {
    // A commission fully reversed here is no longer APPROVED, and the
    // conditional update below then passes it by.
    // eslint-disable-next-line no-await-in-loop
    if (!(await reversalSettledBeforePayable(commission))) {
      withheld += 1;
      touched.add(commission.affiliate.toString());
      continue;
    }
    touched.add(commission.affiliate.toString());

    const now = new Date();
    // eslint-disable-next-line no-await-in-loop
    const claim = await Commission.updateOne(
      { _id: commission._id, status: COMMISSION_STATUS.APPROVED },
      {
        $set: { status: COMMISSION_STATUS.PAYABLE, payableAt: now },
        $push: {
          statusHistory: {
            status: COMMISSION_STATUS.PAYABLE,
            at: now,
            note: `Return window of ${holdDays} days closed`,
          },
        },
      },
    );

    if (claim.modifiedCount > 0) {
      promoted += 1;
      touched.add(commission.affiliate.toString());

      /**
       * "Your commission is ready to withdraw." The subscriber and template
       * always existed (notification.subscribers.js); nothing emitted the event.
       * After the conditional update, so only the run that actually moved the
       * row announces it — and the notification is keyed per commission, so a
       * repeated or overlapping run (scheduler and cron together) still gives
       * the affiliate one.
       */
      // eslint-disable-next-line no-await-in-loop
      await emit(DOMAIN_EVENTS.COMMISSION_PAYABLE, { commissionId: commission._id });
    }
  }

  for (const affiliateId of touched) {
    // eslint-disable-next-line no-await-in-loop
    await affiliateService.recomputeStats(affiliateId).catch(() => {});
  }

  return { promoted, examined: due.length, withheld };
}

/* ========================================================================== *
 * H13 — reversal
 * ========================================================================== */

/**
 * Take back commission on an order that came apart.
 *
 * FULL reversal for a cancellation. PROPORTIONAL for a refund: the refunded
 * fraction of the order is the refunded fraction of the commission.
 *
 *   refundedFractionBp = refunded * 10000 / grandTotal      (integer, bounded)
 *   reversal           = applyRate(commission.amount, fraction)
 *
 * Computing `amount * refunded / total` directly would overflow
 * `Number.MAX_SAFE_INTEGER` on a large order — 1e9 paise × 1e9 paise is 1e18,
 * and 2^53 is about 9e15. Going through basis points keeps every intermediate
 * well inside a safe integer.
 *
 * THE RECORD IS NEVER DELETED. A reversal is an entry; the commission row stays
 * with its history, because "why did my balance drop?" is the first thing an
 * affiliate asks and a missing row cannot answer it.
 *
 * IDEMPOTENT and cumulative: each call reverses only what is not yet reversed,
 * so a refund event delivered twice, or two partial refunds in sequence, both
 * come out right. Already fully reversed is a no-op.
 */
export async function reverseForOrder(
  orderId,
  { reason = 'Order reversed', full = false, actorId, req } = {},
) {
  const commission = await Commission.findOne({ order: orderId });
  if (!commission) return { changed: false, reason: 'NO_COMMISSION' };

  if (commission.status === COMMISSION_STATUS.PAID) {
    // Phase K owns settled money. Clawing back a paid commission is a
    // compensating ledger entry, not a status flip on this row.
    return { changed: false, commission, reason: 'ALREADY_PAID' };
  }

  if (commission.reversedAmount >= commission.amount) {
    return { changed: false, commission, reason: 'ALREADY_REVERSED' };
  }

  const order = await Order.findById(orderId);
  if (!order) return { changed: false, reason: 'ORDER_NOT_FOUND' };

  // How much of this order came back.
  let targetReversal;
  let refundedTotal = 0;

  if (full) {
    targetReversal = commission.amount;
  } else {
    const payment = await Payment.findOne({ order: orderId }).sort({ createdAt: -1 });
    refundedTotal = payment?.refundedAmount ?? order.refundedAmount ?? 0;
    const grandTotal = order.totals.grandTotal;

    if (refundedTotal <= 0 || grandTotal <= 0) {
      return { changed: false, commission, reason: 'NOTHING_REFUNDED' };
    }

    // Integer basis points, bounded: refunded <= 1e9, × 10000 = 1e13 << 2^53.
    const fractionBp = Math.min(
      10_000,
      Math.round((refundedTotal * 10_000) / grandTotal),
    );
    targetReversal = calculate(commission.amount, fractionBp);
  }

  // CUMULATIVE: only what is not already reversed.
  const delta = Math.min(targetReversal - commission.reversedAmount, commission.amount - commission.reversedAmount);
  if (delta <= 0) return { changed: false, commission, reason: 'ALREADY_REVERSED' };

  assertMinor(delta, 'reversal amount');

  const now = new Date();
  const nextReversed = commission.reversedAmount + delta;
  const fullyReversed = nextReversed >= commission.amount;

  const update = {
    $inc: { reversedAmount: delta },
    $push: {
      reversals: {
        amount: delta,
        reason,
        refundedTotalAtReversal: refundedTotal,
        at: now,
        by: actorId ?? null,
      },
    },
  };

  if (fullyReversed) {
    commissionStateMachine.assertTransition(commission.status, COMMISSION_STATUS.REVERSED);
    update.$set = { status: COMMISSION_STATUS.REVERSED };
    update.$push.statusHistory = {
      status: COMMISSION_STATUS.REVERSED,
      at: now,
      by: actorId ?? null,
      note: reason,
    };
  }

  // Conditional on the reversed amount we read, so two concurrent reversals
  // cannot both apply the same delta.
  const claim = await Commission.updateOne(
    { _id: commission._id, reversedAmount: commission.reversedAmount },
    update,
  );

  const fresh = await Commission.findById(commission._id);
  if (claim.matchedCount === 0) return { changed: false, commission: fresh, reason: 'RACED' };

  await affiliateService.recomputeStats(fresh.affiliate).catch(() => {});

  await recordAudit({
    req,
    actor: actorId ?? null,
    action: AUDIT_ACTIONS.COMMISSION_REVERSED,
    resourceType: 'Commission',
    resourceId: fresh._id,
    message: `Commission on ${fresh.orderNumber} reversed by ${delta}`,
    after: { delta, reversedAmount: fresh.reversedAmount, reason },
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.COMMISSION_REVERSED, { commissionId: fresh._id, reason });

  return { changed: true, commission: fresh, reversed: delta };
}

/* ========================================================================== *
 * Scoped reads
 * ========================================================================== */

export async function listForAffiliate(affiliateId, { page = 1, limit = 20, status } = {}) {
  const filter = { affiliate: affiliateId };
  if (status) filter.status = status;

  const [items, total] = await Promise.all([
    Commission.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Commission.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * One commission, scoped to its owner.
 *
 * Filters on `affiliate` in the QUERY rather than fetching and comparing, so
 * another affiliate's commission is not found — 404, never 403.
 */
export async function getForAffiliate(commissionId, affiliateId) {
  if (!mongoose.isValidObjectId(commissionId)) throw ApiError.notFound('Commission not found');
  const commission = await Commission.findOne({ _id: commissionId, affiliate: affiliateId });
  if (!commission) throw ApiError.notFound('Commission not found');
  return commission;
}

export const commissionService = Object.freeze({
  commissionStateMachine,
  calculate,
  resolveRate,
  ensureForOrder,
  commissionDueFor,
  lockForPayment,
  approveForOrder,
  promotePayable,
  reverseForOrder,
  listForAffiliate,
  getForAffiliate,
});

export default commissionService;
