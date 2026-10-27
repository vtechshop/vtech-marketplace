import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import Product from '../../../models/Product.js';
import AuditLog, { AUDIT_ACTIONS } from '../../../models/AuditLog.js';
import { PRODUCT_STATUS } from '../../../constants/status.js';
import productService from '../../../services/product.service.js';
import categoryService from '../../../services/category.service.js';
import productAiReview from '../../../services/productAiReview.service.js';

/**
 * Admin product review and category curation. Person 2 (platform).
 *
 * Only the review surface exists here. The full admin console is a later phase.
 *
 * PRODUCT APPROVAL IS INDEPENDENT OF SELLER APPROVAL (§4, §68.16). An approved
 * seller may list; each listing is still decided on its own merits, and nothing
 * in this file touches SellerProfile.
 */

export const listPendingProducts = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await productService.listPendingReview(
    req.validated.query,
  );
  // The advisory AI review's state, per product: one query for the page.
  const aiReviews = await productAiReview.summariesFor(items.map((doc) => doc._id));

  return sendPaginated(res, {
    items: items.map((doc) => ({
      ...productService.toContractShape(doc),
      aiReview: aiReviews.get(String(doc._id)) ?? null,
      seller: doc.seller?.businessName
        ? {
            id: doc.seller._id.toString(),
            businessName: doc.seller.businessName,
            sellerType: doc.seller.sellerType,
            status: doc.seller.status,
          }
        : { id: String(doc.seller) },
    })),
    page,
    limit,
    total,
    message: 'Products awaiting review',
  });
});

/** A listing is "approved" in these states — approved, and approved then published. */
const APPROVED_STATES = new Set([PRODUCT_STATUS.APPROVED, PRODUCT_STATUS.PUBLISHED]);

/**
 * When this listing was approved: the time of its latest PRODUCT_APPROVED
 * audit row — the record every approval writes, by an administrator or by the
 * server, through the one shared transition. Read only: nothing is written.
 *
 * Null unless the listing is approved NOW (approved or published): one that was
 * approved and has since been edited back to a draft, resubmitted, rejected or
 * archived is not shown as approved. Only the time is returned — not who or
 * what approved it.
 *
 * Admin only: this is called from the admin product endpoint alone; the
 * product's contract shape (what sellers and shoppers receive) is unchanged.
 */
async function approvedAtFor(doc) {
  if (!APPROVED_STATES.has(doc.status)) return null;
  const row = await AuditLog.findOne({
    resourceType: 'Product',
    resourceId: doc._id,
    action: AUDIT_ACTIONS.PRODUCT_APPROVED,
  })
    .sort({ createdAt: -1, _id: -1 })
    .select('createdAt')
    .lean();
  return row?.createdAt ?? null;
}

/**
 * One product, in full, for a reviewer.
 *
 * Deliberately the UNSCOPED DTO — an admin reviewing a BOTH-channel listing
 * must see the wholesale terms as well as the retail ones, which is exactly
 * what a retail shopper must never receive. The difference is the `channel`
 * argument, and it is the same projection function in both cases.
 */
export const getProductForReview = asyncHandler(async (req, res) => {
  const doc = await Product.findById(req.validated.params.productId).populate(
    'seller',
    'businessName sellerType status',
  );

  if (!doc) {
    return sendSuccess(res, { message: 'Product not found', data: { product: null } });
  }

  return sendSuccess(res, {
    message: 'Product',
    data: {
      product: productService.toContractShape(doc),
      // Admin only, and read only: see approvedAtFor.
      approvedAt: await approvedAtFor(doc),
      readiness: productService.validateForSubmission(doc),
      // Advisory only: the administrator decides, through POST /review.
      aiReview: productAiReview.toAdminView(await productAiReview.latestForProduct(doc._id)),
      seller: doc.seller?.businessName
        ? {
            id: doc.seller._id.toString(),
            businessName: doc.seller.businessName,
            sellerType: doc.seller.sellerType,
            status: doc.seller.status,
          }
        : null,
    },
  });
});

export const reviewProduct = asyncHandler(async (req, res) => {
  const product = await productService.reviewProduct(
    req.validated.params.productId,
    req.validated.body,
    req.auth.userId,
    { req },
  );

  return sendSuccess(res, {
    message: `Product ${product.status.toLowerCase()}`,
    data: { product },
  });
});

/* -------------------------------------------------------------------------- *
 * Categories — curated by admins, chosen by vendors
 * -------------------------------------------------------------------------- */

export const listCategories = asyncHandler(async (req, res) => {
  const categories = await categoryService.listCategories({ activeOnly: false });

  return sendSuccess(res, {
    message: 'Categories',
    data: { categories: categories.map((category) => category.toPublicJSON()) },
  });
});

export const createCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.createCategory(req.validated.body);

  return sendCreated(res, {
    message: 'Category created',
    data: { category: category.toPublicJSON() },
  });
});

export const updateCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.updateCategory(
    req.validated.params.categoryId,
    req.validated.body,
  );

  return sendSuccess(res, {
    message: 'Category updated',
    data: { category: category.toPublicJSON() },
  });
});
