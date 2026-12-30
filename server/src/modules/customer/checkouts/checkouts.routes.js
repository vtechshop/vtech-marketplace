import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as checkouts from './checkouts.controller.js';
import { initiateForOrderSchema } from '../payments/payments.validation.js';

/**
 * /api/v1/customer/checkouts
 *
 * A multi-seller checkout, as its buyer sees it (services/checkout.service.js).
 * The same guards as the order routes: ORDER_READ_OWN for the whole router,
 * and PAYMENT_INITIATE for the two that start paying — online, or cash on
 * delivery — exactly as on `/customer/orders/:orderId/...`.
 *
 * Paying, verifying and cancelling a payment once it is open use the existing
 * `/customer/payments/:paymentId/...` routes, with the id this answers with.
 */

const checkoutIdSchema = z.object({
  checkoutId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id'),
});

const router = Router();

router.use(authenticate, authorize(PERMISSIONS.ORDER_READ_OWN));

router.get('/:checkoutId', validate({ params: checkoutIdSchema }), checkouts.getCheckout);
router.get('/:checkoutId/payment-options', validate({ params: checkoutIdSchema }), checkouts.getPaymentOptions);

router
  .route('/:checkoutId/payments')
  .get(validate({ params: checkoutIdSchema }), checkouts.listPayments)
  .post(
    authorize(PERMISSIONS.PAYMENT_INITIATE),
    validate({ params: checkoutIdSchema, body: initiateForOrderSchema }),
    checkouts.initiatePayment,
  );

router.post(
  '/:checkoutId/cod',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: checkoutIdSchema }),
  checkouts.confirmCashOnDelivery,
);

export default router;
