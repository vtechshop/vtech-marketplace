import EasySplitVendor, { EASY_SPLIT_STATUS } from '../models/EasySplitVendor.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { lockForPayment } from './commission.service.js';
import {
  SETTLED_BY_EASY_SPLIT,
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
  providerSplits,
  refundAllocationFor,
});

export default easySplitOrderService;
