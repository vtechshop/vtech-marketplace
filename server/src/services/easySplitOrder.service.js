import crypto from 'node:crypto';
import EasySplitVendor, { EASY_SPLIT_STATUS } from '../models/EasySplitVendor.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { lockForPayment } from './commission.service.js';
import {
  SETTLED_BY_EASY_SPLIT,
  SPLIT_REFUSAL,
  allocateRefund,
  computeSplitPlan,
  providerSplits,
} from './easySplit/splitPlan.js';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT FOR PRODUCT ORDERS — Person 2
 * ==========================================================================
 *
 * The bridge between the payment service and the pure plan
 * (easySplit/splitPlan.js). It gathers what the plan needs from the database
 * — each seller's ACTIVE Easy Split vendor id and the affiliate commission due
 * — and nothing from the request.
 *
 * WHEN IT APPLIES: every product payment through the `cashfree` provider.
 * There is no unsplit fallback: a Cashfree product payment without a split
 * would settle the whole sale to the platform, which must never receive or
 * hold product money. So when any seller of the order is not ACTIVE the
 * payment is refused before anything is opened at the gateway.
 *
 * Razorpay and the mock provider never reach this; their payments carry no
 * plan and settle through the seller ledger exactly as before.
 */

export const EASY_SPLIT_PROVIDER = 'cashfree';

/** Does a payment through this provider need an Easy Split plan? */
export function requiresSplit(providerName) {
  return providerName === EASY_SPLIT_PROVIDER;
}

/** Was this payment settled to its vendors by Cashfree (so not by our ledger)? */
export function isGatewaySettled(payment) {
  return payment?.split?.settledBy === SETTLED_BY_EASY_SPLIT;
}

/** sellerId -> Cashfree vendor id, for the sellers whose registration is ACTIVE. */
async function activeVendorIds(sellerIds) {
  const records = await EasySplitVendor.find({
    seller: { $in: sellerIds },
    status: EASY_SPLIT_STATUS.ACTIVE,
  })
    .select('seller cashfreeVendorId')
    .lean();
  return new Map(records.map((record) => [String(record.seller), record.cashfreeVendorId]));
}

/**
 * The plan for paying this order in full.
 *
 * `affiliate` is the commission locked for this attempt (null for none).
 * Throws a 409 (with `errors[0].message` naming the reason) when the order
 * cannot be split exactly; the caller opens nothing at the gateway.
 */
export async function planForOrder(order, { amount = order.totals.grandTotal, affiliate: locked } = {}) {
  const sellerIds = [...new Set((order.items ?? []).map((item) => String(item.seller)))];
  const vendorIds = await activeVendorIds(sellerIds);

  // The affiliate commission locked on the payment (commission.lockForPayment);
  // worked out here only when the caller has not locked one.
  const affiliate = locked === undefined ? await lockForPayment(order) : locked;

  try {
    return computeSplitPlan({ order, amount, vendorIds, affiliate });
  } catch (error) {
    if (error instanceof ApiError) {
      // Which seller is not ready is for the administrator, not the buyer.
      logger.warn('Easy Split plan refused', {
        orderId: String(order._id),
        reason: error.errors?.[0]?.message ?? error.message,
        inactiveSellers: sellerIds.filter((id) => !vendorIds.has(id)),
      });
    }
    throw error;
  }
}

/** The plan as the provider's `splits`. */
export { providerSplits };

/* ========================================================================== *
 * A multi-seller checkout paid at once (models/PaymentGroup.js)
 * ========================================================================== */

/**
 * ONE PLAN PER ORDER, ONE CASHFREE ORDER FOR THE CHECKOUT.
 *
 * A multi-seller checkout is one order per seller (models/CheckoutGroup.js),
 * each with its own Payment under one PaymentGroup. So the plan is made for
 * each ORDER exactly as for an order paid on its own — `planForOrder`, with
 * that order's own locked affiliate commission and its own delivery charge —
 * and stored on that order's Payment, where refunds, the gateway settlement
 * record and the ledger already look. Only the request to Cashfree is
 * combined: one `order_splits` list for the one gateway order.
 *
 * An order of a checkout holds ONE seller's goods, so its plan has exactly one
 * vendor; anything else means the checkout is not what placement makes, and
 * nothing is opened.
 *
 * @param {object[]} orders  the checkout's orders being paid now
 * @param {Map<string, object|null>} locks  orderId -> the affiliate commission locked for it (null for none)
 * @returns {Promise<Map<string, object>>} orderId -> plan
 */
