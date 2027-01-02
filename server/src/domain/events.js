import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  DOMAIN EVENTS — the seam between what happened and what reacts to it.
 * ==========================================================================
 *
 * WHY THIS FILE REPLACED `orderEvents.js` AS THE REGISTRY
 * -------------------------------------------------------
 * Phase H introduced an order-shaped event bus because affiliate commission was
 * the only thing that needed one. Phase K added settlement to it. Phase L needs
 * to react to roughly forty things that are not orders at all — a seller being
 * approved, a quotation being accepted, a campaign running out of budget.
 *
 * The wrong answer is a second bus. Two registries means two `emit` semantics,
 * two failure policies, two places to look when something did not fire, and a
 * subscriber that has to know which bus its event lives on. So there is ONE
 * registry, here, and `domain/orderEvents.js` is now a thin facade over it that
 * keeps `ORDER_EVENTS` exactly where Phases E, F, G, H and K already import it
 * from. Nothing in those phases changed.
 *
 * -------------------------------------------------------------------------
 * THE THREE RULES THAT MAKE THIS SAFE (unchanged from Phase H)
 * -------------------------------------------------------------------------
 *  1. EMIT AFTER THE COMMIT. Never inside a transaction. A subscriber must not
 *     be able to roll back a payment, and a slow subscriber must not hold a
 *     database lock. For Phase L this is the difference between "the email
 *     provider timed out" and "the order failed".
 *
 *  2. A SUBSCRIBER CANNOT BREAK THE EMITTER. Every handler is wrapped: a throw
 *     is logged and swallowed. A notification that fails to send is a problem;
 *     an order that cannot be placed because an SMTP host is down is a much
 *     bigger one.
 *
 *  3. HANDLERS MUST BE IDEMPOTENT AND DERIVABLE. Because rule 2 means an event
 *     CAN be lost, every handler must be safe to run twice AND its effect must
 *     be reconstructible from domain state alone. That is what makes the
 *     notification reconciliation sweep possible, and it is why a lost event
 *     costs nothing.
 *
 * -------------------------------------------------------------------------
 * WHAT THIS IS NOT
 * -------------------------------------------------------------------------
 * Not a message queue, not persistence, not cross-process. It is an in-process
 * fan-out for effects that must not be able to fail the transaction they
 * follow. When a real broker is warranted, the emitters do not change — only
 * this file.
 */

/**
 * Order lifecycle. The original four, kept under their original names so every
 * existing import continues to resolve to the same strings.
 */
export const ORDER_EVENTS = Object.freeze({
  /** Payment verified. The order reached CONFIRMED and stock was committed. */
  PAID: 'order.paid',
  /** Goods received. The sale is real; the return window starts here. */
  DELIVERED: 'order.delivered',
  /** Called off before fulfilment, by either party. */
  CANCELLED: 'order.cancelled',
  /** Money went back, in whole or in part. Carries the refunded total. */
  REFUNDED: 'order.refunded',
});

/**
 * Everything else that a downstream effect may care about.
 *
 * Each name is `<domain>.<past tense fact>`. A fact, not a command: an event
 * says what happened, never what should happen next. `seller.approved` is a
 * fact; `notify_seller` would be an instruction, and an instruction in an event
 * name means the emitter has decided what the subscriber is for.
 *
 * PAYLOADS CARRY IDS, NEVER DOCUMENTS. A handler that received a Mongoose
 * document could mutate the emitter's state, and a payload that carried a whole
 * record would eventually carry something private into a place nobody audited.
 */
