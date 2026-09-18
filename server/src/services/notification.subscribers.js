import { DOMAIN_EVENTS, on } from '../domain/events.js';
import Order from '../models/Order.js';
import SellerProfile from '../models/SellerProfile.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import Payment from '../models/Payment.js';
import Commission from '../models/Commission.js';
import Payout from '../models/Payout.js';
import Dispute from '../models/Dispute.js';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import Product from '../models/Product.js';
import SponsoredCampaign from '../models/SponsoredCampaign.js';
import logger from '../config/logger.js';
import notificationService from './notification.service.js';
import { formatMoney } from '../utils/money.js';
import { RECIPIENT_TYPE } from '../constants/notifications.js';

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

    ...['PRODUCT_APPROVED', 'PRODUCT_REJECTED', 'PRODUCT_SUSPENDED'].map((type) =>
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
          rfqId: rfq._id.toString(),
        },
      });
    }),

    on(DOMAIN_EVENTS.RFQ_CLARIFICATION_REQUESTED, async ({ rfqId }) => {
      const rfq = await RFQ.findById(rfqId).catch(() => null);
      if (!rfq) return;

      await notify({
        type: 'B2B_RFQ_CLARIFICATION',
        recipientId: rfq.buyer,
        recipientType: RECIPIENT_TYPE.CUSTOMER,
        scope: 'rfq',
        scopeId: rfq._id,
        sourceEvent: DOMAIN_EVENTS.RFQ_CLARIFICATION_REQUESTED,
        data: { rfqNumber: rfq.rfqNumber, rfqId: rfq._id.toString() },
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
          rfqId: rfq._id.toString(),
        },
      });
    }),

    ...[
      ['QUOTATION_SUBMITTED', 'B2B_QUOTATION_SUBMITTED'],
      ['QUOTATION_REVISED', 'B2B_QUOTATION_REVISED'],
    ].map(([event, type]) =>
      on(DOMAIN_EVENTS[event], async ({ quotationId }) => {
        const quotation = await Quotation.findById(quotationId).catch(() => null);
        if (!quotation) return;

        await notify({
          type,
          recipientId: quotation.buyer,
          recipientType: RECIPIENT_TYPE.CUSTOMER,
          scope: 'quotation',
          // The version is in the scope so a revision notifies again while a
          // replay of the same revision does not.
          scopeId: `${quotation._id}:${quotation.currentVersion ?? 1}`,
          sourceEvent: DOMAIN_EVENTS[event],
          data: {
            quotationNumber: quotation.quotationNumber,
            rfqNumber: quotation.rfqNumber ?? '',
            amount: formatMoney(quotation.totals?.grandTotal ?? 0),
            quotationId: quotation._id.toString(),
          },
        });
      }),
    ),

    on(DOMAIN_EVENTS.QUOTATION_ACCEPTED, async ({ quotationId, orderId }) => {
      const quotation = await Quotation.findById(quotationId).catch(() => null);
      if (!quotation) return;

      const seller = await sellerUser(quotation.seller);
      if (!seller?.user) return;

      const order = orderId ? await Order.findById(orderId).catch(() => null) : null;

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
          orderId: order?._id?.toString() ?? '',
        },
      });
    }),

    on(DOMAIN_EVENTS.QUOTATION_REJECTED, async ({ quotationId, reason }) => {
      const quotation = await Quotation.findById(quotationId).catch(() => null);
      if (!quotation) return;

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
          quotationId: quotation._id.toString(),
        },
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
     * Affiliate
     *
     * Never the customer, never the seller, never an order id. An affiliate is
     * owed a figure and an explanation of how it was reached — Phase H made
     * that decision for the commission DTO and it holds here (L34).
     * ==================================================================== */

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
