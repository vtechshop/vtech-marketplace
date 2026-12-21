import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as ordersController from './orders.controller.js';
import * as invoices from '../../invoices/invoices.controller.js';
import { orderInvoiceParamsSchema, pdfQuerySchema } from '../../invoices/invoices.validation.js';
import {
  placeOrderSchema,
  orderIdSchema,
  listOrdersSchema,
  cancelOrderSchema,
} from './orders.validation.js';
import { initiateForOrderSchema } from '../payments/payments.validation.js';
import { confirmDeliverySchema } from '../../b2b/fulfillment.validation.js';
import * as replacements from '../../replacements/replacements.controller.js';
import {
  createReplacementSchema,
  orderIdParamsSchema as replacementOrderParamsSchema,
} from '../../replacements/replacements.validation.js';

/**
 * /api/v1/customer/orders
 *
 * Like the cart, ownership is structural: no handler takes an order id without
 * scoping the lookup by `req.auth.userId`, so another customer's order is not
 * found rather than found-and-refused.
 *
 * ORDER_READ_OWN guards the whole router. Placing and cancelling are the
 * customer acting on their own order, so they need no wider capability —
 * ORDER_MANAGE is the vendor and admin permission and is deliberately not used
 * here. Person 2's fulfilment endpoints live under their own prefixes.
 */

const router = Router();

router.use(authenticate, authorize(PERMISSIONS.ORDER_READ_OWN));

// Before /:orderId, so "checkout-summary" is never read as an order id.
router.get('/checkout-summary', ordersController.getCheckoutSummary);

router
  .route('/')
  .get(validate({ query: listOrdersSchema }), ordersController.listOrders)
  .post(validate({ body: placeOrderSchema }), ordersController.placeOrder);

router.get('/:orderId', validate({ params: orderIdSchema }), ordersController.getOrder);

/**
 * The order's invoices — one per seller, issued the first time they are asked
 * for once the order has shipped. The order is looked up as THIS customer's
 * (getForCustomer), and each invoice under that order (invoice.service.js).
 */
router.get('/:orderId/invoices', validate({ params: orderIdSchema }), invoices.listCustomerInvoices);
router.get(
  '/:orderId/invoices/:invoiceId/pdf',
  validate({ params: orderInvoiceParamsSchema, query: pdfQuerySchema }),
  invoices.customerInvoicePdf,
);
router.get(
  '/:orderId/invoices/:invoiceId/link',
  validate({ params: orderInvoiceParamsSchema }),
  invoices.customerInvoiceLink,
);

router.post(
  '/:orderId/cancel',
  validate({ params: orderIdSchema, body: cancelOrderSchema }),
  ordersController.cancelOrder,
);

/**
 * Retail replacement requests on this order (7-day window). The order is looked
 * up as the caller's own, so another customer's order is a 404. Eligibility,
 * the window and the seller are decided by the server — see
 * services/replacement.service.js and docs/REPLACEMENTS_API.md.
 */
router
  .route('/:orderId/replacements')
  .get(validate({ params: replacementOrderParamsSchema }), replacements.listForOrder)
  .post(
    validate({ params: replacementOrderParamsSchema, body: createReplacementSchema }),
    replacements.createForOrder,
  );

/**
 * PHASE O — the retail buyer confirms delivery.
 *
 * The only confirm-delivery endpoint used to live under `/customer/b2b` behind
 * `B2B_ORDER_PLACE`, a permission a retail CUSTOMER does not hold. A B2C order
 * could therefore be paid and shipped but never marked delivered — and
 * DELIVERED is what triggers settlement, so no retail sale ever produced a
 * seller earning or released an affiliate commission.
 *
 * This is a MOUNT, not new logic. `fulfillmentService.confirmDelivery` already
 * takes a `buyerId` and resolves the order through `getForBuyerOrThrow`, so
 * ownership is enforced by the service exactly as it is for the B2B caller —
 * the route prefix was never what made it safe. `ORDER_READ_OWN` (already on
 * this router) is the right guard: confirming receipt of your own delivery is
 * not a wider capability than reading the order.
 *
 * The B2B route is untouched.
 */
router.post(
  '/:orderId/confirm-delivery',
  validate({ params: orderIdSchema, body: confirmDeliverySchema }),
  ordersController.confirmDelivery,
);

/**
 * Cash on delivery. Reading the options needs only ORDER_READ_OWN (this router);
 * choosing COD is starting a payment, so it also needs PAYMENT_INITIATE — the
 * same permission an online attempt takes.
 */
router.get(
  '/:orderId/payment-options',
  validate({ params: orderIdSchema }),
  ordersController.getPaymentOptions,
);

router.post(
  '/:orderId/cod',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: orderIdSchema }),
  ordersController.confirmCashOnDelivery,
);

// Person 2's payment module owns the schema; this route reuses it rather than
// declaring a second copy that could accept a field the other rejects.
// The SAME permission `POST /customer/payments` requires. This route opens the
// same attempt through the same service; it used to need only the router-wide
// ORDER_READ_OWN, so the two doors to one action were guarded differently.
router.post(
  '/:orderId/payment/initiate',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: orderIdSchema, body: initiateForOrderSchema }),
  ordersController.initiatePayment,
);

export default router;