export const DOMAIN_EVENTS = Object.freeze({
  ...ORDER_EVENTS,

  // --- Orders, beyond the original four -------------------------------------
  ORDER_PLACED: 'order.placed',
  ORDER_PAYMENT_FAILED: 'order.payment_failed',
  /**
   * A cash-on-delivery order was accepted: stock committed, payment still due.
   * NOT `order.paid` — nothing has been paid, so nothing that listens for
   * money (affiliate commission, the buyer's "payment received") may run yet.
   * `order.paid` follows later, when the cash is collected.
   */
  ORDER_COD_CONFIRMED: 'order.cod_confirmed',
  ORDER_SHIPPED: 'order.shipped',
  ORDER_REFUND_REQUESTED: 'order.refund_requested',

  // --- Accounts -------------------------------------------------------------
  ACCOUNT_CREATED: 'account.created',
  ACCOUNT_STATUS_CHANGED: 'account.status_changed',

  // --- Sellers --------------------------------------------------------------
  SELLER_SUBMITTED: 'seller.submitted',
  SELLER_APPROVED: 'seller.approved',
  SELLER_REJECTED: 'seller.rejected',
  SELLER_CHANGES_REQUESTED: 'seller.changes_requested',
  SELLER_SUSPENDED: 'seller.suspended',
  SELLER_REACTIVATED: 'seller.reactivated',

  // --- Catalogue ------------------------------------------------------------
  PRODUCT_SUBMITTED: 'product.submitted',
  PRODUCT_APPROVED: 'product.approved',
  PRODUCT_REJECTED: 'product.rejected',
  PRODUCT_SUSPENDED: 'product.suspended',
  // An administrator put a suspended listing back on sale.
  PRODUCT_REINSTATED: 'product.reinstated',
  /**
   * A submitted product was NOT let through by the AI review (or no review ran)
   * and waits for an administrator. Payload: { productId, reviewId | null }.
   */
  PRODUCT_HELD_FOR_REVIEW: 'product.held_for_review',
  /** A seller asked for a new category; it waits for an administrator. */
  CATEGORY_REQUESTED: 'category.requested',
  CATEGORY_APPROVED: 'category.approved',
  /** The request was refused and deleted; the payload carries its name. */
  CATEGORY_REJECTED: 'category.rejected',

  // --- B2B procurement ------------------------------------------------------
  RFQ_SUBMITTED: 'rfq.submitted',
  /**
   * A buyer opened a NEW conversation about a wholesale listing.
   *
   * Emitted once, by `conversation.service.js::openForProduct`, on the path
   * that actually creates the thread. Re-opening an existing conversation
   * returns early and emits nothing, so the supplier is told a buyer got in
   * touch rather than told again every time that buyer revisits.
   */
  PRODUCT_ENQUIRY_OPENED: 'b2b.product_enquiry_opened',
  RFQ_CLARIFICATION_REQUESTED: 'rfq.clarification_requested',
  RFQ_RESPONDED: 'rfq.responded',
  RFQ_REJECTED: 'rfq.rejected',
  RFQ_CLARIFICATION_ANSWERED: 'rfq.clarification_answered',
  RFQ_EXPIRED: 'rfq.expired',
  QUOTATION_SUBMITTED: 'quotation.submitted',
  QUOTATION_REVISED: 'quotation.revised',
  QUOTATION_ACCEPTED: 'quotation.accepted',
  QUOTATION_REJECTED: 'quotation.rejected',
  /** The buyer proposed different terms. The supplier is now the one to move. */
  QUOTATION_COUNTERED: 'quotation.countered',
  /** The supplier agreed to the buyer's counter-offer as their final terms. */
  QUOTATION_COUNTER_ACCEPTED: 'quotation.counter_accepted',
  QUOTATION_EXPIRED: 'quotation.expired',
  B2B_ORDER_CREATED: 'b2b.order_created',

  // --- Disputes -------------------------------------------------------------
  DISPUTE_OPENED: 'dispute.opened',
  DISPUTE_RESPONDED: 'dispute.responded',
  DISPUTE_RESOLVED: 'dispute.resolved',

  // --- Retail replacement requests -----------------------------------------
  /** A customer asked for a replacement of a delivered retail order line. */
  REPLACEMENT_REQUESTED: 'replacement.requested',
  /** A seller or an administrator moved a replacement request to a new status. */
  REPLACEMENT_STATUS_CHANGED: 'replacement.status_changed',

  // --- Affiliate ------------------------------------------------------------
  /** An application arrived from the Create Account page. */
  AFFILIATE_APPLIED: 'affiliate.applied',

  // --- Business buyer verification (Phase 3) -------------------------------
  BUYER_APPLICATION_SUBMITTED: 'buyer.application_submitted',
  BUYER_APPROVED: 'buyer.approved',
  BUYER_CHANGES_REQUESTED: 'buyer.changes_requested',
  BUYER_REJECTED: 'buyer.rejected',
  BUYER_REVOKED: 'buyer.revoked',
  AFFILIATE_APPROVED: 'affiliate.approved',
  AFFILIATE_REJECTED: 'affiliate.rejected',
  AFFILIATE_SUSPENDED: 'affiliate.suspended',
  AFFILIATE_REACTIVATED: 'affiliate.reactivated',
  COMMISSION_APPROVED: 'commission.approved',
  COMMISSION_PAYABLE: 'commission.payable',
  COMMISSION_PAID: 'commission.paid',
  COMMISSION_REVERSED: 'commission.reversed',

  // --- Settlement and payout ------------------------------------------------
  SETTLEMENT_PAYABLE: 'settlement.payable',
  SETTLEMENT_REVERSED: 'settlement.reversed',
  PAYOUT_REQUESTED: 'payout.requested',
  PAYOUT_PAID: 'payout.paid',
  PAYOUT_FAILED: 'payout.failed',
  PAYOUT_UNKNOWN: 'payout.unknown',

  // --- Sponsored ads --------------------------------------------------------
  CAMPAIGN_SUBMITTED: 'campaign.submitted',
  CAMPAIGN_APPROVED: 'campaign.approved',
  CAMPAIGN_REJECTED: 'campaign.rejected',
  CAMPAIGN_PAUSED: 'campaign.paused',
  CAMPAIGN_ENDED: 'campaign.ended',
  CAMPAIGN_BUDGET_EXHAUSTED: 'campaign.budget_exhausted',

  /**
   * --- Sponsored placements (fixed-placement monthly auction) ---------------
   *
   * Facts about ONE seller's own auction, booking or payment. Nothing here
   * carries a competitor's identity or bid: the winning amount is the winner's
   * own money, and every other bidder is simply absent from the payload.
   *
   * Payloads are ids. A handler reads the domain to build its message, so a
   * lost event costs nothing and a replayed one is refused by the notification
   * idempotency key rather than by a check two runs would both pass.
   */
  SPACE_AUCTION_WON: 'space.auction_won',
  SPACE_PAYMENT_DUE: 'space.payment_due',
  SPACE_PAYMENT_FAILED: 'space.payment_failed',
  SPACE_AWARD_EXPIRED: 'space.award_expired',
  SPACE_CONTENT_APPROVED: 'space.content_approved',
  SPACE_CONTENT_REJECTED: 'space.content_rejected',
  SPACE_PLACEMENT_LIVE: 'space.placement_live',
  SPACE_PLACEMENT_ENDED: 'space.placement_ended',

  /**
   * The bidding itself, and the money arriving.
   *
   * `SPACE_BID_OUTBID` names the bid that was DISPLACED — its seller is the only
   * recipient. `SPACE_AUCTION_CLOSING_SOON` and `SPACE_AUCTION_LOST` name an
   * auction; their recipients are that auction's own bidders and nobody else.
   * `SPACE_AUCTION_LOST` is emitted only once the outcome is final: the winner
   * has PAID, or the month went unsold. An award alone is not final — an unpaid
   * winner lapses and the next bidder is awarded.
   *
   * `SPACE_PAYMENT_RECEIVED` is emitted only after the transaction that marks
   * the booking paid has committed. A payment that was captured but applied to
   * nothing never emits it.
   *
   * There is deliberately no "auction opened" event. Nothing records which
   * sellers want to hear about a space, so its only possible audience would be
   * every seller on the platform, several months at a time.
   */
  SPACE_BID_OUTBID: 'space.bid_outbid',
  SPACE_AUCTION_CLOSING_SOON: 'space.auction_closing_soon',
  SPACE_AUCTION_LOST: 'space.auction_lost',
  SPACE_PAYMENT_RECEIVED: 'space.payment_received',

  /**
   * Annual vendor platform fee. PAID is emitted only after the transaction that
   * extended the period committed. REMINDER, GRACE and LAPSED come from the
   * housekeeping sweep; their notifications are keyed by the due date, so a
   * sweep that runs every hour still sends each one once.
   */
  PLATFORM_FEE_PAID: 'platformFee.paid',
  PLATFORM_FEE_REMINDER: 'platformFee.reminder',
  PLATFORM_FEE_GRACE: 'platformFee.grace',
  PLATFORM_FEE_LAPSED: 'platformFee.lapsed',
});

