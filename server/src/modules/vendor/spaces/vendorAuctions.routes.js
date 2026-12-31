import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { FEATURES } from '../../../constants/featureSwitches.js';
import { requireFeature } from '../../../services/featureSwitches.service.js';
import * as controller from './vendorAuctions.controller.js';
import {
  auctionIdSchema,
  placeBidSchema,
  listVendorAuctionsSchema,
  listMyBidsSchema,
} from '../../spaces/spaces.validation.js';

/**
 * /api/v1/vendor/ad-auctions — bidding for a monthly placement. Person 2.
 *
 * `requireSellerContext` guards the whole router, and it is the right gate:
 * bidding for advertising is acting as a live business, so an unapproved seller
 * must not reach it. It also populates `req.sellerId`, which every handler
 * passes to the service — no route here reads a seller id from a request.
 *
 * The service checks seller standing AGAIN at the moment of bidding, because a
 * seller can be suspended between opening the page and pressing the button, and
 * a bid is a financial commitment.
 *
 * `SPONSORSHIP_MANAGE` is the permission the VENDOR bundle already carries for
 * buying placement. `SPONSORSHIP_MODERATE` — the auction oversight that can see
 * who bid — appears only in the ADMIN row and is deliberately absent here.
 */

const router = Router();

router.use(requireSellerContext, authorize(PERMISSIONS.SPONSORSHIP_MANAGE));
// An unpaid annual platform fee (past grace) pauses new bids.
router.use(refuseFeeLapsedWrites);

/**
 * Declared BEFORE `/:auctionId`, or Express would read the word "bids" as an
 * auction id — the same ordering `/payouts/destination` needs next door.
 */
router.get('/bids', validate({ query: listMyBidsSchema }), controller.listMyBids);

router.get('/', validate({ query: listVendorAuctionsSchema }), controller.listAuctions);

router.get('/:auctionId', validate({ params: auctionIdSchema }), controller.getAuction);

// SaaS S2: no new bid while Sponsor Ads is switched off. Bids already placed,
// awards and bookings are untouched.
router.post(
  '/:auctionId/bids',
  requireFeature(FEATURES.SPONSOR_ADS),
  validate({ params: auctionIdSchema, body: placeBidSchema }),
  controller.placeBid,
);

export default router;
