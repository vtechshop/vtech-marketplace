import { Router } from 'express';
import { optionalAuthenticate } from '../../middleware/authenticate.js';
import * as reviewsController from '../reviews/reviews.controller.js';
import { productParamSchema, listReviewsSchema } from '../reviews/reviews.validation.js';
import { searchLimiter } from '../../middleware/rateLimiter.js';
import { validate } from '../../middleware/validate.js';
import * as catalogController from './catalog.controller.js';
import * as searchController from './search.controller.js';
import * as banners from '../banners/banners.controller.js';
import {
  listProductsSchema,
  productIdSchema,
  facetsSchema,
  homeSchema,
} from './catalog.validation.js';
import {
  searchProductsSchema,
  searchFacetsSchema,
  categoryTreeSchema,
  relatedSchema,
  suggestionsSchema,
} from './search.validation.js';

/**
 * /api/v1/catalog — the public storefront.
 *
 * PUBLIC by design: a shopper browses before signing in, so there is no
 * `authenticate` here. `optionalAuthenticate` attaches `req.user` when a valid
 * token happens to be present and never rejects, which lets a later phase
 * personalise (recently viewed, wishlist state) without a second set of routes.
 *
 * Being public makes VISIBILITY the whole security boundary. It is not enforced
 * here — it comes from `productService.buildVisibilityFilter()` inside the
 * service, so no route can forget it and no query parameter can widen it.
 *
 * No permission guard: `catalog:read` is a BASE permission every authenticated
 * user holds, and an anonymous visitor holds none — gating on it would lock out
 * exactly the audience this surface exists for.
 */

const router = Router();

router.use(optionalAuthenticate);

/* --- Phase M: discovery ---------------------------------------------------
 *
 * The A2 endpoints below are UNCHANGED. `/products` still behaves exactly as it
 * did — its tests are part of the regression gate, and a storefront that
 * silently changed its list semantics mid-project is a storefront whose clients
 * break without a version bump.
 *
 * Phase M adds routes beside them. `/search` is the richer surface: relevance
 * ranking, category descendants, availability, and sponsored placements kept in
 * a separate field from the organic results.
 *
 * Phase N6 adds `searchLimiter` — a one-minute BURST ceiling — to the five
 * aggregation-backed reads below. It is NOT applied to `/categories`,
 * `/categories/tree`, `/home` or a single product read: those are cheap, and a
 * limiter on the pages a shopper lands on first would throttle the storefront
 * rather than an attacker.
 * ------------------------------------------------------------------------- */

router.get(
  '/discover',
  searchLimiter,
  validate({ query: suggestionsSchema }),
  searchController.discover,
);

router.get(
  '/search',
  searchLimiter,
  validate({ query: searchProductsSchema }),
  searchController.searchProducts,
);

router.get(
  '/search/facets',
  searchLimiter,
  validate({ query: searchFacetsSchema }),
  searchController.getFacets,
);

/**
 * Declared BEFORE `/categories`, or Express would match the literal word
 * "tree" against the older handler.
 */
router.get(
  '/categories/tree',
  validate({ query: categoryTreeSchema }),
  searchController.getCategoryTree,
);

// The Categories page: the whole tree, with counts and pictures. Cheap, like
// `/categories/tree`, and declared before `/categories` for the same reason.
router.get('/categories/browse', searchController.browseCategories);

router.get('/home', validate({ query: homeSchema }), catalogController.getHome);

/**
 * The Home banners, in order — the same list for the website and the app. Only
 * banners a shopper may see: switched on, inside their window, and linking (if
 * at all) a product the storefront shows. Cheap and unthrottled, like /home.
 */
router.get('/banners', banners.listLiveBanners);

/**
 * A product's reviews and rating summary. Public, like the product itself; the
 * product must be published. Writing a review is under /customer/reviews.
 */
router.get(
  '/products/:productId/reviews',
  validate({ params: productParamSchema, query: listReviewsSchema }),
  reviewsController.listProductReviews,
);

router.get('/categories', catalogController.listCategories);

router.get('/facets', searchLimiter, validate({ query: facetsSchema }), catalogController.getFacets);

router.get(
  '/products',
  searchLimiter,
  validate({ query: listProductsSchema }),
  catalogController.listProducts,
);

/**
 * Related products. Declared BEFORE `/products/:productId` would be ambiguous?
 * It is not — `/products/:id/related` is strictly longer, so Express matches it
 * first regardless. Placed here for readability.
 */
router.get(
  '/products/:productId/related',
  validate({ params: productIdSchema, query: relatedSchema }),
  searchController.getRelated,
);

router.get(
  '/products/:productId',
  validate({ params: productIdSchema }),
  catalogController.getProduct,
);

export default router;
