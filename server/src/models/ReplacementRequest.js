import mongoose from 'mongoose';
import {
  REPLACEMENT_ACTIVE_STATUSES,
  REPLACEMENT_REASON_VALUES,
  REPLACEMENT_STATUS,
  REPLACEMENT_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  REPLACEMENT REQUEST — a retail customer asks the seller to replace one
 *  delivered order line, inside the 7-day window.
 * ==========================================================================
 *
 * RETAIL ONLY. Wholesale (B2B) orders keep their dispute process.
 *
 * ONE REQUEST PER ORDER LINE, EVER. The unique index on `{ order, item }` is
 * the guarantee: a double-clicked "Request replacement" makes one request, and
 * a line whose request was decided (rejected or completed) cannot be asked
 * again. It is deliberately NOT partial — unlike disputes, a closed request
 * does not make room for a new one.
 *
 * IT MOVES NO MONEY AND DOES NOT TOUCH THE ORDER. The order's status is never
 * changed by a replacement request. The only financial effect is indirect:
 * while a request is ACTIVE, `settlement.service.releaseDueEntries` keeps the
 * seller's held earnings for that order held.
 *
 * EVIDENCE IS PRIVATE. Photos live in an always-private storage folder and are
 * stored as `publicId` only — never a URL. A short-lived signed URL is minted
 * per request, after the caller has been shown to be a party to it.
 *
 * SNAPSHOTS. The order number, the product's name, SKU and image, the delivery
 * time and the window's end are copied in when the request is made, so the
 * request still reads correctly whatever later happens to the order or the
 * listing.
 */

const { Schema } = mongoose;

export const REPLACEMENT_ACTOR_TYPES = Object.freeze(['CUSTOMER', 'SELLER', 'ADMIN']);

const evidenceSchema = new Schema(
  {
    /** Private storage handle. NOT a URL. */
    publicId: { type: String, required: true, trim: true, maxlength: 300 },
    resourceType: { type: String, trim: true, default: 'image' },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: REPLACEMENT_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: REPLACEMENT_ACTOR_TYPES, required: true },
    /** Optional message to the other party (e.g. how to hand the product back). */
    note: { type: String, trim: true, maxlength: 1000, default: null },
    /** Required when the move is to REJECTED. */
    reason: { type: String, trim: true, maxlength: 1000, default: null },
  },
  { _id: false },
);

const replacementRequestSchema = new Schema(
  {
    requestNumber: { type: String, required: true, unique: true, trim: true },

    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true, trim: true },
    /** The order line's own `_id` (Order.items[]._id). */
    item: { type: Schema.Types.ObjectId, required: true },
    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** The seller who owes the line — `items[].seller` on the order. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    product: {
      id: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
      name: { type: String, required: true, trim: true },
      sku: { type: String, default: null, trim: true },
      image: { type: String, default: null },
    },

    quantity: { type: Number, required: true, min: 1 },
    reason: { type: String, enum: REPLACEMENT_REASON_VALUES, required: true },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    evidence: { type: [evidenceSchema], default: [] },

    status: {
      type: String,
      enum: REPLACEMENT_STATUS_VALUES,
      default: REPLACEMENT_STATUS.REQUESTED,
    },
    statusHistory: { type: [statusEventSchema], default: [] },
    /** The reason given for the most recent rejection; cleared if reopened. */
    rejectionReason: { type: String, trim: true, maxlength: 1000, default: null },

    /** Copied from the order at creation. The server's own values, never a client's. */
    deliveredAt: { type: Date, required: true },
    windowEndsAt: { type: Date, required: true },

    /** Set when the request reaches REJECTED or COMPLETED; cleared if reopened. */
    closedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/**
 * ONE REQUEST PER ORDER LINE, EVER. Not partial — see the header.
 */
replacementRequestSchema.index(
  { order: 1, item: 1 },
  { unique: true, name: 'one_replacement_per_order_item' },
);
/** The customer's own list, newest first. */
replacementRequestSchema.index({ buyer: 1, createdAt: -1 });
/** The seller desk, filtered and unfiltered. */
replacementRequestSchema.index({ seller: 1, status: 1, createdAt: -1 });
replacementRequestSchema.index(
  { seller: 1, createdAt: -1 },
  { name: 'seller_replacements_recent' },
);
/** The admin queue, filtered and unfiltered. */
replacementRequestSchema.index({ status: 1, createdAt: -1 });
replacementRequestSchema.index({ createdAt: -1 }, { name: 'replacements_recent' });

replacementRequestSchema.statics.ACTIVE = REPLACEMENT_ACTIVE_STATUSES;
replacementRequestSchema.statics.TERMINAL = Object.freeze([
  REPLACEMENT_STATUS.REJECTED,
  REPLACEMENT_STATUS.COMPLETED,
]);

const ReplacementRequest =
  mongoose.models.ReplacementRequest ??
  mongoose.model('ReplacementRequest', replacementRequestSchema);

export default ReplacementRequest;
