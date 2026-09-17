import mongoose from 'mongoose';
import Product from '../../models/Product.js';
import productService from '../../services/product.service.js';
import { withAvailability, withAvailabilityOne } from '../../services/storefrontAvailability.service.js';
import escapeRegex from '../../utils/escapeRegex.js';
import { CHANNELS } from '../../constants/status.js';
import { SORT_OPTIONS } from './catalog.validation.js';

/**
 * The public storefront read layer.
 *
 * Person 1 (demand side). READ ONLY — nothing in this file writes to any
 * collection, and it imports no mutation.
 *
 * ==========================================================================
 *  WHY THIS QUERIES Product DIRECTLY, AND WHY THAT IS NOT A BYPASS
 * ==========================================================================
 *
 * `productService.list()` covers channel, visibility, category and search, but
 * it has no sort option (it is hardcoded to `updatedAt` descending), no price
 * or brand narrowing, and no facet aggregation. A storefront needs all three.
 *
 * The two things that MUST NOT be reinvented outside the contract are:
 *
 *   1. WHAT A BUYER MAY SEE — the visibility rule (§14, §68.42).
 *   2. WHAT A BUYER RECEIVES — the DTO projection and channel scoping.
 *
 * Both still come from productService here, via its exported primitives:
 * `buildVisibilityFilter()` produces the authoritative filter, and every
 * document leaves through `toContractShape(..., { channel })`. This module adds
 * only PRESENTATION narrowing — sort order, a price band, a brand — none of
 * which is a security or pricing authority.
 *
 * That is the pattern docs/PRODUCT_SERVICE_CONTRACT.md §9 documents. If the
 * team would rather these options live inside `productService.list()`, that is
 * a change to a shared contract and belongs to Person 2 — see the A2 report.
 *
 * The storefront is B2C, always. A B2B buyer's discovery surface is a separate
 * module in a later phase; nothing here may serve wholesale pricing to a retail
 * shopper.
 */

const CHANNEL = CHANNELS.B2C;

/**
 * Effective retail price, as an aggregation expression.
 *
 * A customer pays `offerPrice` when one is set, otherwise `retailPrice`.
 * Sorting or filtering on `retailPrice` alone would order a ₹99 offer above a
 * ₹120 item whose list price is ₹200 — visibly wrong on a "price: low to high"
 * page, and the kind of bug a shopper notices before a developer does.
 */
const EFFECTIVE_PRICE = { $ifNull: ['$b2c.offerPrice', '$b2c.retailPrice'] };

/** Discount in basis points, for the deals row. Integer arithmetic only. */
const DISCOUNT_BP = {
  $cond: [
    { $gt: ['$b2c.mrp', 0] },
    {
      $round: [
        {
          $multiply: [
            { $divide: [{ $subtract: ['$b2c.mrp', EFFECTIVE_PRICE] }, '$b2c.mrp'] },
            10000,
          ],
        },
        0,
      ],
    },
    0,
  ],
};

const SORT_STAGES = {
  [SORT_OPTIONS.NEWEST]: { publishedAt: -1, createdAt: -1, _id: -1 },
  [SORT_OPTIONS.PRICE_ASC]: { effectivePrice: 1, _id: 1 },
  [SORT_OPTIONS.PRICE_DESC]: { effectivePrice: -1, _id: -1 },
  [SORT_OPTIONS.NAME_ASC]: { name: 1, _id: 1 },
  [SORT_OPTIONS.DISCOUNT]: { discountBasisPoints: -1, _id: -1 },
};

/**
 * Compose the storefront query.
 *
 * Starts from the authoritative visibility filter and narrows it. The order
 * matters: narrowing can only ever REMOVE products from what visibility already
 * allowed, so no combination of query parameters can widen the result set past
 * what a B2C buyer may see.
 */
async function buildStorefrontFilter({ category, brand, q, minPrice, maxPrice } = {}) {
  /**
   * Phase M: the BUYER filter, not the plain visibility one.
   *
   * It adds the thing the synchronous version cannot know — whether the seller
   * is still allowed to be sold from. Without it this endpoint kept serving a
   * suspended seller's products while `/catalog/search` did not, and a
   * storefront where one surface leaks and the other does not is worse than
   * either alone: it looks fixed.
   */
  const filter = await productService.buildBuyerVisibilityFilter({ channel: CHANNEL });

  // Aggregation $match does NOT cast like find() does: a string id compared
  // against an ObjectId field matches nothing, silently returning an empty
  // page rather than an error. Cast explicitly.
  if (category) filter.category = new mongoose.Types.ObjectId(category);
  if (brand) filter.brand = new RegExp(`^${escapeRegex(brand)}$`, 'i');

  if (q) {
    const safe = escapeRegex(q);
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { brand: { $regex: safe, $options: 'i' } },
      { sku: { $regex: safe, $options: 'i' } },
      { shortDescription: { $regex: safe, $options: 'i' } },
    ];
  }

  return { filter, minPrice, maxPrice };
}

