import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * ONE CUSTOMER'S REVIEW OF ONE PRODUCT.
 *
 * Product-level, not channel-level: a machine is the same machine whether it
 * was bought at the retail price or the wholesale one, so there is one set of
 * reviews and the retail and wholesale pages both show it.
 *
 * Written only by a customer who has RECEIVED the product — an order of theirs
 * that contains it has been delivered (review.service enforces that) — so
 * every stored review is a verified purchase. The flag is still stored rather
 * than implied, so the rule can be relaxed later without rewriting history.
 *
 * `authorName` is a snapshot, taken when the review is written — first name
 * and last initial, never the full name or the email — so the public list
 * never has to read the users collection, and a later rename does not
 * rewrite a published review.
 *
 * The rating shown for a product is always computed from these documents
 * (review.service `summarise`); nothing stores an average that could drift.
 */

export const REVIEW_LIMITS = Object.freeze({
  TITLE_MAX: 120,
  BODY_MIN: 10,
  BODY_MAX: 2000,
});

const productReviewSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: { validator: Number.isInteger, message: 'Rating must be a whole number of stars' },
    },
    title: { type: String, trim: true, maxlength: REVIEW_LIMITS.TITLE_MAX, default: null },
    body: {
      type: String,
      required: true,
      trim: true,
      minlength: REVIEW_LIMITS.BODY_MIN,
      maxlength: REVIEW_LIMITS.BODY_MAX,
    },

    authorName: { type: String, required: true, trim: true, maxlength: 120 },
    verifiedPurchase: { type: Boolean, default: false },
  },
  { timestamps: true },
);

/** One review per customer per product — a second is an edit, not a vote. */
productReviewSchema.index(
  { product: 1, user: 1 },
  { unique: true, name: 'one_review_per_customer_per_product' },
);
/** A product's reviews, newest first, and its summary aggregation. */
productReviewSchema.index({ product: 1, createdAt: -1 }, { name: 'product_reviews_recent' });

/** What anyone may see. No user id, no email. */
productReviewSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    rating: this.rating,
    title: this.title,
    body: this.body,
    authorName: this.authorName,
    verifiedPurchase: this.verifiedPurchase,
    createdAt: this.createdAt,
  };
};

const ProductReview =
  mongoose.models.ProductReview ?? mongoose.model('ProductReview', productReviewSchema);

export default ProductReview;
