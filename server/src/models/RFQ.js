import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { RFQ_STATUS, RFQ_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  RFQ — a buyer's request for a quotation. Person 1 owns model and service.
 * ==========================================================================
 *
 * The BUYER creates it, so under the authoritative CREATE-action rule this is
 * Person 1's model (docs/MODULE_OWNERSHIP.md). Person 2 mounts the seller inbox
 * and the respond/clarify/reject endpoints ON TOP of the same model and the
 * same core service — there is no VendorRFQ sitting beside a BuyerRFQ.
 *
 * ONE RFQ, ONE SELLER
 * -------------------
 * An RFQ targets exactly one seller. A "broadcast to five suppliers" is five
 * RFQs, because each one has its own conversation, its own clarifications, its
 * own quotation thread and its own terminal outcome. Sharing one document
 * across five sellers would leak every supplier's interest to the others, which
 * is the one thing a procurement buyer must never do by accident.
 *
 * REFERENCES, WITH A THIN SNAPSHOT
 * --------------------------------
 * Lines hold a product REFERENCE plus a handful of fields — name, sku, the MOQ
 * that applied when the request was made. Not the whole product document: an
 * RFQ is a question, not a transaction, and copying a catalogue entry into it
 * would go stale immediately while adding nothing. The snapshot exists only so
 * an RFQ still reads correctly after the seller renames or unpublishes the
 * listing, which is a display concern.
 *
 * The COMMERCIAL snapshot that must never change lives on the Quotation
 * version and, at conversion, on the Order. Not here.
 *
 * `targetUnitPrice` is what the BUYER hopes to pay. It is an input to a
 * negotiation, never a price: nothing in the system charges from it.
 */

const { Schema } = mongoose;

const rfqLineSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 1 },

    /** The buyer's hoped-for unit price, integer paise. Aspiration, not terms. */
    targetUnitPrice: moneyField(),

    /** Display-only snapshot. See the header. */
    name: { type: String, required: true, trim: true },
    sku: { type: String, required: true, trim: true },
    image: { type: String, default: null },
    moqAtRequest: { type: Number, default: null },
    moqUnit: { type: String, default: null, trim: true },

    notes: { type: String, trim: true, maxlength: 1000, default: null },
  },
  { _id: true },
);

/**
 * A clarification exchange. Append-only: the seller asks, the buyer answers,
 * and neither entry is ever rewritten. A procurement thread whose earlier
 * questions can be edited is not evidence of anything.
 */
