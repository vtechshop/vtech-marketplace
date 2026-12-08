import ApiError from '../utils/ApiError.js';
import { CHANNELS } from '../constants/status.js';

/**
 * ==========================================================================
 *  ONE RETAIL ORDER, ONE SELLER — the launch rule
 * ==========================================================================
 *
 * A retail cart may hold products from several sellers, but checkout used to
 * turn it into ONE order carrying all of them. Every seller transition that
 * moves a whole order — process, ready-to-ship, cancel, confirm delivery —
 * refuses a shared order (`MULTI_SELLER_ORDER` in fulfillment.service.js),
 * because one seller would be moving another's sale. So a shared order, once
 * paid, could never ship and could not be cancelled by its buyer either: the
 * customer was charged for something that could not move.
 *
 * Until orders are split per seller, a retail order holds ONE seller's goods.
 * This module is the rule, in one place, for the three doors it guards:
 *
 *   1. placing an order (order.service.placeOrder)  — refused before any
 *      order is written or any stock is held;
 *   2. paying online (payment.service.initiate)      — for a shared order
 *      placed before this rule existed;
 *   3. choosing cash on delivery (cashOnDelivery)    — the same.
 *
 * WHOLESALE IS NOT AFFECTED. A B2B order is created from one quotation, which
 * belongs to one seller (`sellers: [quotation.seller]`), so it can never be
 * shared. "Not B2B" rather than "is B2C": an order written before `channel`
 * existed has none, and it is retail.
 */

/** The reason a mixed cart is refused, as `errors[0].message`. */
export const MULTI_SELLER_CART = 'MULTI_SELLER_CART';

/** The reason a shared order is refused, the same word the seller routes use. */
export const MULTI_SELLER_ORDER = 'MULTI_SELLER_ORDER';

/** 409: the cart holds items from more than one seller. */
export function multiSellerCartError(sellerCount) {
  return ApiError.conflict(
    `Your cart has items from ${sellerCount} sellers. For now, each order can contain items `
      + 'from one seller only. Remove the items from all but one seller, place that order, '
      + 'then add the others back and place a second order.',
    { errors: [{ field: 'cart', message: MULTI_SELLER_CART }] },
  );
}

/** A retail order carrying more than one seller's goods — one that cannot be fulfilled. */
export function isSharedRetailOrder(order) {
  if (!order || order.channel === CHANNELS.B2B) return false;
  return (order.sellers?.length ?? 0) > 1;
}

/** Why a shared order cannot be paid for, in the customer's terms. */
export const SHARED_ORDER_PAYMENT_REASON =
  'This order has items from more than one seller, so it cannot be paid for or delivered. '
  + 'Cancel it, then place a separate order for each seller.';

/** 409: paying for a shared order. */
export function sharedOrderPaymentError() {
  return ApiError.conflict(SHARED_ORDER_PAYMENT_REASON, {
    errors: [{ field: 'order', message: MULTI_SELLER_ORDER }],
  });
}
