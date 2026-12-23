import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import ApiError from '../../../utils/ApiError.js';
import sellerService from '../../../services/seller.service.js';
import sellerBilling from '../../../services/sellerBilling.service.js';
import SellerVerification from '../../../models/SellerVerification.js';
import SellerDocument from '../../../models/SellerDocument.js';
import { signPrivateUrl } from '../../../config/storage.js';
import { maskPan } from '../../../constants/b2bVerification.js';

/**
 * Admin seller review. Person 2 (platform side).
 *
 * ORDERING NOTE
 * -------------
 * Admin review normally belongs to the Super Admin phase, but it is built here
 * because `requireSellerContext` refuses anything but an APPROVED seller —
 * without a decision endpoint no vendor could ever reach a single live business
 * route, and Phase C would have nothing to build against. Only the seller
 * review surface is pulled forward; the rest of the admin console is not.
 *
 * SELLER APPROVAL PUBLISHES NOTHING (§4, §68.16). Approving a seller lets them
 * list products. Each product is approved separately by the catalog module.
 */

export const listQueue = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await sellerService.listPendingVerifications(
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((entry) => ({
      ...entry.toJSONSafe(),
      seller: entry.seller
        ? {
            id: entry.seller._id.toString(),
            businessName: entry.seller.businessName,
            sellerType: entry.seller.sellerType,
            status: entry.seller.status,
            gstNumber: entry.seller.gstNumber,
            registeredAt: entry.seller.createdAt,
          }
        : null,
    })),
    page,
    limit,
    total,
    message: 'Verification queue',
  });
});

export const listSellers = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await sellerService.listSellers(req.validated.query);

  return sendPaginated(res, {
    /**
     * PAN MASKED IN THE LIST. A directory of every seller is not the place a
     * full tax identifier needs to be readable (docs/SECURITY_FOLLOWUPS.md).
     * The review screens are unchanged: a verification round still shows the
     * full PAN the reviewer compares with the uploaded card.
     */
    items: items.map((seller) => {
      const profile = sellerService.toOwnerProfile(seller);
      return { ...profile, panNumber: maskPan(profile.panNumber) };
    }),
    page,
    limit,
    total,
    message: 'Sellers fetched',
  });
});

/**
 * A single submission with its documents.
 *
 * Signed URLs are minted here, in a single-record view, AFTER the admin
 * permission has been checked at the route. They are never attached to the
 * queue listing — that would hand out live access to every applicant's
 * documents in one response.
 */
export const getVerification = asyncHandler(async (req, res) => {
  const submission = await SellerVerification.findById(
    req.validated.params.verificationId,
  ).populate('seller');

  if (!submission) throw ApiError.notFound('Verification not found');

  const documents = await SellerDocument.find({ _id: { $in: submission.documents } });

  return sendSuccess(res, {
    message: 'Verification',
    data: {
      submission: submission.toJSONSafe(),
      submittedSnapshot: submission.submittedSnapshot,
      seller: sellerService.toOwnerProfile(submission.seller),
      documents: documents.map((document) => ({
        ...document.toSellerJSON(),
        // Short-lived, per-request, after the permission check.
        // The asset's own resource type AND format: a private URL that names
        // either one wrongly points at an asset that is not there.
        url: signPrivateUrl(document.storage.publicId, {
          resourceType: document.storage.resourceType,
          format: document.storage.format,
        }),
      })),
    },
  });
});

export const reviewVerification = asyncHandler(async (req, res) => {
  const { seller, submission } = await sellerService.reviewVerification(
    req.validated.params.verificationId,
    req.validated.body,
    req.auth.userId,
    { req },
  );

  return sendSuccess(res, {
    message: `Seller ${submission.decision.toLowerCase().replace('_', ' ')}`,
    data: {
      seller: sellerService.toOwnerProfile(seller),
      submission: submission.toJSONSafe(),
    },
  });
});

/** Read-only Billing & Invoice Details for the review screen. PAN masked; signature only as a short-lived preview. */
export const getSellerBilling = asyncHandler(async (req, res) => {
  const billing = await sellerBilling.getForAdmin(req.validated.params.sellerId);
  return sendSuccess(res, { data: billing });
});

export const setSuspension = asyncHandler(async (req, res) => {
  const seller = await sellerService.setSuspension(
    req.validated.params.sellerId,
    req.validated.body.suspended,
    { reason: req.validated.body.reason, adminUserId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: seller.status === 'SUSPENDED' ? 'Seller suspended' : 'Seller reinstated',
    data: { seller: sellerService.toOwnerProfile(seller) },
  });
});
