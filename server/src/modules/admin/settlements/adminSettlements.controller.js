import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated, sendCreated } from '../../../utils/ApiResponse.js';
import settlementService from '../../../services/settlement.service.js';
import payoutService from '../../../services/payout.service.js';
import payoutProfileService from '../../../services/payoutProfile.service.js';
import easySplitVendorService from '../../../services/easySplitVendor.service.js';
import SellerBalance from '../../../models/SellerBalance.js';
import { payoutsConfigured } from '../../../services/payout/providers/index.js';
import { PAYEE_TYPE, BOOKING_PAYMENT_STATUS } from '../../../constants/status.js';
import gatewaySettlementService from '../../../services/gatewaySettlement.service.js';
import platformFeeService from '../../../services/platformFee.service.js';
import SpaceBooking from '../../../models/SpaceBooking.js';

/**
 * ==========================================================================
 *  ADMIN SETTLEMENT AND PAYOUT — oversight, and one kind of action.
 * ==========================================================================
 *
 * THERE IS NO ENDPOINT IN THIS FILE THAT SETS A BALANCE.
 *
 * Not `POST /balance`, not `PATCH /settlements/:id`, not an "adjust" that takes
 * an amount. An administrator cannot type "seller balance = ₹50,000" and have
 * it be so, because a balance is the sum of immutable ledger entries and the
 * only way to change one is to record another entry. That is K51, and it is
 * expressed as an absence of code rather than as a permission check somebody
 * could be granted.
 *
 * Nor can an administrator edit or delete a ledger entry: the model's pre-hooks
 * refuse it at the database boundary, so even a direct write from a console
 * would fail.
 *
 * WHAT AN ADMINISTRATOR CAN DO
 * ----------------------------
 * Read everything. Initiate a payout on somebody's behalf — through the same
 * service, with the same claim, the same idempotency and the same provider as
 * a self-service request. Retry one whose outcome is unknown. Cancel one that
 * has not been sent. Resolve a reconciliation exception by asking the provider
 * what happened.
 *
 * Every one of those goes through `payout.service.js`. None of them reaches
 * into a collection directly.
 */

/* ========================================================================== *
 * Overview
 * ========================================================================== */

/**
 * GET /admin/settlements/gateway
 *
 * Every vendor's Cashfree Easy Split settlements (GatewaySettlement), with
 * totals. Cashfree settled these to the vendors directly; none of it is in the
 * seller ledger or the payout queue. Read-only.
 */
export const listGatewaySettlements = asyncHandler(async (req, res) => {
  const { page, limit, sellerId, status } = req.validated.query;
  const result = await gatewaySettlementService.listForAdmin({ page, limit, sellerId, status });
  return sendPaginated(res, {
    items: result.items,
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Cashfree settlements fetched',
    meta: { totals: result.totals },
  });
});

/**
 * GET /admin/settlements/revenue
 *
 * The platform's OWN revenue, by source, kept apart from vendor money:
 *
 *   productCommission  0% on product sales; `legacyEarned` is commission the old
 *                      ledger recorded on earlier orders, net of reversals
 *   platformFees       annual vendor platform fees (platformFee.service.revenue)
 *   advertising        sponsored placements paid for (SpaceBooking), net of refunds
 *
 * Affiliate commission is reported beside it, NOT in it: it is deducted from
 * vendors' shares to pay affiliates. Read-only; every figure is aggregated in
 * the database.
 */
export const getRevenue = asyncHandler(async (_req, res) => {
  const [ledger, platformFees, placements, gateway] = await Promise.all([
    settlementService.platformTotals(),
    platformFeeService.revenue(),
    SpaceBooking.aggregate([
      { $match: { paymentStatus: { $in: [BOOKING_PAYMENT_STATUS.PAID, BOOKING_PAYMENT_STATUS.REFUNDED] } } },
      {
        $group: {
          _id: null,
          collected: { $sum: '$winningAmount' },
          refunded: {
            $sum: { $cond: [{ $eq: ['$paymentStatus', BOOKING_PAYMENT_STATUS.REFUNDED] }, '$winningAmount', 0] },
          },
          bookings: { $sum: 1 },
        },
      },
    ]),
    gatewaySettlementService.listForAdmin({ page: 1, limit: 1 }),
  ]);

  const ads = placements[0] ?? { collected: 0, refunded: 0, bookings: 0 };
  return sendSuccess(res, {
    message: 'Platform revenue fetched',
    data: {
      currency: 'INR',
      productCommission: { rateBasisPoints: 0, legacyEarned: ledger.platform.feesEarned },
      platformFees,
      advertising: {
        sponsoredPlacements: {
          collected: ads.collected,
          refunded: ads.refunded,
          net: ads.collected - ads.refunded,
          bookings: ads.bookings,
        },
      },
      affiliateCommission: { deductedFromVendorShares: gateway.totals.affiliateDeduction, countsAsRevenue: false },
    },
  });
});

