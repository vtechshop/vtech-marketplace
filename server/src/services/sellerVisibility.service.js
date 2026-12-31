import SellerProfile from '../models/SellerProfile.js';
import logger from '../config/logger.js';
import { SELLER_STATUS } from '../constants/status.js';
import { isSellerFeeLapsed, lapsedSellerIds } from './platformFee/access.js';

/**
 * ==========================================================================
 *  SELLER VISIBILITY — whose products a buyer may see.
 * ==========================================================================
 *
 * THE GAP THIS CLOSES
 * -------------------
 * `productService.buildVisibilityFilter()` narrows the storefront by CHANNEL
 * and PRODUCT STATUS. It says nothing about the seller — so a seller suspended
 * for fraud kept every published listing on the storefront, and buyers could
 * keep ordering from them. Suspension stopped them selling; it did not stop
 * them being sold from.
 *
 * -------------------------------------------------------------------------
 * WHY A DERIVED FILTER RATHER THAN A CASCADE
 * -------------------------------------------------------------------------
 * The obvious fix is to suspend every product when the seller is suspended.
 * That is worse:
 *
 *   - Reinstating is ambiguous. Which products were suspended BY the cascade,
 *     and which were already suspended by a moderator for their own reasons?
 *     Restoring the second group would undo a moderation decision.
 *   - It is a bulk write over a seller's whole catalogue, inside what should be
 *     a single-document status change.
 *   - It is wrong the moment it half-fails.
 *
 * Filtering at READ time is always correct, needs no migration, and reverses
 * instantly on reinstatement — the products were never touched.
 *
 * -------------------------------------------------------------------------
 * WHY A CACHED SET RATHER THAN A JOIN
 * -------------------------------------------------------------------------
 * A `$lookup` into SellerProfile on every catalogue query would put a join on
 * the hottest path in the platform to answer a question about a handful of
 * accounts. Denormalising the status onto Product would be cheaper still — but
 * `Product.js` is FROZEN, and this is not the unavoidable requirement that
 * would justify unfreezing it.
 *
 * So: the set of sellers a buyer may NOT see, held for a few seconds. It is
 * small by nature (suspended and rejected accounts are the exception), the
 * resulting `$nin` is cheap, and `invalidate()` is called the moment a
 * suspension changes so an operator never watches a suspended shop stay open.
 *
 * FAILS OPEN, DELIBERATELY. If the lookup throws, the storefront keeps working
 * with an empty exclusion set. A database blip must not empty the catalogue —
 * and the alternative failure direction, showing a suspended seller for a few
 * seconds, is the lesser harm.
 */

/** Short. Suspension is an operator action and they expect it to take effect. */
const CACHE_TTL_MS = 15_000;

let cached = null;
let cachedAt = 0;
/** The fee-lapsed part of `cached`, kept apart for the sponsored spaces. */
let cachedLapsed = [];

/**
 * Statuses whose products stay OFF the storefront.
 *
 * Only APPROVED sells. PENDING and UNDER_REVIEW have never been approved to;
 * CHANGES_REQUIRED and REJECTED were refused; SUSPENDED was stopped.
 */
const NON_SELLABLE = Object.freeze([
  SELLER_STATUS.PENDING,
  SELLER_STATUS.UNDER_REVIEW,
  SELLER_STATUS.CHANGES_REQUIRED,
  SELLER_STATUS.REJECTED,
  SELLER_STATUS.SUSPENDED,
]);

/**
 * Seller ids a buyer must not see products from.
 *
 * Returns ObjectIds, so the result drops straight into a `$nin` in both `find`
 * and an aggregation `$match` — the latter does not cast, and a string id there
 * would silently match nothing and quietly stop excluding anybody.
 */
export async function hiddenSellerIds() {
  if (cached && Date.now() - cachedAt < CACHE_TTL_MS) return cached;

  try {
    const sellers = await SellerProfile.find({ status: { $in: NON_SELLABLE } })
      .select('_id')
      .lean();

    // Plus every approved seller whose annual platform fee has lapsed past
    // its grace period. Empty while the fee switch is off.
    const lapsed = await lapsedSellerIds();
    cachedLapsed = lapsed;
    cached = [...sellers.map((seller) => seller._id), ...lapsed];
    cachedAt = Date.now();
    return cached;
  } catch (error) {
    logger.error('Could not resolve hidden sellers', { message: error.message });
    // Fails open. See the header.
    return cached ?? [];
  }
}

/**
 * Is this one seller allowed to be sold from?
 *
 * The single-document counterpart, for after-the-fact checks — a product detail
 * page, an RFQ naming a supplier. Reads the profile directly rather than the
 * cached set: a single check is cheap, and being a few seconds stale on a
 * detail page is worse than on a listing because it is the page somebody
 * actually orders from.
 *
 * ---------------------------------------------------------------------------
 * THIS ONE FAILS CLOSED. `hiddenSellerIds` does not. (Phase N7)
 * ---------------------------------------------------------------------------
 * The asymmetry is deliberate, and the first version got it wrong: this used to
 * `return true` on a read failure, "consistently with the set above". The two
 * are not the same decision.
 *
 * `hiddenSellerIds` narrows a BROWSE listing. Its fallback is the last
 * known-good cache, and if a database blip blanked the storefront entirely that
 * would be a worse outcome than a few seconds of staleness on a page nobody
 * buys from directly.
 *
 * This function guards the page somebody ORDERS from. It is called from
 * `getForBuyer` AFTER the product has already loaded, so the failure branch
 * fires precisely when the Product read succeeded and the SellerProfile read
 * did not. Returning `true` there asserts something we just failed to verify —
 * and the thing we failed to verify is "this seller has not been suspended for
 * fraud". Answering "not found" instead costs a transient 404 on a page that
 * would have 404'd anyway had the other read been the one to fail.
 *
 * The rule: where a wrong answer produces an ORDER, refuse. Where it produces a
 * slightly stale list, serve the list.
 */
export async function isSellerSellable(sellerId) {
  if (!sellerId) return false;

  try {
    const seller = await SellerProfile.findById(sellerId).select('status approvedAt').lean();
    if (seller?.status !== SELLER_STATUS.APPROVED) return false;
    // An unpaid annual platform fee, past its grace period, stops new sales.
    return !(await isSellerFeeLapsed(seller));
  } catch (error) {
    logger.error('Could not check seller sellability, refusing the sale', {
      message: error.message,
    });
    return false;
  }
}

/**
 * Drop the cache.
 *
 * Called by `seller.service.js` on every suspension or reinstatement, so the
 * storefront reflects the decision on the next request rather than up to
 * fifteen seconds later.
 */
export function invalidate() {
  cached = null;
  cachedAt = 0;
  cachedLapsed = [];
}

/** Approved sellers whose annual platform fee has lapsed past grace. Cached with the above. */
export async function feeLapsedSellerIds() {
  await hiddenSellerIds();
  return cachedLapsed;
}

export const sellerVisibilityService = Object.freeze({
  hiddenSellerIds,
  isSellerSellable,
  feeLapsedSellerIds,
  invalidate,
  NON_SELLABLE,
});

export default sellerVisibilityService;
