import { ORDER_EVENTS, on } from '../domain/orderEvents.js';
import commissionService from './commission.service.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  AFFILIATE SUBSCRIBERS — where Phase H attaches to the commercial flow
 * ==========================================================================
 *
 * This file is the ENTIRE coupling between affiliate logic and the rest of the
 * marketplace. Payment does not know commissions exist; fulfilment does not
 * know commissions exist. They emit facts about orders, and this subscribes.
 *
 * That matters more than it looks. Without it, `payment.service.js` would grow
 * an affiliate call, then a sponsored-ads call, then a notification call, and
 * each one would be a new way for a payment to fail. Here, a handler that
 * throws is logged and swallowed by the emitter, and the payment is unaffected.
 *
 * WHICH MEANS EVERY HANDLER MUST BE RECOVERABLE
 * ---------------------------------------------
 * An event that is lost — because a handler threw, or the process died between
 * the commit and the emit — must cost nothing. So every handler below is a thin
 * call to a function that is idempotent AND derivable from the order alone:
 *
 *   ensureForOrder   reads the order and its attribution; safe to call forever
 *   approveForOrder  conditional update on PENDING
 *   reverseForOrder  cumulative, reverses only what is not yet reversed
 *
 * All three are usable as reconciliation sweeps. An event bus without that
 * property is a bus that silently loses money.
 *
 * Registration is idempotent: `registerAffiliateSubscribers()` can be called
 * more than once (the test harness does) without double-subscribing.
 */

let registered = false;
let unsubscribers = [];

export function registerAffiliateSubscribers() {
  if (registered) return unsubscribers;

  unsubscribers = [
    /**
     * The money arrived. Create the commission as PENDING.
     *
     * Not payable, not even approved — the goods have not moved yet. See the
     * lifecycle note in `commission.service.js`.
     */
    on(ORDER_EVENTS.PAID, async ({ orderId }) => {
      const result = await commissionService.ensureForOrder(orderId);
      if (result.created) {
        logger.info('Affiliate commission created', { orderId: String(orderId) });
      }
    }),

    /** The goods arrived. The sale is real, so the commission is approved. */
    on(ORDER_EVENTS.DELIVERED, async ({ orderId }) => {
      await commissionService.approveForOrder(orderId);
    }),

    /**
     * Called off. Reverse in full — nothing was delivered, so nothing was
     * earned, whatever the refund arithmetic says.
     */
    on(ORDER_EVENTS.CANCELLED, async ({ orderId, reason }) => {
      await commissionService.reverseForOrder(orderId, {
        full: true,
        reason: reason ?? 'Order cancelled',
      });
    }),

    /**
     * Money went back. Reverse PROPORTIONALLY — a half refund takes back half
     * the commission, and two partial refunds accumulate correctly because the
     * reversal is cumulative rather than absolute.
     */
    on(ORDER_EVENTS.REFUNDED, async ({ orderId, reason }) => {
      await commissionService.reverseForOrder(orderId, {
        reason: reason ?? 'Order refunded',
      });
    }),
  ];

  registered = true;
  return unsubscribers;
}

/** Test isolation only. Never call in production. */
export function __unregisterAffiliateSubscribers() {
  for (const off of unsubscribers) off();
  unsubscribers = [];
  registered = false;
}

export default registerAffiliateSubscribers;
