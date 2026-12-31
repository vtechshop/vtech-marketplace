import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import {
  requireSellerContext,
  attachSellerContext,
  requireSellerIdentity,
  refuseSuspendedSeller,
} from '../../middleware/sellerContext.js';
import {
  uploadDocument,
  verifyDocumentContent,
  billingImageUpload,
  verifyBillingImageContent,
} from '../../middleware/upload.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as vendorController from './vendor.controller.js';
import * as billingController from './billing.controller.js';
import { BILLING_IMAGES } from '../../services/sellerBilling.service.js';
import productRoutes from './products/vendorProducts.routes.js';
import inventoryRoutes from './inventory/vendorInventory.routes.js';
import b2bRoutes from './b2b/vendorB2B.routes.js';
import adsRoutes from './ads/vendorAds.routes.js';
import auctionRoutes from './spaces/vendorAuctions.routes.js';
import bookingRoutes from './spaces/vendorBookings.routes.js';
import settlementRoutes from './settlements/vendorSettlements.routes.js';
import storeRoutes from './store/vendorStore.routes.js';
import { vendorRouter as platformFeeVendorRoutes } from '../platformFee/platformFee.routes.js';
import { vendorRouter as replacementRoutes } from '../replacements/replacements.routes.js';
import {
  registerSellerSchema,
  updateSellerSchema,
  setChannelsSchema,
  uploadDocumentSchema,
  submitVerificationSchema,
  documentIdSchema,
  createVendorCategorySchema,
  billingDetailsSchema,
} from './vendor.validation.js';
import { createNotificationRouter } from '../shared/notification.controller.js';
import { RECIPIENT_TYPE } from '../../constants/notifications.js';
import * as vendorPickers from './pickers/vendorPickers.controller.js';
import * as vendorCategories from './categories/vendorCategories.controller.js';
import {
  vendorProductPickerSchema,
  categoryPickerSchema,
} from '../catalog/search.validation.js';

/**
 * /api/v1/vendor — the seller's own account. Person 2 (supply side).
 *
 * TWO DIFFERENT GATES, DELIBERATELY
 * ---------------------------------
 * `attachSellerContext` — onboarding routes. A PENDING or CHANGES_REQUIRED
 *   seller MUST reach these: they are how you read your own status, see what
 *   an admin asked you to fix, upload the fix and resubmit. Locking an
 *   unapproved seller out of them would strand them permanently (§2).
 *
 * `requireSellerContext` — everything that acts as a live business. Rejects
 *   anything but APPROVED, with a distinct message per status so the portal can
 *   route to the right screen.
 *
 * Registration itself needs only `authenticate`: the caller is a signed-in
 * customer who does not have a seller profile yet, by definition.
 */

const router = Router();

router.use(authenticate);

// --- Registration: any authenticated user may apply to sell ---
router.post(
  '/register',
  validate({ body: registerSellerSchema }),
  vendorController.registerSeller,
);

/**
 * --- Onboarding: reachable in EVERY seller status ---
 *
 * Reading your own account is available in every status, suspension included:
 * an account nobody can look at is an account nobody can appeal. Everything
 * here that WRITES additionally carries `refuseSuspendedSeller`, because
 * suspension is lifted by an administrator and not by the seller editing their
 * way out of it.
 */
router.get('/me', attachSellerContext, vendorController.getMySeller);

router.patch(
  '/profile',
  attachSellerContext,
  refuseSuspendedSeller,
  authorize(PERMISSIONS.SELLER_PROFILE_MANAGE),
  validate({ body: updateSellerSchema }),
  vendorController.updateProfile,
);

router.put(
  '/channels',
  attachSellerContext,
  refuseSuspendedSeller,
  authorize(PERMISSIONS.SELLER_CHANNEL_MANAGE),
  validate({ body: setChannelsSchema }),
  vendorController.setChannels,
);

router
  .route('/documents')
  .get(
    attachSellerContext,
    authorize(PERMISSIONS.SELLER_DOCUMENT_MANAGE),
    vendorController.listDocuments,
  )
  .post(
    attachSellerContext,
    refuseSuspendedSeller,
    authorize(PERMISSIONS.SELLER_DOCUMENT_MANAGE),
    // Memory storage; the buffer streams to private authenticated delivery.
    // The DOCUMENT filter, not the product-photo one: a GST certificate or a
    // bank letter is usually a PDF, and the photo filter refused every PDF
    // before it reached the controller ("Unsupported file type:
    // application/pdf").
    uploadDocument.single('file'),
    // Phase N11. A seller document lands in PRIVATE authenticated delivery and
    // is opened later by a human reviewer, so the content check matters more
    // here than on a product photo, not less — a PDF has to really be a PDF.
    verifyDocumentContent,
    validate({ body: uploadDocumentSchema }),
    vendorController.uploadDocument,
  );

/**
 * --- Billing & Invoice Details: reachable in every status, like the profile ---
 *
 * The same gates as `PATCH /profile`: the signed-in seller's own profile,
 * the profile permission, and no writing while suspended. GSTIN and PAN are
 * read-only here (`billingDetailsSchema` refuses them). Logo and signature
 * are PNG/JPEG only, checked by their bytes, each with its own size limit.
 */
const billingWrite = [attachSellerContext, refuseSuspendedSeller, authorize(PERMISSIONS.SELLER_PROFILE_MANAGE)];

router.get(
  '/billing',
  attachSellerContext,
  authorize(PERMISSIONS.SELLER_PROFILE_MANAGE),
  billingController.getBilling,
);

router.put('/billing', ...billingWrite, validate({ body: billingDetailsSchema }), billingController.updateBilling);