const clarificationSchema = new Schema(
  {
    askedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    askedByType: { type: String, enum: ['BUYER', 'SELLER'], required: true },
    question: { type: String, required: true, trim: true, maxlength: 2000 },
    answer: { type: String, trim: true, maxlength: 2000, default: null },
    answeredAt: { type: Date, default: null },
    askedAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: RFQ_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const rfqSchema = new Schema(
  {
    /** Human-readable, shown in the UI and quoted in email. */
    rfqNumber: { type: String, required: true, unique: true, trim: true },

    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    lines: {
      type: [rfqLineSchema],
      required: true,
      validate: {
        validator: (lines) => Array.isArray(lines) && lines.length > 0,
        message: 'An RFQ needs at least one line',
      },
    },

    /** Free-text requirements: specification, certification, sampling. */
    requirements: { type: String, trim: true, maxlength: 4000, default: null },
    notes: { type: String, trim: true, maxlength: 2000, default: null },

    delivery: {
      city: { type: String, trim: true, maxlength: 120, default: null },
      state: { type: String, trim: true, maxlength: 120, default: null },
      pincode: { type: String, trim: true, maxlength: 12, default: null },
      country: { type: String, trim: true, maxlength: 80, default: 'India' },
      expectedBy: { type: Date, default: null },
      incoterms: { type: String, trim: true, maxlength: 40, default: null },
    },

    status: {
      type: String,
      enum: RFQ_STATUS_VALUES,
      default: RFQ_STATUS.DRAFT,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },
    clarifications: { type: [clarificationSchema], default: [] },

    /** After this, the RFQ stops accepting quotations. Buyer-set, seller-visible. */
    expiresAt: { type: Date, default: null },

    submittedAt: { type: Date, default: null },
    viewedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    closeReason: { type: String, trim: true, maxlength: 500, default: null },

    /** Maintained by quotationService. Lets the inbox sort without a join. */
    quotationCount: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

// The buyer's own list, newest first.
rfqSchema.index({ buyer: 1, createdAt: -1 });
// The seller's inbox, filtered by state — the single hottest query in F.
rfqSchema.index({ seller: 1, status: 1, createdAt: -1 });
// A seller looking for every request touching one listing.
rfqSchema.index({ 'lines.product': 1, seller: 1 });
// The expiry sweep.
rfqSchema.index({ status: 1, expiresAt: 1 });

/** Terminal states. Nothing may be done to an RFQ once it reaches one. */
rfqSchema.statics.TERMINAL = Object.freeze([
  RFQ_STATUS.WITHDRAWN,
  RFQ_STATUS.WON,
  RFQ_STATUS.LOST,
  RFQ_STATUS.EXPIRED,
  RFQ_STATUS.REJECTED,
]);

rfqSchema.virtual('isTerminal').get(function isTerminal() {
  return rfqSchema.statics.TERMINAL.includes(this.status);
});

function baseJSON(doc) {
  return {
    id: doc._id.toString(),
    rfqNumber: doc.rfqNumber,
    status: doc.status,
    lines: doc.lines.map((line) => ({
      id: line._id.toString(),
      productId: line.product?.toString?.() ?? String(line.product),
      quantity: line.quantity,
      targetUnitPrice: line.targetUnitPrice ?? null,
      name: line.name,
      sku: line.sku,
      image: line.image,
      moqAtRequest: line.moqAtRequest,
      moqUnit: line.moqUnit,
      notes: line.notes,
    })),
    requirements: doc.requirements,
    notes: doc.notes,
    delivery: {
      city: doc.delivery?.city ?? null,
      state: doc.delivery?.state ?? null,
      pincode: doc.delivery?.pincode ?? null,
      country: doc.delivery?.country ?? null,
      expectedBy: doc.delivery?.expectedBy ?? null,
      incoterms: doc.delivery?.incoterms ?? null,
    },
    clarifications: doc.clarifications.map((entry) => ({
      id: entry._id.toString(),
      askedByType: entry.askedByType,
      question: entry.question,
      answer: entry.answer,
      askedAt: entry.askedAt,
      answeredAt: entry.answeredAt,
    })),
    expiresAt: doc.expiresAt,
    submittedAt: doc.submittedAt,
    quotationCount: doc.quotationCount,
    isTerminal: rfqSchema.statics.TERMINAL.includes(doc.status),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * The buyer's view.
 *
 * Carries the seller id (the buyer chose them) but never `viewedAt`: whether a
 * supplier has opened a request yet is the supplier's business, and surfacing
 * it turns an inbox into a read-receipt the seller never agreed to.
 */
rfqSchema.methods.toBuyerJSON = function toBuyerJSON() {
  return {
    ...baseJSON(this),
    sellerId: this.seller?.toString?.() ?? String(this.seller),
  };
};

/**
 * The seller's view.
 *
 * Carries `viewedAt` (their own state). It does NOT identify the buyer — no
 * name, email, phone, and not their account id either (Security Fix 3): a
 * supplier evaluates the request, its products, quantities, requirements and
 * the delivery city, state and pincode. Nothing about the buyer's other RFQs
 * or about competing suppliers. The thread is reached by its own id.
 */
rfqSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    ...baseJSON(this),
    viewedAt: this.viewedAt,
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
 * The supplier inbox. Its status clause is `{ $ne: DRAFT }` — an inequality,
 * not an equality — so `{ seller, status, createdAt }` cannot provide the sort
 * however the query is written. The $ne becomes a residual filter here.
 */
rfqSchema.index({ seller: 1, createdAt: -1 }, { name: 'seller_rfqs_recent' });

/**
 * The admin RFQ list, unfiltered.
 */
rfqSchema.index({ createdAt: -1 }, { name: 'rfqs_recent' });

const RFQ = mongoose.models.RFQ ?? mongoose.model('RFQ', rfqSchema);

export default RFQ;