/**
 * GET /admin/settlements/overview
 *
 * Every figure aggregated IN THE DATABASE. The ledger is the fastest-growing
 * collection in the system; a console that loaded it to sum it would work for a
 * month and then stop working.
 */
export const getOverview = asyncHandler(async (_req, res) => {
  const [settlement, payouts, exceptions] = await Promise.all([
    settlementService.platformTotals(),
    payoutService.payoutTotals(),
    payoutService.listExceptions({ limit: 1 }),
  ]);

  return sendSuccess(res, {
    message: 'Settlement overview fetched',
    data: {
      settlement,
      payouts,
      /**
       * Surfaced on the overview rather than buried in a reconciliation screen.
       * A payout whose outcome nobody knows is the one thing on this page that
       * needs a human today.
       */
      exceptions: exceptions.total,
      /**
       * Whether this deployment can actually pay anybody. An operator should
       * learn that payouts are unconfigured from a dashboard, not from the
       * first seller who tries to request one.
       */
      payoutsConfigured: payoutsConfigured(),
      generatedAt: new Date(),
    },
  });
});

/**
 * GET /admin/settlements/balances
 *
 * Who is owed money, largest first — the payout queue. Sellers carrying a
 * negative balance (a claw-back exceeding their current earnings) appear too,
 * because that is a position somebody needs to know about.
 */
export const listBalances = asyncHandler(async (req, res) => {
  const { page, limit } = req.validated.query;

  const [items, total] = await Promise.all([
    SellerBalance.find({})
      .sort({ payable: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SellerBalance.countDocuments({}),
  ]);

  return sendPaginated(res, {
    items: items.map((balance) => balance.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Seller balances fetched',
  });
});

/** GET /admin/settlements — the ledger, across every payee. */
export const listSettlements = asyncHandler(async (req, res) => {
  const result = await settlementService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((entry) => entry.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Settlement ledger fetched',
  });
});

/**
 * POST /admin/settlements/sweep
 *
 * Promote entries whose hold has elapsed.
 *
 * IDEMPOTENT, and not the mechanism anything depends on — a payout request
 * releases its own seller's entries first, so nothing waits on this. It exists
 * so an operator can run the release for everybody at once, and so the work is
 * not deferred to whenever the next seller happens to log in.
 */
export const runSweep = asyncHandler(async (req, res) => {
  const result = await settlementService.releaseDueEntries({ limit: req.validated.body.limit });

  return sendSuccess(res, { message: 'Settlement sweep complete', data: { result } });
});

/* ========================================================================== *
 * Payouts
 * ========================================================================== */

/** GET /admin/payouts */
export const listPayouts = asyncHandler(async (req, res) => {
  const result = await payoutService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((payout) => payout.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Payouts fetched',
  });
});

/** GET /admin/payouts/:payoutId */
export const getPayout = asyncHandler(async (req, res) => {
  const payout = await payoutService.loadForAdmin(req.validated.params.payoutId);
  return sendSuccess(res, { message: 'Payout fetched', data: { payout: payout.toAdminJSON() } });
});

/**
 * POST /admin/payouts
 *
 * A manual payout, on a payee's behalf.
 *
 * Goes through EXACTLY the same service as a self-service request: the same
 * atomic claim, the same eligibility checks, the same idempotency key, the same
 * provider. An administrator gets no ability a seller lacks — they get reach
 * across payees, and an `initiatedByAdmin` flag on the record so the payout's
 * origin is legible a year later.
 *
 * Note what is still absent: an amount. An administrator cannot decide what a
 * seller is owed any more than the seller can.
 */
export const createPayout = asyncHandler(async (req, res) => {
  const { payeeType, sellerId, affiliateId, idempotencyKey } = req.validated.body;

  const result = await payoutService.requestAndProcess({
    payeeType,
    seller: payeeType === PAYEE_TYPE.SELLER ? sellerId : null,
    affiliate: payeeType === PAYEE_TYPE.AFFILIATE ? affiliateId : null,
    idempotencyKey,
    actorId: req.auth.userId,
    initiatedByAdmin: true,
    req,
  });

  const body = { payout: result.payout.toAdminJSON(), duplicate: result.duplicate };

  return result.duplicate
    ? sendSuccess(res, { message: 'This payout was already created', data: body })
    : sendCreated(res, { message: 'Payout initiated', data: body });
});

/**
 * POST /admin/payouts/:payoutId/retry
 *
 * Safe because the provider idempotency key is derived from the payout id and
 * therefore unchanged: if the first instruction did reach the rail, the rail
 * returns that transfer rather than making a second one.
 *
 * A FAILED payout is refused here — its funds already went back to the payable
 * balance, so retrying would send a payout that owns nothing. The service says
 * so and points at the right action.
 */
export const retryPayout = asyncHandler(async (req, res) => {
  const result = await payoutService.retryPayout(req.validated.params.payoutId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: result.alreadyPaid ? 'This payout has already completed' : 'Payout retried',
    data: { payout: result.payout.toAdminJSON(), status: result.status ?? result.payout.status },
  });
});

