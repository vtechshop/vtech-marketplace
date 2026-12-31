import { adminRouter as platformFeeAdminRoutes } from '../platformFee/platformFee.routes.js';
import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { uploadImage, verifyImageContent } from '../../middleware/upload.js';
import * as banners from '../banners/banners.controller.js';
import {
  createBannerSchema,
  updateBannerSchema,
  bannerIdSchema,
  bannerActiveSchema,
  bannerOrderSchema,
  bannerListSchema,
} from '../banners/banners.validation.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { RECIPIENT_TYPE } from '../../constants/notifications.js';
import { createNotificationRouter } from '../shared/notification.controller.js';

import * as adminSellers from './sellers/adminSellers.controller.js';
import * as adminProducts from './products/adminProducts.controller.js';
import * as adminPayments from './payments/adminPayments.controller.js';
import * as adminAffiliates from './affiliates/adminAffiliates.controller.js';
import * as adminBusinessBuyers from './businessBuyers/adminBusinessBuyers.controller.js';
import {
  applicationIdSchema as businessBuyerIdSchema,
  adminApplicationDocumentSchema as businessBuyerDocumentSchema,
  listApplicationsQuerySchema as listBusinessBuyersSchema,
  reviewApplicationSchema as reviewBusinessBuyerSchema,
} from '../customer/b2b/buyerApplication.validation.js';
import * as adminAds from './ads/adminAds.controller.js';
import * as adminSpaces from './spaces/adminSpaces.controller.js';
import * as adminAuctions from './auctions/adminAuctions.controller.js';
import * as adminBookings from './bookings/adminBookings.controller.js';
import * as adminContent from './bookings/adminContent.controller.js';
import * as adminSpacePayments from './bookings/adminSpacePayments.controller.js';
import * as adminDashboard from './dashboard/adminDashboard.controller.js';
import * as adminUsers from './users/adminUsers.controller.js';
import * as adminOps from './operations/adminOperations.controller.js';
import * as adminSettings from './settings/adminSettings.controller.js';
import * as adminFeatures from './settings/adminFeatures.controller.js';
import * as adminStores from './stores/adminStores.controller.js';
import {
  designPreviewQuerySchema,
  listStoresQuerySchema,
  moderationBodySchema,
  slugDecisionBodySchema,
  storeIdParamsSchema,
} from './stores/adminStores.validation.js';
import { FEATURES } from '../../constants/featureSwitches.js';
import { requireFeature } from '../../services/featureSwitches.service.js';
import { featureKeyParamsSchema, setFeatureBodySchema } from './settings/adminFeatures.validation.js';
import * as invoices from '../invoices/invoices.controller.js';
import { orderInvoiceParamsSchema, pdfQuerySchema } from '../invoices/invoices.validation.js';
import * as adminSettlements from './settlements/adminSettlements.controller.js';
import * as adminNotifications from './notifications/adminNotifications.controller.js';
import { audit } from './adminAccessAudit.js';
import { createAdminRouter as createReplacementsRouter } from '../replacements/replacements.routes.js';

import {
  listSellersSchema,
  listQueueSchema,
  verificationIdSchema,
  reviewVerificationSchema,
  sellerIdSchema,
  suspendSellerSchema,
  listPendingProductsSchema,
  listAdminProductsSchema,
  suspendProductSchema,
  reinstateProductSchema,
  productIdParamSchema,
  reviewProductSchema,
  createCategorySchema,
  updateCategorySchema,
  categoryIdSchema,
  rejectCategorySchema,
} from '../vendor/vendor.validation.js';
import {
  paymentIdSchema,
  refundPaymentSchema,
  listAdminPaymentsSchema,
} from '../customer/payments/payments.validation.js';
import {
  affiliateIdSchema,
  listAffiliatesSchema,
  listCommissionsSchema,
  reviewAffiliateSchema,
  configureAffiliateSchema,
} from '../affiliate/affiliate.validation.js';
import {
  campaignIdSchema,
  listAdminCampaignsSchema,
  approveCampaignSchema,
  rejectCampaignSchema,
  pauseCampaignSchema,
} from '../ads/ads.validation.js';
import {
  spaceIdSchema,
  listSpacesSchema,
  createSpaceSchema,
  updateSpaceSchema,
  setSpaceActiveSchema,
  auctionIdSchema,
  listAdminAuctionsSchema,
  listAuctionBidsSchema,
  cancelAuctionSchema,
  bookingIdSchema,
  listAdminBookingsSchema,
  listContentQueueSchema,
  rejectContentSchema,
  paymentIdSchema as spacePaymentIdSchema,
  listAdminSpacePaymentsSchema,
  refundSpacePaymentSchema,
} from '../spaces/spaces.validation.js';
import {
  listUsersSchema,
  userIdSchema,
  suspendUserSchema,
  reactivateUserSchema,
  setRolesSchema,
  resolveAccountTypeSchema,
  revokeSessionsSchema,
  listAdminOrdersSchema,
  orderIdSchema,
  listAdminInventorySchema,
  inventoryProductIdSchema,
  adminStockAdjustmentSchema,
  listAdminB2BSchema,
  listAdminDisputesSchema,
  disputeIdSchema,
  reviewDisputeSchema,
  resolveDisputeSchema,
  listAuditSchema,
  updateSettingsSchema,
} from './admin.validation.js';
import {
  listAdminSettlementsSchema,
  listAdminGatewaySettlementsSchema,
  listAdminPayoutsSchema,
  payoutIdSchema,
  profileIdSchema,
  adminPayoutSchema,
  cancelPayoutSchema,
  reconcileSchema,
  reviewPayoutProfileSchema,
  sweepSchema,
  listEasySplitVendorsSchema,
  easySplitSellerIdSchema,
} from '../shared/settlement.validation.js';
import {
  listAdminNotificationsSchema,
  listDeliveriesSchema,
  notificationIdSchema,
  deliveryIdSchema,
  processDueSchema,
  listTemplatesSchema,
  publishTemplateSchema,
  previewTemplateSchema,
  userIdParamSchema,
} from '../shared/notification.validation.js';

