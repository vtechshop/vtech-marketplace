import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../utils/ApiResponse.js';
import searchService from '../../services/search.service.js';
import adServingService from '../../services/adServing.service.js';
import logger from '../../config/logger.js';

/**
 * ==========================================================================
 *  SEARCH AND DISCOVERY — the public storefront's read surface.
 * ==========================================================================
 *
 * THIN, DELIBERATELY. Every rule about what a buyer may see lives in
 * `search.service.js`; these handlers read a validated request, call it, and
 * shape the response. A visibility check written here would be one the next
 * endpoint forgets.
 *
 * -------------------------------------------------------------------------
 * SPONSORED AND ORGANIC ARE SEPARATE FIELDS, NOT A MERGED LIST
 * -------------------------------------------------------------------------
 * The response carries `sponsored` and `data` as distinct arrays. That is the
 * whole of the M14/M15 requirement, expressed in the response shape rather than
 * in a flag somebody has to notice:
 *
 *   - A paid placement can never be mistaken for an organic result, by the UI
 *     or by anyone reading the API.
 *   - Sponsorship cannot contaminate relevance, because the organic ranking
 *     never sees the campaigns.
 *   - A client that ignores `sponsored` renders a correct, unpaid page rather
 *     than silently dropping the label off a paid one.
 *
 * Merging them with an `isSponsored: true` field would put one boolean between
 * an advertiser's money and a shopper being misled.
 */

/**
 * GET /catalog/search
 *
 * The main discovery endpoint. Sponsored placements are fetched CONCURRENTLY
 * with the organic results — they are independent queries and running them in
 * series would make every search wait for the ad selection.
 *
 * A failure in the ad selection is swallowed. Advertising is not worth a broken
 * search page, and a shopper who sees no sponsored strip has lost nothing.
 */
export const searchProducts = asyncHandler(async (req, res) => {
  const query = req.validated.query;

  const [results, sponsored] = await Promise.all([
    searchService.searchProducts(query),
    adServingService
      .selectForListing({ categoryId: query.category })
      .catch((error) => {
        logger.warn('Sponsored selection failed; serving organic only', {
          message: error.message,
        });
        return [];
      }),
  ]);

  /**
   * Suggestions ONLY when the search genuinely found nothing.
   *
   * Not on every response: it would double the query cost of the common case to
   * serve a section nobody looks at. And not fabricated — these are real
   * listings chosen by the same visibility rules.
   */
  const suggestions =
    results.total === 0 ? await searchService.fallbackSuggestions({ limit: 8 }) : null;

  return sendPaginated(res, {
    items: results.items,
    page: results.page,
    limit: results.limit,
    total: results.total,
    message: 'Search results',
    meta: {
      /**
       * A SEPARATE array. Never merged into the organic results.
       *
       * The placement token and its expiry are carried so a click can be
       * attributed; the bid, the spend and the remaining budget are the
       * seller's commercial information and are not in this shape at all — see
       * `adServing.service.js`.
       */
      sponsored,
      sort: results.sort,
      appliedQuery: results.appliedQuery,
      category: results.category,
      suggestions,
    },
  });
});

/**
 * GET /catalog/search/facets
 *
 * The filter panel's options, computed from the same filter as the results.
 * Separate from the search itself because the panel changes far less often than
 * the page, so a client can cache it independently.
 */
export const getFacets = asyncHandler(async (req, res) => {
  const facets = await searchService.getFacets(req.validated.query);
  return sendSuccess(res, { message: 'Facets fetched', data: facets });
});

/**
 * GET /catalog/categories/tree
 *
 * Children of a category — or the top level — with the number of VISIBLE
 * products in each, descendants included. A count that included unpublished or
 * suspended-seller products would make an empty-looking category the most
 * confusing thing on the page.
 */
export const getCategoryTree = asyncHandler(async (req, res) => {
  const { parent, withCounts } = req.validated.query;
  const categories = await searchService.categoryTree({ parent, withCounts });

  return sendSuccess(res, { message: 'Categories fetched', data: { categories } });
});

/**
 * GET /catalog/categories/browse
 *
 * The Categories page, on the website and in the app: every category a shopper
 * can buy something in, as a tree, each with its product count and a picture
 * (its own, or a photo of a product in it). See `searchService.browseCategories`.
 */
export const browseCategories = asyncHandler(async (_req, res) => {
  const categories = await searchService.browseCategories();

  return sendSuccess(res, { message: 'Categories fetched', data: { categories } });
});

/**
 * GET /catalog/products/:productId/related
 *
 * Deterministic, derived from the catalogue rather than from behaviour. Subject
 * to the same visibility rules, so nothing unbuyable is ever recommended.
 */
export const getRelated = asyncHandler(async (req, res) => {
  const related = await searchService.relatedProducts(req.validated.params.productId, {
    limit: req.validated.query.limit,
  });

  return sendSuccess(res, { message: 'Related products fetched', data: { products: related } });
});

/**
 * GET /catalog/discover
 *
 * The home page's sections, in one request.
 *
 * Every section is a real query against the real catalogue with the real
 * visibility rules. Nothing here is fabricated, and there is no "popular"
 * section because this platform does not collect the view data that would make
 * one honest — inventing engagement figures to fill a homepage is worse than
 * showing the newest listings.
 */
export const discover = asyncHandler(async (req, res) => {
  const { limit } = req.validated.query;

  const [newest, deals, categories, sponsored] = await Promise.all([
    searchService.searchProducts({ sort: 'newest', page: 1, limit }),
    searchService.searchProducts({ sort: 'discount', page: 1, limit }),
    searchService.categoryTree({ parent: null, withCounts: true }),
    adServingService.selectForListing({}).catch(() => []),
  ]);

  return sendSuccess(res, {
    message: 'Discovery fetched',
    data: {
      newArrivals: newest.items,
      // Only genuine reductions. A product at list price is not a deal, and
      // labelling it one is the kind of thing that erodes trust in every other
      // price on the page.
      deals: deals.items.filter(
        (product) =>
          product.b2c?.offerPrice != null && product.b2c.offerPrice < product.b2c.mrp,
      ),
      categories: categories.filter((category) => (category.productCount ?? 0) > 0),
      sponsored,
      totalPublished: newest.total,
    },
  });
});