/** POST /admin/payouts/:payoutId/cancel — only before the rail was told. */
export const cancelPayout = asyncHandler(async (req, res) => {
  const payout = await payoutService.cancelPayout(req.validated.params.payoutId, {
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, { message: 'Payout cancelled', data: { payout: payout.toAdminJSON() } });
});

/* ========================================================================== *
 * Reconciliation
 * ========================================================================== */

/**
 * GET /admin/reconciliation
 *
 * The exceptions queue: payouts whose outcome is UNKNOWN, and payouts that have
 * been PROCESSING longer than any rail plausibly takes.
 *
 * The second group is the one that would otherwise go unnoticed — a payout
 * stranded because the process died mid-call looks perfectly healthy in every
 * list until a seller asks why they have not been paid.
 *
 * `balanceDrift` answers the question the cache exists to raise: does the
 * materialised balance still equal the sum of the ledger? A non-empty result is
 * a bug, and surfacing it here means it is discovered by an operator rather
 * than by an accountant.
 */
export const getReconciliation = asyncHandler(async (req, res) => {
  const { stuckMinutes, limit } = req.validated.query;

  const [exceptions, drift] = await Promise.all([
    payoutService.listExceptions({ stuckMinutes, limit }),
    settlementService.findBalanceDrift({ limit: 50 }),
  ]);

  return sendSuccess(res, {
    message: 'Reconciliation fetched',
    data: {
      ...exceptions,
      balanceDrift: drift,
      healthy: exceptions.total === 0 && drift.length === 0,
    },
  });
});

/**
 * POST /admin/reconciliation/payouts/:payoutId
 *
 * Ask the PROVIDER what happened, and act on the answer.
 *
 * Deliberately not "mark this payout paid" or "mark this payout failed". An
 * operator's belief about an unknown transfer is not evidence, and the two ways
 * of being wrong are paying twice and never paying at all — neither detectable
 * from our own records. So the resolution comes from the party that knows, and
 * if the provider is still unsure the payout stays UNKNOWN with its claim
 * intact.
 */
export const reconcilePayout = asyncHandler(async (req, res) => {
  const result = await payoutService.reconcilePayout(req.validated.params.payoutId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: result.changed
      ? `Provider confirmed: payout is ${result.payout.status}`
      : (result.reason ?? 'No change'),
    data: { payout: result.payout.toAdminJSON(), changed: result.changed },
  });
});

/* ========================================================================== *
 * Payout destinations
 * ========================================================================== */

/**
 * POST /admin/payouts/destinations/:profileId/review
 *
 * For the manual-review case a real rail eventually produces. Note that this
 * cannot invent a beneficiary token, so approving a destination the provider
 * never accepted still will not make it payable — `isPayable()` requires both.
 */
export const reviewDestination = asyncHandler(async (req, res) => {
  const profile = await payoutProfileService.review(req.validated.params.profileId, {
    decision: req.validated.body.decision,
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Payout destination reviewed',
    // The same masked shape the owner sees. An administrator investigating a
    // payout has no more need for a bank account number than anybody else.
    data: { destination: profile.toSafeJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * Cashfree Easy Split vendor registrations
 * -------------------------------------------------------------------------- */

/** GET /admin/payouts/easy-split/vendors — masked registrations, newest change first. */
export const listEasySplitVendors = asyncHandler(async (req, res) => {
  const { status, page, limit } = req.validated.query;
  const result = await easySplitVendorService.listForAdmin({ status, page, limit });
  return sendPaginated(res, {
    items: result.items.map((record) => ({
      ...record.toAdminJSON(),
      sellerName: record.seller?.businessName ?? null,
    })),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Easy Split vendors fetched',
    meta: { enabled: easySplitVendorService.isEnabled() },
  });
});

/** POST /admin/payouts/easy-split/vendors/:sellerId/refresh — re-read from Cashfree. */
export const refreshEasySplitVendor = asyncHandler(async (req, res) => {
  const { record, checked } = await easySplitVendorService.refreshForAdmin(req.validated.params.sellerId, {
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, {
    message: checked ? 'Status updated' : 'Cashfree could not be checked right now',
    data: { easySplit: record.toAdminJSON(), checked },
  });
});
