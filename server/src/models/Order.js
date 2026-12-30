import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  ORDER_STATUS,
  ORDER_STATUS_VALUES,
  PAYMENT_STATUS,
  PAYMENT_STATUS_VALUES,
  PAYMENT_METHOD_VALUES,
} from '../constants/status.js';

/**
 * A placed order. Person 1 owns the model and the core service — the BUYER
 * creates it, so under the authoritative CREATE-action rule it is theirs
 * (docs/MODULE_OWNERSHIP.md). Person 2 mounts fulfilment, shipping, refund and
 * admin endpoints ON TOP of the same model and the same core service.
 *
 * ONE ORDER MODEL, CHANNEL-DISCRIMINATED
 * --------------------------------------
 * `channel` is B2C today and will carry B2B tomorrow. A separate `B2BOrder`
 * collection would be the duplicate the ownership rule forbids — one model, one
 * core service, endpoints split by audience. Cart is built the same way.
 *
 * EVERYTHING COMMERCIAL IS A SNAPSHOT
 * -----------------------------------
 * A cart references a product and reprices live. An order must NOT: it is a
 * record of a transaction that happened, at prices that were agreed, to an
 * address that was given.
 *
 *   - Line prices are copied in at placement. A seller repricing tomorrow, or
 *     unpublishing the product entirely, cannot alter what was charged.
 *   - The address is copied in. Editing a saved address later must never
 *     rewrite where last month's parcel was sent — which is exactly why
 *     Address is soft-deleted rather than removed.
 *   - Tax rate is copied per line, not just the computed amount, so an invoice
 *     can be reconstructed and audited years later.
 *
 * This is the one place in the system where duplicating product data is
 * correct rather than wasteful.
 */

const { Schema } = mongoose;

/** An address exactly as it was at placement. Plain values, no references. */
const addressSnapshotSchema = new Schema(
  {
    recipientName: { type: String, required: true },
    recipientPhone: { type: String, required: true },
    line1: { type: String, required: true },
    line2: { type: String, default: null },
    landmark: { type: String, default: null },
    city: { type: String, required: true },
    state: { type: String, required: true },
    country: { type: String, default: 'India' },
    pincode: { type: String, required: true },
    /** Kept for support lookups; the snapshot above is authoritative. */
    sourceAddressId: { type: Schema.Types.ObjectId, ref: 'Address', default: null },
  },
  { _id: false },
);

const orderItemSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    /** Which seller owes this line. Person 2's fulfilment reads this. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    // --- snapshot of the product as sold ---
    name: { type: String, required: true },
    sku: { type: String, required: true },
    brand: { type: String, default: null },
    image: { type: String, default: null },
    unit: { type: String, default: null },
    /** The product's warranty at the moment of sale, or null when it had none. */
    warranty: {
      type: new Schema(
        {
          months: { type: Number, min: 1, max: 600 },
          provider: { type: String, default: null },
          coverage: { type: String, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    quantity: { type: Number, required: true, min: 1 },

    // --- snapshot of the money, all integer minor units ---
    unitPrice: moneyField({ required: true }),
    mrp: moneyField(),
    lineSubtotal: moneyField({ required: true }),
    taxRateBasisPoints: { type: Number, required: true, min: 0, max: 10_000 },
    taxAmount: moneyField({ required: true }),
    lineTotal: moneyField({ required: true }),
  },
  { _id: true },
);

/**
 * Which multi-seller checkout this order is part of, copied in at placement.
 *
 * `null` for every order a single-seller cart makes, and for every wholesale
 * order. A snapshot, like the rest of an order: the number and the position
 * are what the customer saw when they paid, and never change afterwards.
 * models/CheckoutGroup.js explains why a mixed cart becomes one order per
 * seller rather than one shared order.
 */
const checkoutSnapshotSchema = new Schema(
  {
    group: { type: Schema.Types.ObjectId, ref: 'CheckoutGroup', required: true },
    number: { type: String, required: true, trim: true },
    /** This order's place among the checkout's sellers, from 1. */
    sellerIndex: { type: Number, required: true, min: 1 },
    sellerCount: { type: Number, required: true, min: 2 },
  },
  { _id: false },
);

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: ORDER_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    /** Human-readable, unique, safe to quote to support. */
    orderNumber: { type: String, required: true, unique: true, index: true },

    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    channel: { type: String, enum: ['B2C', 'B2B'], default: 'B2C', index: true },

    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items) => Array.isArray(items) && items.length > 0,
        message: 'An order must contain at least one item',
      },
    },

    /** Denormalised so a vendor can query "my orders" without unwinding items. */
    sellers: [{ type: Schema.Types.ObjectId, ref: 'SellerProfile', index: true }],

    /** The multi-seller checkout this order belongs to, or null. See checkoutSnapshotSchema. */
    checkout: { type: checkoutSnapshotSchema, default: null },

    shippingAddress: { type: addressSnapshotSchema, required: true },
    billingAddress: { type: addressSnapshotSchema, required: true },

    totals: {
      subtotal: moneyField({ required: true }),
      taxTotal: moneyField({ required: true }),
      deliveryTotal: moneyField({ required: true, default: 0 }),
      discountTotal: moneyField({ required: true, default: 0 }),
      grandTotal: moneyField({ required: true }),
    },
    /**
     * Each seller's delivery charge as priced at checkout; sums to
     * `totals.deliveryTotal`. Read by the Cashfree Easy Split plan, which pays
     * each seller their own delivery charge. Absent on orders placed before it
     * existed and on wholesale orders (one seller, who has the whole charge).
     */
    deliveryBySeller: {
      type: [
        new Schema(
          {
            seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
            amount: moneyField({ required: true }),
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    currency: { type: String, default: 'INR' },

    status: {
      type: String,
      enum: ORDER_STATUS_VALUES,
      default: ORDER_STATUS.PENDING,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    /**
     * Order-level view of payment. NOT the payment ledger — the Payment model
     * and gateway reconciliation are Person 2's. This is the order's own state,
     * which the order state machine reads.
     */
    paymentStatus: {
      type: String,
      enum: PAYMENT_STATUS_VALUES,
      default: PAYMENT_STATUS.PENDING,
      index: true,
    },
    payment: {
      /** Set by Person 2's payment service when a Payment record exists. */
      paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', default: null },
      provider: { type: String, default: null },
      reference: { type: String, default: null },
      verifiedAt: { type: Date, default: null },
      /**
       * How the buyer chose to pay, once they have. Written for cash on
       * delivery, which is decided on the order rather than on a gateway
       * attempt; online orders leave it null and their method stays on the
       * Payment record, exactly as before.
       */
      method: { type: String, enum: [...PAYMENT_METHOD_VALUES, null], default: null },
      /** Cash on delivery: when the cash was recorded as collected, and by whom. */
      collectedAt: { type: Date, default: null },
      collectedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      /**
       * Cash on delivery: who is holding the buyer's cash.
       *
       *   SELLER    the seller collected it and keeps it
       *   PLATFORM  the platform received it (recorded by an administrator)
       *
       * Settlement reads this: a seller already holding the sale proceeds must
       * not be credited them again, but still owes the platform its fee. Set
       * once, in the same transaction that marks the payment PAID.
       */
      cashHeldBy: { type: String, enum: ['SELLER', 'PLATFORM', null], default: null },
    },

    /**
     * FALSE until Person 2's inventoryService has actually held the stock.
     * An order may exist without a reservation — it cannot be CONFIRMED without
     * one. See the integration seam in services/order.service.js.
     */
    stockReserved: { type: Boolean, default: false },
    reservationId: { type: Schema.Types.ObjectId, ref: 'InventoryReservation', default: null },

    /**
     * B2B COMMERCIAL SNAPSHOT (Phase F).
     *
     * Present only when `channel === 'B2B'`. This is what makes one Order model
     * serve both channels rather than a second B2BOrder collection: a wholesale
     * order is a retail order plus the terms that were negotiated to reach it.
     *
     * Every field here is COPIED at conversion and never re-derived. The
     * quotation it came from is immutable by then, but that is not the reason -
     * the reason is that an order must remain a faithful record of what was
     * agreed even if the quotation, the product or the seller's terms change
     * afterwards. Same principle as the line prices and the address above.
     *
     * `quotation` carries a UNIQUE index (partial, since B2C orders have none).
     * That is the structural guarantee behind idempotent conversion: an accepted
     * quotation submitted twice cannot produce two orders, because the second
     * insert is refused by the database rather than by a check someone has to
     * remember to write.
     */
    b2b: {
      quotation: { type: Schema.Types.ObjectId, ref: 'Quotation', default: null },
      quotationVersion: { type: Schema.Types.ObjectId, ref: 'QuotationVersion', default: null },
      quotationNumber: { type: String, default: null, trim: true },
      rfq: { type: Schema.Types.ObjectId, ref: 'RFQ', default: null },
      rfqNumber: { type: String, default: null, trim: true },
      /** Agreed terms, as text, exactly as they read at acceptance. */
      deliveryTerms: { type: String, default: null, trim: true, maxlength: 2000 },
      deliveryDays: { type: Number, default: null, min: 0 },
      paymentTerms: { type: String, default: null, trim: true, maxlength: 2000 },
      advancePercentBasisPoints: { type: Number, default: 0, min: 0, max: 10_000 },
      packaging: { type: String, default: null, trim: true, maxlength: 2000 },
      warranty: { type: String, default: null, trim: true, maxlength: 2000 },
      acceptedAt: { type: Date, default: null },
    },

    /**
     * FULFILMENT SUMMARY (Phase G).
     *
     * A denormalised roll-up of the `Shipment` collection, so an order list can
     * render "2 shipments, dispatched Tuesday" without a join per row. The
     * shipments themselves are the record; these fields are a cache and are
     * only ever written by `fulfillment.service.js`.
     *
     * `shipmentCount` is what makes duplicate-dispatch visible at a glance; the
     * unique index on `Shipment.idempotencyKey` is what prevents it.
     */
    fulfillment: {
      shipmentCount: { type: Number, default: 0, min: 0 },
      processingAt: { type: Date, default: null },
      readyAt: { type: Date, default: null },
      shippedAt: { type: Date, default: null },
      deliveredAt: { type: Date, default: null },
      /** Who confirmed delivery: the buyer, or the seller marking it. */
      deliveryConfirmedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      /** The supplier's own working note. Never shown to the buyer. */
      sellerNote: { type: String, trim: true, maxlength: 1000, default: null },
    },

    /**
     * DISPUTE (Phase G). A reference plus a summary status, so the order list
     * can flag a disputed order without joining. The Dispute collection holds
     * the case itself.
     */
    dispute: { type: Schema.Types.ObjectId, ref: 'Dispute', default: null },
    /**
     * Where the order was before a dispute froze it. A rejected dispute puts it
     * back here rather than guessing a plausible state.
     */
    statusBeforeDispute: { type: String, default: null },

    /**
     * REFUND SUMMARY (Phase G). Mirrors what `Payment.refundedAmount` already
     * knows, so an order screen can say "₹4,000 refunded" without loading the
     * payment. The Payment record remains authoritative; this is a cache and
     * `paymentService` is still the only thing that moves money.
     */
    refundedAmount: moneyField({ required: true, default: 0 }),
    refundRequestedAt: { type: Date, default: null },
    refundReason: { type: String, trim: true, maxlength: 500, default: null },

    placedAt: { type: Date, default: Date.now },
    cancelledAt: { type: Date, default: null },
    cancellationReason: { type: String, trim: true, maxlength: 500, default: null },
    customerNote: { type: String, trim: true, maxlength: 1000, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// The customer's order history.
orderSchema.index({ user: 1, createdAt: -1 });
// A vendor's queue, and admin filtering (Person 2's endpoints, same model).
orderSchema.index({ sellers: 1, status: 1, createdAt: -1 });
orderSchema.index({ status: 1, paymentStatus: 1, createdAt: -1 });
/**
 * ONE ORDER PER ACCEPTED QUOTATION (Phase F).
 *
 * Partial, so the null on every B2C order does not collide with every other
 * null. This is the backstop under `convertQuotationToOrder`: even if two
 * requests somehow pass the application-level guard simultaneously, only one
 * insert survives.
 */
orderSchema.index(
  { 'b2b.quotation': 1 },
  {
    unique: true,
    name: 'one_order_per_quotation',
    partialFilterExpression: { 'b2b.quotation': { $type: 'objectId' } },
  },
);
// The buyer's B2B order list, and the seller's B2B queue.
orderSchema.index({ user: 1, channel: 1, createdAt: -1 });
// Phase G: the supplier's fulfilment queue, filtered by channel and state.
orderSchema.index({ sellers: 1, channel: 1, status: 1, createdAt: -1 });

orderSchema.virtual('itemCount').get(function itemCount() {
  return this.items.length;
});

orderSchema.virtual('totalQuantity').get(function totalQuantity() {
  return this.items.reduce((sum, item) => sum + item.quantity, 0);
});

/** The shape sent to a customer. Never returns the raw document. */
orderSchema.methods.toCustomerJSON = function toCustomerJSON() {
  return {
    id: this._id.toString(),
    orderNumber: this.orderNumber,
    channel: this.channel,
    status: this.status,
    paymentStatus: this.paymentStatus,
    /**
     * The buyer's own payment facts: which method, and for cash on delivery
     * whether the cash is still due. No provider ids, references or keys.
     */
    payment: {
      method: this.payment?.method ?? null,
      collectedAt: this.payment?.collectedAt ?? null,
    },
    placedAt: this.placedAt,
    cancelledAt: this.cancelledAt,
    cancellationReason: this.cancellationReason,
    customerNote: this.customerNote,
    currency: this.currency,
    /**
     * The checkout this order was paid for with, when the cart spanned several
     * sellers: `{ id, number, sellerIndex, sellerCount }`. Null otherwise. The
     * customer's own fact, so it is here — and deliberately NOT in
     * `toSellerJSON`, which says nothing about other sellers.
     */
    checkout: this.checkout?.group
      ? {
          id: this.checkout.group.toString(),
          number: this.checkout.number,
          sellerIndex: this.checkout.sellerIndex,
          sellerCount: this.checkout.sellerCount,
        }
      : null,
    totals: {
      subtotal: this.totals.subtotal,
      taxTotal: this.totals.taxTotal,
      deliveryTotal: this.totals.deliveryTotal,
      discountTotal: this.totals.discountTotal,
      grandTotal: this.totals.grandTotal,
    },
    shippingAddress: this.shippingAddress,
    billingAddress: this.billingAddress,
    items: this.items.map((item) => ({
      id: item._id.toString(),
      productId: item.product.toString(),
      name: item.name,
      sku: item.sku,
      brand: item.brand,
      image: item.image,
      unit: item.unit,
      warranty: item.warranty?.months ? item.warranty : null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      mrp: item.mrp,
      lineSubtotal: item.lineSubtotal,
      taxRateBasisPoints: item.taxRateBasisPoints,
      taxAmount: item.taxAmount,
      lineTotal: item.lineTotal,
    })),
    itemCount: this.items.length,
    totalQuantity: this.totalQuantity,
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: event.note,
    })),
    // Deliberately exposed: a customer should be able to see that their order
    // is not yet holding stock rather than discover it at fulfilment.
    stockReserved: this.stockReserved,

    // Phase G. `sellerNote` is deliberately absent — it is the supplier's own
    // working note, not a message to the customer.
    fulfillment: {
      shipmentCount: this.fulfillment?.shipmentCount ?? 0,
      processingAt: this.fulfillment?.processingAt ?? null,
      readyAt: this.fulfillment?.readyAt ?? null,
      shippedAt: this.fulfillment?.shippedAt ?? null,
      deliveredAt: this.fulfillment?.deliveredAt ?? null,
    },
    disputeId: this.dispute?.toString() ?? null,
    refundedAmount: this.refundedAmount ?? 0,
    refundRequestedAt: this.refundRequestedAt ?? null,
    refundReason: this.refundReason ?? null,

    // Present only on a wholesale order. `null` rather than an empty object so
    // a client can branch on it without inspecting every field.
    b2b:
      this.channel === 'B2B' && this.b2b?.quotation
        ? {
            quotationId: this.b2b.quotation.toString(),
            quotationNumber: this.b2b.quotationNumber,
            rfqId: this.b2b.rfq?.toString() ?? null,
            rfqNumber: this.b2b.rfqNumber,
            deliveryTerms: this.b2b.deliveryTerms,
            deliveryDays: this.b2b.deliveryDays,
            paymentTerms: this.b2b.paymentTerms,
            advancePercentBasisPoints: this.b2b.advancePercentBasisPoints,
            packaging: this.b2b.packaging,
            warranty: this.b2b.warranty,
            acceptedAt: this.b2b.acceptedAt,
          }
        : null,
  };
};

/**
 * The view ONE SELLER may have of an order — an ALLOW-LIST (Security Fix 4).
 *
 * An order can carry lines from several sellers (`sellers[]`; every item names
 * the seller that owes it). This used to be `toCustomerJSON()` with the items
 * filtered, so on a shared basket each seller still received the ORDER's
 * totals (and so, by subtraction, the other sellers' sales), the whole status
 * timeline with its notes, the refund reason and the dispute id.
 *
 * Now every field is chosen here, on purpose:
 *
 *   - always: the order's identity and status, the payment method (a COD line
 *     must be collectable), the delivery and billing address, the buyer's note,
 *     the consignment timestamps, and THIS seller's lines with their sums;
 *   - only on a single-seller order — every wholesale order and nearly every
 *     retail one — the order-wide figures and history, because there they are
 *     entirely this seller's own: `totals`, timeline notes, refund details,
 *     the dispute id, the wholesale terms. Nothing a seller sees there changes;
 *   - on a shared order, `totals` is this seller's own lines (delivery and
 *     discount are not apportioned here, so they are null), the timeline is
 *     statuses and times without notes, and refund and dispute fields are null.
 *
 * A field added to the schema tomorrow does not appear here until somebody
 * decides it should.
 */
orderSchema.methods.toSellerJSON = function toSellerJSON(sellerId) {
  const owns = (item) => String(item.seller) === String(sellerId);
  const mine = this.items.filter(owns);
  const shared = (this.sellers?.length ?? 0) > 1;

  const sum = (key) => mine.reduce((total, item) => total + (item[key] ?? 0), 0);
  const sellerTotals = {
    subtotal: sum('lineSubtotal'),
    taxTotal: sum('taxAmount'),
    lineTotal: sum('lineTotal'),
  };

  const totals = shared
    ? {
        scope: 'SELLER',
        subtotal: sellerTotals.subtotal,
        taxTotal: sellerTotals.taxTotal,
        deliveryTotal: null,
        discountTotal: null,
        grandTotal: sellerTotals.lineTotal,
      }
    : {
        scope: 'ORDER',
        subtotal: this.totals.subtotal,
        taxTotal: this.totals.taxTotal,
        deliveryTotal: this.totals.deliveryTotal,
        discountTotal: this.totals.discountTotal,
        grandTotal: this.totals.grandTotal,
      };

  return {
    id: this._id.toString(),
    orderNumber: this.orderNumber,
    channel: this.channel,
    status: this.status,
    paymentStatus: this.paymentStatus,
    payment: {
      method: this.payment?.method ?? null,
      collectedAt: this.payment?.collectedAt ?? null,
    },
    placedAt: this.placedAt,
    cancelledAt: this.cancelledAt,
    cancellationReason: this.cancellationReason,
    customerNote: this.customerNote,
    currency: this.currency,
    totals,
    sellerTotals,
    // What the seller needs to deliver and to invoice.
    shippingAddress: this.shippingAddress,
    billingAddress: this.billingAddress,
    items: mine.map((item) => ({
      id: item._id.toString(),
      productId: item.product.toString(),
      name: item.name,
      sku: item.sku,
      brand: item.brand,
      image: item.image,
      unit: item.unit,
      warranty: item.warranty?.months ? item.warranty : null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      mrp: item.mrp,
      lineSubtotal: item.lineSubtotal,
      taxRateBasisPoints: item.taxRateBasisPoints,
      taxAmount: item.taxAmount,
      lineTotal: item.lineTotal,
    })),
    itemCount: mine.length,
    totalQuantity: mine.reduce((total, item) => total + item.quantity, 0),
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: shared ? null : event.note,
    })),
    stockReserved: this.stockReserved,
    fulfillment: {
      shipmentCount: this.fulfillment?.shipmentCount ?? 0,
      processingAt: this.fulfillment?.processingAt ?? null,
      readyAt: this.fulfillment?.readyAt ?? null,
      shippedAt: this.fulfillment?.shippedAt ?? null,
      deliveredAt: this.fulfillment?.deliveredAt ?? null,
    },
    disputeId: shared ? null : (this.dispute?.toString() ?? null),
    refundedAmount: shared ? null : (this.refundedAmount ?? 0),
    refundRequestedAt: shared ? null : (this.refundRequestedAt ?? null),
    refundReason: shared ? null : (this.refundReason ?? null),
    b2b:
      !shared && this.channel === 'B2B' && this.b2b?.quotation
        ? {
            quotationId: this.b2b.quotation.toString(),
            quotationNumber: this.b2b.quotationNumber,
            rfqId: this.b2b.rfq?.toString() ?? null,
            rfqNumber: this.b2b.rfqNumber,
            deliveryTerms: this.b2b.deliveryTerms,
            deliveryDays: this.b2b.deliveryDays,
            paymentTerms: this.b2b.paymentTerms,
            advancePercentBasisPoints: this.b2b.advancePercentBasisPoints,
            packaging: this.b2b.packaging,
            warranty: this.b2b.warranty,
            acceptedAt: this.b2b.acceptedAt,
          }
        : null,
    /** Whether other sellers are on this order — not who they are. */
    sharedWithOtherSellers: shared,
  };
};

