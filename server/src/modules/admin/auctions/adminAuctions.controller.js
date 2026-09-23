import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import spaceAuctionService from '../../../services/spaceAuction.service.js';

/**
 * Monthly placement auction oversight. Person 2.
 *
 * WHAT A MODERATOR CAN SEE THAT A VENDOR CANNOT
 * ---------------------------------------------
 * The bidders. `toAdminJSON` carries the seller behind the leading bid and the
 * full bid history with identities attached, which the vendor DTO withholds by
 * construction. That asymmetry is the whole difference between the two
 * controllers, and it is why they render different objects rather than the same
 * one with a flag.
 *
 * WHAT THEY CANNOT DO
 * -------------------
 * Bid, or change a bid. There is no endpoint and no schema field for it, so an
 * administrator cannot enter their own auction or edit somebody else's offer.
 * Closing and awarding early are the only interventions, and both run through
 * exactly the same service path the sweep uses — so a manual close cannot
 * produce an outcome the automatic one could not.
 */

export const listAuctions = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await spaceAuctionService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: items.map((auction) => auction.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Placement auctions',
  });
});

export const getAuction = asyncHandler(async (req, res) => {
  const auction = await spaceAuctionService.loadById(req.validated.params.auctionId);

  return sendSuccess(res, {
    message: 'Auction fetched',
    data: { auction: auction.toAdminJSON() },
  });
});

/** The full bid history, bidders included. The one place identities are shown. */
export const listBids = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await spaceAuctionService.listBidsForAuction(
    req.validated.params.auctionId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((bid) => bid.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Bid history',
  });
});

export const closeAuction = asyncHandler(async (req, res) => {
  const auction = await spaceAuctionService.closeNow(req.validated.params.auctionId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Bidding closed',
    data: { auction: auction.toAdminJSON() },
  });
});

export const awardAuction = asyncHandler(async (req, res) => {
  const auction = await spaceAuctionService.awardNow(req.validated.params.auctionId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: auction.winner ? 'Auction awarded' : 'No bid reached the reserve',
    data: { auction: auction.toAdminJSON() },
  });
});

export const cancelAuction = asyncHandler(async (req, res) => {
  const auction = await spaceAuctionService.cancelAuction(req.validated.params.auctionId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'Auction cancelled',
    data: { auction: auction.toAdminJSON() },
  });
});

/**
 * Run the housekeeping pass on demand.
 *
 * The same function the cron calls, exposed so an administrator can generate
 * next month's auctions or settle an overdue award without waiting for a
 * schedule — and so a deployment with no scheduler at all is still operable.
 */
export const runHousekeeping = asyncHandler(async (req, res) => {
  const result = await spaceAuctionService.runHousekeeping({});

  return sendSuccess(res, { message: 'Auction housekeeping complete', data: result });
});