export async function planForCheckout(orders, locks) {
  if (!Array.isArray(orders) || orders.length === 0) {
    throw ApiError.internal('planForCheckout needs the orders being paid');
  }
  const plans = new Map();
  for (const order of orders) {
    const id = String(order._id);
    if (!(locks instanceof Map) || !locks.has(id)) {
      throw ApiError.internal('An order of the checkout has no affiliate lock to plan with');
    }
    // eslint-disable-next-line no-await-in-loop
    const plan = await planForOrder(order, { amount: order.totals.grandTotal, affiliate: locks.get(id) });
    if (plan.vendors.length !== 1) {
      throw ApiError.conflict('An order of this checkout holds more than one seller and cannot be split.', {
        errors: [{ field: 'order', message: SPLIT_REFUSAL.NOT_RECONCILED }],
      });
    }
    plans.set(id, plan);
  }
  return plans;
}

/**
 * The plans of a checkout's orders as ONE Cashfree request.
 *
 * Checked, not trusted: every plan must pay its own order exactly, the vendor
 * amounts and the platform's part (the affiliate commissions — never a
 * product commission) must add up to exactly what the gateway is asked for,
 * and no vendor may appear twice — two orders of one checkout for the same
 * seller is not something placement makes, and a merged figure would hide it.
 *
 * @param {object[]} plans  one per order, in the checkout's order
 * @param {number} total    the PaymentGroup's amount, integer paise
 * @returns {{ splits: Array<{vendorId, amount}>, summary: object }}
 */
export function combineCheckoutSplits(plans, total) {
  if (!Array.isArray(plans) || plans.length === 0) {
    throw ApiError.internal('combineCheckoutSplits needs at least one plan');
  }
  const notReconciled = (message) =>
    ApiError.conflict(message, { errors: [{ field: 'order', message: SPLIT_REFUSAL.NOT_RECONCILED }] });

  const seen = new Set();
  const vendors = [];
  let platformAmount = 0;
  let planned = 0;
  for (const plan of plans) {
    if (plan.productCommission !== 0) throw ApiError.internal('Easy Split plan carried a product commission.');
    const own = plan.vendors.reduce((sum, vendor) => sum + vendor.amount, 0) + plan.platformAmount;
    if (own !== plan.total) throw notReconciled('An order of this checkout does not split to its own total.');
    for (const vendor of plan.vendors) {
      if (seen.has(vendor.cashfreeVendorId)) {
        throw notReconciled('A seller appears in more than one order of this checkout.');
      }
      seen.add(vendor.cashfreeVendorId);
      vendors.push({ seller: vendor.seller, cashfreeVendorId: vendor.cashfreeVendorId, amount: vendor.amount });
    }
    platformAmount += plan.platformAmount;
    planned += plan.total;
  }

  const vendorTotal = vendors.reduce((sum, vendor) => sum + vendor.amount, 0);
  if (planned !== total || vendorTotal + platformAmount !== total) {
    throw notReconciled('The checkout payment does not split exactly between its sellers.');
  }

  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify({ total, platformAmount, plans: plans.map((plan) => plan.fingerprint) }))
    .digest('hex');

  return {
    splits: vendors.map((vendor) => ({ vendorId: vendor.cashfreeVendorId, amount: vendor.amount })),
    summary: {
      version: plans[0].version,
      settledBy: SETTLED_BY_EASY_SPLIT,
      productCommission: 0,
      platformAmount,
      vendors,
      total,
      fingerprint,
      computedAt: new Date(),
    },
  };
}

/**
 * Who funds a refund of `amount` on a split payment: the vendor parts for
 * Cashfree's `refund_splits`, and the platform's part (its affiliate share).
 */
export function refundAllocationFor(payment, amount) {
  return allocateRefund(payment.split, { priorRefunds: payment.refunds ?? [], amount });
}

export const easySplitOrderService = Object.freeze({
  requiresSplit,
  isGatewaySettled,
  planForOrder,
  planForCheckout,
  combineCheckoutSplits,
  providerSplits,
  refundAllocationFor,
});

export default easySplitOrderService;
