import mongoose from 'mongoose';
import { QUOTE_STATUS, QUOTE_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  QUOTATION — the commercial thread between one buyer and one seller.
 * ==========================================================================
 *
 * Person 2 owns model and service: the SELLER issues the quote, so under the
 * authoritative CREATE-action rule this is theirs. Person 1 mounts the buyer's
 * view, compare, accept, reject and counter endpoints on top of the same core
 * service (docs/MODULE_OWNERSHIP.md).
 *
 * THIS DOCUMENT HOLDS NO PRICES
 * -----------------------------
 * Every price, quantity, total and term lives on a `QuotationVersion`. This is
 * the header: who is talking to whom, about which RFQ, what state the thread is
 * in, and which version is current. That split is what makes immutability
 * enforceable — the versions are append-only and refuse updates outright, while
 * the status on this document is allowed to move.
 *
 * If prices lived here they would have to be mutable to support revision, and
 * "the accepted quotation is immutable" would become a promise rather than a
 * property.
 *
 * ACCEPTANCE
 * ----------
 * `acceptedVersion` points at the exact version that was agreed. It is set once,
 * by a conditional update that also moves `status` to ACCEPTED, so two
 * concurrent acceptances resolve to one winner in the database rather than in
 * application code. Once set, nothing in the system reprices this thread —
 * `productService.resolveUnitPrice` is not consulted again for it.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: QUOTE_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: ['BUYER', 'SELLER', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const quotationSchema = new Schema(
  {
    quotationNumber: { type: String, required: true, unique: true, trim: true },

    rfq: { type: Schema.Types.ObjectId, ref: 'RFQ', required: true, index: true },
    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    status: {
      type: String,
      enum: QUOTE_STATUS_VALUES,
      default: QUOTE_STATUS.DRAFT,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    /** The latest version, whoever authored it. Never rewritten in place. */
    currentVersion: { type: Schema.Types.ObjectId, ref: 'QuotationVersion', default: null },
    /** Highest version number issued. Used to compute the next one. */
    versionCount: { type: Number, default: 0, min: 0 },

    /** Set exactly once, at acceptance. The agreed terms. */
    acceptedVersion: { type: Schema.Types.ObjectId, ref: 'QuotationVersion', default: null },
    acceptedAt: { type: Date, default: null },
    acceptedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    /**
     * The order this quotation became. Its presence is what makes conversion
     * idempotent at the application level; the unique index on
     * `Order.b2b.quotation` is the structural backstop underneath.
     */
    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    convertedAt: { type: Date, default: null },

    /** Copied from the current version so the list view needs no join. */
    validUntil: { type: Date, default: null },
    grandTotal: { type: Number, default: null, min: 0 },
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    /**
     * Set when the seller issues a FINAL. After this the buyer may accept or
     * reject, but neither side may counter again.
     */
    finalisedAt: { type: Date, default: null },

    submittedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    withdrawnAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// The buyer comparing everything they have received.
quotationSchema.index({ buyer: 1, status: 1, createdAt: -1 });
// The seller's own quotation list.
quotationSchema.index({ seller: 1, status: 1, createdAt: -1 });
// Every quotation against one RFQ — the compare view.
quotationSchema.index({ rfq: 1, createdAt: -1 });
// The expiry sweep.
quotationSchema.index({ status: 1, validUntil: 1 });

/** States in which the thread is over. Nothing may move it afterwards. */
quotationSchema.statics.TERMINAL = Object.freeze([
  QUOTE_STATUS.ACCEPTED,
  QUOTE_STATUS.REJECTED,
  QUOTE_STATUS.EXPIRED,
  QUOTE_STATUS.WITHDRAWN,
]);

/** States in which the buyer may act on it. */
quotationSchema.statics.LIVE = Object.freeze([
  QUOTE_STATUS.SUBMITTED,
  QUOTE_STATUS.VIEWED,
  QUOTE_STATUS.NEGOTIATING,
  QUOTE_STATUS.REVISED,
]);

quotationSchema.virtual('isTerminal').get(function isTerminal() {
  return quotationSchema.statics.TERMINAL.includes(this.status);
});

quotationSchema.virtual('isFinal').get(function isFinal() {
  return this.finalisedAt !== null;
});

/**
 * The shared shape. Both audiences see the same commercial facts — that is the
 * point of a quotation — and differ only in which counterparty id they need.
 */
function baseJSON(doc) {
  return {
    id: doc._id.toString(),
    quotationNumber: doc.quotationNumber,
    rfqId: doc.rfq?.toString?.() ?? String(doc.rfq),
    status: doc.status,
    currentVersionId: doc.currentVersion?.toString() ?? null,
    versionCount: doc.versionCount,
    acceptedVersionId: doc.acceptedVersion?.toString() ?? null,
    acceptedAt: doc.acceptedAt,
    orderId: doc.order?.toString() ?? null,
    convertedAt: doc.convertedAt,
    validUntil: doc.validUntil,
    grandTotal: doc.grandTotal,
    currency: doc.currency,
    isFinal: doc.finalisedAt !== null,
    isTerminal: quotationSchema.statics.TERMINAL.includes(doc.status),
    submittedAt: doc.submittedAt,
    rejectedAt: doc.rejectedAt,
    rejectionReason: doc.rejectionReason,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

quotationSchema.methods.toBuyerJSON = function toBuyerJSON() {
  return { ...baseJSON(this), sellerId: this.seller?.toString?.() ?? String(this.seller) };
};

/** The seller's view. No buyer identity, not even the account id (Security Fix 3). */
quotationSchema.methods.toSellerJSON = function toSellerJSON() {
  return baseJSON(this);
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
 * A supplier's quotation list, unfiltered.
 */
quotationSchema.index({ seller: 1, createdAt: -1 }, { name: 'seller_quotations_recent' });

/**
 * A buyer's quotation list, unfiltered.
 */
quotationSchema.index({ buyer: 1, createdAt: -1 }, { name: 'buyer_quotations_recent' });

/**
 * The admin quotation list, unfiltered.
 */
quotationSchema.index({ createdAt: -1 }, { name: 'quotations_recent' });

const Quotation = mongoose.models.Quotation ?? mongoose.model('Quotation', quotationSchema);

export default Quotation;