/**
 * ==========================================================================
 *  /api/v1/admin — the platform console. Person 2.
 * ==========================================================================
 *
 * ONE LOGIN, ONE TOKEN, ONE PERMISSION MODEL
 * ------------------------------------------
 * There is no admin login endpoint and no admin session table. An administrator
 * signs in through `/auth/login` exactly as everybody else does and receives
 * the same token; what makes them an administrator is the ADMIN row of the
 * permission matrix. A second authentication system would be a second place for
 * a bypass to hide, and it would need its own lockout, its own rotation and its
 * own audit — none of which would be the ones that are already tested.
 *
 * TWO GATES ON EVERY ROUTE
 * ------------------------
 *   router.use(authenticate, authorize(ADMIN_PANEL_ACCESS))   — the console
 *   authorize(<specific permission>)                          — the action
 *
 * The first says "you may open the console". The second says "you may do this
 * particular thing". They are separate because they are separate questions: an
 * operator who reviews sellers should not thereby be able to refund payments or
 * mint administrators.
 *
 * NOT ONE ROUTE CHECKS A ROLE NAME. `authorize` takes permissions, the matrix
 * maps roles to permissions, and the matrix is the only place the word ADMIN
 * appears in an authorisation decision.
 *
 * READ AND WRITE ARE DIFFERENT PERMISSIONS
 * ----------------------------------------
 * `PAYMENT_READ_ANY` lets somebody investigate a payment; `PAYMENT_REFUND` lets
 * them move money out of the business. `ORDER_READ_ANY` and `DISPUTE_MANAGE`
 * split the same way. Both currently resolve to the same ADMIN role, so the
 * split changes nothing today — and it is exactly what makes a support role
 * possible tomorrow without reopening every route in this file.
 *
 * SUB-ROUTERS
 * -----------
 * Each area below is its own `Router()` mounted under its prefix, so the file
 * reads as a table of contents rather than sixty flat registrations. Every path
 * is unchanged from before the split.
 */

const router = Router();

router.use(authenticate, authorize(PERMISSIONS.ADMIN_PANEL_ACCESS));

/* ========================================================================== *
 * Dashboard
 * ========================================================================== */

router.get('/dashboard', authorize(PERMISSIONS.ADMIN_PANEL_ACCESS), adminDashboard.getDashboard);

/* ========================================================================== *
 * Users — accounts, suspension, roles
 * ========================================================================== */

const users = Router();

users.get(
  '/',
  authorize(PERMISSIONS.USER_READ_ANY),
  validate({ query: listUsersSchema }),
  audit.usersList,
  adminUsers.listUsers,
);

users.get(
  '/:userId',
  authorize(PERMISSIONS.USER_READ_ANY),
  validate({ params: userIdSchema }),
  audit.userDetail,
  adminUsers.getUser,
);

users.post(
  '/:userId/suspend',
  authorize(PERMISSIONS.USER_MANAGE),
  validate({ params: userIdSchema, body: suspendUserSchema }),
  adminUsers.suspendUser,
);

users.post(
  '/:userId/reactivate',
  authorize(PERMISSIONS.USER_MANAGE),
  validate({ params: userIdSchema, body: reactivateUserSchema }),
  adminUsers.reactivateUser,
);

/**
 * ROLE_MANAGE, not USER_MANAGE. Granting somebody the ADMIN role is how a
 * compromised console account becomes permanent, so it is the one action in the
 * user surface that does not travel with ordinary moderation.
 */
users.patch(
  '/:userId/roles',
  authorize(PERMISSIONS.ROLE_MANAGE),
  validate({ params: userIdSchema, body: setRolesSchema }),
  adminUsers.setUserRoles,
);

/**
 * One account type (docs/RBAC.md): resolve a legacy VENDOR + AFFILIATE account
 * by naming the one it keeps. ROLE_MANAGE, because it changes roles.
 */
users.post(
  '/:userId/account-type',
  authorize(PERMISSIONS.ROLE_MANAGE),
  validate({ params: userIdSchema, body: resolveAccountTypeSchema }),
  adminUsers.resolveAccountType,
);

users.post(
  '/:userId/revoke-sessions',
  authorize(PERMISSIONS.USER_MANAGE),
  validate({ params: userIdSchema, body: revokeSessionsSchema }),
  adminUsers.revokeSessions,
);

router.use('/users', users);

/* ========================================================================== *
 * Sellers — verification queue and suspension
 * ========================================================================== */

const sellers = Router();

sellers.get(
  '/',
  authorize(PERMISSIONS.SELLER_READ_ANY),
  validate({ query: listSellersSchema }),
  audit.sellersList,
  adminSellers.listSellers,
);

sellers.get(
  '/verifications',
  authorize(PERMISSIONS.SELLER_APPROVE),
  validate({ query: listQueueSchema }),
  adminSellers.listQueue,
);

sellers.get(
  '/verifications/:verificationId',
  authorize(PERMISSIONS.SELLER_APPROVE),
  validate({ params: verificationIdSchema }),
  audit.sellerVerification,
  adminSellers.getVerification,
);

sellers.post(
  '/verifications/:verificationId/review',
  authorize(PERMISSIONS.SELLER_APPROVE),
  validate({ params: verificationIdSchema, body: reviewVerificationSchema }),
  adminSellers.reviewVerification,
);

/** Read-only: a seller's Billing & Invoice Details, PAN masked. No admin route edits them. */
sellers.get(
  '/:sellerId/billing',
  authorize(PERMISSIONS.SELLER_READ_ANY),
  validate({ params: sellerIdSchema }),
  audit.sellerBilling,
  adminSellers.getSellerBilling,
);

sellers.post(
  '/:sellerId/suspension',
  authorize(PERMISSIONS.SELLER_SUSPEND),
  validate({ params: sellerIdSchema, body: suspendSellerSchema }),
  adminSellers.setSuspension,
);

