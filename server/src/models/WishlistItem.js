import mongoose from 'mongoose';

/**
 * One saved product per document. Person 1 (demand side).
 *
 * A row per item rather than an array on User or a single Wishlist document:
 *
 *   - "Is this product already saved?" is the query the product page runs on
 *     every render, and it is a single indexed lookup here rather than a scan
 *     of an embedded array.
 *   - Add and remove are one insert and one delete, with the unique index
 *     making a double-add impossible even under a double-click or a retry.
 *   - A wishlist is unbounded in a way a cart is not; an ever-growing embedded
 *     array on a hot document is the shape that eventually needs rescuing.
 *
 * Like the cart, this stores a REFERENCE and nothing else — no name, no image,
 * no price. Product data is joined live through productService at read time, so
 * a saved item always shows its current price and disappears from view if the
 * seller unpublishes it.
 */

const { Schema } = mongoose;

const wishlistItemSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    /** Optional note a shopper leaves for themselves. */
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true },
);

// A product is saved once or not at all. The unique index is what makes a
// double-tap on "Save" idempotent rather than a duplicate row.
wishlistItemSchema.index(
  { user: 1, product: 1 },
  { unique: true, name: 'one_wishlist_entry_per_product' },
);

// The wishlist page: a user's saved items, newest first.
wishlistItemSchema.index({ user: 1, createdAt: -1 });

const WishlistItem =
  mongoose.models.WishlistItem ?? mongoose.model('WishlistItem', wishlistItemSchema);

export default WishlistItem;
