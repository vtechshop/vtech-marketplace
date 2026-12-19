import User from '../models/User.js';
import SellerProfile from '../models/SellerProfile.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import Dispute from '../models/Dispute.js';
import RFQ from '../models/RFQ.js';
import Quotation from '../models/Quotation.js';
import Inventory from '../models/Inventory.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import Commission from '../models/Commission.js';
import SponsoredCampaign from '../models/SponsoredCampaign.js';
import SpaceBooking from '../models/SpaceBooking.js';
import sellerService from './seller.service.js';
import settlementService from './settlement.service.js';
import payoutService from './payout.service.js';
import {
  AFFILIATE_STATUS,
  CAMPAIGN_STATUS,
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  CHANNELS,
  COMMISSION_STATUS,
  DISPUTE_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PRODUCT_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  ADMIN DASHBOARD — server-side counts, and nothing else.
 * ==========================================================================
 *
 * EVERY FIGURE IS COMPUTED IN THE DATABASE
 * ----------------------------------------
 * `countDocuments` with a filter, or a `$group` aggregation. Nothing here loads
 * documents to count them, and nothing is counted in the browser. A dashboard
 * that fetched ten thousand orders so the frontend could total them would work
 * on a demo and fall over on the first real week.
 *
 * WHY THE QUERIES LOOK THE WAY THEY DO
 * ------------------------------------
 * Every filter below matches an index that already exists for the domain's own
 * queries — `Order { status, paymentStatus, createdAt }`, `Product { status }`,
 * `SellerProfile { status }`, `SponsoredCampaign { status, submittedAt }`. No
 * index was added for the dashboard, and no filter here would force a
 * collection scan on a field nobody else queries.
 *
 * Phase O owns performance properly. This phase only has to avoid being the
 * reason it is needed.
 *
 * MONEY COMES FROM THE LEDGER, NOT FROM AN APPROXIMATION
 * ------------------------------------------------------
 * Phase J deliberately totalled no money here, on the grounds that a dashboard
 * figure which approximates the ledger is one somebody quotes in a meeting and
 * then has to reconcile against the real one.
 *
 * Phase K built the real one. So the financial block below is not computed
 * here at all — it delegates to `settlement.service.js` and `payout.service.js`,
 * which aggregate the immutable ledger and the payout collection directly. The
 * number on this page and the number on the settlement screen are the same
 * query, so they cannot disagree.
 *
 * Seller and affiliate money stay separate the whole way up. They are different
 * collections, they are summed by different services, and nothing on this page
 * adds them together.
 */

/**
 * Run a map of named count queries concurrently.
 *
 * `Promise.all` over the whole set rather than one round trip each: these are
 * a dozen independent counts, and doing them in series would make the page wait
 * for the sum of their latencies instead of the slowest one.
 */
async function counts(spec) {
  const entries = Object.entries(spec);
  const values = await Promise.all(entries.map(([, run]) => run()));
  return Object.fromEntries(entries.map(([name], index) => [name, values[index]]));
}

/**
 * The operational summary.
 *
 * Grouped by the area an operator would go to next, so the page can render
 * each block as a card that links somewhere useful.
 */
export async function getSummary() {
  const [people, catalogue, commerce, procurement, growth, finance] = await Promise.all([
    counts({
      users: () => User.countDocuments({}),
      activeUsers: () => User.countDocuments({ status: 'ACTIVE' }),
      suspendedUsers: () => User.countDocuments({ status: 'SUSPENDED' }),
      sellers: () => SellerProfile.countDocuments({}),
      approvedSellers: () => SellerProfile.countDocuments({ status: SELLER_STATUS.APPROVED }),
      /**
       * The queue an operator acts on — counted by the service that OWNS that
       * queue, so the number on the dashboard and the rows behind the "Open"
       * button cannot describe different populations.
       *
       * This used to count seller profiles in PENDING or UNDER_REVIEW. Those
       * are not the same thing: a PENDING profile is a seller who registered
       * and never submitted documents, so there is nothing to review and the
       * next move is theirs. The card read "8 — awaiting verification review"
       * while the queue behind it was empty, which is exactly what it should
       * have read: 0.
       */
      sellersAwaitingReview: () => sellerService.countAwaitingVerificationReview(),
      /** Phase 3. Business buyer applications submitted and not yet decided. */
      businessBuyersAwaitingReview: () => BusinessBuyerApplication.countDocuments({ status: 'PENDING' }),
      /**
       * Those eight are still worth knowing about — they are just not review
       * work. Reported separately, under wording that says what they are.
       */
      sellersAwaitingDocuments: () =>
        SellerProfile.countDocuments({
          status: { $in: [SELLER_STATUS.PENDING, SELLER_STATUS.CHANGES_REQUIRED] },
        }),
      suspendedSellers: () => SellerProfile.countDocuments({ status: SELLER_STATUS.SUSPENDED }),
    }),

    counts({
      products: () => Product.countDocuments({}),
      publishedProducts: () => Product.countDocuments({ status: PRODUCT_STATUS.PUBLISHED }),
      productsAwaitingReview: () =>
        Product.countDocuments({ status: PRODUCT_STATUS.PENDING_REVIEW }),
      suspendedProducts: () => Product.countDocuments({ status: PRODUCT_STATUS.SUSPENDED }),
      // An operational warning, not a financial figure: stock that is tracked,
      // has a threshold set, and has fallen to or below it.
      lowStockProducts: () =>
        Inventory.countDocuments({
          trackInventory: true,
          lowStockThreshold: { $gt: 0 },
          $expr: { $lte: ['$buckets.ALL.available', '$lowStockThreshold'] },
        }),
      outOfStockProducts: () =>
        Inventory.countDocuments({ trackInventory: true, 'buckets.ALL.available': 0 }),
    }),

    counts({
      orders: () => Order.countDocuments({}),
      b2cOrders: () => Order.countDocuments({ channel: CHANNELS.B2C }),
      b2bOrders: () => Order.countDocuments({ channel: CHANNELS.B2B }),
      awaitingPayment: () => Order.countDocuments({ status: ORDER_STATUS.PAYMENT_PENDING }),
      awaitingFulfilment: () =>
        Order.countDocuments({
          status: { $in: [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PROCESSING] },
        }),
      inTransit: () =>
        Order.countDocuments({
          status: { $in: [ORDER_STATUS.SHIPPED, ORDER_STATUS.IN_TRANSIT] },
        }),
      cancelledOrders: () => Order.countDocuments({ status: ORDER_STATUS.CANCELLED }),
      refundRequested: () => Order.countDocuments({ status: ORDER_STATUS.REFUND_REQUESTED }),
      paidOrders: () => Order.countDocuments({ paymentStatus: PAYMENT_STATUS.VERIFIED }),
      failedPayments: () => Payment.countDocuments({ status: 'FAILED' }),
      refundedPayments: () => Payment.countDocuments({ status: 'REFUNDED' }),
    }),

    counts({
      openRfqs: () =>
        RFQ.countDocuments({ status: { $nin: ['DRAFT', 'WON', 'LOST', 'EXPIRED', 'WITHDRAWN', 'REJECTED'] } }),
      liveQuotations: () =>
        Quotation.countDocuments({ status: { $in: ['SUBMITTED', 'VIEWED', 'NEGOTIATING', 'REVISED'] } }),
      // THE queue this phase exists to serve.
      openDisputes: () =>
        Dispute.countDocuments({
          status: { $in: [DISPUTE_STATUS.OPEN, DISPUTE_STATUS.SELLER_RESPONDED] },
        }),
      disputesUnderReview: () =>
        Dispute.countDocuments({ status: DISPUTE_STATUS.UNDER_REVIEW }),
      resolvedDisputes: () =>
        Dispute.countDocuments({
          status: { $in: [DISPUTE_STATUS.RESOLVED, DISPUTE_STATUS.REJECTED] },
        }),
    }),

    counts({
      affiliates: () => AffiliateProfile.countDocuments({}),
      activeAffiliates: () =>
        AffiliateProfile.countDocuments({ status: AFFILIATE_STATUS.ACTIVE }),
      affiliatesAwaitingReview: () =>
        AffiliateProfile.countDocuments({ status: AFFILIATE_STATUS.PENDING }),
      pendingCommissions: () =>
        Commission.countDocuments({ status: COMMISSION_STATUS.PENDING }),
      payableCommissions: () =>
        Commission.countDocuments({ status: COMMISSION_STATUS.PAYABLE }),
      campaigns: () => SponsoredCampaign.countDocuments({}),
      activeCampaigns: () =>
        SponsoredCampaign.countDocuments({ status: CAMPAIGN_STATUS.ACTIVE }),
      campaignsAwaitingReview: () =>
        SponsoredCampaign.countDocuments({ status: CAMPAIGN_STATUS.SUBMITTED }),
      /**
       * The fixed-placement system, counted BESIDE the campaigns above, not
       * instead of them: the two are separate products and both run. Placements
       * are sold by month, so these count bookings rather than campaigns.
       */
      sponsoredPlacements: () => SpaceBooking.countDocuments({}),
      livePlacements: () =>
        SpaceBooking.countDocuments({ displayStatus: BOOKING_DISPLAY_STATUS.LIVE }),
      creativeAwaitingReview: () =>
        SpaceBooking.countDocuments({ approvalStatus: BOOKING_APPROVAL_STATUS.SUBMITTED }),
    }),

    /**
     * Phase K. The financial position, read from the services that own it.
     *
     * Four independent aggregations, run concurrently with everything above, so
     * the page still costs one round trip's latency rather than the sum of
     * thirty.
     */
    (async () => {
      const [settlement, payouts, affiliate, exceptions] = await Promise.all([
        settlementService.platformTotals(),
        payoutService.payoutTotals(),
        payoutService.affiliateTotals(),
        payoutService.listExceptions({ limit: 1 }),
      ]);

      return {
        seller: {
          held: settlement.seller.held,
          payable: settlement.seller.payable,
          processing: settlement.seller.processing,
          paid: settlement.seller.paid,
        },
        platform: settlement.platform,
        // Kept in its own block, never added to the seller figures.
        affiliate,
        payouts,
        /** Payouts whose outcome nobody knows. The one figure that needs a human. */
        reconciliationExceptions: exceptions.total,
      };
    })(),
  ]);

  return {
    people,
    catalogue,
    commerce,
    procurement,
    growth,
    finance,
    /**
     * The four queues an operator opens this page to check, lifted out so the
     * UI does not have to know which block each one lives in.
     */
    actionRequired: {
      sellers: people.sellersAwaitingReview,
      /** Phase 3. Business buyer applications waiting for a decision. */
      businessBuyers: people.businessBuyersAwaitingReview,
      products: catalogue.productsAwaitingReview,
      disputes: procurement.openDisputes,
      campaigns: growth.campaignsAwaitingReview,
      /** Sponsored-space creative a vendor has submitted for approval. */
      sponsoredCreative: growth.creativeAwaitingReview,
      affiliates: growth.affiliatesAwaitingReview,
      /** Phase K. A payout in limbo holds a seller's money hostage. */
      payouts: finance.reconciliationExceptions,
    },
    generatedAt: new Date(),
  };
}

export const adminDashboardService = Object.freeze({ getSummary });

export default adminDashboardService;
