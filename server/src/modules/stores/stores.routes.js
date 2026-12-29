import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { searchLimiter } from '../../middleware/rateLimiter.js';
import * as controller from './stores.controller.js';
import {
  storeCollectionParamsSchema,
  storeCollectionQuerySchema,
  storePageParamsSchema,
  storeDirectoryQuerySchema,
  storeProductParamsSchema,
  storeProductsQuerySchema,
  storeSlugParamsSchema,
} from './stores.validation.js';

/**
 * /api/v1/stores — SaaS S4a, what shoppers see of a seller's store.
 *
 * Public. Only PUBLISHED stores of APPROVED sellers, and only while the
 * platform's `stores` switch is on; anything else is the same 404. The store
 * directory (`GET /stores`) also needs its own `storeDirectory` switch.
 */
const router = Router();

// SaaS S4b. The directory: needs the `stores` AND `storeDirectory` switches.
router.get(
  '/',
  searchLimiter,
  validate({ query: storeDirectoryQuerySchema }),
  controller.listStores,
);
router.get('/:slug', validate({ params: storeSlugParamsSchema }), controller.getStore);
router.get(
  '/:slug/products',
  searchLimiter,
  validate({ params: storeSlugParamsSchema, query: storeProductsQuerySchema }),
  controller.listProducts,
);
// SaaS S4b. One product, by its store handle (or its id).
router.get(
  '/:slug/products/:ref',
  validate({ params: storeProductParamsSchema }),
  controller.getProduct,
);
// SaaS S6c. A collection's page, and the store's About and Contact pages.
router.get(
  '/:slug/collections/:ref',
  searchLimiter,
  validate({ params: storeCollectionParamsSchema, query: storeCollectionQuerySchema }),
  controller.getCollection,
);
router.get('/:slug/pages/:page', validate({ params: storePageParamsSchema }), controller.getPage);

export default router;
