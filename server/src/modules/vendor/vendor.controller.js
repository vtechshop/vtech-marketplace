import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../utils/ApiResponse.js';
import ApiError from '../../utils/ApiError.js';
import sellerService from '../../services/seller.service.js';
import platformFeeService from '../../services/platformFee.service.js';
import SellerDocument, { DOCUMENT_STATUS } from '../../models/SellerDocument.js';
import { uploadAsset, signPrivateUrl, deleteAsset, FOLDERS, VISIBILITY } from '../../config/storage.js';
import { recordAudit } from '../../services/auditLog.service.js';
import { AUDIT_ACTIONS } from '../../models/AuditLog.js';

/**
 * Vendor HTTP layer — the seller's own account.
 *
 * Every handler resolves the seller from `req.auth.userId`. No route takes a
 * seller id, so a vendor cannot address another vendor's profile at all — the
 * isolation is structural rather than a check that could be forgotten.
 */

export const registerSeller = asyncHandler(async (req, res) => {
  const seller = await sellerService.registerSeller(req.auth.userId, req.validated.body, { req });

  return sendCreated(res, {
    message: 'Seller account created. Upload your documents to start verification.',
    data: { seller: sellerService.toOwnerProfile(seller) },
  });
});

/**
 * The vendor's own profile and onboarding state.
 *
 * Uses `attachSellerContext`, not `requireSellerContext`: a PENDING or
 * CHANGES_REQUIRED seller must be able to read their own status and see what
 * they were asked to fix. Locking them out of the page that explains why they
 * are locked out is the failure §2 describes.
 */
export const getMySeller = asyncHandler(async (req, res) => {
  if (!req.seller) {
    return sendSuccess(res, {
      message: 'Not registered as a seller',
      data: { seller: null, isSeller: false },
    });
  }

  const verifications = await sellerService.listVerifications(req.seller._id);
  const documents = await SellerDocument.find({ seller: req.seller._id, deletedAt: null }).sort({
    createdAt: -1,
  });

  /**
   * The annual platform fee, as the selling-access banner reads it. A fee
   * lapsed past grace pauses NEW selling without touching `status`, and it is
   * reported ONLY here, as `platformFee.sellable`.
   *
   * `seller.canSell` stays the status rule (APPROVED) on purpose: the web and
   * mobile apps open the whole seller workspace on it — orders, replacements,
   * settlements, payouts — and a lapsed seller must keep all of that for the
   * orders they already have. New selling is refused by the server guard
   * (`middleware/platformFeeAccess.js`), not by hiding the workspace.
   * Never throws the profile away: if the fee cannot be read, the block is null.
   */
  const platformFee = await platformFeeService
    .stateFor(req.seller)
    .then(({ state }) => platformFeeService.stateView(state))
    .catch(() => null);
  const seller = sellerService.toOwnerProfile(req.seller);

  return sendSuccess(res, {
    message: 'Seller profile',
    data: {
      isSeller: true,
      seller,
      platformFee,
      verifications: verifications.map((entry) => entry.toJSONSafe()),
      documents: documents.map((document) => document.toSellerJSON()),
      /**
       * What verification still needs, decided by the SERVER.
       *
       * The seller's page renders this list and disables the submit button
       * while anything is unsatisfied. It does not decide what is mandatory —
       * `seller.service.js::VERIFICATION_REQUIREMENTS` is the only definition,
       * and the submit endpoint refuses against the same function. Had the
       * client kept its own copy, the two would drift and the button would
       * eventually offer a submission the server rejects.
       *
       * Carries labels and booleans only: no GST or PAN value is in it.
       */
      verificationChecklist: sellerService.verificationChecklist(req.seller, documents),
    },
  });
});

export const updateProfile = asyncHandler(async (req, res) => {
  const seller = await sellerService.updateProfile(req.auth.userId, req.validated.body, { req });

  return sendSuccess(res, {
    message: 'Profile updated',
    data: { seller: sellerService.toOwnerProfile(seller) },
  });
});

export const setChannels = asyncHandler(async (req, res) => {
  const seller = await sellerService.setChannels(
    req.auth.userId,
    req.validated.body.sellingChannels,
    { req },
  );

  return sendSuccess(res, {
    message: 'Selling channels updated',
    data: { seller: sellerService.toOwnerProfile(seller) },
  });
});

/* ------------------------------------------------------------------------ *
 * Documents — private by construction
 * ------------------------------------------------------------------------ */

/**
 * Upload a verification or business document.
 *
 * The folder is one of the ALWAYS_PRIVATE set, so `config/storage.js` forces
 * authenticated delivery no matter what this handler asks for, and the returned
 * record carries no URL. Nothing here can accidentally publish a GST
 * certificate (§34, §50).
 */
export const uploadDocument = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach a file to upload');

  const seller = await sellerService.requireByUser(req.auth.userId);

  const stored = await uploadAsset(req.file.buffer, {
    folder: FOLDERS.VERIFICATION,
    visibility: VISIBILITY.PRIVATE,
    resourceType: 'auto',
    filename: req.file.originalname,
  });

  const document = await SellerDocument.create({
    seller: seller._id,
    uploadedBy: req.auth.userId,
    type: req.validated.body.type,
    label: req.validated.body.label ?? null,
    storage: {
      publicId: stored.publicId,
      resourceType: stored.resourceType,
      format: stored.format,
      bytes: stored.bytes,
      originalFilename: stored.originalFilename,
      visibility: VISIBILITY.PRIVATE,
    },
  });

  await recordAudit({
    req,
    actor: req.auth.userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.ATTACHMENT_UPLOADED,
    resourceType: 'SellerDocument',
    resourceId: document._id,
    after: { type: document.type, bytes: stored.bytes },
  });

  return sendCreated(res, {
    message: 'Document uploaded',
    data: { document: document.toSellerJSON() },
  });
});

