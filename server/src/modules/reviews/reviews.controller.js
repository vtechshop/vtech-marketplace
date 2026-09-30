import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../utils/ApiResponse.js';
import reviewService from '../../services/review.service.js';

/** Public: one page of a product's reviews, with the product's rating summary. */
export const listProductReviews = asyncHandler(async (req, res) => {
  const { items, summary, page, limit, total } = await reviewService.listForProduct(
    req.validated.params.productId,
    req.validated.query,
  );
  return sendPaginated(res, { items, page, limit, total, message: 'Reviews fetched', meta: { summary } });
});

/** Signed-in: may this customer review this product, and if not, why. */
export const getEligibility = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Review eligibility fetched',
    data: await reviewService.eligibility(req.auth.userId, req.validated.params.productId),
  }),
);

export const createReview = asyncHandler(async (req, res) =>
  sendCreated(res, {
    message: 'Review published',
    data: { review: await reviewService.create(req.auth.userId, req.validated.params.productId, req.validated.body) },
  }),
);
