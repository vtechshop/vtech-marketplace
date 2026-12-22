import { ORDER_EVENTS, on } from '../domain/orderEvents.js';
import settlementService from './settlement.service.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  SETTLEMENT SUBSCRIBERS — where Phase K attaches to the commercial flow.
 * ==========================================================================
 *
 * This file is the ENTIRE coupling between settlement and the rest of the
 * marketplace. Payment does not know settlement exists. Fulfilment does not
 * know settlement exists. They emit facts about orders, and this subscribes —
 * exactly as `affiliate.subscribers.js` does for Phase H, and for the same
 * reason: four direct calls inside the payment transaction would be four new
 * ways for a payment to fail.
 *
 * -------------------------------------------------------------------------
 * WHY THERE IS NO `order.paid` HANDLER
 * -------------------------------------------------------------------------
 * The most important line in this file is one that is absent.
 *
 * A paid order is not an earned one. The customer's money has arrived, but the
 * goods have not moved, the order can still be cancelled, and a seller paid at
 * this point is a seller we would have to chase. So settlement starts at
 * DELIVERED — see the eligibility check in `recordEarningsForOrder`, which
 * refuses anything else even if this file were changed to call it earlier.
 *
 * That is deliberately stricter than Phase H, which creates a PENDING
 * commission on payment. A commission that is PENDING costs nothing to reverse;
 * a settlement entry that becomes payable is money on its way out of the door.
 *
 * -------------------------------------------------------------------------
 * EVERY HANDLER MUST BE RECOVERABLE
 * -------------------------------------------------------------------------
 * The emitter swallows handler failures, so an event CAN be lost — a handler
 * throws, or the process dies between the commit and the emit. That is
 * survivable only because every function called below is idempotent AND
 * derivable from the order alone:
 *
 *   recordEarningsForOrder  reads the order; unique reference keys refuse a
 *                           second write; safe to call forever
 *   reverseForOrder         cumulative, reverses only what is not yet reversed
 *
 * Both double as reconciliation sweeps. An event bus without that property is a
 * bus that silently loses money — and here it would lose it in the direction of
 * never paying a seller, which they would eventually notice, or of paying twice,
 * which they would not.
 */

let registered = false;
let unsubscribers = [];

export function registerSettlementSubscribers() {
  if (registered) return unsubscribers;

  unsubscribers = [
    /**
     * The goods arrived. NOW the sale is real and the seller has earned.
     *
     * Entries are created HELD with a release date; for a retail order the
     * replacement window has to close before anything becomes collectable.
     */
    on(ORDER_EVENTS.DELIVERED, async ({ orderId }) => {
      const result = await settlementService.recordEarningsForOrder(orderId, {
        sourceEvent: ORDER_EVENTS.DELIVERED,
      });

      if (result.created) {
        logger.info('Settlement recorded on delivery', {
          orderId: String(orderId),
          sellers: result.entries.length,
        });
      }
    }),

    /**
     * Called off. Reverse in FULL.
     *
     * Nothing was delivered, so nothing was earned — whatever the refund
     * arithmetic says about how much money went back. If no settlement exists
     * yet (the ordinary case, since cancellation precedes delivery) this returns
     * `NOT_SETTLED` and does nothing, which is correct rather than an error.
     */
    on(ORDER_EVENTS.CANCELLED, async ({ orderId, reason }) => {
      await settlementService.reverseForOrder(orderId, {
        full: true,
        reason: reason ?? 'Order cancelled',
        sourceEvent: ORDER_EVENTS.CANCELLED,
      });
    }),

    /**
     * Money went back. Reverse PROPORTIONALLY.
     *
     * A half refund takes back half the seller's net and half the platform's
     * fee. Two partial refunds accumulate correctly because the reversal is
     * computed from the order's cumulative refunded total and only the
     * difference is written.
     */
    on(ORDER_EVENTS.REFUNDED, async ({ orderId, reason }) => {
      await settlementService.reverseForOrder(orderId, {
        reason: reason ?? 'Order refunded',
        sourceEvent: ORDER_EVENTS.REFUNDED,
      });
    }),
  ];

  registered = true;
  return unsubscribers;
}

/** Test isolation only. Never call in production. */
export function __unregisterSettlementSubscribers() {
  for (const off of unsubscribers) off();
  unsubscribers = [];
  registered = false;
}

export default registerSettlementSubscribers;
