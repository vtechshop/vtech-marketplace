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
    'businessName sellerType status sellingChannels',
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
      // Why it was taken down, and whether it may go back now (Task 5).
      ...suspensionView(doc, await suspensionsFor(doc.status === PRODUCT_STATUS.SUSPENDED ? [doc._id] : [])),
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

/* -------------------------------------------------------------------------- *
 * Every listing — and taking ONE down (Task 5)
 * -------------------------------------------------------------------------- */

const sellerSummary = (seller) =>
  seller?.businessName
    ? {
        id: seller._id.toString(),
        businessName: seller.businessName,
        sellerType: seller.sellerType,
        status: seller.status,
      }
    : seller
      ? { id: String(seller) }
      : null;

/**
 * Why, when and by whom each suspended listing was taken down: its latest
 * PRODUCT_SUSPENDED audit row — written by the suspension itself, in the same
 * call. One query for the page. Read only.
 */
async function suspensionsFor(ids) {
  if (ids.length === 0) return new Map();
  const rows = await AuditLog.aggregate([
    { $match: { resourceType: 'Product', resourceId: { $in: ids }, action: AUDIT_ACTIONS.PRODUCT_SUSPENDED } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$resourceId', reason: { $first: '$message' }, at: { $first: '$createdAt' }, by: { $first: '$actor' } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), { reason: row.reason ?? null, at: row.at, by: row.by ? String(row.by) : null }]));
}

/** What the console needs about a listing's suspension, beside the listing. */
function suspensionView(doc, suspensions) {
  if (doc.status !== PRODUCT_STATUS.SUSPENDED) return { suspension: null, reinstatement: null };
  const problems = productService.reinstatementProblemsFor(doc, doc.seller?.status ? doc.seller : null);
  return {
    suspension: suspensions.get(String(doc._id)) ?? null,
    reinstatement: { eligible: problems.length === 0, problems },
  };
}

/** GET /admin/products — every listing, across sellers. */
export const listProducts = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await productService.listForAdmin(req.validated.query);
  const suspensions = await suspensionsFor(
    items.filter((doc) => doc.status === PRODUCT_STATUS.SUSPENDED).map((doc) => doc._id),
  );

  return sendPaginated(res, {
    items: items.map((doc) => ({
      ...productService.toContractShape(doc),
      seller: sellerSummary(doc.seller),
      ...suspensionView(doc, suspensions),
    })),
    page,
    limit,
    total,
    message: 'Products',
  });
});

/** POST /admin/products/:productId/suspend — take one live listing down. */
export const suspendProduct = asyncHandler(async (req, res) => {
  const { product, changed } = await productService.suspendByAdmin(req.validated.params.productId, {
    adminUserId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });
  return sendSuccess(res, {
    message: changed ? 'Product suspended' : 'Product was already suspended',
    data: { product, changed },
  });
});

/** POST /admin/products/:productId/reinstate — put a suspended listing back on sale. */
export const reinstateProduct = asyncHandler(async (req, res) => {
  const { product, changed } = await productService.reinstateByAdmin(req.validated.params.productId, {
    adminUserId: req.auth.userId,
    note: req.validated.body.note,
    req,
  });
  return sendSuccess(res, {
    message: changed ? 'Product reinstated' : 'Product was already live',
    data: { product, changed },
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

/**
 * Every category, switched off and waiting ones included. A seller's request
 * says who asked and when, so the administrator can judge it.
 */
export const listCategories = asyncHandler(async (req, res) => {
  const categories = await categoryService.listCategories({ activeOnly: false });
  const requesters = await categoryService.requestersFor(categories);

  return sendSuccess(res, {
    message: 'Categories',
    data: {
      categories: categories.map((category) => ({
        ...category.toPublicJSON(),
        requestedBy: category.requestedBySeller
          ? { businessName: requesters.get(category.requestedBySeller.toString()) ?? null, at: category.requestedAt }
          : null,
      })),
    },
  });
});

export const approveCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.approveCategory(req.validated.params.categoryId, {
    actor: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Category approved',
    data: { category: category.toPublicJSON() },
  });
});

export const rejectCategory = asyncHandler(async (req, res) => {
  const rejected = await categoryService.rejectCategory(req.validated.params.categoryId, {
    reason: req.validated.body.reason.trim(),
    actor: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Category request rejected',
    data: { category: rejected },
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
