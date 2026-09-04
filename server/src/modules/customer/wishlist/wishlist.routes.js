import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as wishlistController from './wishlist.controller.js';
import {
  addToWishlistSchema,
  productIdParamSchema,
  moveToCartSchema,
} from './wishlist.validation.js';

/**
 * /api/v1/customer/wishlist
 *
 * Addressed by PRODUCT id rather than by wishlist-entry id: the product page
 * already holds the product id and should not have to fetch the whole wishlist
 * to discover an entry id before it can remove one. Every query is scoped by
 * the authenticated user, so a product id is never an authorisation hole — it
 * only ever matches the caller's own row.
 */

const router = Router();

router.use(authenticate, authorize(PERMISSIONS.WISHLIST_MANAGE));

router
  .route('/')
  .get(wishlistController.listWishlist)
  .post(validate({ body: addToWishlistSchema }), wishlistController.addToWishlist);

router.get(
  '/:productId/status',
  validate({ params: productIdParamSchema }),
  wishlistController.checkSaved,
);

router.post(
  '/:productId/move-to-cart',
  validate({ params: productIdParamSchema, body: moveToCartSchema }),
  wishlistController.moveToCart,
);

router.delete(
  '/:productId',
  validate({ params: productIdParamSchema }),
  wishlistController.removeFromWishlist,
);

export default router;
