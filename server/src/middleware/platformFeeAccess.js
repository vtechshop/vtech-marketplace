import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';
import { FEE_STATE } from '../services/platformFee/feeState.js';
import { feeAccessFor } from '../services/platformFee/access.js';

/**
 * ==========================================================================
 *  SELLING ACCESS — the annual platform fee guard.
 * ==========================================================================
 *
 * Refuses NEW selling work by a seller whose annual platform fee has lapsed
 * past its grace period: new products and product edits, inventory, store
 * changes, ads, ad auctions and bookings, RFQ responses and quotations.
 *
 * It sits only on those routes. Order fulfilment, shipments, cancellations,
 * refunds, replacements, disputes, settlements, payouts and everything a
 * seller READS stay open, so a lapsed seller can always finish what they sold.
 *
 * This is NOT a suspension. `SellerProfile.status` is untouched, and paying
 * the fee lifts this at once: the state is read live from the seller's dates.
 * With the `vendorPlatformFee` switch off it never refuses anything.
 *
 * Must run AFTER `requireSellerContext`, which puts the seller on the request.
 */

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const PLATFORM_FEE_LAPSED = 'PLATFORM_FEE_LAPSED';

export function feeLapsedError() {
  return ApiError.forbidden(
    'Your annual platform fee is unpaid, so new selling is paused. Pay the fee to restore selling access. Your existing orders, refunds and payouts are not affected.',
    { code: PLATFORM_FEE_LAPSED },
  );
}

/** Guard one handler: refuse when the seller on the request has lapsed. */
export const requireFeeSellingAccess = asyncHandler(async (req, _res, next) => {
  if (!req.seller) return next();
  const state = await feeAccessFor(req.seller);
  if (state.state === FEE_STATE.LAPSED) throw feeLapsedError();
  return next();
});

/**
 * Guard a whole router's WRITES. Reads pass, so the seller still sees their
 * catalogue, campaigns and store while access is paused. A DELETE passes too:
 * taking a listing or a campaign down is never "new selling".
 */
export const refuseFeeLapsedWrites = asyncHandler(async (req, res, next) => {
  if (READ_METHODS.has(req.method) || req.method === 'DELETE') return next();
  return requireFeeSellingAccess(req, res, next);
});

export default refuseFeeLapsedWrites;