/**
 * The administrative view (Phase J).
 *
 * The customer's shape PLUS the operational handles a console needs: who the
 * buyer is, which sellers are on it, the reservation the stock is held under,
 * and the payment status history. Built by EXTENDING `toCustomerJSON()` rather
 * than by returning the document, so a field added to the schema tomorrow does
 * not silently appear on an admin response nobody reviewed.
 *
 * Note what is still absent: no payment gateway identifiers (those live on
 * Payment and have their own `toAdminJSON`), and no raw address document beyond
 * what the customer already sees on their own order.
 */
orderSchema.methods.toAdminJSON = function toAdminJSON() {
  const customerView = this.toCustomerJSON();
  return {
    ...customerView,
    // Cash on delivery: who holds the cash — how the sale settles. An
    // operator's fact, so it is here and not in the buyer's own view.
    payment: { ...customerView.payment, cashHeldBy: this.payment?.cashHeldBy ?? null },
    userId: this.user?.toString?.() ?? String(this.user),
    sellerIds: (this.sellers ?? []).map((id) => id.toString()),
    reservationId: this.reservationId?.toString?.() ?? null,
    // The seller's own working note IS visible to an administrator — it is
    // frequently the explanation for why an order stalled, and an operator
    // investigating a complaint needs it. It stays absent from the customer's
    // shape, which is a different question.
    sellerNote: this.fulfillment?.sellerNote ?? null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};


/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * The vendor order list with no status filter — the tab that opens by default.
 * SORT -> FETCH -> IXSCAN(sellers_1)  =>  LIMIT -> FETCH -> IXSCAN
 */
orderSchema.index({ sellers: 1, createdAt: -1 }, { name: 'seller_orders_recent' });

/**
 * The admin order list with no filter at all, which was a COLLSCAN plus a sort
 * over every order the platform has ever taken.
 */
orderSchema.index({ createdAt: -1 }, { name: 'orders_recent' });
/**
 * The orders of one multi-seller checkout (admin "orders of this checkout").
 * Partial: only orders placed as part of a checkout carry a group, so the
 * index holds none of the single-seller orders. Built by migration 041.
 */
orderSchema.index(
  { 'checkout.group': 1 },
  { name: 'checkout_group_orders', partialFilterExpression: { 'checkout.group': { $type: 'objectId' } } },
);

const Order = mongoose.models.Order ?? mongoose.model('Order', orderSchema);

export default Order;
