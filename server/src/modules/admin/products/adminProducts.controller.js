import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import Product from '../../../models/Product.js';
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