/** Price narrowing runs after $addFields, because it targets the effective price. */
function priceMatchStage(minPrice, maxPrice) {
  if (minPrice === undefined && maxPrice === undefined) return null;
  const range = {};
  if (minPrice !== undefined) range.$gte = minPrice;
  if (maxPrice !== undefined) range.$lte = maxPrice;
  return { $match: { effectivePrice: range } };
}

/**
 * Paginated storefront listing.
 *
 * @returns {Promise<{items: object[], total: number, page: number, limit: number}>}
 *          `items` are channel-scoped ProductDTOs — frozen, with `b2b: null`.
 */
export async function listProducts(query = {}) {
  const { page, limit, sort } = query;
  const { filter, minPrice, maxPrice } = await buildStorefrontFilter(query);

  const pipeline = [
    { $match: filter },
    { $addFields: { effectivePrice: EFFECTIVE_PRICE, discountBasisPoints: DISCOUNT_BP } },
  ];

  const priceStage = priceMatchStage(minPrice, maxPrice);
  if (priceStage) pipeline.push(priceStage);

  // One round trip for the page and its total: a separate countDocuments would
  // have to repeat the price stage and could disagree with the page under
  // concurrent publishing.
  pipeline.push({
    $facet: {
      items: [
        { $sort: SORT_STAGES[sort] ?? SORT_STAGES[SORT_OPTIONS.NEWEST] },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ],
      total: [{ $count: 'value' }],
    },
  });

  const [result] = await Product.aggregate(pipeline);
  const docs = result?.items ?? [];
  const total = result?.total?.[0]?.value ?? 0;

  return {
    // Channel-scoped: a retail shopper receives b2b: null (§14, rule 7). Each
    // item carries its stock BAND beside it — see storefrontAvailability.service.
    items: await withAvailability(productService.toContractShapeList(docs, { channel: CHANNEL }), {
      channel: CHANNEL,
    }),
    total,
    page,
    limit,
  };
}

/**
 * One product for the storefront.
 *
 * Delegates entirely — `getForBuyer` applies visibility and channel scoping, so
 * a B2B-only or unpublished listing is indistinguishable from a missing one.
 */
export async function getProduct(productId) {
  return withAvailabilityOne(await productService.getForBuyer(productId, { channel: CHANNEL }), {
    channel: CHANNEL,
  });
}

/**
 * Filter facets for the current scope.
 *
 * Computed from the same visibility filter as the listing, so the filter panel
 * can never offer a brand or a price bound that no visible product has.
 */
export async function getFacets(query = {}) {
  const { filter } = await buildStorefrontFilter(query);

  const [result] = await Product.aggregate([
    { $match: filter },
    { $addFields: { effectivePrice: EFFECTIVE_PRICE } },
    {
      $facet: {
        brands: [
          { $match: { brand: { $nin: [null, ''] } } },
          { $group: { _id: '$brand', count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: 40 },
          { $project: { _id: 0, name: '$_id', count: 1 } },
        ],
        price: [
          {
            $group: {
              _id: null,
              min: { $min: '$effectivePrice' },
              max: { $max: '$effectivePrice' },
            },
          },
        ],
        total: [{ $count: 'value' }],
      },
    },
  ]);

  return {
    brands: result?.brands ?? [],
    // Minor units, like every other amount that crosses this boundary.
    priceRange: {
      min: result?.price?.[0]?.min ?? null,
      max: result?.price?.[0]?.max ?? null,
    },
    total: result?.total?.[0]?.value ?? 0,
  };
}

/**
 * Homepage sections.
 *
 * Both sections are derived from fields the FROZEN Product schema already has.
 * There is no `featured` flag and this module does not invent one — adding a
 * merchandising field is a change to a frozen schema owned by Person 2.
 */
export async function getHomeSections({ limit = 8 } = {}) {
  const [newArrivals, deals] = await Promise.all([
    listProducts({ page: 1, limit, sort: SORT_OPTIONS.NEWEST }),
    listProducts({ page: 1, limit, sort: SORT_OPTIONS.DISCOUNT }),
  ]);

  return {
    newArrivals: newArrivals.items,
    // Only genuine reductions — a product at list price is not a deal.
    deals: deals.items.filter(
      (product) => product.b2c?.offerPrice != null && product.b2c.offerPrice < product.b2c.mrp,
    ),
    totalPublished: newArrivals.total,
  };
}
