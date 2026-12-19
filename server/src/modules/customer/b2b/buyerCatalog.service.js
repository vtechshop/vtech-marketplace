import Product from '../../../models/Product.js';
import productService from '../../../services/product.service.js';
import escapeRegex from '../../../utils/escapeRegex.js';
import { CHANNELS } from '../../../constants/status.js';

/**
 * The wholesale catalogue — what a B2B buyer can discover and ask a quote for.
 *
 * docs/PRODUCT_SERVICE_CONTRACT.md §9 names "the RFQ product picker" among the
 * buyer-facing queries that must spread the visibility filter, and §3 says a
 * wholesale buyer receives `b2c: null`. Until this existed, neither had a home:
 * the storefront (modules/catalog) is B2C by design and says so, and the RFQ
 * form asked a buyer to paste a raw product id — while a B2B-only listing could
 * not be found anywhere at all.
 *
 * NOT A SECOND PRODUCT SYSTEM
 * ---------------------------
 * These are the same Product rows the storefront and the RFQ service read. The
 * two decisions that must never be reinvented outside the contract both come
 * from productService, exactly as the storefront takes them:
 *
 *   1. WHAT A BUYER MAY SEE — `buildBuyerVisibilityFilter({ channel: 'B2B' })`:
 *      offered on B2B (B2B-only or both channels), PUBLISHED, and from a seller
 *      still allowed to sell. A B2C-only listing, a draft and a suspended
 *      supplier's catalogue are all absent.
 *   2. WHAT A BUYER RECEIVES — `toContractShape(..., { channel: 'B2B' })`: the
 *      frozen DTO with the retail configuration withheld.
 *
 * READ ONLY. MOQ and tiers are DISPLAYED from here and enforced nowhere here:
 * creating an RFQ and order conversion are where the minimum holds
 * (rfq.service.js, docs/B2B_PROCUREMENT.md).
 */

const CHANNEL = CHANNELS.B2B;

/**
 * Paginated wholesale listing.
 *
 * @returns {Promise<{items: object[], total: number, page: number, limit: number}>}
 *          `items` are B2B-scoped ProductDTOs — frozen, with `b2c: null`.
 */
export async function listProducts({
  q,
  category,
  seller,
  rfqEnabled = false,
  page = 1,
  limit = 24,
} = {}) {
  const filter = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });
  const narrowing = [];

  if (category) narrowing.push({ category });

  /**
   * `seller` narrows WITHIN what is already visible; it can never widen it. The
   * visibility filter may already carry `seller: { $nin: hidden }`, so this goes
   * into `$and` rather than replacing that clause — replacing it would put a
   * suspended supplier's listings straight back. It exists because an RFQ goes
   * to one supplier: the picker offers a second line from the same one.
   */
  if (seller) narrowing.push({ seller });

  // The RFQ picker's "eligible": a listing whose supplier takes quote requests.
  if (rfqEnabled) narrowing.push({ 'b2b.rfqEnabled': true });

  if (q) {
    const safe = escapeRegex(q);
    narrowing.push({
      $or: [
        { name: { $regex: safe, $options: 'i' } },
        { brand: { $regex: safe, $options: 'i' } },
        { sku: { $regex: safe, $options: 'i' } },
        { shortDescription: { $regex: safe, $options: 'i' } },
      ],
    });
  }

  if (narrowing.length > 0) filter.$and = narrowing;

  const [docs, total] = await Promise.all([
    Product.find(filter)
      .sort({ publishedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Product.countDocuments(filter),
  ]);

  return {
    items: productService.toContractShapeList(docs, { channel: CHANNEL }),
    total,
    page,
    limit,
  };
}

/**
 * One wholesale listing. Delegates entirely — `getForBuyer` applies visibility,
 * the seller check and the channel projection, so a B2C-only, unpublished or
 * suspended listing is indistinguishable from a missing one (404, not 403).
 */
export async function getProduct(productId) {
  return productService.getForBuyer(productId, { channel: CHANNEL });
}
