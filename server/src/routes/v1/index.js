import { Router } from 'express';
import authRoutes from '../../modules/auth/auth.routes.js';
import userRoutes from '../../modules/users/user.routes.js';
import customerRoutes from '../../modules/customer/customer.routes.js';
import catalogRoutes from '../../modules/catalog/catalog.routes.js';
import vendorRoutes from '../../modules/vendor/vendor.routes.js';
import adminRoutes from '../../modules/admin/admin.routes.js';
import paymentWebhookRoutes from '../../modules/payments/webhook.routes.js';
import affiliateRoutes from '../../modules/affiliate/affiliate.routes.js';
import publicAdsRoutes from '../../modules/ads/publicAds.routes.js';
import spacePaymentWebhookRoutes from '../../modules/spaces/payments/spacePaymentWebhook.routes.js';
import { webhookRouter as platformFeeWebhookRoutes } from '../../modules/platformFee/platformFee.routes.js';
import publicSpacesRoutes from '../../modules/spaces/publicSpaces.routes.js';
import invoiceFileRoutes from '../../modules/invoices/invoices.routes.js';
import supportRoutes from '../../modules/support/support.routes.js';
import platformRoutes from '../../modules/platform/platform.routes.js';
import storesRoutes from '../../modules/stores/stores.routes.js';
import { validate } from '../../middleware/validate.js';
import { maintenanceMode } from '../../middleware/maintenanceMode.js';
import { followReferral } from '../../modules/affiliate/affiliate.controller.js';
import { referralCodeParamSchema } from '../../modules/affiliate/affiliate.validation.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import { getDatabaseStatus } from '../../config/database.js';
import { isCloudinaryConfigured } from '../../config/cloudinary.js';
import { ROLE_VALUES } from '../../constants/roles.js';

/**
 * Version 1 of the API. Every module is mounted here and nowhere else, so this
 * file is the table of contents for the backend.
 *
 * Adding a module later is a two-line change:
 *   import vendorRoutes from '../../modules/vendor/vendor.routes.js';
 *   router.use('/vendors', vendorRoutes);
 *
 * Versioning by URL prefix means v2 can be introduced beside v1 without
 * breaking deployed clients — create routes/v2/index.js and mount both.
 */

const router = Router();

/**
 * MAINTENANCE MODE (Phase J) — in front of every v1 route.
 *
 * Mounted HERE rather than in the admin module, because the switch has to stop
 * checkout, not the console. Safe methods, `/auth` and `/health` pass through
 * regardless, and a caller holding ADMIN_PANEL_ACCESS is let through so the
 * people fixing the platform can still use it. See the middleware for the full
 * reasoning, including why it fails open.
 */
router.use(maintenanceMode);

router.get('/health', (_req, res) =>
  sendSuccess(res, {
    message: 'API v1 is healthy',
    data: {
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: getDatabaseStatus(),
      cloudinary: isCloudinaryConfigured() ? 'configured' : 'not_configured',
      supportedRoles: ROLE_VALUES,
    },
  }),
);

router.use('/auth', authRoutes);
router.use('/users', userRoutes);

// --- DEMAND side, Person 1 ---
router.use('/customer', customerRoutes);
router.use('/catalog', catalogRoutes);   // public storefront, read-only via productService

// --- SUPPLY and PLATFORM side, Person 2 ---
router.use('/vendor', vendorRoutes);
router.use('/admin', adminRoutes);
// The PDF behind a five-minute invoice link; the link is the credential (invoices.routes.js).
router.use('/invoices', invoiceFileRoutes);

// "Ask AI": signed-in customers' support assistant.
router.use('/support', supportRoutes);

/**
 * The placement payment webhook, for the monthly sponsored-space auctions.
 *
 * The path keeps `/payments/webhook/` in it on purpose: `app.js` captures the
 * raw body only for URLs matching that, and mounting inside the existing rule
 * is better than widening it for a second product.
 */
router.use('/ad-space/payments', spacePaymentWebhookRoutes);

/**
 * The annual vendor platform fee's own webhook (Cashfree `notify_url`). The
 * same `/payments/webhook/` rule keeps the raw body. Fee events that reach the
 * order webhook instead are forwarded by `payment.service.js`.
 */
