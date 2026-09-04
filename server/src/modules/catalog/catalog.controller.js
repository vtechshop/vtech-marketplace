import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../utils/ApiResponse.js';
import * as catalogService from './catalog.service.js';
import categoryService from '../../services/category.service.js';

/**
 * HTTP layer for the public storefront.
 *
 * Read only. Every response body is built from channel-scoped ProductDTOs, so
 * wholesale pricing, MOQ, tier bands and B2B payment terms cannot reach a
 * retail shopper even if a future field is added to the schema.
 */

export const listProducts = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await catalogService.listProducts(req.validated.query);

  return sendPaginated(res, {
    items,
    page,
    limit,
    total,
    message: 'Products fetched',
  });
});

export const getProduct = asyncHandler(async (req, res) => {
  const product = await catalogService.getProduct(req.validated.params.productId);

  return sendSuccess(res, {
    message: 'Product fetched',
    data: { product },
  });
});

export const getFacets = asyncHandler(async (req, res) => {
  const facets = await catalogService.getFacets(req.validated.query);

  return sendSuccess(res, {
    message: 'Filters fetched',
    data: facets,
  });
});

export const getHome = asyncHandler(async (req, res) => {
  const sections = await catalogService.getHomeSections(req.validated.query);

  return sendSuccess(res, {
    message: 'Storefront fetched',
    data: sections,
  });
});

/**
 * Public category tree.
 *
 * Category is Person 2's model and core service; this is Person 1's public READ
 * of it, through `categoryService` rather than the collection — the same shape
 * as every other cross-boundary read in the system.
 *
 * It lives on the public catalog rather than under /admin because two audiences
 * need it and neither is an admin: a shopper browsing by category, and a vendor
 * choosing one for a new listing. Gating reference data behind an admin
 * permission would lock out both.
 */
export const listCategories = asyncHandler(async (_req, res) => {
  const categories = await categoryService.listCategories({ activeOnly: true });

  return sendSuccess(res, {
    message: 'Categories',
    data: { categories: categories.map((category) => category.toPublicJSON()) },
  });
});
