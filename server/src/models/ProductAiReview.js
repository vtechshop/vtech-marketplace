import mongoose from 'mongoose';
import {
  AI_RECOMMENDATION_VALUES,
  AI_REVIEW_ERROR_CODE_VALUES,
  AI_REVIEW_FLAGS,
  AI_REVIEW_LIMITS,
  AI_REVIEW_STATUS,
  AI_REVIEW_STATUS_VALUES,
} from '../constants/aiReview.js';

/**
 * ==========================================================================
 *  PRODUCT AI REVIEW — one advisory review of one submission of a product
 * ==========================================================================
 *
 * Its own collection, deliberately NOT fields on Product: a product is sent to
 * sellers and the storefront through `toContractShape`, and nothing an AI says
 * about a listing may ride along to either. Only the admin product endpoints
 * read this collection.
 *
 * One row per (product, submissionKey): the key is a hash of exactly the
 * content that was submitted, so asking twice for the same submission finds
 * the same review instead of making a second. A new submission supersedes the
 * previous one's review.
 *
 * NOTHING HERE IS AN APPROVAL. The worker writes only this collection; a
 * product's status is changed by an administrator and by nothing else.
 *
 * No product text, prompt, image, provider response or seller detail is
 * stored — only the structured result and the bookkeeping to produce it.
 */

const { Schema } = mongoose;

const reasonSchema = new Schema(
  {
    code: { type: String, required: true, trim: true, maxlength: AI_REVIEW_LIMITS.reasonCode },
    message: { type: String, required: true, trim: true, maxlength: AI_REVIEW_LIMITS.reasonMessage },
    field: { type: String, trim: true, maxlength: AI_REVIEW_LIMITS.field, default: null },
  },
  { _id: false },
);

const productAiReviewSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** A hash of the submitted content — see `submissionKeyFor`. */
    submissionKey: { type: String, required: true },

    status: { type: String, enum: AI_REVIEW_STATUS_VALUES, default: AI_REVIEW_STATUS.QUEUED, required: true },

    recommendation: { type: String, enum: [...AI_RECOMMENDATION_VALUES, null], default: null },
    confidence: { type: Number, min: 0, max: 1, default: null },
    reasons: {
      type: [reasonSchema],
      default: [],
      validate: {
        validator: (reasons) => reasons.length <= AI_REVIEW_LIMITS.reasons,
        message: `At most ${AI_REVIEW_LIMITS.reasons} reasons`,
      },
    },
    flags: [{ type: String, enum: AI_REVIEW_FLAGS }],
    imagesReviewed: { type: Number, min: 0, default: 0 },
    imagesSkipped: { type: Number, min: 0, default: 0 },

    attempts: { type: Number, min: 0, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    leaseUntil: { type: Date, default: null },
    /** Which worker holds the lease. Internal bookkeeping, as on a notification delivery. */
    leaseOwner: { type: String, default: null },
    /** When the last attempt began — what the daily budgets count. */
    lastAttemptAt: { type: Date, default: null },
    /** A code only. Never the provider's own error text. */
    lastErrorCode: { type: String, enum: [...AI_REVIEW_ERROR_CODE_VALUES, null], default: null },

    provider: { type: String, required: true },
    model: { type: String, default: null },
    promptVersion: { type: String, required: true },

    requestedAt: { type: Date, default: () => new Date() },
    completedAt: { type: Date, default: null },
    latencyMs: { type: Number, min: 0, default: null },
  },
  { timestamps: true },
);

// The worker: due work, oldest first.
productAiReviewSchema.index({ status: 1, nextAttemptAt: 1 });
// An administrator: a product's latest review.
productAiReviewSchema.index({ product: 1, requestedAt: -1 });
// One review per submission.
productAiReviewSchema.index({ product: 1, submissionKey: 1 }, { unique: true });
// The daily budgets: attempts begun since a time, overall and per seller.
productAiReviewSchema.index({ lastAttemptAt: 1, seller: 1 });

const ProductAiReview =
  mongoose.models.ProductAiReview || mongoose.model('ProductAiReview', productAiReviewSchema);

export default ProductAiReview;
