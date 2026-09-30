import mongoose from 'mongoose';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import ProductReview from '../models/ProductReview.js';
import ApiError from '../utils/ApiError.js';
import { ORDER_STATUS, PRODUCT_STATUS } from '../constants/status.js';

/**
 * Product reviews.
 *
 * WHO MAY REVIEW. A signed-in customer with an order containing the product
 * that has reached the buyer — delivered, confirmed by them, or completed. A
 * review is an account of owning the thing, so being signed in is not enough,
 * and every stored review is therefore a verified purchase. One review per
 * customer per product, enforced by a unique index as well as here.
 *
 * WHAT A PRODUCT'S RATING IS. Computed from its stored reviews on every read:
 * the count, the mean of their star ratings and how many sit at each star.
 * No average is stored anywhere, so none can drift from the reviews it claims
 * to summarise, and a product with no reviews has no average at all.
 */

/** An order has reached its buyer once it is in one of these. */
const RECEIVED = Object.freeze([ORDER_STATUS.DELIVERED, ORDER_STATUS.BUYER_CONFIRMED, ORDER_STATUS.COMPLETED]);

const ELIGIBILITY = Object.freeze({
  ELIGIBLE: 'ELIGIBLE',
  ALREADY_REVIEWED: 'ALREADY_REVIEWED',
  NOT_RECEIVED: 'NOT_RECEIVED',
});

async function assertReviewable(productId) {
  if (!mongoose.isValidObjectId(productId)) throw ApiError.notFound('Product not found');
  const exists = await Product.exists({ _id: productId, status: PRODUCT_STATUS.PUBLISHED });
  if (!exists) throw ApiError.notFound('Product not found');
}

/** Count, mean and per-star counts, from the product's reviews. */
export async function summarise(productId) {
  const rows = await ProductReview.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(String(productId)) } },
    { $group: { _id: '$rating', count: { $sum: 1 } } },
  ]);

  const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let count = 0;
  let total = 0;
  for (const row of rows) {
    distribution[row._id] = row.count;
    count += row.count;
    total += row._id * row.count;
  }

  return {
    count,
    // One decimal, as shown. Null — not zero — when nobody has reviewed it.
    average: count ? Math.round((total / count) * 10) / 10 : null,
    distribution,
  };
}

/** One page of a product's reviews, newest first, with the product's summary. */
export async function listForProduct(productId, { page = 1, limit = 5 } = {}) {
  await assertReviewable(productId);

  const [items, summary] = await Promise.all([
    ProductReview.find({ product: productId })
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    summarise(productId),
  ]);

  return { items: items.map((review) => review.toPublicJSON()), summary, page, limit, total: summary.count };
}

async function hasReceived(userId, productId) {
  return Boolean(
    await Order.exists({ user: userId, 'items.product': productId, status: { $in: RECEIVED } }),
  );
}

/** Whether this customer may review this product, and if not, why. */
export async function eligibility(userId, productId) {
  await assertReviewable(productId);

  const existing = await ProductReview.findOne({ product: productId, user: userId });
  if (existing) {
    return { canReview: false, reason: ELIGIBILITY.ALREADY_REVIEWED, review: existing.toPublicJSON() };
  }
  if (!(await hasReceived(userId, productId))) {
    return { canReview: false, reason: ELIGIBILITY.NOT_RECEIVED, review: null };
  }
  return { canReview: true, reason: ELIGIBILITY.ELIGIBLE, review: null };
}

/** "Chitra K." — enough to be a person, not enough to find them. */
function displayName(user) {
  const first = (user?.firstName ?? '').trim();
  const initial = (user?.lastName ?? '').trim().charAt(0);
  if (!first) return 'Customer';
  return initial ? `${first} ${initial.toUpperCase()}.` : first;
}

export async function create(userId, productId, { rating, title, body }) {
  await assertReviewable(productId);

  if (await ProductReview.exists({ product: productId, user: userId })) {
    throw ApiError.conflict('You have already reviewed this product', { code: ELIGIBILITY.ALREADY_REVIEWED });
  }
  if (!(await hasReceived(userId, productId))) {
    throw ApiError.forbidden('Only customers who have received this product can review it', {
      code: ELIGIBILITY.NOT_RECEIVED,
    });
  }

  const user = await User.findById(userId).select('firstName lastName');
  try {
    const review = await ProductReview.create({
      product: productId,
      user: userId,
      rating,
      title: title || null,
      body,
      authorName: displayName(user),
      verifiedPurchase: true,
    });
    return review.toPublicJSON();
  } catch (error) {
    // Two submissions racing past the check above: the index decides.
    if (error?.code === 11000) {
      throw ApiError.conflict('You have already reviewed this product', { code: ELIGIBILITY.ALREADY_REVIEWED });
    }
    throw error;
  }
}

export default { summarise, listForProduct, eligibility, create, ELIGIBILITY };
