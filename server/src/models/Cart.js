import mongoose from 'mongoose';

/**
 * A customer's shopping cart. Person 1 (demand side).
 *
 * ONE CART PER USER, B2C ONLY
 * ---------------------------
 * `channel` is stamped on the cart and fixed to B2C for now. A B2B buyer's
 * bulk cart is a separate phase with different rules (MOQ, tier pricing,
 * quotation linkage), and the unique index below is on { user, channel } so
 * that cart can be added later without a migration or a second collection.
 *
 * WHAT A CART LINE STORES, AND WHAT IT DELIBERATELY DOES NOT
 * ----------------------------------------------------------
 * A line stores a product REFERENCE and a quantity. It does NOT store the name,
 * the image, or — most importantly — the price.
 *
 * Snapshotting the price into the cart would mean a shopper who added an item
 * last week pays last week's price, and a seller who corrects a pricing mistake
 * would still be held to the error. Cart prices are therefore resolved live,
 * server-side, through `productService.resolveUnitPrice()` on every read.
 *
 * The snapshot happens at ORDER time, not cart time — an order must record what
 * was actually charged. That belongs to the order module, not here.
 *
 * Items are EMBEDDED rather than a separate collection: a cart is read and
 * written as a whole, it is bounded (see MAX_CART_LINES in the service), and
 * embedding makes "add or increment this line" a single atomic update instead
 * of a read-modify-write across two collections.
 */

const { Schema } = mongoose;

export const cartItemSchema = new Schema(
  {
    product: {
      type: Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Quantity must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'Quantity must be a whole number',
      },
    },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const cartSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    /** Fixed to B2C in this phase; the index is ready for a future B2B cart. */
    channel: {
      type: String,
      enum: ['B2C'],
      default: 'B2C',
    },
    items: { type: [cartItemSchema], default: [] },
  },
  { timestamps: true },
);

// One cart per user per channel — enforced by the database, not by convention.
cartSchema.index({ user: 1, channel: 1 }, { unique: true, name: 'one_cart_per_user_channel' });

// Finding a specific line within a user's cart.
cartSchema.index({ user: 1, 'items.product': 1 });

cartSchema.virtual('lineCount').get(function lineCount() {
  return this.items.length;
});

cartSchema.virtual('totalQuantity').get(function totalQuantity() {
  return this.items.reduce((sum, item) => sum + item.quantity, 0);
});

const Cart = mongoose.models.Cart ?? mongoose.model('Cart', cartSchema);

export default Cart;
