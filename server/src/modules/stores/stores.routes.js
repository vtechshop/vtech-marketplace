import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { searchLimiter } from '../../middleware/rateLimiter.js';
import * as controller from './stores.controller.js';
import { storeProductsQuerySchema, storeSlugParamsSchema } from './stores.validation.js';

/**
 * /api/v1/stores — SaaS S4a, what shoppers see of a seller's store.
 *
 * Public. Only PUBLISHED stores of APPROVED sellers, and only while the
 * platform's `stores` switch is on; anything else is the same 404. The store
 * directory (`GET /stores`) comes with its own switch in S4b.
 */
const router = Router();

router.get('/:slug', validate({ params: storeSlugParamsSchema }), controller.getStore);
router.get(
  '/:slug/products',
  searchLimiter,
  validate({ params: storeSlugParamsSchema, query: storeProductsQuerySchema }),
  controller.listProducts,
);

export default router;
