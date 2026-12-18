import mongoose from 'mongoose';
import { SHIPMENT_STATUS, SHIPMENT_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  SHIPMENT — one consignment against one order. Person 2 owns it.
 * ==========================================================================
 *
 * The SELLER creates it, so under the authoritative CREATE-action rule the
 * model and service are theirs. Person 1's buyer tracking reads the same
 * collection through its own scoped endpoints (docs/MODULE_OWNERSHIP.md).
 *
 * WHY THIS IS NOT A BLOCK OF FIELDS ON `Order`
 * --------------------------------------------
 * A wholesale order routinely ships in parts: 500 units now, 500 when the next
 * batch is made. Carrier, tracking reference and dispatch date belong to a
 * CONSIGNMENT, not to an order, and flattening them onto the order would force
 * either one shipment per order forever, or an unbounded array inside the order
 * document that every order read then pays for.
 *
 * The order keeps a small summary (`fulfillment.shipmentCount`, `shippedAt`)
 * so a list view needs no join. This collection is the detail behind it.
 *
 * MANUAL BY DEFAULT, PARTNER-BOOKED WHEN THE SELLER HAS ONE
 * ---------------------------------------------------------
 * A shipment booked through the seller's delivery partner
 * (`services/shipping/shipmentBooking.service.js`) records which partner and
 * the partner's own shipment id in `deliveryPartner`, and its tracking
 * reference is the AWB the partner returned. No live partner adapter exists
 * yet (`services/shipping/providers.js`), so in practice every shipment today
 * is still manual, and what follows describes those.
 *
 * `carrier` and `trackingReference` on a manual shipment are recorded exactly
 * as the seller typed them, and `trackingUrl` is a link the seller may supply. Nothing here calls a
 * logistics API, nothing polls for status, and no status here was reported by a
 * carrier — every transition below was made by a person. A field named
 * `trackingReference` that looked live but was hand-typed would be worse than
 * one that is plainly manual, so the tracking events carry `source: 'MANUAL'`
 * and the UI says so.
 *
 * IDEMPOTENCY
 * -----------
 * `idempotencyKey` is unique per order. A double-clicked "Create shipment", or
 * a retry after a dropped response, resolves to the SAME consignment rather
 * than dispatching the same pallet twice on paper.
 */

const { Schema } = mongoose;

/**
 * A point on the journey. Append-only in practice: the service pushes, nothing
 * edits. This is the audit trail G6 asks for, and it is the only place a
 * shipment's history lives.
 */
const trackingEventSchema = new Schema(
  {
    status: { type: String, enum: SHIPMENT_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    location: { type: String, trim: true, maxlength: 200, default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /**
     * How this event arrived. 'MANUAL' is the only value Phase G produces —
     * there is no carrier integration. A future integration adds 'CARRIER'
     * without changing what the existing rows mean.
     */
    source: { type: String, enum: ['MANUAL', 'CARRIER'], default: 'MANUAL' },
  },
  { _id: true },
);

/** Which order lines, and how many of each, are in this consignment. */
const shipmentLineSchema = new Schema(
  {
    /** The `_id` of the order item, so a partial shipment is unambiguous. */
    orderItem: { type: Schema.Types.ObjectId, required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    sku: { type: String, required: true, trim: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const shipmentSchema = new Schema(
  {
    shipmentNumber: { type: String, required: true, unique: true, trim: true },

    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },
    /** Denormalised so a buyer's tracking query needs no join through Order. */
    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },

    lines: {
      type: [shipmentLineSchema],
      required: true,
      validate: {
        validator: (lines) => Array.isArray(lines) && lines.length > 0,
        message: 'A shipment needs at least one line',
      },
    },

    status: {
      type: String,
      enum: SHIPMENT_STATUS_VALUES,
      default: SHIPMENT_STATUS.PENDING,
      index: true,
    },

    /** Exactly as the seller typed it. See the header — nothing validates it. */
    carrier: { type: String, trim: true, maxlength: 120, default: null },
    trackingReference: { type: String, trim: true, maxlength: 120, default: null },
    trackingUrl: { type: String, trim: true, maxlength: 500, default: null },

    packageCount: { type: Number, min: 1, default: null },
    weightGrams: { type: Number, min: 0, default: null },

    events: { type: [trackingEventSchema], default: [] },

    dispatchedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    expectedDeliveryAt: { type: Date, default: null },

    deliveryNote: { type: String, trim: true, maxlength: 1000, default: null },
    sellerNote: { type: String, trim: true, maxlength: 1000, default: null },

    /**
     * Set only when the shipment was booked through the seller's delivery
     * partner; null for a manually recorded one. Never holds a credential.
     */
    deliveryPartner: {
      type: new Schema(
        {
          provider: { type: String, trim: true, maxlength: 40, required: true },
          providerShipmentId: { type: String, trim: true, maxlength: 120, default: null },
          providerOrderId: { type: String, trim: true, maxlength: 120, default: null },
          /** The courier the partner assigned (e.g. a Shiprocket courier). */
          courierName: { type: String, trim: true, maxlength: 120, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    /** Unique per order. The duplicate-dispatch guard. */
    idempotencyKey: { type: String, required: true, trim: true },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/** One consignment per key, per order. */
shipmentSchema.index(
  { order: 1, idempotencyKey: 1 },
  { unique: true, name: 'one_shipment_per_key' },
);
/** The buyer's tracking view and the seller's queue. */
shipmentSchema.index({ order: 1, createdAt: 1 });
shipmentSchema.index({ seller: 1, status: 1, createdAt: -1 });
shipmentSchema.index({ buyer: 1, createdAt: -1 });

/** States after which a consignment is no longer moving. */
shipmentSchema.statics.TERMINAL = Object.freeze([
  SHIPMENT_STATUS.DELIVERED,
  SHIPMENT_STATUS.FAILED,
  SHIPMENT_STATUS.RETURNED,
]);

shipmentSchema.virtual('isDispatched').get(function isDispatched() {
  return this.dispatchedAt !== null;
});

/**
 * The shared view.
 *
 * Buyer and seller see the same consignment — that is the point of a tracking
 * reference. The only thing withheld from the buyer is `sellerNote`, which is
 * the supplier's own working note (which pallet, which loader), not a message
 * to the customer.
 */
function baseJSON(doc) {
  return {
    id: doc._id.toString(),
    shipmentNumber: doc.shipmentNumber,
    orderId: doc.order?.toString?.() ?? String(doc.order),
    status: doc.status,
    carrier: doc.carrier,
    trackingReference: doc.trackingReference,
    trackingUrl: doc.trackingUrl,
    packageCount: doc.packageCount,
    weightGrams: doc.weightGrams,
    lines: doc.lines.map((line) => ({
      orderItemId: line.orderItem.toString(),
      productId: line.product.toString(),
      name: line.name,
      sku: line.sku,
      quantity: line.quantity,
    })),
    events: doc.events.map((event) => ({
      id: event._id.toString(),
      status: event.status,
      at: event.at,
      location: event.location,
      note: event.note,
      source: event.source,
    })),
    dispatchedAt: doc.dispatchedAt,
    deliveredAt: doc.deliveredAt,
    expectedDeliveryAt: doc.expectedDeliveryAt,
    deliveryNote: doc.deliveryNote,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

shipmentSchema.methods.toBuyerJSON = function toBuyerJSON() {
  return baseJSON(this);
};

shipmentSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    ...baseJSON(this),
    // No buyer account id: the delivery details are on the seller's own order.
    sellerNote: this.sellerNote,
    idempotencyKey: this.idempotencyKey,
    deliveryPartner: this.deliveryPartner
      ? {
          provider: this.deliveryPartner.provider,
          providerShipmentId: this.deliveryPartner.providerShipmentId,
          providerOrderId: this.deliveryPartner.providerOrderId ?? null,
          courierName: this.deliveryPartner.courierName ?? null,
        }
      : null,
  };
};

const Shipment = mongoose.models.Shipment ?? mongoose.model('Shipment', shipmentSchema);

export default Shipment;
