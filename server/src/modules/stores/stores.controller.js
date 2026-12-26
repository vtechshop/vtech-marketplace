import asyncHandler from '../../utils/asyncHandler.js';
import { sendPaginated, sendSuccess } from '../../utils/ApiResponse.js';
import ApiError from '../../utils/ApiError.js';
import storeService from '../../services/store.service.js';
import searchService from '../../services/search.service.js';
import { isFeatureEnabled } from '../../services/featureSwitches.service.js';
import { FEATURES } from '../../constants/featureSwitches.js';

/**
 * SaaS S4a. Public store pages.
 *
 * ONE answer for every store a shopper may not see — the switch is off, no
 * such address, not published, or the seller is not approved — so nothing
 * about a hidden store leaks.
 */
const notFound = () => ApiError.notFound('Store not found', { code: 'STORE_NOT_FOUND' });

async function visibleStore(slug) {
  if (!(await isFeatureEnabled(FEATURES.STORES))) throw notFound();
  const store = await storeService.findPublicBySlug(slug);
  if (!store) throw notFound();
  return store;
}

/** GET /stores/:slug */
export const getStore = asyncHandler(async (req, res) => {
  const store = await visibleStore(req.validated.params.slug);
  return sendSuccess(res, {
    message: 'Store fetched',
    data: { store: storeService.toPublicJSON(store) },
  });
});

/**
 * GET /stores/:slug/products — the marketplace search, narrowed on the server
 * to this store's seller. Same visibility rules as everywhere (published,
 * retail, seller approved), same product shape, and no sponsored placements:
 * a store shows its own products only.
 */
export const listProducts = asyncHandler(async (req, res) => {
  const store = await visibleStore(req.validated.params.slug);
  const query = req.validated.query;
  const results = await searchService.searchProducts({
    q: query.q,
    category: query.category,
    sort: query.sort,
    page: query.page,
    limit: query.limit,
    sellerId: store.seller,
  });
  return sendPaginated(res, {
    items: results.items,
    page: results.page,
    limit: results.limit,
    total: results.total,
    message: 'Store products',
    meta: { sort: results.sort, appliedQuery: results.appliedQuery },
  });
});
