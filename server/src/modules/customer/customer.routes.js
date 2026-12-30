import { Router } from 'express';
import addressRoutes from './addresses/address.routes.js';
import cartRoutes from './cart/cart.routes.js';
import wishlistRoutes from './wishlist/wishlist.routes.js';
import orderRoutes from './orders/orders.routes.js';
import checkoutRoutes from './checkouts/checkouts.routes.js';
import paymentRoutes from './payments/payments.routes.js';
import b2bRoutes from './b2b/buyerB2B.routes.js';
import reviewRoutes from '../reviews/customerReviews.routes.js';
import { customerRouter as replacementRoutes } from '../replacements/replacements.routes.js';
import { createNotificationRouter } from '../shared/notification.controller.js';
import { RECIPIENT_TYPE } from '../../constants/notifications.js';

/**
 * /api/v1/customer
 *
 * The demand-side account surface. Person 1 owns this tree
 * (docs/MODULE_OWNERSHIP.md).
 *
 * Audience is in the PATH, not in a role check inside a shared handler — a
 * vendor who also shops has both roles on one account, so "which audience is
 * this request for?" cannot be answered from the identity alone. It has to be
 * answered by the URL the client chose.
 *
 * Sub-routers are mounted here as the customer surface grows: profile,
 * dashboard, wishlist, cart.
 */

const router = Router();

/**
 * Phase L. The same router the vendor, affiliate and admin surfaces mount, with
 * a different recipient scope — one implementation, four audiences. See
 * modules/shared/notification.controller.js.
 */
router.use('/notifications', createNotificationRouter({ recipientType: RECIPIENT_TYPE.CUSTOMER }));

router.use('/addresses', addressRoutes);
router.use('/cart', cartRoutes);
router.use('/wishlist', wishlistRoutes);
router.use('/orders', orderRoutes);
router.use('/checkouts', checkoutRoutes);
router.use('/payments', paymentRoutes);
// Phase F. The buyer half of /b2b; the supplier half is /vendor/b2b. One model
// and one core service per domain, endpoints split by audience.
router.use('/b2b', b2bRoutes);
// Writing product reviews — reading them is public, under /catalog.
router.use('/reviews', reviewRoutes);
// Retail replacement requests: photo upload, the customer's list and one request.
// Creating one is order-scoped: POST /orders/:orderId/replacements.
router.use('/replacements', replacementRoutes);

export default router;
