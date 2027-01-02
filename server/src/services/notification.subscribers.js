import { DOMAIN_EVENTS, on } from '../domain/events.js';
import Order from '../models/Order.js';
import SellerProfile from '../models/SellerProfile.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import Payment from '../models/Payment.js';
import Commission from '../models/Commission.js';
import Payout from '../models/Payout.js';
import Dispute from '../models/Dispute.js';
import ReplacementRequest from '../models/ReplacementRequest.js';
import { reasonLabel, statusLabel } from './replacement.service.js';
import SpaceAuction from '../models/SpaceAuction.js';
import SpaceBid from '../models/SpaceBid.js';
import SpaceBooking from '../models/SpaceBooking.js';
import SpacePayment from '../models/SpacePayment.js';
import PlatformFeePayment from '../models/PlatformFeePayment.js';
import SponsoredSpace from '../models/SponsoredSpace.js';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import QuotationVersion from '../models/QuotationVersion.js';
import Product from '../models/Product.js';
import ProductAiReview from '../models/ProductAiReview.js';
import { holdKeyFor, holdReasonsFor, holdReasonsText } from './productReviewHold.service.js';
import Conversation from '../models/Conversation.js';
import SponsoredCampaign from '../models/SponsoredCampaign.js';
import logger from '../config/logger.js';
import notificationService from './notification.service.js';
import { formatMoney } from '../utils/money.js';
import { RECIPIENT_TYPE } from '../constants/notifications.js';
import {
  AUCTION_STATUS,
  BOOKING_PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  SPACE_BID_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  NOTIFICATION SUBSCRIBERS — the entire coupling to the rest of the platform.
 * ==========================================================================
 *
 * Payment does not know notifications exist. Fulfilment does not. Payout does
 * not. They emit facts about what happened, and this file subscribes — exactly
 * as `affiliate.subscribers.js` and `settlement.subscribers.js` do, and for the
 * same reason: a `sendEmail()` inside the payment transaction would be a new
 * way for a payment to fail every time somebody added a message (L10, L62).
 *
 * -------------------------------------------------------------------------
 * EVERY HANDLER OBSERVES. NONE DECIDES.
 * -------------------------------------------------------------------------
 * Nothing here works out whether an order is really delivered, whether a seller
 * should be approved, or whether a payout succeeded. Those decisions were made
 * and committed by their owning services before the event fired. A handler that
 * needed to re-check one would be a sign the rule belongs in that domain (L61).
 *
 * -------------------------------------------------------------------------
 * EVERY HANDLER IS IDEMPOTENT AND DERIVABLE
 * -------------------------------------------------------------------------
 * The bus swallows handler failures, so an event CAN be lost. That is only
 * survivable because:
 *
 *   - `notificationService.create()` is idempotent on a deterministic key, so a
 *     replay produces one notification, refused by the database rather than by
 *     a check two callers would both pass.
 *   - Every handler reads the domain to build its payload, so a lost event can
 *     be replayed later from domain state alone.
 *
 * An event bus without both properties is one that silently stops telling
 * people things.
 *
 * -------------------------------------------------------------------------
 * A MISSING RECIPIENT IS NOT AN ERROR
 * -------------------------------------------------------------------------
 * Orders outlive accounts. A seller profile can be deleted while an event about
 * a six-month-old order is still in flight. Every lookup below returns quietly
 * rather than throwing — a stack trace in the log of a business flow that did
 * nothing wrong is noise that hides the failures that matter (L11).
 *
 * -------------------------------------------------------------------------
 * WHAT GOES INTO A PAYLOAD
 * -------------------------------------------------------------------------
 * Reference numbers, formatted amounts, and reason codes. Never a customer
 * name in a seller's notification, never dispute evidence, never a bank detail,
 * never an internal ledger figure. `notification.service.js` filters against
 * the type's allowlist as a backstop, but the intent is that nothing
 * inappropriate is offered in the first place (L63).
 */

let registered = false;
let unsubscribers = [];

/* ========================================================================== *
 * Recipient resolution
 * ========================================================================== */

/** The User behind a seller profile, or null. Never throws. */
async function sellerUser(sellerId) {
  if (!sellerId) return null;
  const seller = await SellerProfile.findById(sellerId).select('user businessName').catch(() => null);
  return seller ?? null;
}

/** The User behind an affiliate profile, or null. Never throws. */
async function affiliateUser(affiliateId) {
  if (!affiliateId) return null;
  return AffiliateProfile.findById(affiliateId).select('user displayName').catch(() => null);
}
/* ========================================================================== *
 * Sponsored placement helpers
 * ========================================================================== */

/**
 * The advertising inventory a booking or auction refers to.
 *
 * Only the display name is read. A space also carries a reserve price, and a
 * reserve price is commercial information no vendor notification has any
 * business repeating.
 */
async function spaceName(spaceId) {
  if (!spaceId) return null;
  const space = await SponsoredSpace.findById(spaceId).select('name').catch(() => null);
  return space?.name ?? null;
}

/**
 * "October 2026" from the month's first instant.
 *
 * Asia/Kolkata, because that is the timezone the month boundaries were computed
 * in. Rendering a period in UTC would name the wrong month for anything falling
 * in the first five and a half hours of it.
 */
function monthLabel(periodStart, fallback) {
  if (!periodStart) return fallback ?? null;
  try {
    return periodStart.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return fallback ?? null;
  }
}

/** A calendar day, in India's timezone: "30 Dec 2027". */
function dayLabel(date) {
  if (!date) return null;
  try {
    return new Date(date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  } catch {
    return null;
  }
}

/** A deadline a person can act on, in the timezone the auction runs in. */
function deadlineLabel(date) {
  if (!date) return null;
  try {
    return date.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return null;
  }
}

/**
 * The payment window that was actually granted, in hours.
 *
 * Derived from the auction rather than re-read from configuration: a winner is
 * told the window THEY were given, not whatever the setting happens to say when
 * the message is built.
 */
function windowHours(auction) {
  if (!auction?.awardedAt || !auction?.paymentDeadlineAt) return null;
  const hours = Math.round((auction.paymentDeadlineAt - auction.awardedAt) / 3_600_000);
  return hours > 0 ? hours : null;
}

/**
 * Everyone who bid on ONE auction, each with their own highest bid.
 *
 * The only place a sponsored notification's audience is more than one seller,
 * and it reads the bids of a single auction — so it cannot reach anybody who
 * did not bid on it. `lapsed` marks a seller whose own award expired unpaid.
 */
async function biddersOf(auctionId) {
  const bids = await SpaceBid.find({ auction: auctionId })
    .select('seller amount status')
    .lean()
    .catch(() => []);

  const bySeller = new Map();
  for (const bid of bids) {
    const key = String(bid.seller);
    const entry = bySeller.get(key) ?? { seller: bid.seller, amount: 0, lapsed: false };
    entry.amount = Math.max(entry.amount, bid.amount);
    if (bid.status === SPACE_BID_STATUS.EXPIRED_UNPAID) entry.lapsed = true;
    bySeller.set(key, entry);
  }
  return [...bySeller.values()];
}

/**
 * A payment that was genuinely applied, with its booking — or null.
 *
 * "The gateway captured it" is not enough. A payment captured for a placement
 * that had already been released stays PAID, carries a failure saying it was
 * not applied, and leaves the booking unpaid; nothing may be announced for it.
 */
async function settledPayment(paymentId) {
  const payment = await SpacePayment.findById(paymentId).catch(() => null);
  if (!payment || payment.status !== PAYMENT_TXN_STATUS.PAID || payment.failure?.code) return null;

  const booking = await SpaceBooking.findById(payment.booking).catch(() => null);
  if (!booking || booking.paymentStatus !== BOOKING_PAYMENT_STATUS.PAID) return null;
  if (String(booking.payment) !== String(payment._id)) return null;

  return { payment, booking };
}

/**
 * Tell an auction's losing bidders — once its outcome is FINAL.
 *
 * Final means the winner has paid, or the month went unsold. An award alone is
 * not final: an unpaid winner lapses and the next bidder is awarded, so telling
 * the runner-up they lost at award time would be telling them something that
 * may stop being true two days later. Called before that point, this returns
 * having told nobody.
 *
 * Not told: the winner, and anyone whose own award lapsed unpaid — they have
 * already been told exactly that (`SPACE_AWARD_EXPIRED`), and it is the truer
 * account of what happened to them. Nobody is told who won, or for how much.
 */
async function tellLosers(auctionId) {
  const auction = await SpaceAuction.findById(auctionId).catch(() => null);
  if (!auction) return;

  const paid = auction.status === AUCTION_STATUS.AWARDED && Boolean(auction.winnerSettledAt);
  if (!paid && auction.status !== AUCTION_STATUS.UNSOLD) return;

  const name = await spaceName(auction.space);
  const period = monthLabel(auction.periodStart, auction.period);

  for (const bidder of await biddersOf(auction._id)) {
    if (bidder.lapsed) continue;
    if (auction.winner && String(bidder.seller) === String(auction.winner)) continue;

    // eslint-disable-next-line no-await-in-loop
    const seller = await sellerUser(bidder.seller);
    if (!seller?.user) continue;

    // eslint-disable-next-line no-await-in-loop
    await notify({
      type: 'SPACE_AUCTION_LOST',
      recipientId: seller.user,
      recipientType: RECIPIENT_TYPE.VENDOR,
      scope: 'spaceAuction',
      scopeId: auction._id,
      sourceEvent: DOMAIN_EVENTS.SPACE_AUCTION_LOST,
      data: { spaceName: name, period, yourBid: formatMoney(bidder.amount) },
    });
  }
}

/**
 * The instant of the most recent decision on one axis.
 *
 * This is what makes a SECOND approval or rejection its own notification. The
 * idempotency key is built from it, so replaying one decision is refused while a
 * genuinely new decision on a revised creative gets through — a vendor who
 * resubmits and is rejected again must be told again.
 */
function lastDecisionAt(booking, axis, to) {
  const entries = (booking?.statusHistory ?? []).filter(
    (entry) => entry.axis === axis && entry.to === to,
  );
  const last = entries[entries.length - 1];
  return last?.at ? new Date(last.at).getTime() : null;
}


/* ========================================================================== *
 * Procurement helpers
 * ========================================================================== */

/**
 * What a request is about, in a few words: "CutMaster 1200W Heavy Grinder", or
 * "CutMaster 1200W Heavy Grinder and 2 more". Read from the version when there
 * is one (the terms being talked about), else the request's own lines.
 */
function requestSubject(rfq, version = null) {
  const lines = version?.lines?.length ? version.lines : rfq?.lines ?? [];
  if (lines.length === 0) return 'your request';
  const first = lines[0].name;
  return lines.length > 1 ? `${first} and ${lines.length - 1} more` : first;
}

/**
 * "₹1,150.00 per unit for 100 units" — or, across several products, the number
 * of products, since one unit price would misdescribe the rest.
 */
function priceSummary(version) {
  const lines = version?.lines ?? [];
  if (lines.length === 0) return 'new terms';
  if (lines.length > 1) return `new prices on ${lines.length} products`;
  const [line] = lines;
  const unit = line.unit || 'unit';
  const plural = line.quantity === 1 || unit.endsWith('s') ? unit : `${unit}s`;
  return `${formatMoney(line.unitPrice)} per ${unit} for ${line.quantity} ${plural}`;
}

/** A quotation with its request and the terms it currently carries. Never throws. */
async function negotiationContext(quotationId) {
  const quotation = await Quotation.findById(quotationId).catch(() => null);
  if (!quotation) return null;
  const [rfq, version] = await Promise.all([
    RFQ.findById(quotation.rfq).catch(() => null),
    quotation.currentVersion ? QuotationVersion.findById(quotation.currentVersion).catch(() => null) : null,
  ]);
  return { quotation, rfq, version };
}

/** Fire-and-log. A notification that fails must never reach the emitter. */
async function notify(payload) {
  const result = await notificationService.create(payload).catch((error) => {
    logger.error('Notification creation threw', { type: payload?.type, message: error.message });
    return { created: false, reason: 'ERROR' };
  });

  return result;
}

/** Tell every administrator. Used only for operational exceptions (L35). */
async function notifyAdmins(payload) {
  const admins = await notificationService.adminRecipients();
  if (admins.length === 0) return { created: 0 };

  return notificationService.createMany(admins, {
    ...payload,
    recipientType: RECIPIENT_TYPE.ADMIN,
  });
}

/* ========================================================================== *
 * Registration
 * ========================================================================== */

export function registerNotificationSubscribers() {
  if (registered) return unsubscribers;

  unsubscribers = [
    /* ==================================================================== *
     * Orders and payment
     * ==================================================================== */

    /**
     * The money arrived and the order is confirmed.
     *
     * ONE notification for the buyer, not two. "Payment received" and "order
     * confirmed" are the same fact from the customer's point of view, and
     * sending both is the spam L32 warns against.
     *
     * The seller is told separately, because for them it is a different fact:
     * work has arrived.
     */
    on(DOMAIN_EVENTS.PAID, async ({ orderId }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      const payment = await Payment.findOne({ order: order._id, status: 'PAID' }).sort({
        createdAt: -1,
      });

      await notify({
        type: 'ORDER_PAYMENT_SUCCESS',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: order._id,
        sourceEvent: DOMAIN_EVENTS.PAID,
        data: {
          orderNumber: order.orderNumber,
          amount: formatMoney(payment?.amount ?? order.totals.grandTotal),
          orderId: order._id.toString(),
        },
      });

      /**
       * Cash on delivery told its sellers when it was CONFIRMED — that is when
       * their work arrived. This PAID is the cash being collected afterwards,
       * so repeating "order received" now would be a second, wrong notice.
       */
      if (order.payment?.method === 'COD') return;

      // Each seller hears only about the order, never about the customer.
      for (const sellerId of order.sellers ?? []) {
        // eslint-disable-next-line no-await-in-loop
        const seller = await sellerUser(sellerId);
        if (!seller?.user) continue;

        // eslint-disable-next-line no-await-in-loop
        await notify({
          type: 'SELLER_ORDER_RECEIVED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'order',
          scopeId: order._id,
          sourceEvent: DOMAIN_EVENTS.PAID,
          data: {
            orderNumber: order.orderNumber,
            itemCount: order.items.filter(
              (item) => item.seller.toString() === sellerId.toString(),
            ).length,
            orderId: order._id.toString(),
          },
        });
      }
    }),

    /**
     * Cash on delivery accepted. The buyer learns what they owe; each seller
     * learns work has arrived — the notice an online order gets on PAID, which
     * a COD order reaches only later, when the cash is collected.
     */
    on(DOMAIN_EVENTS.ORDER_COD_CONFIRMED, async ({ orderId }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      await notify({
        type: 'ORDER_COD_CONFIRMED',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: order._id,
        sourceEvent: DOMAIN_EVENTS.ORDER_COD_CONFIRMED,
        data: {
          orderNumber: order.orderNumber,
          amount: formatMoney(order.totals.grandTotal),
          orderId: order._id.toString(),
        },
      });

      for (const sellerId of order.sellers ?? []) {
        // eslint-disable-next-line no-await-in-loop
        const seller = await sellerUser(sellerId);
        if (!seller?.user) continue;

        // eslint-disable-next-line no-await-in-loop
        await notify({
          type: 'SELLER_ORDER_RECEIVED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'order',
          scopeId: order._id,
          sourceEvent: DOMAIN_EVENTS.ORDER_COD_CONFIRMED,
          data: {
            orderNumber: order.orderNumber,
            itemCount: order.items.filter(
              (item) => item.seller.toString() === sellerId.toString(),
            ).length,
            orderId: order._id.toString(),
          },
        });
      }
    }),

    on(DOMAIN_EVENTS.ORDER_SHIPPED, async ({ orderId, carrier, trackingReference }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      await notify({
        type: 'ORDER_SHIPPED',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: order._id,
        sourceEvent: DOMAIN_EVENTS.ORDER_SHIPPED,
        data: {
          orderNumber: order.orderNumber,
          carrier: carrier ?? 'our courier',
          trackingReference: trackingReference ?? 'not available yet',
          orderId: order._id.toString(),
        },
      });
    }),

    on(DOMAIN_EVENTS.DELIVERED, async ({ orderId }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      await notify({
        type: 'ORDER_DELIVERED',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: order._id,
        sourceEvent: DOMAIN_EVENTS.DELIVERED,
        data: { orderNumber: order.orderNumber, orderId: order._id.toString() },
      });
    }),

    on(DOMAIN_EVENTS.CANCELLED, async ({ orderId, reason }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      const data = {
        orderNumber: order.orderNumber,
        reason: reason ?? 'No reason was given.',
        orderId: order._id.toString(),
      };

      await notify({
        type: 'ORDER_CANCELLED',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: order._id,
        sourceEvent: DOMAIN_EVENTS.CANCELLED,
        data,
      });

      for (const sellerId of order.sellers ?? []) {
        // eslint-disable-next-line no-await-in-loop
        const seller = await sellerUser(sellerId);
        if (!seller?.user) continue;

        // eslint-disable-next-line no-await-in-loop
        await notify({
          type: 'SELLER_ORDER_CANCELLED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'order',
          scopeId: order._id,
          sourceEvent: DOMAIN_EVENTS.CANCELLED,
          data,
        });
      }
    }),

    /**
     * Money went back.
     *
     * The key carries the REFUNDED TOTAL, so a partial refund followed by
     * another produces two notifications — which is correct, they are two
     * separate movements of money — while a replayed event for the same total
     * produces one.
     */
    on(DOMAIN_EVENTS.REFUNDED, async ({ orderId, amount }) => {
      const order = await Order.findById(orderId);
      if (!order) return;

      const refunded = amount ?? order.refundedAmount ?? 0;

      await notify({
        type: 'ORDER_REFUNDED',
        recipientId: order.user,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'order',
        scopeId: `${order._id}:${refunded}`,
        sourceEvent: DOMAIN_EVENTS.REFUNDED,
        data: {
          orderNumber: order.orderNumber,
          amount: formatMoney(refunded),
          orderId: order._id.toString(),
        },
      });
    }),

    /* ==================================================================== *
     * Seller onboarding
     * ==================================================================== */

    on(DOMAIN_EVENTS.SELLER_SUBMITTED, async ({ sellerId }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user) return;

      await notify({
        type: 'SELLER_SUBMITTED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'seller',
        scopeId: sellerId,
        sourceEvent: DOMAIN_EVENTS.SELLER_SUBMITTED,
        data: { businessName: seller.businessName },
      });

      // The moderation queue grew. Administrators only.
      await notifyAdmins({
        type: 'ADMIN_SELLER_AWAITING_REVIEW',
        scope: 'seller',
        scopeId: sellerId,
        sourceEvent: DOMAIN_EVENTS.SELLER_SUBMITTED,
        data: { businessName: seller.businessName },
      });
    }),

    ...['SELLER_APPROVED', 'SELLER_REJECTED', 'SELLER_CHANGES_REQUESTED', 'SELLER_SUSPENDED', 'SELLER_REACTIVATED'].map(
      (type) =>
        on(DOMAIN_EVENTS[type], async ({ sellerId, reason }) => {
          const seller = await sellerUser(sellerId);
          if (!seller?.user) return;

          await notify({
            type,
            recipientId: seller.user,
            recipientType: RECIPIENT_TYPE.VENDOR,
            scope: 'seller',
            scopeId: sellerId,
            sourceEvent: DOMAIN_EVENTS[type],
            data: {
              businessName: seller.businessName,
              reason: reason ?? 'No further detail was given.',
            },
          });
        }),
    ),

    /* ==================================================================== *
     * Catalogue
     * ==================================================================== */

    ...['PRODUCT_APPROVED', 'PRODUCT_REJECTED', 'PRODUCT_SUSPENDED', 'PRODUCT_REINSTATED'].map((type) =>
      on(DOMAIN_EVENTS[type], async ({ productId, reason }) => {
        const product = await Product.findById(productId).select('name seller').catch(() => null);
        if (!product) return;

        const seller = await sellerUser(product.seller);
        if (!seller?.user) return;

        await notify({
          type,
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'product',
          scopeId: productId,
          sourceEvent: DOMAIN_EVENTS[type],
          data: {
            productName: product.name,
            reason: reason ?? 'No further detail was given.',
            productId: product._id.toString(),
          },
        });
      }),
    ),

    /**
     * A submitted product waits for an administrator: the AI review did not
     * let it through, or none ran. The seller hears why (only when a review
     * ran); the administrators hear that the queue grew. One notice each per
     * submission — the key is the product's current content.
     */
    on(DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW, async ({ productId, reviewId = null }) => {
      const product = await Product.findById(productId).catch(() => null);
      if (!product || product.status !== 'PENDING_REVIEW') return;

      const key = holdKeyFor(product);
      const seller = await sellerUser(product.seller);

      if (reviewId && seller?.user) {
        const review = await ProductAiReview.findById(reviewId).lean().catch(() => null);
        if (review && String(review.product) === String(product._id)) {
          await notify({
            type: 'PRODUCT_HELD_FOR_REVIEW',
            recipientId: seller.user,
            recipientType: RECIPIENT_TYPE.VENDOR,
            scope: 'productHold',
            scopeId: key,
            sourceEvent: DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW,
            data: {
              productName: product.name,
              reasons: holdReasonsText(holdReasonsFor(review)),
              productId: product._id.toString(),
            },
          });
        }
      }

      await notifyAdmins({
        type: 'ADMIN_PRODUCT_AWAITING_REVIEW',
        scope: 'productHold',
        scopeId: key,
        sourceEvent: DOMAIN_EVENTS.PRODUCT_HELD_FOR_REVIEW,
        data: { productName: product.name, businessName: seller?.businessName ?? 'A seller' },
      });
    }),

    /* ---- A seller's category request ----------------------------------- */

    /** The approval queue grew. Administrators only. */
    on(DOMAIN_EVENTS.CATEGORY_REQUESTED, async ({ categoryId, categoryName, sellerId }) => {
      const seller = sellerId ? await sellerUser(sellerId) : null;

      await notifyAdmins({
        type: 'ADMIN_CATEGORY_AWAITING_REVIEW',
        scope: 'category',
        scopeId: categoryId,
        sourceEvent: DOMAIN_EVENTS.CATEGORY_REQUESTED,
        data: { categoryName, businessName: seller?.businessName ?? 'A seller' },
      });
    }),

    /**
     * The seller hears the answer. The payload carries the name: a rejected
     * request no longer exists to be read.
     */
    ...['CATEGORY_APPROVED', 'CATEGORY_REJECTED'].map((type) =>
      on(DOMAIN_EVENTS[type], async ({ categoryId, categoryName, sellerId, reason }) => {
        if (!sellerId) return;
        const seller = await sellerUser(sellerId);
        if (!seller?.user) return;

        await notify({
          type,
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'category',
          scopeId: categoryId,
          sourceEvent: DOMAIN_EVENTS[type],
          data: { categoryName, reason: reason ?? 'No further detail was given.' },
        });
      }),
    ),

    /* ==================================================================== *
     * B2B procurement
     * ==================================================================== */

    on(DOMAIN_EVENTS.RFQ_SUBMITTED, async ({ rfqId }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      const seller = await sellerUser(rfq.seller);
      if (!seller?.user) return;

      await notify({
        type: 'B2B_RFQ_SUBMITTED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'rfq',
        scopeId: rfq._id,
        sourceEvent: DOMAIN_EVENTS.RFQ_SUBMITTED,
        data: {
          rfqNumber: rfq.rfqNumber,
          lineCount: rfq.lines?.length ?? 0,
          productName: requestSubject(rfq),
          rfqId: rfq._id.toString(),
        },
      });
    }),

    /**
     * A buyer opened a thread about a listing. Tell the supplier who owns it.
     *
     * The recipient is resolved from the CONVERSATION's seller, which
     * `openForProduct` took from the listing — never from the request. So the
     * supplier notified is the supplier of the product being read, and no
     * caller can redirect it.
     *
     * Idempotent by `scope` + `scopeId`: the key is
     * `conversation:<id>:user:<supplier>:B2B_PRODUCT_ENQUIRY` behind a unique
     * index, so a replayed event produces no second notification even though
     * the emit itself only fires on creation.
     */
    on(DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED, async ({ conversationId }) => {
      const conversation = await Conversation.findById(conversationId).catch(() => null);
      if (!conversation?.product) return;

      const seller = await sellerUser(conversation.seller);
      if (!seller?.user) return;

      /**
       * Read for the name and SKU only. A listing deleted between the click and
       * this handler leaves the thread intact, so the notification still goes
       * out — with the subject the thread recorded at the time.
       */
      const product = await Product.findById(conversation.product)
        .select('name sku')
        .catch(() => null);

      const productName = product?.name ?? conversation.subject ?? 'your listing';
      const sku = product?.sku ?? null;

      await notify({
        type: 'B2B_PRODUCT_ENQUIRY',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'conversation',
        scopeId: conversation._id,
        sourceEvent: DOMAIN_EVENTS.PRODUCT_ENQUIRY_OPENED,
        data: {
          productName,
          sku,
          // Composed here so an absent SKU leaves no empty brackets behind.
          productLabel: sku ? `${productName} (${sku})` : productName,
          conversationId: conversation._id.toString(),
        },
      });
    }),

    on(DOMAIN_EVENTS.RFQ_CLARIFICATION_REQUESTED, async ({ rfqId }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      // One notification per question: the newest question is in the scope, so
      // a second question notifies again while a replay of the first does not.
      const question = rfq.clarifications?.at(-1);

      await notify({
        type: 'B2B_RFQ_CLARIFICATION',
        recipientId: rfq.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'rfq',
        scopeId: `${rfq._id}:${question?._id ?? 'q'}`,
        sourceEvent: DOMAIN_EVENTS.RFQ_CLARIFICATION_REQUESTED,
        data: { rfqNumber: rfq.rfqNumber, productName: requestSubject(rfq), rfqId: rfq._id.toString() },
      });
    }),

    on(DOMAIN_EVENTS.RFQ_CLARIFICATION_ANSWERED, async ({ rfqId, clarificationId }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      const seller = await sellerUser(rfq.seller);
      if (!seller?.user) return;

      await notify({
        type: 'B2B_CLARIFICATION_ANSWERED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'rfq',
        scopeId: `${rfq._id}:${clarificationId ?? 'a'}`,
        sourceEvent: DOMAIN_EVENTS.RFQ_CLARIFICATION_ANSWERED,
        data: { rfqNumber: rfq.rfqNumber, productName: requestSubject(rfq), rfqId: rfq._id.toString() },
      });
    }),

    on(DOMAIN_EVENTS.RFQ_REJECTED, async ({ rfqId, reason }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      await notify({
        type: 'B2B_RFQ_DECLINED',
        recipientId: rfq.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'rfq',
        scopeId: rfq._id,
        sourceEvent: DOMAIN_EVENTS.RFQ_REJECTED,
        data: {
          rfqNumber: rfq.rfqNumber,
          reason: reason ?? 'No reason was given.',
          productName: requestSubject(rfq),
          rfqId: rfq._id.toString(),
        },
      });
    }),

    on(DOMAIN_EVENTS.RFQ_EXPIRED, async ({ rfqId }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      const data = { rfqNumber: rfq.rfqNumber, productName: requestSubject(rfq), rfqId: rfq._id.toString() };

      await notify({
        type: 'B2B_RFQ_EXPIRED',
        recipientId: rfq.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'rfq',
        scopeId: rfq._id,
        sourceEvent: DOMAIN_EVENTS.RFQ_EXPIRED,
        data,
      });

      const seller = await sellerUser(rfq.seller);
      if (!seller?.user) return;
      await notify({
        type: 'B2B_RFQ_EXPIRED_SELLER',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'rfq',
        scopeId: rfq._id,
        sourceEvent: DOMAIN_EVENTS.RFQ_EXPIRED,
        data,
      });
    }),

    /**
     * Every move in the negotiation that the OTHER side has to answer.
     *
     * The version number is in the scope, so each new set of terms notifies
     * once and a replay of the same one does not. The payload is the terms'
     * own figures, read from the version that was just written.
     */
    ...[
      ['QUOTATION_SUBMITTED', 'B2B_QUOTATION_SUBMITTED', 'buyer'],
      ['QUOTATION_REVISED', 'B2B_QUOTATION_REVISED', 'buyer'],
      ['QUOTATION_COUNTER_ACCEPTED', 'B2B_COUNTER_ACCEPTED', 'buyer'],
      ['QUOTATION_COUNTERED', 'B2B_COUNTER_RECEIVED', 'seller'],
    ].map(([event, type, to]) =>
      on(DOMAIN_EVENTS[event], async ({ quotationId }) => {
        const context = await negotiationContext(quotationId);
        if (!context) return;
        const { quotation, rfq, version } = context;

        let recipientId = quotation.buyer;
        let recipientType = RECIPIENT_TYPE.CUSTOMER;
        if (to === 'seller') {
          const seller = await sellerUser(quotation.seller);
          if (!seller?.user) return;
          recipientId = seller.user;
          recipientType = RECIPIENT_TYPE.VENDOR;
        }

        await notify({
          type,
          recipientId,
          recipientType,
          scope: 'quotation',
          scopeId: `${quotation._id}:${quotation.versionCount ?? 1}`,
          sourceEvent: DOMAIN_EVENTS[event],
          data: {
            quotationNumber: quotation.quotationNumber,
            rfqNumber: rfq?.rfqNumber ?? '',
            productName: requestSubject(rfq, version),
            priceSummary: priceSummary(version),
            amount: formatMoney(version?.totals?.grandTotal ?? quotation.grandTotal ?? 0),
            quotationId: quotation._id.toString(),
            rfqId: quotation.rfq.toString(),
          },
        });
      }),
    ),

    on(DOMAIN_EVENTS.QUOTATION_ACCEPTED, async ({ quotationId, orderId }) => {
      const context = await negotiationContext(quotationId);
      if (!context) return;
      const { quotation, rfq, version } = context;

      const order = orderId ? await Order.findById(orderId).catch(() => null) : null;
      const productName = requestSubject(rfq, version);

      // The buyer's own record of what their acceptance became.
      if (order) {
        await notify({
          type: 'B2B_QUOTE_ORDER_CREATED',
          recipientId: quotation.buyer,
          recipientType: RECIPIENT_TYPE.CUSTOMER,
          scope: 'quotation',
          scopeId: quotation._id,
          sourceEvent: DOMAIN_EVENTS.QUOTATION_ACCEPTED,
          data: {
            orderNumber: order.orderNumber,
            productName,
            amount: formatMoney(version?.totals?.grandTotal ?? quotation.grandTotal ?? 0),
            orderId: order._id.toString(),
          },
        });
      }

      const seller = await sellerUser(quotation.seller);
      if (!seller?.user) return;

      await notify({
        type: 'B2B_QUOTATION_ACCEPTED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'quotation',
        scopeId: quotation._id,
        sourceEvent: DOMAIN_EVENTS.QUOTATION_ACCEPTED,
        data: {
          quotationNumber: quotation.quotationNumber,
          orderNumber: order?.orderNumber ?? '',
          productName,
          orderId: order?._id?.toString() ?? '',
        },
      });
    }),

    on(DOMAIN_EVENTS.QUOTATION_REJECTED, async ({ quotationId, reason }) => {
      const context = await negotiationContext(quotationId);
      if (!context) return;
      const { quotation, rfq, version } = context;

      const seller = await sellerUser(quotation.seller);
      if (!seller?.user) return;

      await notify({
        type: 'B2B_QUOTATION_REJECTED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'quotation',
        scopeId: quotation._id,
        sourceEvent: DOMAIN_EVENTS.QUOTATION_REJECTED,
        data: {
          quotationNumber: quotation.quotationNumber,
          reason: reason ?? 'No reason was given.',
          rfqNumber: rfq?.rfqNumber ?? '',
          productName: requestSubject(rfq, version),
          quotationId: quotation._id.toString(),
          rfqId: quotation.rfq.toString(),
        },
      });
    }),

    on(DOMAIN_EVENTS.QUOTATION_EXPIRED, async ({ quotationId }) => {
      const context = await negotiationContext(quotationId);
      if (!context) return;
      const { quotation, rfq, version } = context;

      const data = {
        quotationNumber: quotation.quotationNumber,
        rfqNumber: rfq?.rfqNumber ?? '',
        productName: requestSubject(rfq, version),
        rfqId: quotation.rfq.toString(),
      };

      await notify({
        type: 'B2B_QUOTATION_EXPIRED',
        recipientId: quotation.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'quotation',
        scopeId: quotation._id,
        sourceEvent: DOMAIN_EVENTS.QUOTATION_EXPIRED,
        data,
      });

      const seller = await sellerUser(quotation.seller);
      if (!seller?.user) return;
      await notify({
        type: 'B2B_QUOTATION_EXPIRED_SELLER',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'quotation',
        scopeId: quotation._id,
        sourceEvent: DOMAIN_EVENTS.QUOTATION_EXPIRED,
        data,
      });
    }),

    /* ==================================================================== *
     * Disputes
     *
     * A case number, a reason CODE, and a link. Never the description, never
     * the evidence, never the correspondence — an email is forwarded far more
     * often than a login is shared (L39).
     * ==================================================================== */

    on(DOMAIN_EVENTS.DISPUTE_OPENED, async ({ disputeId }) => {
      const dispute = await Dispute.findById(disputeId).catch(() => null);
      if (!dispute) return;

      const seller = await sellerUser(dispute.seller);
      const order = await Order.findById(dispute.order).select('orderNumber').catch(() => null);

      const data = {
        disputeNumber: dispute.disputeNumber,
        orderNumber: order?.orderNumber ?? '',
        reason: dispute.reason,
        disputeId: dispute._id.toString(),
      };

      if (seller?.user) {
        await notify({
          type: 'B2B_DISPUTE_OPENED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'dispute',
          scopeId: dispute._id,
          sourceEvent: DOMAIN_EVENTS.DISPUTE_OPENED,
          data,
        });
      }

      await notifyAdmins({
        type: 'ADMIN_DISPUTE_OPENED',
        scope: 'dispute',
        scopeId: dispute._id,
        sourceEvent: DOMAIN_EVENTS.DISPUTE_OPENED,
        data,
      });
    }),

    on(DOMAIN_EVENTS.DISPUTE_RESPONDED, async ({ disputeId, responseCount }) => {
      const dispute = await Dispute.findById(disputeId).catch(() => null);
      if (!dispute) return;

      await notify({
        type: 'B2B_DISPUTE_RESPONSE',
        recipientId: dispute.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'dispute',
        // The response count, so each new response notifies once.
        scopeId: `${dispute._id}:${responseCount ?? dispute.responses?.length ?? 0}`,
        sourceEvent: DOMAIN_EVENTS.DISPUTE_RESPONDED,
        data: { disputeNumber: dispute.disputeNumber, disputeId: dispute._id.toString() },
      });
    }),

    on(DOMAIN_EVENTS.DISPUTE_RESOLVED, async ({ disputeId, outcome }) => {
      const dispute = await Dispute.findById(disputeId).catch(() => null);
      if (!dispute) return;

      const data = {
        disputeNumber: dispute.disputeNumber,
        outcome: (outcome ?? dispute.resolution?.outcome ?? '').replace(/_/g, ' ').toLowerCase(),
        disputeId: dispute._id.toString(),
      };

      await notify({
        type: 'B2B_DISPUTE_RESOLVED',
        recipientId: dispute.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'dispute',
        scopeId: dispute._id,
        sourceEvent: DOMAIN_EVENTS.DISPUTE_RESOLVED,
        data,
      });

      const seller = await sellerUser(dispute.seller);
      if (seller?.user) {
        await notify({
          type: 'B2B_DISPUTE_RESOLVED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'dispute',
          scopeId: dispute._id,
          sourceEvent: DOMAIN_EVENTS.DISPUTE_RESOLVED,
          data,
        });
      }
    }),

    /* ==================================================================== *
     * Retail replacement requests
     *
     * The request number, the product, a reason or status label, and a link.
     * Never the description, the photos or a party's note (same rule as
     * disputes): those stay behind sign-in on the request.
     * ==================================================================== */

    on(DOMAIN_EVENTS.REPLACEMENT_REQUESTED, async ({ replacementId }) => {
      const request = await ReplacementRequest.findById(replacementId).catch(() => null);
      if (!request) return;

      const data = {
        requestNumber: request.requestNumber,
        orderNumber: request.orderNumber,
        productName: request.product?.name ?? '',
        reason: reasonLabel(request.reason),
        replacementId: request._id.toString(),
        orderId: request.order.toString(),
      };

      const seller = await sellerUser(request.seller);
      if (seller?.user) {
        await notify({
          type: 'SELLER_REPLACEMENT_REQUESTED',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'replacement',
          scopeId: request._id,
          sourceEvent: DOMAIN_EVENTS.REPLACEMENT_REQUESTED,
          data,
        });
      }

      await notifyAdmins({
        type: 'ADMIN_REPLACEMENT_REQUESTED',
        scope: 'replacement',
        scopeId: request._id,
        sourceEvent: DOMAIN_EVENTS.REPLACEMENT_REQUESTED,
        data,
      });
    }),

    on(DOMAIN_EVENTS.REPLACEMENT_STATUS_CHANGED, async ({ replacementId, status, byType, sequence }) => {
      const request = await ReplacementRequest.findById(replacementId).catch(() => null);
      if (!request) return;

      const data = {
        requestNumber: request.requestNumber,
        orderNumber: request.orderNumber,
        productName: request.product?.name ?? '',
        status: statusLabel(status ?? request.status),
        replacementId: request._id.toString(),
        orderId: request.order.toString(),
      };
      // The history position, so every change notifies once and a replay does not.
      const scopeId = `${request._id}:${sequence ?? request.statusHistory?.length ?? 0}`;

      await notify({
        type: 'REPLACEMENT_STATUS_CHANGED',
        recipientId: request.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'replacement',
        scopeId,
        sourceEvent: DOMAIN_EVENTS.REPLACEMENT_STATUS_CHANGED,
        data,
      });

      // The seller made the change themselves; they hear about an administrator's.
      if (byType !== 'ADMIN') return;
      const seller = await sellerUser(request.seller);
      if (!seller?.user) return;
      await notify({
        type: 'SELLER_REPLACEMENT_UPDATED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'replacement',
        scopeId,
        sourceEvent: DOMAIN_EVENTS.REPLACEMENT_STATUS_CHANGED,
        data,
      });
    }),

    /* ==================================================================== *
     * Affiliate
     *
     * Never the customer, never the seller, never an order id. An affiliate is
     * owed a figure and an explanation of how it was reached — Phase H made
     * that decision for the commission DTO and it holds here (L34).
     * ==================================================================== */

    /**
     * An application from the Create Account page. The applicant is told it
     * arrived (in the affiliate inbox, which is open to applicants), and the
     * review queue grew, so administrators are told too.
     */
    /* --- Business buyer verification (Phase 3) ----------------------------- */
    on(DOMAIN_EVENTS.BUYER_APPLICATION_SUBMITTED, async ({ applicationId, userId, round }) => {
      const application = await BusinessBuyerApplication.findById(applicationId, { legalName: 1 }).lean();
      const businessName = application?.legalName ?? 'your business';

      await notify({
        type: 'BUYER_APPLICATION_RECEIVED',
        recipientId: userId,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'businessBuyer',
        // Per round: a resubmission is a new submission, and is told so.
        scopeId: `${applicationId}:${round ?? 0}`,
        sourceEvent: DOMAIN_EVENTS.BUYER_APPLICATION_SUBMITTED,
        data: { businessName },
      });

      await notifyAdmins({
        type: 'ADMIN_BUYER_AWAITING_REVIEW',
        scope: 'businessBuyer',
        // Per round: a resubmission is a new submission, and is told so.
        scopeId: `${applicationId}:${round ?? 0}`,
        sourceEvent: DOMAIN_EVENTS.BUYER_APPLICATION_SUBMITTED,
        data: { businessName },
      });
    }),

    ...['BUYER_APPROVED', 'BUYER_CHANGES_REQUESTED', 'BUYER_REJECTED', 'BUYER_REVOKED'].map((type) =>
      on(DOMAIN_EVENTS[type], async ({ applicationId, userId, reason, round }) => {
        const application = await BusinessBuyerApplication.findById(applicationId, { legalName: 1 }).lean();
        await notify({
          type,
          recipientId: userId,
          recipientType: RECIPIENT_TYPE.CUSTOMER,
          scope: 'businessBuyer',
          scopeId: `${applicationId}:${round ?? 0}`,
          sourceEvent: DOMAIN_EVENTS[type],
          data: {
            businessName: application?.legalName ?? 'your business',
            ...(type !== 'BUYER_APPROVED' && { reason: reason ?? 'No further detail was given.' }),
          },
        });
      }),
    ),

    on(DOMAIN_EVENTS.AFFILIATE_APPLIED, async ({ affiliateId }) => {
      const affiliate = await affiliateUser(affiliateId);
      if (!affiliate?.user) return;
      const displayName = affiliate.displayName ?? 'your account';

      await notify({
        type: 'AFFILIATE_APPLICATION_RECEIVED',
        recipientId: affiliate.user,
        recipientType: RECIPIENT_TYPE.AFFILIATE,
        scope: 'affiliate',
        scopeId: affiliateId,
        sourceEvent: DOMAIN_EVENTS.AFFILIATE_APPLIED,
        data: { displayName },
      });

      await notifyAdmins({
        type: 'ADMIN_AFFILIATE_AWAITING_REVIEW',
        scope: 'affiliate',
        scopeId: affiliateId,
        sourceEvent: DOMAIN_EVENTS.AFFILIATE_APPLIED,
        data: { displayName },
      });
    }),

    ...['AFFILIATE_APPROVED', 'AFFILIATE_REJECTED', 'AFFILIATE_SUSPENDED', 'AFFILIATE_REACTIVATED'].map(
      (type) =>
        on(DOMAIN_EVENTS[type], async ({ affiliateId, reason }) => {
          const affiliate = await affiliateUser(affiliateId);
          if (!affiliate?.user) return;

          await notify({
            type,
            recipientId: affiliate.user,
            recipientType: RECIPIENT_TYPE.AFFILIATE,
            scope: 'affiliate',
            scopeId: affiliateId,
            sourceEvent: DOMAIN_EVENTS[type],
            data: {
              displayName: affiliate.displayName ?? 'your account',
              reason: reason ?? 'No further detail was given.',
            },
          });
        }),
    ),

    ...[
      ['COMMISSION_APPROVED', 'AFFILIATE_COMMISSION_APPROVED'],
      ['COMMISSION_PAYABLE', 'AFFILIATE_COMMISSION_PAYABLE'],
      ['COMMISSION_REVERSED', 'AFFILIATE_COMMISSION_REVERSED'],
    ].map(([event, type]) =>
      on(DOMAIN_EVENTS[event], async ({ commissionId, reason }) => {
        const commission = await Commission.findById(commissionId).catch(() => null);
        if (!commission) return;

        const affiliate = await affiliateUser(commission.affiliate);
        if (!affiliate?.user) return;

        await notify({
          type,
          recipientId: affiliate.user,
          recipientType: RECIPIENT_TYPE.AFFILIATE,
          scope: 'commission',
          scopeId: commission._id,
          sourceEvent: DOMAIN_EVENTS[event],
          data: {
            orderNumber: commission.orderNumber,
            amount: formatMoney(
              event === 'COMMISSION_REVERSED'
                ? commission.reversedAmount
                : commission.amount - commission.reversedAmount,
            ),
            reason: reason ?? 'The order was refunded or cancelled.',
          },
        });
      }),
    ),

    /* ==================================================================== *
     * Settlement and payout
     *
     * Notification NEVER controls payout state. The payout is authoritative
     * and has already settled by the time this runs (L36).
     * ==================================================================== */

    on(DOMAIN_EVENTS.SETTLEMENT_PAYABLE, async ({ sellerId, amount }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user || !amount) return;

      await notify({
        type: 'SETTLEMENT_PAYABLE',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'settlement',
        // Bucketed by day, so a seller with fifty releasing entries gets one
        // "your earnings are available" rather than fifty.
        scopeId: `${sellerId}:${new Date().toISOString().slice(0, 10)}`,
        sourceEvent: DOMAIN_EVENTS.SETTLEMENT_PAYABLE,
        data: { amount: formatMoney(amount) },
      });
    }),

    on(DOMAIN_EVENTS.SETTLEMENT_REVERSED, async ({ sellerId, orderNumber, amount, reason }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user) return;

      await notify({
        type: 'SETTLEMENT_REVERSED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'settlement',
        scopeId: `${sellerId}:${orderNumber}:${amount}`,
        sourceEvent: DOMAIN_EVENTS.SETTLEMENT_REVERSED,
        data: {
          orderNumber: orderNumber ?? '',
          amount: formatMoney(amount ?? 0),
          reason: reason ?? 'The order was refunded.',
        },
      });
    }),

    ...[
      ['PAYOUT_REQUESTED', 'PAYOUT_REQUESTED'],
      ['PAYOUT_PAID', 'PAYOUT_PAID'],
      ['PAYOUT_FAILED', 'PAYOUT_FAILED'],
    ].map(([event, type]) =>
      on(DOMAIN_EVENTS[event], async ({ payoutId }) => {
        const payout = await Payout.findById(payoutId).catch(() => null);
        if (!payout) return;

        const owner =
          payout.payeeType === 'AFFILIATE'
            ? await affiliateUser(payout.affiliate)
            : await sellerUser(payout.seller);

        if (!owner?.user) return;

        await notify({
          type,
          recipientId: owner.user,
          recipientType:
            payout.payeeType === 'AFFILIATE' ? RECIPIENT_TYPE.AFFILIATE : RECIPIENT_TYPE.VENDOR,
          scope: 'payout',
          scopeId: payout._id,
          sourceEvent: DOMAIN_EVENTS[event],
          data: {
            payoutNumber: payout.payoutNumber,
            amount: formatMoney(payout.amount),
            // Already masked in storage. The full number is never stored.
            maskedAccount: payout.destination?.last4
              ? `••••${payout.destination.last4}`
              : 'your bank account',
            reason: payout.failureReason ?? 'No reason was given by the bank.',
          },
        });

        // A failed payout is an operational exception, not just the payee's
        // problem — somebody has to work out why.
        if (event === 'PAYOUT_FAILED') {
          await notifyAdmins({
            type: 'ADMIN_PAYOUT_FAILED',
            scope: 'payout',
            scopeId: payout._id,
            sourceEvent: DOMAIN_EVENTS[event],
            data: {
              payoutNumber: payout.payoutNumber,
              amount: formatMoney(payout.amount),
              reason: payout.failureReason ?? 'No reason was given.',
            },
          });
        }
      }),
    ),

    /**
     * A payout nobody can account for.
     *
     * ADMINISTRATORS ONLY. The payee is deliberately not told: "we do not know
     * whether you were paid" is alarming, actionable by nobody, and usually
     * resolves within minutes once somebody asks the provider.
     */
    on(DOMAIN_EVENTS.PAYOUT_UNKNOWN, async ({ payoutId }) => {
      const payout = await Payout.findById(payoutId).catch(() => null);
      if (!payout) return;

      await notifyAdmins({
        type: 'ADMIN_PAYOUT_UNKNOWN',
        scope: 'payout',
        scopeId: payout._id,
        sourceEvent: DOMAIN_EVENTS.PAYOUT_UNKNOWN,
        data: {
          payoutNumber: payout.payoutNumber,
          amount: formatMoney(payout.amount),
        },
      });
    }),

    /* ==================================================================== *
     * Sponsored ads
     *
     * Never a customer. Bid amounts and spend are the seller's commercial
     * information and appear nowhere a buyer can see (L41).
     * ==================================================================== */

    on(DOMAIN_EVENTS.CAMPAIGN_SUBMITTED, async ({ campaignId }) => {
      const campaign = await SponsoredCampaign.findById(campaignId).catch(() => null);
      if (!campaign) return;

      await notifyAdmins({
        type: 'ADMIN_CAMPAIGN_AWAITING_REVIEW',
        scope: 'campaign',
        scopeId: campaign._id,
        sourceEvent: DOMAIN_EVENTS.CAMPAIGN_SUBMITTED,
        data: { campaignName: campaign.name },
      });
    }),

    ...[
      ['CAMPAIGN_APPROVED', 'AD_CAMPAIGN_APPROVED'],
      ['CAMPAIGN_REJECTED', 'AD_CAMPAIGN_REJECTED'],
      ['CAMPAIGN_PAUSED', 'AD_CAMPAIGN_PAUSED'],
      ['CAMPAIGN_ENDED', 'AD_CAMPAIGN_ENDED'],
      ['CAMPAIGN_BUDGET_EXHAUSTED', 'AD_BUDGET_EXHAUSTED'],
    ].map(([event, type]) =>
      on(DOMAIN_EVENTS[event], async ({ campaignId, reason }) => {
        const campaign = await SponsoredCampaign.findById(campaignId).catch(() => null);
        if (!campaign) return;

        const seller = await sellerUser(campaign.seller);
        if (!seller?.user) return;

        await notify({
          type,
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'campaign',
          scopeId: campaign._id,
          sourceEvent: DOMAIN_EVENTS[event],
          data: {
            campaignName: campaign.name,
            reason: reason ?? 'No further detail was given.',
            campaignId: campaign._id.toString(),
          },
        });
      }),
    ),

    /* ==================================================================== *
     * Sponsored placements — the fixed-placement monthly auction
     * ====================================================================
     *
     * WHAT A VENDOR IS TOLD, AND WHAT THEY ARE NEVER TOLD
     * ---------------------------------------------------
     * Told: their own space, their own month, their own winning amount, their
     * own deadline, their own rejection reason. Never: who else bid, how many
     * others bid, what the next highest offer was, or who took a slot they
     * lost. Every handler but two resolves exactly ONE recipient — the seller
     * on the auction, bid or booking. The two that address several
     * (`closing soon`, `lost`) go through `biddersOf`, which reads the bids of
     * ONE auction and nothing else, and each recipient is told only about their
     * own bid — so the audience cannot widen past the people who bid.
     *
     * The award notification is the one that matters most. A winner has a
     * payment window measured in hours, and `expireUnpaidAwards` hands the slot
     * to the next bidder when it elapses. Before this existed that clock ran in
     * silence, and a vendor could lose a placement they never knew they had won.
     */

    /**
     * Won — and the clock is running.
     *
     * Fires on the first award AND on every re-award, which is what tells a
     * runner-up they are now the winner. The recipient is part of the
     * idempotency key, so a re-award to a different seller is a new message
     * while a replayed event for the same seller is refused by the database.
     */
    on(DOMAIN_EVENTS.SPACE_AUCTION_WON, async ({ auctionId }) => {
      const auction = await SpaceAuction.findById(auctionId).catch(() => null);
      if (!auction?.winner) return;

      const seller = await sellerUser(auction.winner);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_AUCTION_WON',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceAuction',
        scopeId: auction._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_AUCTION_WON,
        data: {
          spaceName: await spaceName(auction.space),
          period: monthLabel(auction.periodStart, auction.period),
          winning: auction.winningAmount === null ? null : formatMoney(auction.winningAmount),
          deadline: deadlineLabel(auction.paymentDeadlineAt),
          hours: windowHours(auction),
        },
      });
    }),

    /**
     * The deadline is close and the money has not arrived.
     *
     * ONE reminder per winner per auction, and the idempotency key is what
     * guarantees it: the sweep runs every fifteen minutes, so without that a
     * vendor would be told some ninety times. No `remindedAt` column was added —
     * the notification's own uniqueness already answers "have we said this", and
     * a second source of that truth is a second thing to keep in step.
     */
    on(DOMAIN_EVENTS.SPACE_PAYMENT_DUE, async ({ auctionId }) => {
      const auction = await SpaceAuction.findById(auctionId).catch(() => null);
      if (!auction?.winner || auction.winnerSettledAt) return;

      const seller = await sellerUser(auction.winner);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_PAYMENT_DUE',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceAuction',
        scopeId: auction._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_PAYMENT_DUE,
        data: {
          spaceName: await spaceName(auction.space),
          period: monthLabel(auction.periodStart, auction.period),
          winning: auction.winningAmount === null ? null : formatMoney(auction.winningAmount),
          deadline: deadlineLabel(auction.paymentDeadlineAt),
        },
      });
    }),

    /**
     * An attempt failed. The booking is still theirs.
     *
     * Keyed on the PAYMENT rather than the booking, so each failed attempt is
     * its own message — a vendor who tries twice and fails twice has had two
     * things happen to them, and being told once would hide the second.
     */
    on(DOMAIN_EVENTS.SPACE_PAYMENT_FAILED, async ({ paymentId }) => {
      const payment = await SpacePayment.findById(paymentId).catch(() => null);
      if (!payment) return;

      const booking = await SpaceBooking.findById(payment.booking).catch(() => null);
      if (!booking) return;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      const auction = await SpaceAuction.findById(booking.auction)
        .select('paymentDeadlineAt')
        .catch(() => null);

      await notify({
        type: 'SPACE_PAYMENT_FAILED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spacePayment',
        scopeId: payment._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_PAYMENT_FAILED,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
          winning: formatMoney(payment.amount),
          deadline: deadlineLabel(auction?.paymentDeadlineAt),
          /**
           * A stable sentence, not the provider's own words. A gateway message
           * can name an internal code, a bank, or the cardholder, and none of
           * those belong in a stored notification body.
           */
          reason: 'The payment was not completed.',
        },
      });
    }),

    /**
     * The window closed unpaid and the slot went back.
     *
     * By the time this runs the auction has already been reset — winner, amount
     * and deadline are null again — so everything is read from the BID that
     * lapsed. That row is the record of what this seller actually offered.
     */
    on(DOMAIN_EVENTS.SPACE_AWARD_EXPIRED, async ({ auctionId, bidId }) => {
      const bid = await SpaceBid.findById(bidId).catch(() => null);
      if (!bid) return;

      const seller = await sellerUser(bid.seller);
      if (!seller?.user) return;

      const auction = await SpaceAuction.findById(auctionId).catch(() => null);
      if (!auction) return;

      await notify({
        type: 'SPACE_AWARD_EXPIRED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBid',
        scopeId: bid._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_AWARD_EXPIRED,
        data: {
          spaceName: await spaceName(auction.space),
          period: monthLabel(auction.periodStart, auction.period),
          winning: formatMoney(bid.amount),
        },
      });
    }),

    /**
     * Outbid. One recipient: the seller of the bid that was displaced.
     *
     * Keyed on that BID, so the same displacement replayed is refused while a
     * vendor who bids again and is outbid again is told again. `leading` is the
     * amount now in front, which every vendor already sees on the auction
     * screen — never whose it is.
     */
    on(DOMAIN_EVENTS.SPACE_BID_OUTBID, async ({ auctionId, bidId }) => {
      const bid = await SpaceBid.findById(bidId).catch(() => null);
      if (!bid) return;

      const auction = await SpaceAuction.findById(auctionId).catch(() => null);
      if (!auction?.highestBid) return;

      // Leading again by the time this runs, or never displaced by anyone else.
      if (String(auction.highestBid.seller) === String(bid.seller)) return;

      const seller = await sellerUser(bid.seller);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_BID_OUTBID',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBid',
        scopeId: bid._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_BID_OUTBID,
        data: {
          spaceName: await spaceName(auction.space),
          period: monthLabel(auction.periodStart, auction.period),
          yourBid: formatMoney(bid.amount),
          leading: formatMoney(auction.highestBid.amount),
          auctionId: auction._id.toString(),
        },
      });
    }),

    /**
     * Bidding closes within the day. Told to the auction's own bidders, once
     * each — the sweep emits on every run and the key refuses the repeats.
     */
    on(DOMAIN_EVENTS.SPACE_AUCTION_CLOSING_SOON, async ({ auctionId }) => {
      const auction = await SpaceAuction.findById(auctionId).catch(() => null);
      if (!auction || auction.status !== AUCTION_STATUS.OPEN) return;

      const name = await spaceName(auction.space);
      const period = monthLabel(auction.periodStart, auction.period);
      const closes = deadlineLabel(auction.bidsCloseAt);

      for (const bidder of await biddersOf(auction._id)) {
        // eslint-disable-next-line no-await-in-loop
        const seller = await sellerUser(bidder.seller);
        if (!seller?.user) continue;

        // eslint-disable-next-line no-await-in-loop
        await notify({
          type: 'SPACE_AUCTION_CLOSING_SOON',
          recipientId: seller.user,
          recipientType: RECIPIENT_TYPE.VENDOR,
          scope: 'spaceAuction',
          scopeId: auction._id,
          sourceEvent: DOMAIN_EVENTS.SPACE_AUCTION_CLOSING_SOON,
          data: {
            spaceName: name,
            period,
            closes,
            yourBid: formatMoney(bidder.amount),
            auctionId: auction._id.toString(),
          },
        });
      }
    }),

    /**
     * The money arrived and was applied. One recipient: the seller who paid.
     *
     * Emitted only after the settling transaction commits, and checked again
     * here against the rows themselves — a payment that was captured but
     * applied to nothing carries a failure and leaves its booking unpaid, and
     * is told nothing. Keyed on the payment, so a replayed webhook is refused.
     */
    on(DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED, async ({ paymentId }) => {
      const settled = await settledPayment(paymentId);
      if (!settled) return;
      const { payment, booking } = settled;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_PAYMENT_RECEIVED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spacePayment',
        scopeId: payment._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
          amount: formatMoney(payment.amount),
        },
      });
    }),

    /**
     * The winner paid, so everyone else has now lost for good.
     *
     * A second handler on the same event rather than a second emit in the
     * payment service: the settlement has one line to say and it has said it.
     */
    on(DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED, async ({ paymentId }) => {
      const settled = await settledPayment(paymentId);
      if (settled) await tellLosers(settled.booking.auction);
    }),

    /** The month went unsold. Final too, and the same people are told. */
    on(DOMAIN_EVENTS.SPACE_AUCTION_LOST, async ({ auctionId }) => {
      await tellLosers(auctionId);
    }),

    /**
     * Moderation decided. Both outcomes reach the same vendor.
     *
     * The scope id carries the DECISION instant, so a revised creative judged a
     * second time produces a second notification rather than being swallowed as
     * a duplicate of the first.
     */
    on(DOMAIN_EVENTS.SPACE_CONTENT_APPROVED, async ({ bookingId }) => {
      const booking = await SpaceBooking.findById(bookingId).catch(() => null);
      if (!booking) return;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      const at = lastDecisionAt(booking, 'APPROVAL', 'APPROVED') ?? booking.approvedAt?.getTime();

      await notify({
        type: 'SPACE_CONTENT_APPROVED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBooking',
        scopeId: `${booking._id}:approved:${at ?? 'once'}`,
        sourceEvent: DOMAIN_EVENTS.SPACE_CONTENT_APPROVED,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
        },
      });
    }),

    on(DOMAIN_EVENTS.SPACE_CONTENT_REJECTED, async ({ bookingId }) => {
      const booking = await SpaceBooking.findById(bookingId).catch(() => null);
      if (!booking) return;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      const at = lastDecisionAt(booking, 'APPROVAL', 'REJECTED');

      await notify({
        type: 'SPACE_CONTENT_REJECTED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBooking',
        scopeId: `${booking._id}:rejected:${at ?? 'once'}`,
        sourceEvent: DOMAIN_EVENTS.SPACE_CONTENT_REJECTED,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
          // The moderator wrote this for the vendor to read.
          reason: booking.rejectionReason ?? 'No reason was recorded.',
        },
      });
    }),

    /**
     * The month started, and the month finished.
     *
     * IN_APP only. A placement beginning or ending on schedule is exactly what
     * the vendor paid for and already expects; an email for each would be the
     * spam the catalogue header warns against. Both transitions happen once per
     * booking, so the booking id alone is a sufficient key.
     */
    on(DOMAIN_EVENTS.SPACE_PLACEMENT_LIVE, async ({ bookingId }) => {
      const booking = await SpaceBooking.findById(bookingId).catch(() => null);
      if (!booking) return;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_PLACEMENT_LIVE',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBooking',
        scopeId: booking._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_PLACEMENT_LIVE,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
        },
      });
    }),

    on(DOMAIN_EVENTS.SPACE_PLACEMENT_ENDED, async ({ bookingId }) => {
      const booking = await SpaceBooking.findById(bookingId).catch(() => null);
      if (!booking) return;

      const seller = await sellerUser(booking.seller);
      if (!seller?.user) return;

      await notify({
        type: 'SPACE_PLACEMENT_ENDED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'spaceBooking',
        scopeId: booking._id,
        sourceEvent: DOMAIN_EVENTS.SPACE_PLACEMENT_ENDED,
        data: {
          spaceName: await spaceName(booking.space),
          period: monthLabel(booking.periodStart, booking.period),
        },
      });
    }),

    /* --- Annual vendor platform fee ------------------------------------- *
     *
     * Keyed by the seller and the DUE DATE, so a sweep that runs every hour
     * sends each reminder once, and a new period starts a new set.
     */

    on(DOMAIN_EVENTS.PLATFORM_FEE_REMINDER, async ({ sellerId, dueAt, amount, days }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user || !dueAt) return;
      await notify({
        type: 'PLATFORM_FEE_REMINDER',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'platformFee',
        scopeId: `${sellerId}:${new Date(dueAt).toISOString().slice(0, 10)}:d${days}`,
        sourceEvent: DOMAIN_EVENTS.PLATFORM_FEE_REMINDER,
        data: { amount: formatMoney(amount), dueDate: dayLabel(dueAt), days },
      });
    }),

    on(DOMAIN_EVENTS.PLATFORM_FEE_GRACE, async ({ sellerId, dueAt, graceEndsAt, amount }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user || !dueAt) return;
      await notify({
        type: 'PLATFORM_FEE_GRACE',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'platformFee',
        scopeId: `${sellerId}:${new Date(dueAt).toISOString().slice(0, 10)}:grace`,
        sourceEvent: DOMAIN_EVENTS.PLATFORM_FEE_GRACE,
        data: { amount: formatMoney(amount), graceEndDate: dayLabel(graceEndsAt) },
      });
    }),

    on(DOMAIN_EVENTS.PLATFORM_FEE_LAPSED, async ({ sellerId, dueAt, amount }) => {
      const seller = await sellerUser(sellerId);
      if (!seller?.user || !dueAt) return;
      await notify({
        type: 'PLATFORM_FEE_LAPSED',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'platformFee',
        scopeId: `${sellerId}:${new Date(dueAt).toISOString().slice(0, 10)}:lapsed`,
        sourceEvent: DOMAIN_EVENTS.PLATFORM_FEE_LAPSED,
        data: { amount: formatMoney(amount) },
      });
    }),

    on(DOMAIN_EVENTS.PLATFORM_FEE_PAID, async ({ paymentId }) => {
      const payment = await PlatformFeePayment.findById(paymentId)
        .select('seller amount status periodTo')
        .catch(() => null);
      if (!payment || payment.status !== 'PAID' || !payment.periodTo) return;
      const seller = await sellerUser(payment.seller);
      if (!seller?.user) return;
      await notify({
        type: 'PLATFORM_FEE_PAID',
        recipientId: seller.user,
        recipientType: RECIPIENT_TYPE.VENDOR,
        scope: 'platformFeePayment',
        scopeId: payment._id,
        sourceEvent: DOMAIN_EVENTS.PLATFORM_FEE_PAID,
        data: { amount: formatMoney(payment.amount), paidThroughDate: dayLabel(payment.periodTo) },
      });
    }),
  ];

  registered = true;
  return unsubscribers;
}

/** Test isolation only. Never call in production. */
export function __unregisterNotificationSubscribers() {
  for (const off of unsubscribers) off();
  unsubscribers = [];
  registered = false;
}

export default registerNotificationSubscribers;
