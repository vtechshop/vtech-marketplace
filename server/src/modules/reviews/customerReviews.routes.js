import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as reviewsController from './reviews.controller.js';
import { productParamSchema, createReviewSchema } from './reviews.validation.js';

/**
 * A customer's side of reviews: whether they may write one, and writing it.
 *
 * Guarded by ORDER_READ_OWN — the permission of an account that has orders of
 * its own — because the service then requires one of those orders to contain
 * the product and to have been delivered. The permission is the door; the
 * delivered order is the key.
 */
const router = Router();

router.use(authenticate, authorize(PERMISSIONS.ORDER_READ_OWN));

router.get(
  '/products/:productId/eligibility',
  validate({ params: productParamSchema }),
  reviewsController.getEligibility,
);

router.post(
  '/products/:productId',
  validate({ params: productParamSchema, body: createReviewSchema }),
  reviewsController.createReview,
);

export default router;
