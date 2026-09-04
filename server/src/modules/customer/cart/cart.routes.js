import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as cartController from './cart.controller.js';
import { addItemSchema, updateItemSchema, itemIdSchema } from './cart.validation.js';

/**
 * /api/v1/customer/cart
 *
 * Authenticated only. A cart persists against an account, which is the
 * requirement in this phase; a guest cart is a separate concern with its own
 * merge-on-login rules and is not in scope.
 *
 * There is no `requireOwnership` middleware here, and that is deliberate rather
 * than an omission: no route takes a CART id. Every handler resolves the cart
 * from `req.auth.userId`, and a line id is looked up INSIDE that cart. Another
 * customer's item id is not "forbidden" — within this user's cart it does not
 * exist, so ownership is structural rather than checked.
 */

const router = Router();

router.use(authenticate, authorize(PERMISSIONS.CART_MANAGE));

router.route('/').get(cartController.getCart).delete(cartController.clearCart);

router.post('/items', validate({ body: addItemSchema }), cartController.addItem);

router
  .route('/items/:itemId')
  .patch(
    validate({ params: itemIdSchema, body: updateItemSchema }),
    cartController.updateItem,
  )
  .delete(validate({ params: itemIdSchema }), cartController.removeItem);

export default router;