router.use('/sellers', sellers);

/* ========================================================================== *
 * Products — review queue. Independent of seller approval (§4, §68.16).
 * ========================================================================== */

const products = Router();

products.get(
  '/pending',
  authorize(PERMISSIONS.PRODUCT_APPROVE),
  validate({ query: listPendingProductsSchema }),
  adminProducts.listPendingProducts,
);

/**
 * Every listing, across sellers (Task 5). Reading is PRODUCT_READ_ANY; taking a
 * listing down or putting it back is PRODUCT_SUSPEND — the permission that
 * already existed for exactly this, separate from SELLER_SUSPEND, which takes
 * a whole seller down.
 */
products.get(
  '/',
  authorize(PERMISSIONS.PRODUCT_READ_ANY),
  validate({ query: listAdminProductsSchema }),
  adminProducts.listProducts,
);

products.get(
  '/:productId',
  authorize(PERMISSIONS.PRODUCT_READ_ANY),
  validate({ params: productIdParamSchema }),
  adminProducts.getProductForReview,
);

products.post(
  '/:productId/review',
  authorize(PERMISSIONS.PRODUCT_APPROVE),
  validate({ params: productIdParamSchema, body: reviewProductSchema }),
  adminProducts.reviewProduct,
);

products.post(
  '/:productId/suspend',
  authorize(PERMISSIONS.PRODUCT_SUSPEND),
  validate({ params: productIdParamSchema, body: suspendProductSchema }),
  adminProducts.suspendProduct,
);

products.post(
  '/:productId/reinstate',
  authorize(PERMISSIONS.PRODUCT_SUSPEND),
  validate({ params: productIdParamSchema, body: reinstateProductSchema }),
  adminProducts.reinstateProduct,
);

router.use('/products', products);

/* ========================================================================== *
 * Categories — curation. Vendors choose from this tree; they never extend it.
 * ========================================================================== */

const categories = Router();

/**
 * CATEGORY_MANAGE, narrowed from PLATFORM_SETTINGS_MANAGE.
 *
 * Curating a category tree and changing platform-wide policy were sharing one
 * permission, which meant anybody trusted to file products correctly was also
 * trusted to put the platform into maintenance. They are different jobs.
 */
categories
  .route('/')
  .get(authorize(PERMISSIONS.CATEGORY_MANAGE), adminProducts.listCategories)
  .post(
    authorize(PERMISSIONS.CATEGORY_MANAGE),
    validate({ body: createCategorySchema }),
    adminProducts.createCategory,
  );

categories.patch(
  '/:categoryId',
  authorize(PERMISSIONS.CATEGORY_MANAGE),
  validate({ params: categoryIdSchema, body: updateCategorySchema }),
  adminProducts.updateCategory,
);

/**
 * A seller's category request: approve it (switched on, the seller told), or
 * reject it with a reason (deleted, the seller told why).
 */
categories.post(
  '/:categoryId/approve',
  authorize(PERMISSIONS.CATEGORY_MANAGE),
  validate({ params: categoryIdSchema }),
  adminProducts.approveCategory,
);
categories.post(
  '/:categoryId/reject',
  authorize(PERMISSIONS.CATEGORY_MANAGE),
  validate({ params: categoryIdSchema, body: rejectCategorySchema }),
  adminProducts.rejectCategory,
);

router.use('/categories', categories);

/* ========================================================================== *
 * Home banners — CONTENT_MANAGE
 *
 * The storefront's own promotional artwork. Images go through the platform's
 * upload checks (type by content, size) into its own storage; a banner can link
 * only a product the storefront shows (storefrontBanner.service.js).
 * ========================================================================== */

const bannerRoutes = Router();
bannerRoutes.use(authorize(PERMISSIONS.CONTENT_MANAGE));

bannerRoutes.get('/', validate({ query: bannerListSchema }), banners.listBanners);
bannerRoutes.post(
  '/',
  uploadImage.single('file'),
  verifyImageContent,
  validate({ body: createBannerSchema }),
  banners.createBanner,
);
// Before /:bannerId, so "order" is never read as a banner id.
bannerRoutes.put('/order', validate({ body: bannerOrderSchema }), banners.reorderBanners);
bannerRoutes.patch('/:bannerId', validate({ params: bannerIdSchema, body: updateBannerSchema }), banners.updateBanner);
bannerRoutes.put(
  '/:bannerId/image',
  validate({ params: bannerIdSchema }),
  uploadImage.single('file'),
  verifyImageContent,
  banners.replaceBannerImage,
);
bannerRoutes.patch(
  '/:bannerId/active',
  validate({ params: bannerIdSchema, body: bannerActiveSchema }),
  banners.setBannerActive,
);
bannerRoutes.delete('/:bannerId', validate({ params: bannerIdSchema }), banners.deleteBanner);

router.use('/banners', bannerRoutes);

/* ========================================================================== *
 * Inventory — cross-seller stock oversight and correction
 * ========================================================================== */

const inventory = Router();

inventory.get(
  '/',
  authorize(PERMISSIONS.INVENTORY_MANAGE),
  validate({ query: listAdminInventorySchema }),
  adminOps.listInventory,
);

inventory.get(
  '/:productId',
  authorize(PERMISSIONS.INVENTORY_MANAGE),
  validate({ params: inventoryProductIdSchema }),
  adminOps.getInventory,
);

/**
 * The owning seller is read from the inventory record, never from the body.
 * See the handler.
 */
inventory.post(
  '/:productId/adjust',
  authorize(PERMISSIONS.INVENTORY_MANAGE),
  validate({ params: inventoryProductIdSchema, body: adminStockAdjustmentSchema }),
  adminOps.adjustInventory,
);

router.use('/inventory', inventory);

/* ========================================================================== *
 * Orders — read only
 * ========================================================================== */

const orders = Router();