router.use('/vendor-fees/payments', platformFeeWebhookRoutes);

/**
 * The public sponsored spaces — fixed monthly placements, read only. Paid for
 * up front at auction, so, unlike the campaign placements under `/ads`, there
 * is no event surface: nothing is billed per view or per click.
 */
router.use('/spaces', publicSpacesRoutes);

// --- Gateway callbacks. NOT a user surface, so not under /customer. ---
// Unauthenticated by necessity (the caller is a payment provider) and
// authenticated by signature instead. See modules/payments/webhook.routes.js.
router.use('/payments', paymentWebhookRoutes);

// --- Affiliate programme (Phase H, Person 2) ---
router.use('/affiliate', affiliateRoutes);

/**
 * Sponsored placement (Phase I, Person 2).
 *
 * PUBLIC, and deliberately thin: placements for a listing page, and an event
 * report that takes a SIGNED placement rather than a campaign id. Campaign
 * management is under /vendor/ads and /admin/ads and is never public.
 */
router.use('/ads', publicAdsRoutes);

// SaaS S3. Which feature switches are on, so the apps can hide what is off.
router.use('/platform', platformRoutes);

// SaaS S4a. Published seller stores, as shoppers see them.
router.use('/stores', storesRoutes);

/**
 * The public referral link: /api/v1/r/:code
 *
 * UNAUTHENTICATED and almost inert. It records an anonymous click against a
 * counter and redirects to the storefront. It creates no attribution — that
 * binds to a signed-in account, never to a cookie somebody can copy into their
 * own checkout.
 *
 * A valid code and an invalid one produce the SAME redirect, so the endpoint
 * cannot be used to enumerate the code space, and it exposes no affiliate
 * name, id, commission or customer.
 */
router.get('/r/:code', validate({ params: referralCodeParamSchema }), followReferral);

// Business modules are mounted here as they are built. The list is grouped by
// market side rather than by layer, because that is how the work is split:
// whoever owns the CREATE action for a domain owns its model and core service,
// and the other engineer mounts only their own audience endpoints on top.
// docs/MODULE_OWNERSHIP.md holds the authoritative table.
//
// This file is append only. Conflicts here are routine and are resolved by
// keeping BOTH engineers' lines — never by deleting the other's mount.
//
// DEMAND side — Person 1 (customer, B2C shopper, B2B buyer):
// router.use('/products', productRoutes);         // storefront reads only
// router.use('/orders', orderRoutes);             // retail + B2B buyer orders
//
// SUPPLY and PLATFORM side — Person 2 (vendor, affiliate, sponsor, admin):
// router.use('/vendors', vendorRoutes);           // catalog, inventory, pricing,
//                                                 // fulfilment, vendor B2B inbox
// router.use('/affiliates', affiliateRoutes);
// router.use('/sponsorships', sponsorshipRoutes);
// router.use('/admin', adminRoutes);              // all admin, for both sides
//
// Split prefix — both engineers mount under it:
// router.use('/b2b', b2bRoutes);                  // buyer half P1, vendor half P2
//
// Where a prefix does not line up with domain ownership, and why:
//
// - /products is a Person 1 mount over a Person 2 domain. Person 2 owns
//   Product.js and every productService mutation; Person 1's catalog module
//   only browses, searches and filters. Reads return the deep-frozen DTO from
//   toContractShape(), so no write can reach the collection through this
//   prefix. Vendor and admin product writes live under /vendors and /admin.
//
// - /orders is a Person 1 mount that Person 2 also serves. The buyer places the
//   order, so Person 1 owns the model and order.service.js; fulfilment,
//   shipping, refunds and admin management are Person 2 endpoints mounted under
//   /vendors and /admin that call that same core service.
//
// - /b2b is the one prefix both engineers extend, because B2B is divided down
//   the middle rather than handed to one person. RFQ and B2B conversations are
//   created by the buyer, so Person 1 owns those models and core services;
//   quotations and negotiation are created by the vendor, so Person 2 owns
//   those. Either way the domain gets one model and one core service — a
//   BuyerRFQ sitting beside a VendorRFQ is the outcome this grouping prevents.

export default router;