export const DOMAIN_EVENT_VALUES = Object.freeze(Object.values(DOMAIN_EVENTS));
export const ORDER_EVENT_VALUES = Object.freeze(Object.values(ORDER_EVENTS));

/** event name -> handlers */
const subscribers = new Map();

/**
 * Register a handler.
 *
 * Returns an unsubscribe function, which the tests use to keep one spec's
 * subscription out of another's. Production subscribes once, at boot.
 *
 * The event name is CHECKED against the catalogue. A typo in a subscriber would
 * otherwise be a handler that silently never runs — the worst kind of bug in a
 * system whose whole job is reacting to things.
 */
export function on(event, handler) {
  if (!DOMAIN_EVENT_VALUES.includes(event)) {
    throw new TypeError(`Unknown domain event: ${event}`);
  }
  if (typeof handler !== 'function') {
    throw new TypeError('A domain event handler must be a function');
  }

  const handlers = subscribers.get(event) ?? [];
  handlers.push(handler);
  subscribers.set(event, handlers);

  return () => {
    const current = subscribers.get(event) ?? [];
    subscribers.set(
      event,
      current.filter((registered) => registered !== handler),
    );
  };
}

/**
 * Fire an event.
 *
 * AWAITED, not fire-and-forget. A floating promise here would mean a test
 * asserting on a notification could run before it was written and — worse — an
 * unhandled rejection if a handler threw after the request finished. Handlers
 * are individually guarded, so awaiting them cannot fail the caller; it only
 * makes the ordering deterministic.
 *
 * Handlers run SEQUENTIALLY. They are few, they are cheap, and a serial order
 * makes a failure attributable to one handler rather than to a race between
 * several.
 *
 * @param {string} event    a DOMAIN_EVENTS value
 * @param {object} payload  ids and primitives ONLY — never a document
 */
export async function emit(event, payload = {}) {
  const handlers = subscribers.get(event) ?? [];
  if (handlers.length === 0) return { delivered: 0, failed: 0 };

  let delivered = 0;
  let failed = 0;

  for (const handler of handlers) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await handler(payload);
      delivered += 1;
    } catch (error) {
      failed += 1;
      /**
       * Rule 2: a subscriber never breaks the emitter.
       *
       * Logged loudly, because a silently dropped notification is exactly what
       * this must not become. The MESSAGE only — a payload could carry an email
       * address, and an error log is not a place for one.
       */
      logger.error('Domain event handler failed', {
        event,
        message: error.message,
      });
    }
  }

  return { delivered, failed };
}

/** Remove every subscription. Test isolation only — never call in production. */
export function __clearSubscribers() {
  subscribers.clear();
}

export default { DOMAIN_EVENTS, ORDER_EVENTS, on, emit };
