import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated, sendCreated } from '../../../utils/ApiResponse.js';
import affiliateService from '../../../services/affiliate.service.js';
import payoutService from '../../../services/payout.service.js';
import payoutProfileService from '../../../services/payoutProfile.service.js';
import { PAYEE_TYPE } from '../../../constants/status.js';

/**
 * ==========================================================================
 *  THE AFFILIATE'S OWN MONEY.
 * ==========================================================================
 *
 * `affiliateService.getByUser(req.auth.userId)` ON EVERY HANDLER.
 *
 * The affiliate profile is resolved from the TOKEN, exactly as the rest of the
 * affiliate surface does it. No handler here reads an affiliate id from a
 * param, a query or a body, so there is no request that makes one affiliate see
 * or spend another's commission.
 *
 * -------------------------------------------------------------------------
 * SEPARATE FROM SELLER MONEY, ALL THE WAY DOWN
 * -------------------------------------------------------------------------
 * An affiliate's balance is derived from `Commission` rows; a seller's from
 * `SettlementLedgerEntry` rows. Different collections, different services,
 * never summed together. An account that happens to be both a seller and an
 * affiliate has two balances and two payouts, and neither can pay the other —
 * K13 requires that, and it falls out of the data model rather than being
 * enforced by a check somebody could forget.
 *
 * -------------------------------------------------------------------------
 * PHASE H's ARITHMETIC IS NOT TOUCHED
 * -------------------------------------------------------------------------
 * Nothing here calculates a commission, applies a rate, or decides what was
 * earned. Attribution, the rate, the basis and the reversal arithmetic all
 * remain Phase H's. This surface adds exactly one thing to that lifecycle:
 * PAYABLE -> PAID, and only after a provider says the money moved.
 *
 * WHAT IS NEVER EXPOSED
 * ---------------------
 * The customer who bought. The seller who sold. The order id. An affiliate is
 * owed a figure and an explanation of how it was reached — `toAffiliateJSON`
 * carries the order NUMBER and nothing else about the sale, and that is Phase
 * H's decision, honoured here rather than widened.
 */

/**
 * GET /affiliate/payouts/balance
 *
 * The whole commission position at once — pending, approved, payable, paid,
 * reversed — because an affiliate looking at "₹0 available" needs to see the
 * ₹4,000 sitting in `approved` to understand that they have earned it and are
 * waiting for the return window, not that something went wrong.
 */
export const getBalance = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);

  const [balance, destination] = await Promise.all([
    payoutService.affiliateBalance(profile._id),
    payoutProfileService.getFor({ affiliate: profile._id }),
  ]);

  return sendSuccess(res, {
    message: 'Balance fetched',
    data: {
      balance,
      destination: destination ? destination.toSafeJSON() : null,
    },
  });
});

/** GET /affiliate/payouts */
export const listPayouts = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const { page, limit, status } = req.validated.query;

  const result = await payoutService.listForPayee(
    { affiliate: profile._id },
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

/** GET /affiliate/payouts/:payoutId — 404 for anyone else's, never 403. */
export const getPayout = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);

  const payout = await payoutService.getForPayee(req.validated.params.payoutId, {
    affiliate: profile._id,
  });

  return sendSuccess(res, { message: 'Payout fetched', data: { payout: payout.toPayeeJSON() } });
});

/**
 * POST /affiliate/payouts
 *
 * Claims every PAYABLE commission and pays the net. An idempotency key is the
 * only thing the request carries — no amount, no destination, no selection of
 * which commissions to include.
 */
export const requestPayout = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);

  const result = await payoutService.requestAndProcess({
    payeeType: PAYEE_TYPE.AFFILIATE,
    affiliate: profile._id,
    idempotencyKey: req.validated.body.idempotencyKey,
    actorId: req.auth.userId,
    req,
  });

  const body = { payout: result.payout.toPayeeJSON(), duplicate: result.duplicate };

  return result.duplicate
    ? sendSuccess(res, { message: 'This payout was already requested', data: body })
    : sendCreated(res, { message: 'Payout requested', data: body });
});

/** GET /affiliate/payouts/destination */
export const getDestination = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const destination = await payoutProfileService.getFor({ affiliate: profile._id });

  return sendSuccess(res, {
    message: destination ? 'Destination fetched' : 'No payout destination set',
    data: { destination: destination ? destination.toSafeJSON() : null },
  });
});

/**
 * PUT /affiliate/payouts/destination
 *
 * Same contract as the seller's: the account number goes to the provider and is
 * never stored, and only the masked form comes back.
 */
export const setDestination = asyncHandler(async (req, res) => {
  const profile = await affiliateService.getByUser(req.auth.userId);
  const { accountHolderName, accountNumber, ifsc, bankName } = req.validated.body;

  const destination = await payoutProfileService.upsert({
    payeeType: PAYEE_TYPE.AFFILIATE,
    affiliate: profile._id,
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
