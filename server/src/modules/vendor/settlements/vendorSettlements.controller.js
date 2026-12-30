import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated, sendCreated } from '../../../utils/ApiResponse.js';
import settlementService from '../../../services/settlement.service.js';
import payoutService from '../../../services/payout.service.js';
import payoutProfileService from '../../../services/payoutProfile.service.js';
import easySplitVendorService from '../../../services/easySplitVendor.service.js';
import gatewaySettlementService from '../../../services/gatewaySettlement.service.js';
import platformSettingsService from '../../../services/platformSettings.service.js';
import { PAYEE_TYPE, CHANNELS } from '../../../constants/status.js';
import { REPLACEMENT_WINDOW_DAYS } from '../../../domain/replacementWindow.js';
import { RELEASE_SAFETY_MARGIN_MINUTES } from '../../../domain/sellerEarningsRelease.js';

/**
 * ==========================================================================
 *  THE SELLER'S OWN MONEY.
 * ==========================================================================
 *
 * `req.seller.id` COMES FROM THE TOKEN, NEVER FROM THE REQUEST.
 *
 * `requireSellerContext` resolves the seller profile from the authenticated
 * user and attaches it. Every function below reads that and nothing else — no
 * handler here takes a seller id from a param, a query or a body, so there is
 * no shape of request that makes one seller read or spend another's money.
 * That is the same guarantee the rest of the vendor surface has, applied to the
 * one area where getting it wrong means a stranger's bank account.
 *
 * WHAT A SELLER CANNOT DO HERE
 * ----------------------------
 * Edit the ledger. Set a balance. Name a payout amount. Mark a payout paid.
 * Change a fee. None of those has an endpoint, and none of the schemas would
 * accept the field if one existed.
 *
 * The single write a seller has over their own money is "pay me what I am
 * owed", and even that names no figure — the server claims whatever is payable
 * and computes the total.
 */

/* ========================================================================== *
 * Settlement
 * ========================================================================== */

/**
 * GET /vendor/settlements/balance
 *
 * Releases anything whose hold has just elapsed BEFORE reading, so the figure
 * on screen is the one a payout request would act on a second later. A seller
 * told "₹0 payable" who then successfully requests ₹5,000 has been shown a lie
 * by a scheduler that had not run yet.
 */
export const getBalance = asyncHandler(async (req, res) => {
  const sellerId = req.seller.id;

  await settlementService.releaseDueEntries({ sellerId, limit: 1000 });

  const [balance, config, destination, hold] = await Promise.all([
    settlementService.balanceFor(sellerId),
    platformSettingsService.settlementConfig(),
    payoutProfileService.getFor({ seller: sellerId }),
    settlementService.holdSummaryFor(sellerId),
  ]);

  return sendSuccess(res, {
    message: 'Balance fetched',
    data: {
      balance: balance.toSellerJSON(),
      /**
       * Why the held figure is held, and when it is expected to release:
       * `total` (equals `balance.held`), the earliest known release, and the
       * split by reason — REPLACEMENT_REQUEST (no date until the request ends),
       * REPLACEMENT_WINDOW, HOLD_PERIOD. Computed when read; nothing stored.
       */
      hold,
      /**
       * The terms, stated where the money is. A seller looking at a held figure
       * needs to know how long it is held for, and one looking at a payable
       * figure needs to know the minimum — otherwise the button that refuses
       * them is inexplicable.
       */
      terms: {
        /**
         * Both rates, because a seller listing on both channels is charged
         * differently on each and a single number would be a half-truth. Where
         * no split is configured these are equal, which is the honest picture
         * of a platform that charges one rate.
         */
        // No commission on product sales (platformSettings.feeBasisPointsForChannel).
        platformFeeBasisPoints: platformSettingsService.feeBasisPointsForChannel(config),
        b2cFeeBasisPoints: platformSettingsService.feeBasisPointsForChannel(config, CHANNELS.B2C),
        b2bFeeBasisPoints: platformSettingsService.feeBasisPointsForChannel(config, CHANNELS.B2B),
        holdDays: config.sellerHoldDays,
        // Retail earnings are never released before the replacement window
        // (these many days after delivery) has closed plus this margin.
        replacementWindowDays: REPLACEMENT_WINDOW_DAYS,
        releaseMarginMinutes: RELEASE_SAFETY_MARGIN_MINUTES,
        minimumPayoutAmount: config.minimumPayoutAmount,
        payoutRequestsOpen: config.sellerPayoutRequestsOpen,
      },
      destination: destination ? destination.toSafeJSON() : null,
    },
  });
});

/** GET /vendor/settlements — the seller's statement. */
export const listSettlements = asyncHandler(async (req, res) => {
  const { page, limit, state, type } = req.validated.query;

  const result = await settlementService.listForSeller(req.seller.id, {
    page,
    limit,
    state,
    type,
  });

  // Why each HELD line is held and when it is expected to release (read-time).
  const holds = await settlementService.holdDetailsFor(req.seller.id, result.items);

  return sendPaginated(res, {
    items: result.items.map((entry) => {
      const { holdReason, expectedReleaseAt } = holds.get(String(entry._id));
      return {
        ...entry.toSellerJSON(),
        holdReason,
        expectedReleaseAt: expectedReleaseAt ? expectedReleaseAt.toISOString() : null,
      };
    }),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Settlement history fetched',
  });
});