router.put(
  '/billing/logo',
  ...billingWrite,
  billingImageUpload('file', BILLING_IMAGES.logo),
  verifyBillingImageContent,
  billingController.replaceLogo,
);
router.delete('/billing/logo', ...billingWrite, billingController.removeLogo);

router.put(
  '/billing/signature',
  ...billingWrite,
  billingImageUpload('file', BILLING_IMAGES.signature),
  verifyBillingImageContent,
  billingController.replaceSignature,
);
router.delete('/billing/signature', ...billingWrite, billingController.removeSignature);

router.get(
  '/documents/:documentId/link',
  attachSellerContext,
  authorize(PERMISSIONS.SELLER_DOCUMENT_MANAGE),
  validate({ params: documentIdSchema }),
  vendorController.getDocumentLink,
);

router.delete(
  '/documents/:documentId',
  attachSellerContext,
  refuseSuspendedSeller,
  authorize(PERMISSIONS.SELLER_DOCUMENT_MANAGE),
  validate({ params: documentIdSchema }),
  vendorController.deleteDocument,
);

router.post(
  '/verification/submit',
  attachSellerContext,
  refuseSuspendedSeller,
  authorize(PERMISSIONS.SELLER_VERIFICATION_SUBMIT),
  validate({ body: submitVerificationSchema }),
  vendorController.submitVerification,
);

// --- Live business: APPROVED sellers only ---
router.use('/products', productRoutes);
router.use('/inventory', inventoryRoutes);

// Phase F. The supplier half of B2B procurement: RFQ inbox, quotations,
// negotiation and the buyer conversation. Same core services the buyer uses.
router.use('/b2b', b2bRoutes);

// Retail replacement requests (7-day window) for this seller's own order lines.
// Approved sellers with RETURN_MANAGE; see docs/REPLACEMENTS_API.md.
router.use('/replacements', replacementRoutes);

// Phase I. Sponsored placement for products the seller already lists. There is
// no sponsor role: a campaign belongs to this SellerProfile and is managed by
// an authorised vendor user holding SPONSORSHIP_MANAGE.
router.use('/ads', adsRoutes);

/**
 * Monthly sponsored-space auctions — the fixed-placement product, beside the
 * pay-per-click campaigns above rather than instead of them. A vendor bids for
 * a space-month here and manages what they won under `/ad-bookings`.
 */
router.use('/ad-auctions', auctionRoutes);
router.use('/ad-bookings', bookingRoutes);

// SaaS S3. The seller's own store settings, behind the `stores` feature switch.
router.use('/store', storeRoutes);

// The annual platform fee: the seller's status, payment and history. NOT behind
// the fee guard: a seller whose fee lapsed must be able to pay it.
router.use('/platform-fee', platformFeeVendorRoutes);

/**
 * Phase L. Gated on seller IDENTITY, not on seller capability: a PENDING or
 * REJECTED seller must be able to read the notification that TELLS them they
 * were rejected, and locking them out of it would strand them with no
 * explanation.
 *
 * `requireSellerIdentity` rather than a bare `attachSellerContext`, because
 * attaching alone lets a customer or an admin — anyone with no seller profile —
 * reach a vendor surface and receive an empty list where a refusal belongs.
 * This is a vendor inbox; not being a vendor is a 403.
 *
 * The settlement router below is mounted at '/' and once carried a bare
 * `router.use(requireSellerContext)`, which therefore ran for every sibling
 * mounted after it — this inbox included — and refused non-approved sellers
 * before its own middleware was reached. That guard is now scoped to
 * ['/settlements', '/payouts'], so this mount no longer depends on the order.
 */
router.use(
  '/notifications',
  requireSellerIdentity,
  createNotificationRouter({ recipientType: RECIPIENT_TYPE.VENDOR }),
);

// Phase K. Settlement statement, payable balance, payouts and the payout
// destination. Every route resolves the seller from the token — see the router.
router.use('/', settlementRoutes);

/**
 * Phase M pickers. Typeahead for forms that currently want a raw ObjectId.
 *
 * `requireSellerContext` supplies the seller from the TOKEN, so no query can
 * list another vendor's catalogue.
 *
 * The picker authorises NOTHING. Every downstream endpoint re-checks ownership,
 * lifecycle and channel against the authenticated seller — see the controller.
 *
 * `CATALOG_MANAGE` is the permission the vendor product routes already use, so
 * anybody who can see their catalogue can search it. Inventing a narrower
 * permission for a read that returns strictly less than the list they already
 * have would be a gate with nothing behind it.
 */
router.get(
  '/pickers/products',
  requireSellerContext,
  authorize(PERMISSIONS.CATALOG_MANAGE),
  validate({ query: vendorProductPickerSchema }),
  vendorPickers.pickProducts,
);

router.get(
  '/pickers/categories',
  requireSellerContext,
  authorize(PERMISSIONS.CATALOG_MANAGE),
  validate({ query: categoryPickerSchema }),
  vendorPickers.pickCategories,
);

/**
 * Add a category the product form is missing.
 *
 * `requireSellerContext` for the same reason every other catalogue route here
 * carries it: adding to the public category tree is acting as a live business,
 * so a pending, rejected or suspended seller is refused before the handler
 * runs. `CATEGORY_CREATE` is create-only and is NOT `CATEGORY_MANAGE` — there
 * is deliberately no PATCH or DELETE on this path.
 */
router.post(
  '/categories',
  requireSellerContext,
  authorize(PERMISSIONS.CATEGORY_CREATE),
  validate({ body: createVendorCategorySchema }),
  vendorCategories.createCategory,
);

/** The seller's own category requests still waiting for approval. */
router.get(
  '/categories/requests',
  requireSellerContext,
  authorize(PERMISSIONS.CATEGORY_CREATE),
  vendorCategories.listRequests,
);

router.get('/dashboard', requireSellerContext, vendorController.getDashboard);

export default router;
