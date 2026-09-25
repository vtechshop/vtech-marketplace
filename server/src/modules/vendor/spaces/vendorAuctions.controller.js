import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import spaceAuctionService from '../../../services/spaceAuction.service.js';

/**
 * The vendor's side of the monthly placement auction. Person 2.
 *
 * OPEN BIDDING, CLOSED IDENTITIES
 * -------------------------------
 * Every response here goes through `toVendorJSON`, which publishes the leading
 * AMOUNT — a vendor cannot bid sensibly without it — and never the bidder. Who
 * you are bidding against is commercial information nobody agreed to share, and
 * a full bid list would hand a competitor another business's bidding pattern.
 *
 * THE SELLER IS NEVER READ FROM THE REQUEST
 * -----------------------------------------
 * `req.sellerId` is resolved by `requireSellerContext` from the authenticated
 * account. No schema in this module accepts a seller id, so a vendor cannot bid
 * as, or read as, anybody else.
 *
 * There is nothing here about payment or product content. A winner cannot yet
 * do anything with what they won, because those steps do not exist.
 */

export const listAuctions = asyncHandler(async (req, res) => {
  const [{ items, total, page, limit }, config] = await Promise.all([
    spaceAuctionService.listForVendor(req.validated.query),
    // ONE read for the whole page, not one per row.
    spaceAuctionService.auctionConfig(),
  ]);

  return sendPaginated(res, {
    items: items.map((auction) =>
      auction.toVendorJSON({
        sellerId: req.sellerId,
        minimumNextBid: spaceAuctionService.requiredBidFor(auction, config),
      }),
    ),
    page,
    limit,
    total,
    message: 'Placement auctions',
  });
});

export const getAuction = asyncHandler(async (req, res) => {
  const { auction, yourHighestBid } = await spaceAuctionService.getForVendor(
    req.validated.params.auctionId,
    req.sellerId,
  );
  const config = await spaceAuctionService.auctionConfig();

  return sendSuccess(res, {
    message: 'Auction fetched',
    data: {
      auction: auction.toVendorJSON({
        sellerId: req.sellerId,
        yourHighestBid,
        minimumNextBid: spaceAuctionService.requiredBidFor(auction, config),
      }),
    },
  });
});

/**
 * Place a bid.
 *
 * The amount is the only thing the request carries. The auction comes from the
 * path, the bidder from the session, and the rules — reserve, increment, window
 * and seller standing — are all applied in the service.
 */
export const placeBid = asyncHandler(async (req, res) => {
  const bid = await spaceAuctionService.placeBid(
    req.validated.params.auctionId,
    req.sellerId,
    req.validated.body.amount,
    { actorId: req.auth.userId, req },
  );

  return sendCreated(res, {
    message: 'Bid placed',
    data: { bid: bid.toOwnerJSON() },
  });
});

/** The caller's own bidding history, and nobody else's. */
export const listMyBids = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await spaceAuctionService.listBidsForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((bid) => bid.toOwnerJSON()),
    page,
    limit,
    total,
    message: 'Your bids',
  });
});