/* ========================================================================== *
 * Payouts
 * ========================================================================== */

/** GET /vendor/payouts */
export const listPayouts = asyncHandler(async (req, res) => {
  const { page, limit, status } = req.validated.query;

  const result = await payoutService.listForPayee(
    { seller: req.seller.id },
    { page, limit, status },
  );

  return sendPaginated(res, {
    items: result.items.map((payout) => payout.toPayeeJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Payouts fetched',
  });
});

/**
 * GET /vendor/payouts/:payoutId
 *
 * Scoped to the seller in the QUERY, so another seller's payout id answers 404
 * rather than 403. Confirming that an id exists is what turns a guessed id into
 * an enumeration oracle.
 */
export const getPayout = asyncHandler(async (req, res) => {
  const payout = await payoutService.getForPayee(req.validated.params.payoutId, {
    seller: req.seller.id,
  });

  return sendSuccess(res, { message: 'Payout fetched', data: { payout: payout.toPayeeJSON() } });
});

/**
 * POST /vendor/payouts
 *
 * The seller's one financial write. It carries an idempotency key and nothing
 * else — see the schema.
 *
 * `duplicate` is reported rather than hidden: a client that retried needs to
 * know it got the original back, and an operator reading a log needs to be able
 * to tell a retry from a second payout.
 */
export const requestPayout = asyncHandler(async (req, res) => {
  const result = await payoutService.requestAndProcess({
    payeeType: PAYEE_TYPE.SELLER,
    seller: req.seller.id,
    idempotencyKey: req.validated.body.idempotencyKey,
    actorId: req.auth.userId,
    req,
  });

  const body = {
    payout: result.payout.toPayeeJSON(),
    duplicate: result.duplicate,
  };

  return result.duplicate
    ? sendSuccess(res, { message: 'This payout was already requested', data: body })
    : sendCreated(res, { message: 'Payout requested', data: body });
});

/* ========================================================================== *
 * Payout destination
 * ========================================================================== */

/** GET /vendor/payouts/destination */
export const getDestination = asyncHandler(async (req, res) => {
  const destination = await payoutProfileService.getFor({ seller: req.seller.id });

  return sendSuccess(res, {
    message: destination ? 'Destination fetched' : 'No payout destination set',
    data: { destination: destination ? destination.toSafeJSON() : null },
  });
});

/**
 * PUT /vendor/payouts/destination
 *
 * The account number reaches the provider and is never stored. The response
 * carries only the masked form, so even the caller who just typed it does not
 * get it echoed back into a browser history or a proxy log.
 */
export const setDestination = asyncHandler(async (req, res) => {
  const { accountHolderName, accountNumber, ifsc, bankName } = req.validated.body;

  const destination = await payoutProfileService.upsert({
    payeeType: PAYEE_TYPE.SELLER,
    seller: req.seller.id,
    accountHolderName,
    accountNumber,
    ifsc,
    bankName,
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Payout destination saved',
    data: { destination: destination.toSafeJSON() },
  });
});

/* -------------------------------------------------------------------------- *
 * Cashfree Easy Split vendor onboarding
 * -------------------------------------------------------------------------- */

/** GET /vendor/payouts/easy-split — the seller's registration, masked. */
export const getEasySplit = asyncHandler(async (req, res) => {
  const record = await easySplitVendorService.getForSeller(req.seller._id);
  return sendSuccess(res, {
    message: 'Easy Split registration fetched',
    data: { easySplit: record.toSafeJSON(), enabled: easySplitVendorService.isEnabled() },
  });
});

/**
 * POST /vendor/payouts/easy-split — submit (or resubmit) to Cashfree.
 *
 * The account number goes to Cashfree and nowhere else; the response carries
 * only the masked form.
 */
export const submitEasySplit = asyncHandler(async (req, res) => {
  const { accountHolderName, accountNumber, ifsc } = req.validated.body;
  const record = await easySplitVendorService.submit({
    seller: req.seller,
    accountHolderName,
    accountNumber,
    ifsc,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'Details sent to Cashfree', data: { easySplit: record.toSafeJSON() } });
});

/** POST /vendor/payouts/easy-split/refresh — ask Cashfree for the latest status. */
export const refreshEasySplit = asyncHandler(async (req, res) => {
  const { record, checked } = await easySplitVendorService.refresh(req.seller._id, {
    source: 'SELLER',
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, {
    message: checked ? 'Status updated' : 'Cashfree could not be checked right now',
    data: { easySplit: record.toSafeJSON(), checked },
  });
});

/**
 * GET /vendor/settlements/gateway — sales Cashfree settled to this seller
 * directly: goods, tax, delivery, affiliate deduction, refunds and the net,
 * per sale, with totals. Not part of the payout balance.
 */
export const listGatewaySettlements = asyncHandler(async (req, res) => {
  const { page, limit } = req.validated.query;
  const result = await gatewaySettlementService.listForSeller(req.seller._id, { page, limit });
  return sendPaginated(res, {
    items: result.items.map((record) => record.toSellerJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Cashfree-settled sales fetched',
    meta: { totals: result.totals },
  });
});