orders.get(
  '/',
  authorize(PERMISSIONS.ORDER_READ_ANY),
  validate({ query: listAdminOrdersSchema }),
  audit.ordersList,
  adminOps.listOrders,
);

orders.get(
  '/:orderId',
  authorize(PERMISSIONS.ORDER_READ_ANY),
  validate({ params: orderIdSchema }),
  audit.orderDetail,
  adminOps.getOrder,
);

// Every seller's invoice on an order, under the same permission that reads the order.
orders.get(
  '/:orderId/invoices',
  authorize(PERMISSIONS.ORDER_READ_ANY),
  validate({ params: orderIdSchema }),
  invoices.listAdminInvoices,
);
orders.get(
  '/:orderId/invoices/:invoiceId/pdf',
  authorize(PERMISSIONS.ORDER_READ_ANY),
  validate({ params: orderInvoiceParamsSchema, query: pdfQuerySchema }),
  audit.invoiceDocument,
  invoices.adminInvoicePdf,
);
orders.get(
  '/:orderId/invoices/:invoiceId/link',
  authorize(PERMISSIONS.ORDER_READ_ANY),
  validate({ params: orderInvoiceParamsSchema }),
  audit.invoiceDocument,
  invoices.adminInvoiceLink,
);

orders.post(
  '/:orderId/cod/collect',
  authorize(PERMISSIONS.PAYMENT_COD_COLLECT),
  validate({ params: orderIdSchema }),
  adminOps.collectCash,
);

orders.post(
  '/:orderId/cod/refund/confirm',
  authorize(PERMISSIONS.PAYMENT_COD_COLLECT),
  validate({ params: orderIdSchema }),
  adminOps.confirmCashRefund,
);

/**
 * THERE IS NO `PATCH /admin/orders/:id`.
 *
 * An order's status is the output of a state machine driven by payment,
 * fulfilment and dispute events. An endpoint that set it directly would let a
 * console write DELIVERED onto an order nothing shipped, with no shipment, no
 * stock movement and no payment behind it — and every downstream figure would
 * then be wrong in a way no reconciliation could find. Operators move an order
 * by causing the event: refund it, resolve its dispute, cancel it through the
 * fulfilment route.
 */

router.use('/orders', orders);

/* ========================================================================== *
 * Payments — read is separate from refund
 * ========================================================================== */

const payments = Router();

payments.get(
  '/',
  authorize(PERMISSIONS.PAYMENT_READ_ANY),
  validate({ query: listAdminPaymentsSchema }),
  adminPayments.listPayments,
);

payments.get(
  '/:paymentId',
  authorize(PERMISSIONS.PAYMENT_READ_ANY),
  validate({ params: paymentIdSchema }),
  adminPayments.getPayment,
);

// Money leaving the business. Its own permission, deliberately.
payments.post(
  '/:paymentId/refund',
  authorize(PERMISSIONS.PAYMENT_REFUND),
  validate({ params: paymentIdSchema, body: refundPaymentSchema }),
  adminPayments.refundPayment,
);

router.use('/payments', payments);

/* ========================================================================== *
 * B2B — oversight only. No admin writes into a live negotiation.
 * ========================================================================== */

const b2b = Router();

b2b.get(
  '/rfqs',
  authorize(PERMISSIONS.B2B_READ_ANY),
  validate({ query: listAdminB2BSchema }),
  adminOps.listRfqs,
);

b2b.get(
  '/quotations',
  authorize(PERMISSIONS.B2B_READ_ANY),
  validate({ query: listAdminB2BSchema }),
  adminOps.listQuotations,
);

router.use('/b2b', b2b);

/* ========================================================================== *
 * Disputes — the console's one adjudicating power
 * ========================================================================== */

const disputes = Router();

disputes.get(
  '/',
  authorize(PERMISSIONS.DISPUTE_MANAGE),
  validate({ query: listAdminDisputesSchema }),
  adminOps.listDisputes,
);

disputes.get(
  '/:disputeId',
  authorize(PERMISSIONS.DISPUTE_MANAGE),
  validate({ params: disputeIdSchema }),
  audit.disputeDetail,
  adminOps.getDispute,
);

disputes.post(
  '/:disputeId/review',
  authorize(PERMISSIONS.DISPUTE_MANAGE),
  validate({ params: disputeIdSchema, body: reviewDisputeSchema }),
  adminOps.reviewDispute,
);

/**
 * Resolving in the buyer's favour ISSUES A REFUND, so this route carries
 * `PAYMENT_REFUND` alongside `DISPUTE_MANAGE`. Adjudicating a case and moving
 * money are two capabilities, and this endpoint genuinely needs both — saying
 * so here is what stops a future support role from acquiring the second one by
 * accident along with the first.
 */
disputes.post(
  '/:disputeId/resolve',
  authorize(PERMISSIONS.DISPUTE_MANAGE, PERMISSIONS.PAYMENT_REFUND),
  validate({ params: disputeIdSchema, body: resolveDisputeSchema }),
  adminOps.resolveDispute,
);

router.use('/disputes', disputes);

/* ========================================================================== *
 * Retail replacement requests — read with ORDER_READ_ANY, change with
 * DISPUTE_MANAGE (a note is required on every administrative change).
 * See docs/REPLACEMENTS_API.md.
 * ========================================================================== */

router.use(
  '/replacements',
  createReplacementsRouter({ auditList: audit.replacementsList, auditDetail: audit.replacementDetail }),
);

/* ========================================================================== *
 * Affiliates
 * ========================================================================== */

const affiliates = Router();

affiliates.get(
  '/',
  authorize(PERMISSIONS.AFFILIATE_READ_ANY),
  validate({ query: listAffiliatesSchema }),
  adminAffiliates.listAffiliates,
);

