import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';

/**
 * ==========================================================================
 *  CHECKOUT GROUP — one checkout that spans several sellers
 * ==========================================================================
 *
 * A retail order holds ONE seller's goods (domain/singleSellerOrder.js). That
 * rule is what lets every seller act on their own order — ship it, cancel it,
 * refund it, invoice it, be settled for it — without moving anybody else's.
 *
 * So a cart with goods from several sellers is NOT turned into one order. It
 * becomes one ORDER PER SELLER, exactly like the order a single-seller cart
 * makes, and this record ties them together:
 *
 *   - the customer sees one checkout, pays ONCE, and tracks every seller's
 *     part from one page;
 *   - each seller sees their own order and nothing else — no sibling, no
 *     total, no other seller's name (Order.toSellerJSON never mentions it);
 *   - every money path (payment, refund, settlement, invoice) keeps working
 *     per order, because each child is an ordinary single-seller order.
 *
 * WHAT THIS RECORD IS NOT
 * -----------------------
 * Not a status holder. Its state is DERIVED from its orders every time it is
 * read (services/checkout.service.js), so it can never disagree with them.
 * Not money: the totals here are the sum of the child orders' totals, kept
 * for display and for the one payment the customer is asked for. The orders
 * remain the record of what was charged.
 *
 * A single-seller cart still makes a plain order with no group, exactly as
 * before.
 */

const { Schema } = mongoose;

const checkoutGroupSchema = new Schema(
  {
    /** Human-readable, unique, safe to quote to support. CHK-… */
    checkoutNumber: { type: String, required: true, trim: true },

    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    channel: { type: String, enum: ['B2C'], default: 'B2C' },

    /** The child orders, one per seller, in the order the sellers first appear in the cart. */
    orders: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Order', required: true }],
      validate: {
        validator: (orders) => Array.isArray(orders) && orders.length >= 2,
        message: 'A checkout group ties together at least two orders',
      },
    },
    /** The seller behind each order, same order as `orders`. */
    sellers: [{ type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true }],

    /** The sum of the child orders' totals at placement. Integer paise. */
    totals: {
      subtotal: moneyField({ required: true }),
      taxTotal: moneyField({ required: true }),
      deliveryTotal: moneyField({ required: true, default: 0 }),
      discountTotal: moneyField({ required: true, default: 0 }),
      grandTotal: moneyField({ required: true }),
    },
    currency: { type: String, default: 'INR' },

    placedAt: { type: Date, default: Date.now },
  },
  { timestamps: true, strict: 'throw' },
);

checkoutGroupSchema.index({ checkoutNumber: 1 }, { unique: true, name: 'unique_checkout_number' });
// The customer's own checkouts, newest first.
checkoutGroupSchema.index({ user: 1, createdAt: -1 }, { name: 'customer_checkouts_recent' });

/**
 * The buyer's view. Seller ids are not in it: the storefront shows sellers as
 * "Seller 1, 2, …", and each order carries its own `checkout.sellerIndex`.
 */
checkoutGroupSchema.methods.toCustomerJSON = function toCustomerJSON() {
  return {
    id: this._id.toString(),
    checkoutNumber: this.checkoutNumber,
    channel: this.channel,
    orderIds: this.orders.map((id) => id.toString()),
    sellerCount: this.orders.length,
    totals: {
      subtotal: this.totals.subtotal,
      taxTotal: this.totals.taxTotal,
      deliveryTotal: this.totals.deliveryTotal,
      discountTotal: this.totals.discountTotal,
      grandTotal: this.totals.grandTotal,
    },
    currency: this.currency,
    placedAt: this.placedAt,
    createdAt: this.createdAt,
  };
};

const CheckoutGroup =
  mongoose.models.CheckoutGroup ?? mongoose.model('CheckoutGroup', checkoutGroupSchema);

export default CheckoutGroup;
