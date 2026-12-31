import { Router } from 'express';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { requireSellerContext } from '../../middleware/sellerContext.js';
import { webhookLimiter } from '../../middleware/rateLimiter.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as controller from './platformFee.controller.js';
import {
  extendFeeSchema,
  feePaymentIdSchema,
  feeRevenueSchema,
  feeSellerIdSchema,
  feeSettingsSchema,
  firstDueSchema,
  listFeePaymentsSchema,
  listFeeSellersSchema,
  payFeeSchema,
  refundFeeSchema,
  verifyFeeSchema,
  waiveFeeSchema,
} from './platformFee.validation.js';

/**
 * ==========================================================================
 *  ANNUAL VENDOR PLATFORM FEE — routes
 * ==========================================================================
 *
 *   vendorRouter   /api/v1/vendor/platform-fee           (authenticated seller)
 *   webhookRouter  /api/v1/vendor-fees/payments/webhook  (signed by the gateway)
 *   adminRouter    /api/v1/admin/platform-fee            (admin panel)
 *
 * The vendor router is NOT behind the fee guard — a lapsed seller must be
 * able to pay — and needs only an APPROVED seller.
 */

/* --- Vendor ---------------------------------------------------------------- */

export const vendorRouter = Router();
vendorRouter.use(requireSellerContext);

vendorRouter.get('/', authorize(PERMISSIONS.PAYMENT_READ_OWN), controller.getOverview);
vendorRouter.post(
  '/payments',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ body: payFeeSchema }),
  controller.pay,
);
vendorRouter.get(
  '/payments/:paymentId',
  authorize(PERMISSIONS.PAYMENT_READ_OWN),
  validate({ params: feePaymentIdSchema }),
  controller.getPayment,
);
vendorRouter.post(
  '/payments/:paymentId/verify',
  authorize(PERMISSIONS.PAYMENT_INITIATE),
  validate({ params: feePaymentIdSchema, body: verifyFeeSchema }),
  controller.verifyPayment,
);

/* --- Webhook --------------------------------------------------------------- */

/**
 * Under a path containing `/payments/webhook/`, so `app.js` keeps the raw body
 * the signature is computed over. No authentication: the signature is it.
 */
export const webhookRouter = Router();
webhookRouter.post('/webhook/:provider', webhookLimiter, controller.webhook);

/* --- Admin ----------------------------------------------------------------- */

/** Mounted inside the admin router, which already requires ADMIN_PANEL_ACCESS. */
export const adminRouter = Router();

const READ = authorize(PERMISSIONS.PLATFORM_SETTINGS_READ, PERMISSIONS.SELLER_READ_ANY, PERMISSIONS.PAYMENT_READ_ANY);

adminRouter.get('/settings', authorize(PERMISSIONS.PLATFORM_SETTINGS_READ), controller.adminGetSettings);
adminRouter.patch(
  '/settings',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_MANAGE),
  validate({ body: feeSettingsSchema }),
  controller.adminUpdateSettings,
);

adminRouter.get('/sellers', READ, validate({ query: listFeeSellersSchema }), controller.adminListSellers);
adminRouter.get('/sellers/:sellerId', READ, validate({ params: feeSellerIdSchema }), controller.adminGetSeller);
adminRouter.post(
  '/sellers/:sellerId/waive',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_MANAGE, PERMISSIONS.SELLER_SUSPEND),
  validate({ params: feeSellerIdSchema, body: waiveFeeSchema }),
  controller.adminWaive,
);
adminRouter.post(
  '/sellers/:sellerId/extend',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_MANAGE, PERMISSIONS.SELLER_SUSPEND),
  validate({ params: feeSellerIdSchema, body: extendFeeSchema }),
  controller.adminExtend,
);
adminRouter.post(
  '/sellers/:sellerId/first-due',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_MANAGE, PERMISSIONS.SELLER_SUSPEND),
  validate({ params: feeSellerIdSchema, body: firstDueSchema }),
  controller.adminSetFirstDue,
);

adminRouter.get(
  '/payments',
  authorize(PERMISSIONS.PAYMENT_READ_ANY),
  validate({ query: listFeePaymentsSchema }),
  controller.adminListPayments,
);
adminRouter.post(
  '/payments/:paymentId/refund',
  authorize(PERMISSIONS.PAYMENT_REFUND),
  validate({ params: feePaymentIdSchema, body: refundFeeSchema }),
  controller.adminRefund,
);
adminRouter.get(
  '/revenue',
  authorize(PERMISSIONS.PAYMENT_READ_ANY),
  validate({ query: feeRevenueSchema }),
  controller.adminRevenue,
);