/**
 * Affiliate payouts (Phase K, K37).
 *
 * DECLARED BEFORE `/:affiliateId`, or Express reads the word "payouts" as an
 * affiliate id and answers 422 for a route that exists.
 *
 * A filtered view of the one payout collection rather than a second surface: an
 * affiliate payout and a seller payout are the same operation against different
 * payees (see models/Payout.js). The payee type is FORCED here, so a caller
 * cannot widen this path to seller payouts by passing a contradicting filter.
 */
affiliates.get(
  '/payouts',
  authorize(PERMISSIONS.PAYOUT_READ_ANY),
  validate({ query: listAdminPayoutsSchema }),
  (req, _res, next) => {
    req.validated.query.payeeType = 'AFFILIATE';
    next();
  },
  audit.payoutsList,
  adminSettlements.listPayouts,
);

affiliates.get(
  '/:affiliateId',
  authorize(PERMISSIONS.AFFILIATE_READ_ANY),
  validate({ params: affiliateIdSchema }),
  audit.affiliateDetail,
  adminAffiliates.getAffiliate,
);

affiliates.post(
  '/:affiliateId/review',
  authorize(PERMISSIONS.AFFILIATE_MANAGE),
  validate({ params: affiliateIdSchema, body: reviewAffiliateSchema }),
  adminAffiliates.reviewAffiliate,
);

/**
 * Commission rate and channel eligibility.
 *
 * Guarded by COMMISSION_MANAGE as well as AFFILIATE_MANAGE: deciding what
 * somebody earns is a money decision, and an administrator who may approve an
 * application is not automatically one who may set its rate.
 */
affiliates.patch(
  '/:affiliateId/configuration',
  authorize(PERMISSIONS.AFFILIATE_MANAGE, PERMISSIONS.COMMISSION_MANAGE),
  validate({ params: affiliateIdSchema, body: configureAffiliateSchema }),
  adminAffiliates.configureAffiliate,
);

affiliates.get(
  '/:affiliateId/commissions',
  authorize(PERMISSIONS.AFFILIATE_READ_ANY, PERMISSIONS.COMMISSION_MANAGE),
  validate({ params: affiliateIdSchema, query: listCommissionsSchema }),
  adminAffiliates.listCommissions,
);

router.use('/affiliates', affiliates);

/* ========================================================================== *
 * Business buyers — verification (Phase 3)
 * ========================================================================== */

/**
 * One permission, B2B_BUYER_VERIFY, for reading and deciding: the reviewer
 * must see the PAN, the GSTIN and the documents to decide at all. Every read
 * is access-logged; the list carries masked numbers only. Nobody reviews
 * their own application (the service refuses).
 */
const businessBuyers = Router();

businessBuyers.get(
  '/',
  authorize(PERMISSIONS.B2B_BUYER_VERIFY),
  validate({ query: listBusinessBuyersSchema }),
  audit.businessBuyersList,
  adminBusinessBuyers.listApplications,
);

businessBuyers.get(
  '/:id',
  authorize(PERMISSIONS.B2B_BUYER_VERIFY),
  validate({ params: businessBuyerIdSchema }),
  audit.businessBuyerDetail,
  adminBusinessBuyers.getApplication,
);

businessBuyers.get(
  '/:id/documents/:documentId/link',
  authorize(PERMISSIONS.B2B_BUYER_VERIFY),
  validate({ params: businessBuyerDocumentSchema }),
  audit.businessBuyerDocument,
  adminBusinessBuyers.getDocumentLink,
);

businessBuyers.post(
  '/:id/review',
  authorize(PERMISSIONS.B2B_BUYER_VERIFY),
  validate({ params: businessBuyerIdSchema, body: reviewBusinessBuyerSchema }),
  adminBusinessBuyers.reviewApplication,
);

router.use('/business-buyers', businessBuyers);

/* ========================================================================== *
 * Sponsored ads — moderation
 * ========================================================================== */

const ads = Router();

ads.get(
  '/campaigns',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ query: listAdminCampaignsSchema }),
  adminAds.listCampaigns,
);

ads.get(
  '/campaigns/:campaignId',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema }),
  adminAds.getCampaign,
);

ads.post(
  '/campaigns/:campaignId/approve',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema, body: approveCampaignSchema }),
  adminAds.approveCampaign,
);

ads.post(
  '/campaigns/:campaignId/reject',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema, body: rejectCampaignSchema }),
  adminAds.rejectCampaign,
);

ads.post(
  '/campaigns/:campaignId/pause',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema, body: pauseCampaignSchema }),
  adminAds.pauseCampaign,
);

/**
 * Declared after `/pause` and before `/end`, mirroring the lifecycle rather
 * than the alphabet. Same permission as every other moderation action.
 */
ads.post(
  '/campaigns/:campaignId/resume',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema }),
  adminAds.resumeCampaign,
);

ads.post(
  '/campaigns/:campaignId/end',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: campaignIdSchema }),
  adminAds.endCampaign,
);

router.use('/ads', ads);

/* ========================================================================== *
 * Sponsored spaces — the fixed-placement advertising INVENTORY
 *
 * Step 1 of the monthly auction system. This router defines WHERE advertising
 * can be bought; it sells nothing, and there is no vendor-facing counterpart
 * yet because a vendor has nothing to do with a space until an auction exists.
 *
 * SPONSORSHIP_MODERATE, the same permission the campaign moderation routes
 * above use. Deciding what inventory the platform offers is the same job as
 * deciding which advertising may run, and it appears only in the ADMIN row — so
 * no new role or permission was introduced for this.
 * ========================================================================== */

const spaces = Router();

spaces
  .route('/')
  .get(
    authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
    validate({ query: listSpacesSchema }),
    adminSpaces.listSpaces,
  )
  .post(
    authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
    validate({ body: createSpaceSchema }),
    adminSpaces.createSpace,
  );

spaces
  .route('/:spaceId')
  .get(
    authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
    validate({ params: spaceIdSchema }),
    adminSpaces.getSpace,
  )
  .patch(
    authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
    validate({ params: spaceIdSchema, body: updateSpaceSchema }),
    adminSpaces.updateSpace,
  );

