import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as paymentsController from './payments.controller.js';
import {
  initiatePaymentSchema,
  verifyPaymentSchema,
  cancelPaymentSchema,
  listPaymentsSchema,
  paymentIdSchema,
} from './payments.validation.js';

/**
 * /api/v1/customer/payments
 *
 * Two permissions, deliberately separate:
 *
 *   PAYMENT_READ_OWN  seeing your own payment records
 *   PAYMENT_INITIATE  starting, verifying or abandoning an attempt
 *
 * Splitting them means a future read-only surface — an accountant view, a
 * support tool — can be granted sight of payments without the ability to open
 * one. Neither permission can make a payment succeed; only a verified provider
 * response does that.
 *
 * Refunds are NOT here. Money leaving the business is an administrative act and
 * lives behind PAYMENT_REFUND under /admin.
 */

const router = Router();

router.use(authenticate);

router
  .route('/')
  .get(
    authorize(PERMISSIONS.PAYMENT_READ_OWN),
    validate({ query: listPaymentsSchema }),
    paymentsController.listPayments,
  )
  .post(
    authorize(PERMISSIONS.PAYMENT_INITIATE),
    validate({ body: initiatePaymentSchema }),
    paymentsController.initiatePayment,
  );

router.get(
  '/:paymentId',
  authorize(PERMISSIONS.PAYMENT_READ_OWN),
  validate({ params: paymentIdSchema }),
  paymentsController.getPayment,
);

router.post(
  '/:paymentId/verify',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: paymentIdSchema, body: verifyPaymentSchema }),
  paymentsController.verifyPayment,
);

router.post(
  '/:paymentId/cancel',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: paymentIdSchema, body: cancelPaymentSchema }),
  paymentsController.cancelPayment,
);

export default router;
