import asyncHandler from '../../utils/asyncHandler.js';
import { sendPaginated, sendSuccess } from '../../utils/ApiResponse.js';
import ApiError from '../../utils/ApiError.js';
import storeService from '../../services/store.service.js';
import searchService from '../../services/search.service.js';
import productService from '../../services/product.service.js';
import productHandlesService from '../../services/productHandles.service.js';
import storeDesignService from '../../services/storeDesign.service.js';
import { CHANNELS } from '../../constants/status.js';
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

/**
 * S6a. The store as shoppers see it, with its PUBLISHED theme while the
 * `storeBuilder` switch is on (otherwise `theme` is null: the marketplace look).
 *
 * S6b. With `withSections`, its published home page sections too (the store
 * page only; a product page does not need them).
 */
async function publicJSON(store, { withSections = false } = {}) {
  const builderOn = await isFeatureEnabled(FEATURES.STORE_BUILDER);
  return storeService.toPublicJSON(store, {
    theme: storeDesignService.publicTheme(store, { builderOn }),
    sections: withSections ? await storeDesignService.publicSections(store, { builderOn }) : null,
  });
}

/**
 * GET /stores — the store directory (S4b). Needs BOTH switches: `stores` and
 * `storeDirectory`. Otherwise 404, like a hidden store.
 */
export const listStores = asyncHandler(async (req, res) => {
  const [storesOn, directoryOn] = await Promise.all([
    isFeatureEnabled(FEATURES.STORES),
    isFeatureEnabled(FEATURES.STORE_DIRECTORY),
  ]);
  if (!storesOn || !directoryOn) throw ApiError.notFound('Not found', { code: 'NOT_FOUND' });

  const result = await storeService.listPublic(req.validated.query);
  return sendPaginated(res, { ...result, message: 'Stores' });
});

/** GET /stores/:slug */
export const getStore = asyncHandler(async (req, res) => {
  const store = await visibleStore(req.validated.params.slug);
  return sendSuccess(res, {
    message: 'Store fetched',
    data: { store: await publicJSON(store, { withSections: true }) },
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
  // SaaS S4b. Each product's store handle, for links; a product without one
  // is linked by its id. Beside the items, so the product shape is untouched.
  const handles = await productHandlesService.handlesFor(results.items.map((item) => item.id));
  return sendPaginated(res, {
    items: results.items,
    page: results.page,
    limit: results.limit,
    total: results.total,
    message: 'Store products',
    meta: { sort: results.sort, appliedQuery: results.appliedQuery, handles },
  });
});

const productNotFound = () => ApiError.notFound('Product not found');

/**
 * GET /stores/:slug/products/:ref — one product of this store, by its handle
 * or (as a fallback) its id. 404 unless the store is visible, the product is
 * this seller's, and it is on sale — the same rules as /catalog/products/:id.
 */
export const getProduct = asyncHandler(async (req, res) => {
  const store = await visibleStore(req.validated.params.slug);
  const productId = await productHandlesService.resolveProductRef(
    store.seller,
    req.validated.params.ref,
  );
  if (!productId) throw productNotFound();

  const product = await productService.getForBuyer(productId, { channel: CHANNELS.B2C });
  if (String(product.seller) !== String(store.seller)) throw productNotFound();

  const handles = await productHandlesService.handlesFor([product.id]);
  return sendSuccess(res, {
    message: 'Store product',
    data: { product, handle: handles[product.id] ?? null, store: await publicJSON(store) },
  });
});