/**
 * Activation is its OWN route, not a field on the edit.
 *
 * Retiring a space stops the platform selling it; renaming it does not. Folding
 * the two into one endpoint would mean an administrator correcting a typo could
 * take inventory off sale by sending one extra field.
 */
spaces.patch(
  '/:spaceId/active',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: spaceIdSchema, body: setSpaceActiveSchema }),
  adminSpaces.setSpaceActive,
);

router.use('/sponsored-spaces', spaces);

/* ========================================================================== *
 * Placement auctions — monthly bidding oversight
 *
 * Step 2 of the fixed-placement system. An administrator watches the bidding,
 * sees WHO bid (the one surface that shows bidder identity), and can close or
 * award early. They cannot bid, and there is no schema field through which they
 * could — an auction the house can enter is not an auction.
 *
 * SPONSORSHIP_MODERATE, the same permission the spaces and campaign moderation
 * routes use. No new role or permission was introduced.
 * ========================================================================== */

const auctions = Router();

auctions.get(
  '/',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ query: listAdminAuctionsSchema }),
  adminAuctions.listAuctions,
);

/**
 * Declared BEFORE `/:auctionId`, or Express reads "housekeeping" as an id.
 *
 * The same pass the cron runs, on demand — so a deployment with no scheduler is
 * still operable, and an overdue award can be settled without waiting.
 */
auctions.post(
  '/housekeeping',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  adminAuctions.runHousekeeping,
);

auctions.get(
  '/:auctionId',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: auctionIdSchema }),
  adminAuctions.getAuction,
);

/** The full bid history, bidders included. Never reachable from a vendor route. */
auctions.get(
  '/:auctionId/bids',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: auctionIdSchema, query: listAuctionBidsSchema }),
  adminAuctions.listBids,
);

auctions.post(
  '/:auctionId/close',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: auctionIdSchema }),
  adminAuctions.closeAuction,
);

auctions.post(
  '/:auctionId/award',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: auctionIdSchema }),
  adminAuctions.awardAuction,
);

auctions.post(
  '/:auctionId/cancel',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: auctionIdSchema, body: cancelAuctionSchema }),
  adminAuctions.cancelAuction,
);

router.use('/ad-auctions', auctions);

/* ========================================================================== *
 * Placement bookings — what each winner holds
 *
 * Step 3. READ ONLY: there is no route that marks a booking paid, accepts
 * content or approves it. Payment and moderation are later steps, and an
 * administrative shortcut past them would defeat the controls those steps
 * exist to provide.
 * ========================================================================== */

const bookings = Router();

bookings.get(
  '/',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ query: listAdminBookingsSchema }),
  adminBookings.listBookings,
);

/* --- Creative moderation, on the same permission as every other ---------- *
 *
 * Declared BEFORE `/:bookingId`, or Express reads "content" as a booking id.
 */

bookings.get(
  '/content',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ query: listContentQueueSchema }),
  adminContent.listQueue,
);

bookings.get(
  '/:bookingId',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: bookingIdSchema }),
  adminBookings.getBooking,
);

bookings.get(
  '/:bookingId/content',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: bookingIdSchema }),
  adminContent.getContent,
);

bookings.post(
  '/:bookingId/content/approve',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: bookingIdSchema }),
  adminContent.approveContent,
);

/** A reason is REQUIRED to decline: the vendor has to know what to change. */
bookings.post(
  '/:bookingId/content/reject',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE),
  validate({ params: bookingIdSchema, body: rejectContentSchema }),
  adminContent.rejectContent,
);

router.use('/ad-bookings', bookings);

/* ========================================================================== *
 * Sponsored placement payments — reading them, and refunding one
 *
 * TWO PERMISSIONS EACH, because these are two things at once: a sponsored
 * placement, and money. An operator who moderates creative but may not see
 * payments reads nothing here; one who may refund an order but does not handle
 * placements refunds nothing here. Same shape as the dispute-refund route.
 * ========================================================================== */

const adPayments = Router();

adPayments.get(
  '/',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE, PERMISSIONS.PAYMENT_READ_ANY),
  validate({ query: listAdminSpacePaymentsSchema }),
  adminSpacePayments.listPayments,
);

// Money leaving the business. The payment is named by the URL and nothing else.
adPayments.post(
  '/:paymentId/refund',
  authorize(PERMISSIONS.SPONSORSHIP_MODERATE, PERMISSIONS.PAYMENT_REFUND),
  validate({ params: spacePaymentIdSchema, body: refundSpacePaymentSchema }),
  adminSpacePayments.refundPayment,
);

router.use('/ad-payments', adPayments);

// The annual vendor platform fee: settings, seller status, waive / extend,
// payment history, refunds and revenue.
router.use('/platform-fee', platformFeeAdminRoutes);

/* ========================================================================== *
 * Audit — read only, and that is the whole surface
 * ========================================================================== */

router.get(
  '/audit',
  authorize(PERMISSIONS.AUDIT_LOG_READ),
  validate({ query: listAuditSchema }),
  adminOps.listAuditEntries,
);

/* ========================================================================== *
 * Settlement — the ledger. Read only, always.
 * ========================================================================== */

const settlements = Router();

settlements.get(
  '/overview',
  authorize(PERMISSIONS.SETTLEMENT_READ_ANY),
  adminSettlements.getOverview,
);

/*
 * Cashfree Easy Split: every vendor's directly settled sales, and the
 * platform's own revenue by source. Both read-only; neither touches the
 * seller ledger. Declared before '/' so the paths are matched as written.
 */
settlements.get(
  '/gateway',
  authorize(PERMISSIONS.SETTLEMENT_READ_ANY),
  validate({ query: listAdminGatewaySettlementsSchema }),
  adminSettlements.listGatewaySettlements,
);

settlements.get(
  '/revenue',
  authorize(PERMISSIONS.SETTLEMENT_READ_ANY, PERMISSIONS.PAYMENT_READ_ANY),
  adminSettlements.getRevenue,
);

