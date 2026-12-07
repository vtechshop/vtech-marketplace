import mongoose from 'mongoose';
import {
  AI_AUTO_APPROVAL_OUTCOME_VALUES,
  AI_IMAGE_NOT_CHECKED_CODE_VALUES,
  AI_IMAGE_OUTCOME_VALUES,
  AI_IMAGE_REVIEW_STATUS_VALUES,
  AI_RECOMMENDATION_VALUES,
  AI_REVIEW_ERROR_CODE_VALUES,
  AI_REVIEW_FLAGS,
  AI_REVIEW_IMAGE_CAP,
  AI_REVIEW_IMAGE_LIMITS,
  AI_REVIEW_LIMITS,
  AI_REVIEW_STATUS,
  AI_REVIEW_STATUS_VALUES,
  AI_REVIEW_TRIGGERS,
  AI_REVIEW_TRIGGER_VALUES,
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
 * stored — only the structured result and the bookkeeping to produce it. An
 * image result names an image by its position only: no storage id, no URL.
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

/**
 * One image's result. Identified by its `position` among the product's
 * images — never by its storage id or URL, which are not stored here. The
 * four checks are null for an image that was not looked at.
 */
const imageFindingSchema = new Schema(
  {
    position: { type: Number, min: 0, required: true },
    outcome: { type: String, enum: AI_IMAGE_OUTCOME_VALUES, required: true },
    wrongItem: { type: Boolean, default: null },
    textMismatch: { type: Boolean, default: null },
    lowQuality: { type: Boolean, default: null },
    contactDetails: { type: Boolean, default: null },
    confidence: { type: Number, min: 0, max: 1, default: null },
    note: { type: String, trim: true, maxlength: AI_REVIEW_IMAGE_LIMITS.note, default: null },
  },
  { _id: false },
);

/**
 * Phase 3: the image half of a review, kept apart from the text half.
 *
 * `status` is CHECKED only when EVERY image of the product was sent and
 * answered for (`checked === eligible`); anything less is PARTIAL or
 * NOT_CHECKED, and the review's `flags` then carry IMAGES_NOT_CHECKED. Absent
 * on reviews written before Phase 3 — read as not checked.
 */
const imageReviewSchema = new Schema(
  {
    status: { type: String, enum: AI_IMAGE_REVIEW_STATUS_VALUES, required: true },
    notCheckedCode: { type: String, enum: [...AI_IMAGE_NOT_CHECKED_CODE_VALUES, null], default: null },
    /** Every IMAGE asset on the product, whether or not it was sent. */
    eligible: { type: Number, min: 0, default: 0 },
    sent: { type: Number, min: 0, max: AI_REVIEW_IMAGE_CAP, default: 0 },
    checked: { type: Number, min: 0, max: AI_REVIEW_IMAGE_CAP, default: 0 },
    failed: { type: Number, min: 0, default: 0 },
    images: {
      type: [imageFindingSchema],
      default: [],
      validate: {
        validator: (images) => images.length <= AI_REVIEW_IMAGE_CAP,
        message: `At most ${AI_REVIEW_IMAGE_CAP} image results`,
      },
    },
    confidence: { type: Number, min: 0, max: 1, default: null },
    /** The image flags the server set from the per-image answers. */
    flags: [{ type: String, enum: AI_REVIEW_FLAGS }],
  },
  { _id: false },
);

const productAiReviewSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** A hash of the submitted content — see `submissionKeyFor`. */
    submissionKey: { type: String, required: true },
    /**
     * What queued this review: the seller's submission, or the background
     * reconciliation catching a product awaiting review with no review of its
     * current content.
     */
    trigger: { type: String, enum: AI_REVIEW_TRIGGER_VALUES, default: AI_REVIEW_TRIGGERS.SUBMISSION },
    /**
     * A fresh review's token (`auto-approve:<when auto-approval was switched on>`),
     * hashed into its key: a NEW review of unchanged content, at most one per
     * product per auto-approval window. Null for every other review.
     */
    freshness: { type: String, trim: true, maxlength: 120, default: null },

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
    /**
     * Everything that should stop a listing going live unseen: the text flags,
     * the image flags, and IMAGES_NOT_CHECKED unless every image was checked.
     */
    flags: [{ type: String, enum: AI_REVIEW_FLAGS }],
    /** Phase 3: the flags from the text review alone. */
    textFlags: [{ type: String, enum: AI_REVIEW_FLAGS }],
    /** Phase 3: the image review. Null until a review settles. */
    imageReview: { type: imageReviewSchema, default: null },
    /**
     * Phase 3.5: what the SERVER decided about approving this product by
     * itself, and why. Null when auto-approval was not considered (not allowed
     * in this deployment). APPROVED is written once, inside the transaction
     * that approved the product, and never overwritten.
     */
    autoApproval: {
      type: new Schema(
        {
          outcome: { type: String, enum: AI_AUTO_APPROVAL_OUTCOME_VALUES, required: true },
          blockers: {
            type: [{ type: String, maxlength: 60 }],
            default: [],
            validate: { validator: (list) => list.length <= 60, message: 'Too many blockers' },
          },
          evaluatedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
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
