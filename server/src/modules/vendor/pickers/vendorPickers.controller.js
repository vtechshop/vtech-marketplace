import Product from '../../../models/Product.js';
import Category from '../../../models/Category.js';
import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import escapeRegex from '../../../utils/escapeRegex.js';
import searchService from '../../../services/search.service.js';
import { PRODUCT_STATUS } from '../../../constants/status.js';

/**
 * ==========================================================================
 *  VENDOR PICKERS — typeahead for forms that currently want a raw id.
 * ==========================================================================
 *
 * WHAT THIS FIXES
 * ---------------
 * The sponsored-campaign form, the RFQ line editor and the quotation builder
 * all ask a vendor to paste a 24-character ObjectId. That is not a form, it is
 * a puzzle — and it pushes people to copy ids out of URLs, which is exactly the
 * habit that makes an IDOR bug easy to trigger by accident.
 *
 * -------------------------------------------------------------------------
 * THE PICKER IS A CONVENIENCE. IT IS NOT A PERMISSION.
 * -------------------------------------------------------------------------
 * This is the single most important thing about these two endpoints.
 *
 * The picker only ever LISTS what a vendor could legitimately choose. It does
 * not authorise anything, and no downstream service trusts it. Every endpoint
 * that receives a `productId` — `sponsorship.createCampaign`,
 * `quotation.createForRfq`, `inventory.adjustStock` — independently re-checks
 * ownership, lifecycle and channel eligibility against the authenticated seller
 * before acting.
 *
 * So a vendor who bypasses the picker and posts a competitor's product id gets
 * the same 404 they always did. Narrowing the list is a courtesy to honest
 * users, not a control on dishonest ones — and writing it down here is what
 * stops somebody later "simplifying" a downstream check because "the picker
 * already filters".
 *
 * -------------------------------------------------------------------------
 * THE SELLER COMES FROM THE TOKEN
 * -------------------------------------------------------------------------
 * `req.seller.id`, resolved by `requireSellerContext` from the authenticated
 * user. No handler here reads a seller id from a query, a param or a body, and
 * the schema does not declare one — so there is no shape of request that lists
 * another vendor's catalogue.
 */

/**
 * GET /vendor/pickers/products
 *
 * The vendor's OWN products, matching a search term.
 *
 * Returns a deliberately SMALL shape — id, name, sku, status, channels, a
 * thumbnail. Not a ProductDTO: a picker row needs enough to recognise the
 * product and nothing else, and returning the full DTO would ship pricing and
 * configuration into a dropdown that only needs a label.
 */
export const pickProducts = asyncHandler(async (req, res) => {
  const { q, channel, sellableOnly, limit } = req.validated.query;

  /**
   * Scoped to the authenticated seller, always. This is the line that makes the
   * endpoint safe to expose at all.
   */
  const filter = { seller: req.seller.id };

  if (channel) filter.channels = channel;

  /**
   * `sellableOnly` for the pickers where an unpublished product would be a
   * dead end — a sponsored campaign cannot run against a draft, so offering one
   * only produces a rejection two screens later.
   */
  if (sellableOnly) filter.status = PRODUCT_STATUS.PUBLISHED;

  const normalised = searchService.normaliseQuery(q);
  if (normalised) {
    // Escaped through the shared utility. A vendor is authenticated, which
    // makes them a *known* attacker rather than a harmless one.
    const pattern = new RegExp(escapeRegex(normalised.text), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { brand: pattern }];
  }

  const products = await Product.find(filter)
    // A projection, not a DTO — see the note above.
    .select('_id name sku status channels brand media')
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();

  return sendSuccess(res, {
    message: 'Products fetched',
    data: {
      products: products.map((product) => ({
        id: product._id.toString(),
        name: product.name,
        sku: product.sku,
        brand: product.brand ?? null,
        status: product.status,
        channels: product.channels ?? [],
        thumbnail: product.media?.[0]?.url ?? null,
        /**
         * Stated per row so the form can explain a disabled option rather than
         * silently omitting it — "this product is a draft" is a better answer
         * than a product the vendor knows they have simply not appearing.
         */
        sellable: product.status === PRODUCT_STATUS.PUBLISHED,
      })),
    },
  });
});

/**
 * GET /vendor/pickers/categories
 *
 * The shared category tree, searchable.
 *
 * NOT seller-scoped, and correctly so: categories are platform-wide curation
 * that every vendor files against. There is nothing confidential in a category
 * name — it is on the public storefront — so the only thing worth enforcing is
 * that inactive categories are not offered, because filing a product under one
 * would hide it.
 *
 * The full `path` is returned so a picker can disambiguate the three different
 * "Accessories" categories that exist under different parents.
 */
export const pickCategories = asyncHandler(async (req, res) => {
  const { q, limit } = req.validated.query;

  const filter = { isActive: true };

  const normalised = searchService.normaliseQuery(q);
  if (normalised) {
    const pattern = new RegExp(escapeRegex(normalised.text), 'i');
    filter.$or = [{ name: pattern }, { path: pattern }];
  }

  const categories = await Category.find(filter)
    .select('_id name slug path depth')
    .sort({ depth: 1, name: 1 })
    .limit(limit)
    .lean();

  return sendSuccess(res, {
    message: 'Categories fetched',
    data: {
      categories: categories.map((category) => ({
        id: category._id.toString(),
        name: category.name,
        slug: category.slug,
        // Disambiguates identically-named categories under different parents.
        path: category.path,
        depth: category.depth ?? 0,
      })),
    },
  });
});
