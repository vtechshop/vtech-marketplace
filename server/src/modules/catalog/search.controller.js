import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../utils/ApiResponse.js';
import searchService from '../../services/search.service.js';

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
 * THIS ENDPOINT CARRIES NO SPONSORED CONTENT AT ALL
 * -------------------------------------------------------------------------
 * It used to return a `sponsored` array beside the organic results, for the
 * pay-per-click system that has now been retired. The fixed-placement system
 * that replaced it is served from its OWN endpoint (`/spaces/...`), fetched by
 * the client as an independent request.
 *
 * That is a stronger version of the same guarantee. Sponsorship cannot
 * contaminate relevance here because this controller no longer knows that
 * advertising exists — there is nothing to merge, mislabel or accidentally
 * rank, rather than a separation that has to be maintained.
 */

/**
 * GET /catalog/search
 *
 * The main discovery endpoint, and purely organic. Sponsored placements are a
 * separate request to a separate endpoint; nothing here waits on advertising.
 */
export const searchProducts = asyncHandler(async (req, res) => {
  const query = req.validated.query;

  const results = await searchService.searchProducts(query);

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

  const [newest, deals, categories] = await Promise.all([
    searchService.searchProducts({ sort: 'newest', page: 1, limit }),
    searchService.searchProducts({ sort: 'discount', page: 1, limit }),
    searchService.categoryTree({ parent: null, withCounts: true }),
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
      totalPublished: newest.total,
    },
  });
});