settlements.get(
  '/balances',
  authorize(PERMISSIONS.SETTLEMENT_READ_ANY),
  validate({ query: listAdminSettlementsSchema }),
  adminSettlements.listBalances,
);

settlements.get(
  '/',
  authorize(PERMISSIONS.SETTLEMENT_READ_ANY),
  validate({ query: listAdminSettlementsSchema }),
  adminSettlements.listSettlements,
);

/**
 * The release sweep. A WRITE, but only a lifecycle one — it moves entries whose
 * hold has elapsed from HELD to PAYABLE and changes no amount. Guarded by
 * PAYOUT_MANAGE rather than a read permission for that reason.
 */
settlements.post(
  '/sweep',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ body: sweepSchema }),
  adminSettlements.runSweep,
);

/**
 * THERE IS NO PATCH, PUT OR DELETE ON A SETTLEMENT ENTRY, AND NO BALANCE WRITE.
 *
 * K51, expressed as an absence. An administrator cannot set a balance, edit a
 * ledger entry or delete one — a balance is the sum of immutable rows, and the
 * only way to change it is to record another row. The model's pre-hooks refuse
 * the write even if a route for it were ever added.
 */

router.use('/settlements', settlements);

/* ========================================================================== *
 * Payouts — money leaving the business
 * ========================================================================== */

const payouts = Router();

payouts.get(
  '/',
  authorize(PERMISSIONS.PAYOUT_READ_ANY),
  validate({ query: listAdminPayoutsSchema }),
  audit.payoutsList,
  adminSettlements.listPayouts,
);

/**
 * Destination review is declared BEFORE `/:payoutId`, or Express would try to
 * read "destinations" as a payout id.
 */
payouts.post(
  '/destinations/:profileId/review',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ params: profileIdSchema, body: reviewPayoutProfileSchema }),
  adminSettlements.reviewDestination,
);

/*
 * Cashfree Easy Split vendor registrations. Also before `/:payoutId`.
 * Read with PAYOUT_READ_ANY; a status re-check calls Cashfree, so it needs
 * PAYOUT_MANAGE.
 */
payouts.get(
  '/easy-split/vendors',
  authorize(PERMISSIONS.PAYOUT_READ_ANY),
  validate({ query: listEasySplitVendorsSchema }),
  adminSettlements.listEasySplitVendors,
);

payouts.post(
  '/easy-split/vendors/:sellerId/refresh',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ params: easySplitSellerIdSchema }),
  adminSettlements.refreshEasySplitVendor,
);

// Initiating a payout on somebody's behalf. Same service, same claim, same
// idempotency as a self-service request — see the controller.
payouts.post(
  '/',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ body: adminPayoutSchema }),
  adminSettlements.createPayout,
);

payouts.get(
  '/:payoutId',
  authorize(PERMISSIONS.PAYOUT_READ_ANY),
  validate({ params: payoutIdSchema }),
  audit.payoutDetail,
  adminSettlements.getPayout,
);

payouts.post(
  '/:payoutId/retry',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ params: payoutIdSchema }),
  adminSettlements.retryPayout,
);

payouts.post(
  '/:payoutId/cancel',
  authorize(PERMISSIONS.PAYOUT_MANAGE),
  validate({ params: payoutIdSchema, body: cancelPayoutSchema }),
  adminSettlements.cancelPayout,
);

router.use('/payouts', payouts);

/* ========================================================================== *
 * Reconciliation
 * ========================================================================== */

const reconciliation = Router();

reconciliation.get(
  '/',
  authorize(PERMISSIONS.RECONCILIATION_MANAGE),
  validate({ query: reconcileSchema }),
  adminSettlements.getReconciliation,
);

/**
 * Resolving an exception carries BOTH permissions.
 *
 * `RECONCILIATION_MANAGE` because it is a judgement call, and `PAYOUT_MANAGE`
 * because the outcome may settle real money. Deciding that an UNKNOWN payout
 * really succeeded is a payment decision wearing an investigation's clothes,
 * and saying so on the route is what stops a future support role acquiring it
 * by accident.
 */
reconciliation.post(
  '/payouts/:payoutId',
  authorize(PERMISSIONS.RECONCILIATION_MANAGE, PERMISSIONS.PAYOUT_MANAGE),
  validate({ params: payoutIdSchema }),
  adminSettlements.reconcilePayout,
);

router.use('/reconciliation', reconciliation);

/* ========================================================================== *
 * Notifications — the operational surface
 *
 * The admin's OWN notification inbox is mounted separately below, on the same
 * shared router every other audience uses. This section is about everybody
 * else's: monitoring, retry and templates.
 * ========================================================================== */

const notifications = Router();

notifications.get(
  '/',
  authorize(PERMISSIONS.NOTIFICATION_READ_ANY),
  validate({ query: listAdminNotificationsSchema }),
  adminNotifications.listNotifications,
);

notifications.get(
  '/:notificationId',
  authorize(PERMISSIONS.NOTIFICATION_READ_ANY),
  validate({ params: notificationIdSchema }),
  audit.notificationDetail,
  adminNotifications.getNotification,
);

router.use('/notifications-admin', notifications);

/* --- Deliveries ----------------------------------------------------------- */

const deliveries = Router();

/**
 * `exceptions` and `process` are declared BEFORE `/:deliveryId/retry`, or
 * Express would try to read those words as an id.
 */
deliveries.get(
  '/exceptions',
  authorize(PERMISSIONS.NOTIFICATION_READ_ANY),
  adminNotifications.getExceptions,
);

deliveries.post(
  '/process',
  authorize(PERMISSIONS.NOTIFICATION_MANAGE),
  validate({ body: processDueSchema }),
  adminNotifications.processDue,
);

deliveries.get(
  '/',
  authorize(PERMISSIONS.NOTIFICATION_READ_ANY),
  validate({ query: listDeliveriesSchema }),
  audit.notificationDeliveries,
  adminNotifications.listDeliveries,
);