export const listDocuments = asyncHandler(async (req, res) => {
  const seller = await sellerService.requireByUser(req.auth.userId);
  const documents = await SellerDocument.find({ seller: seller._id, deletedAt: null }).sort({
    createdAt: -1,
  });

  return sendSuccess(res, {
    message: 'Documents fetched',
    data: { documents: documents.map((document) => document.toSellerJSON()) },
  });
});

/**
 * Mint a short-lived signed URL for one document.
 *
 * The ownership check happens FIRST and the signature is minted only after it
 * passes — never attached to a listing response, which would hand out access to
 * every row a caller can see the id of.
 */
export const getDocumentLink = asyncHandler(async (req, res) => {
  const seller = await sellerService.requireByUser(req.auth.userId);

  const document = await SellerDocument.findOne({
    _id: req.validated.params.documentId,
    seller: seller._id,
    deletedAt: null,
  });
  if (!document) throw ApiError.notFound('Document not found');

  const url = signPrivateUrl(document.storage.publicId, {
    resourceType: document.storage.resourceType,
    format: document.storage.format,
  });

  return sendSuccess(res, {
    message: 'Temporary link created',
    data: { url, expiresInSeconds: 300 },
  });
});

export const deleteDocument = asyncHandler(async (req, res) => {
  const seller = await sellerService.requireByUser(req.auth.userId);

  const document = await SellerDocument.findOne({
    _id: req.validated.params.documentId,
    seller: seller._id,
    deletedAt: null,
  });
  if (!document) throw ApiError.notFound('Document not found');

  if (document.status === DOCUMENT_STATUS.ACCEPTED) {
    throw ApiError.badRequest('An accepted verification document cannot be removed');
  }

  // Soft-delete the record, then remove the stored file. Order matters: if the
  // storage call fails the record is already hidden, which is recoverable —
  // the reverse would leave a row pointing at a file that no longer exists.
  document.deletedAt = new Date();
  await document.save();

  try {
    await deleteAsset(document.storage.publicId, {
      resourceType: document.storage.resourceType,
      visibility: VISIBILITY.PRIVATE,
    });
  } catch {
    // Storage cleanup is best-effort; the document is already invisible.
  }

  return sendSuccess(res, { message: 'Document removed', data: { id: document._id.toString() } });
});

/* ------------------------------------------------------------------------ *
 * Verification
 * ------------------------------------------------------------------------ */

export const submitVerification = asyncHandler(async (req, res) => {
  const { seller, submission } = await sellerService.submitVerification(
    req.auth.userId,
    req.validated.body,
    { req },
  );

  return sendCreated(res, {
    message: 'Submitted for review',
    data: {
      seller: sellerService.toOwnerProfile(seller),
      submission: submission.toJSONSafe(),
    },
  });
});

/* ------------------------------------------------------------------------ *
 * Dashboard
 * ------------------------------------------------------------------------ */

/**
 * Vendor dashboard.
 *
 * Reports only what actually exists today. Catalog, order and payout counters
 * arrive with the modules that own them rather than being rendered as zeros
 * that look like data (rule 14).
 */
export const getDashboard = asyncHandler(async (req, res) => {
  const seller = req.seller;
  /**
   * "Documents uploaded" means the seller has done their part, so it counts
   * every document that still stands - not only the ones awaiting review.
   *
   * It used to count PENDING alone, which meant the step unticked itself the
   * moment an administrator ACCEPTED the documents: the seller was told to
   * upload files that had already been approved.
   *
   * REJECTED is excluded, because a rejected document is not a satisfied
   * requirement - that seller really does have something left to do.
   */
  const standingDocuments = await SellerDocument.countDocuments({
    seller: seller._id,
    deletedAt: null,
    status: { $ne: DOCUMENT_STATUS.REJECTED },
  });

  return sendSuccess(res, {
    message: 'Dashboard',
    data: {
      seller: sellerService.toOwnerProfile(seller),
      onboarding: {
        profileComplete: Boolean(seller.businessName && seller.sellerType && seller.address?.city),
        channelsChosen: seller.sellingChannels.length > 0,
        documentsUploaded: standingDocuments > 0,
        verified: seller.status === 'APPROVED',
      },
      actionRequired: buildActionRequired(seller),
    },
  });
});

/**
 * What the seller must do next, derived from real state only.
 *
 * EVERY `href` MUST BE A ROUTE THE CLIENT ACTUALLY SERVES. These pointed at
 * `/vendor/channels` and `/vendor/verification`, neither of which exists in the
 * router — the dashboard renders them as links, so the one reachable prompt
 * ("choose your selling channels") sent an approved seller to the 404 page.
 *
 * `/vendor` is the onboarding screen, and it carries the channel form, the
 * document uploads and the verification submission, so it is the correct target
 * for all three.
 */
function buildActionRequired(seller) {
  const actions = [];

  if (seller.sellingChannels.length === 0) {
    actions.push({
      key: 'CHOOSE_CHANNELS',
      label: 'Choose whether you sell retail, wholesale or both',
      href: '/vendor',
    });
  }
  if (seller.status === 'PENDING') {
    actions.push({
      key: 'SUBMIT_VERIFICATION',
      label: 'Upload your documents and submit for verification',
      href: '/vendor',
    });
  }
  if (seller.status === 'CHANGES_REQUIRED') {
    actions.push({
      key: 'FIX_AND_RESUBMIT',
      label: 'Your application needs changes before it can be approved',
      href: '/vendor',
    });
  }

  return actions;
}