/**
 * Retry needs NOTIFICATION_MANAGE, not the read permission. It sends a real
 * email to a real person — a different capability from looking at why one
 * failed.
 *
 * There is NO endpoint here that sets a delivery status. A delivery becomes
 * SENT when a provider says so and at no other time.
 */
deliveries.post(
  '/:deliveryId/retry',
  authorize(PERMISSIONS.NOTIFICATION_MANAGE),
  validate({ params: deliveryIdSchema }),
  adminNotifications.retryDelivery,
);

router.use('/notification-deliveries', deliveries);

/* --- Templates ------------------------------------------------------------ */

const templates = Router();

templates.get(
  '/catalogue',
  authorize(PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE),
  adminNotifications.getCatalogue,
);

templates.post(
  '/preview',
  authorize(PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE),
  validate({ body: previewTemplateSchema }),
  adminNotifications.previewTemplate,
);

templates
  .route('/')
  .get(
    authorize(PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE),
    validate({ query: listTemplatesSchema }),
    adminNotifications.listTemplates,
  )
  /**
   * Its own permission, and the most consequential in this file: a template is
   * the text that goes out under the platform's sender identity to everybody
   * who triggers that event. Publishing creates a version and never edits one.
   */
  .post(
    authorize(PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE),
    validate({ body: publishTemplateSchema }),
    adminNotifications.publishTemplate,
  );

/**
 * THERE IS NO PATCH, PUT OR DELETE ON A TEMPLATE.
 *
 * Editing one in place would rewrite what people were already told; deleting
 * one would make an old notification unexplainable. Both are refused by the
 * model as well, so a direct write from a console fails the same way.
 */

router.use('/notification-templates', templates);

/**
 * Reading somebody's preferences, to answer "why did they not get the email".
 * READ ONLY — there is no administrative write anywhere in this file.
 */
router.get(
  '/notification-preferences/:userId',
  authorize(PERMISSIONS.NOTIFICATION_READ_ANY),
  validate({ params: userIdParamSchema }),
  audit.notificationPreferences,
  adminNotifications.getUserPreferences,
);

/* ========================================================================== *
 * Platform settings
 * ========================================================================== */

const settings = Router();

settings.get(
  '/',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_READ),
  adminSettings.getSettings,
);

settings.patch(
  '/',
  authorize(PERMISSIONS.PLATFORM_SETTINGS_MANAGE),
  validate({ body: updateSettingsSchema }),
  adminSettings.updateSettings,
);

router.use('/settings', settings);

/* ========================================================================== *
 * Platform feature switches (SaaS S2)
 * ========================================================================== */

const features = Router();

features.get('/', authorize(PERMISSIONS.PLATFORM_SETTINGS_READ), adminFeatures.listFeatures);

features.patch(
  '/:key',
  authorize(PERMISSIONS.PLATFORM_FEATURES_MANAGE),
  validate({ params: featureKeyParamsSchema, body: setFeatureBodySchema }),
  adminFeatures.setFeature,
);

router.use('/features', features);

/* ========================================================================== *
 * Sellers' stores (SaaS S5): list, one store, suspend, address requests.
 * Only while the `stores` switch is on, like everything about stores.
 * ========================================================================== */

const stores = Router();
stores.use(requireFeature(FEATURES.STORES));

stores.get(
  '/',
  authorize(PERMISSIONS.STORE_READ_ANY),
  validate({ query: listStoresQuerySchema }),
  adminStores.listStores,
);

stores.get(
  '/:storeId',
  authorize(PERMISSIONS.STORE_READ_ANY),
  validate({ params: storeIdParamsSchema }),
  audit.storeDetail,
  adminStores.getStore,
);

stores.post(
  '/:storeId/suspend',
  authorize(PERMISSIONS.STORE_MODERATE),
  validate({ params: storeIdParamsSchema, body: moderationBodySchema }),
  adminStores.suspendStore,
);

stores.post(
  '/:storeId/unsuspend',
  authorize(PERMISSIONS.STORE_MODERATE),
  validate({ params: storeIdParamsSchema, body: moderationBodySchema }),
  adminStores.unsuspendStore,
);

stores.post(
  '/:storeId/slug-request/decision',
  authorize(PERMISSIONS.STORE_SLUG_APPROVE),
  validate({ params: storeIdParamsSchema, body: slugDecisionBodySchema }),
  adminStores.decideSlugRequest,
);

/*
 * SaaS S6d. A store's design: read it (the draft too), see it as shoppers
 * would, and take the published one down. Only while `storeBuilder` is on as
 * well. Administrators never edit a design.
 */
stores.get(
  '/:storeId/design',
  requireFeature(FEATURES.STORE_BUILDER),
  authorize(PERMISSIONS.STORE_READ_ANY),
  validate({ params: storeIdParamsSchema }),
  audit.storeDesign,
  adminStores.getStoreDesign,
);

stores.get(
  '/:storeId/design/preview',
  requireFeature(FEATURES.STORE_BUILDER),
  authorize(PERMISSIONS.STORE_READ_ANY),
  validate({ params: storeIdParamsSchema, query: designPreviewQuerySchema }),
  audit.storeDesignPreview,
  adminStores.previewStoreDesign,
);

stores.post(
  '/:storeId/design/remove',
  requireFeature(FEATURES.STORE_BUILDER),
  authorize(PERMISSIONS.STORE_MODERATE),
  validate({ params: storeIdParamsSchema, body: moderationBodySchema }),
  adminStores.removeStoreDesign,
);

router.use('/stores', stores);

/**
 * The administrator's OWN inbox.
 *
 * The same shared router the customer, vendor and affiliate surfaces mount,
 * scoped to ADMIN — one implementation, four audiences. Mounted LAST so it
 * cannot shadow the operational routes above.
 */
router.use('/notifications', createNotificationRouter({ recipientType: RECIPIENT_TYPE.ADMIN }));

export default router;
