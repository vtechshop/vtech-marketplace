import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  DISPUTE_OUTCOME_VALUES,
  DISPUTE_REASON_VALUES,
  DISPUTE_STATUS,
  DISPUTE_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  DISPUTE — a buyer's formal complaint about a delivered order.
 * ==========================================================================
 *
 * The BUYER opens it, so Person 1 owns the model and core service; Person 2
 * mounts the supplier's view-and-respond endpoints on top of the same service
 * (docs/MODULE_OWNERSHIP.md). Administrative resolution is Phase J and is not
 * built here — the fields and the service seam exist so that phase adds no
 * schema change.
 *
 * MESSAGES ARE APPEND-ONLY
 * ------------------------
 * A dispute is evidence. Both sides state a position, and neither can rewrite
 * what they said once the other has answered it — the same reason
 * `QuotationVersion` and `AuditLog` are append-only. There is no edit endpoint
 * and no `editedAt`.
 *
 * EVIDENCE IS PRIVATE, AND CARRIES NO URL
 * ---------------------------------------
 * Evidence references land in a private Cloudinary folder and are stored as a
 * `publicId` only. There is deliberately no `url` field, not even a nullable
 * one: a nullable column on a private asset is an invitation for some future
 * handler to populate it, and one populated row is a permanent leak of a
 * damaged-goods photo or a commercial document.
 *
 * A DISPUTE NEVER REFUNDS BY ITSELF
 * ---------------------------------
 * `resolution.refundAmount` is recorded when an administrator decides, and the
 * refund itself goes through Phase E's `paymentService.refund`. Opening a
 * dispute moves no money. Automatic refunds on complaint would make the
 * dispute process the attack, rather than the remedy.
 */

const { Schema } = mongoose;

const evidenceSchema = new Schema(
  {
    /** Cloudinary handle in the private tree. NOT a URL — see the header. */
    publicId: { type: String, required: true, trim: true },
    filename: { type: String, trim: true, maxlength: 260, default: null },
    contentType: { type: String, trim: true, maxlength: 120, default: null },
    resourceType: { type: String, trim: true, default: 'image' },
    addedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    addedByType: { type: String, enum: ['BUYER', 'SELLER', 'ADMIN'], required: true },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const responseSchema = new Schema(
  {
    author: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorType: { type: String, enum: ['BUYER', 'SELLER', 'ADMIN'], required: true },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
    /** A supplier may propose a settlement here; it binds nobody until Phase J. */
    proposedResolution: { type: String, trim: true, maxlength: 1000, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: true },
);

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: DISPUTE_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: ['BUYER', 'SELLER', 'ADMIN', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const disputeSchema = new Schema(
  {
    disputeNumber: { type: String, required: true, unique: true, trim: true },

    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    reason: { type: String, enum: DISPUTE_REASON_VALUES, required: true },
    description: { type: String, required: true, trim: true, maxlength: 4000 },

    /**
     * What the buyer says they are out of pocket. A CLAIM, not an instruction:
     * nothing pays from this field, and Phase J's resolution recomputes what is
     * actually refundable from the payment.
     */
    claimedAmount: moneyField(),

    status: {
      type: String,
      enum: DISPUTE_STATUS_VALUES,
      default: DISPUTE_STATUS.OPEN,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    evidence: { type: [evidenceSchema], default: [] },
    responses: { type: [responseSchema], default: [] },

    /** Filled by an administrator in Phase J. Null throughout Phase G. */
    resolution: {
      outcome: { type: String, enum: DISPUTE_OUTCOME_VALUES, default: null },
      note: { type: String, trim: true, maxlength: 2000, default: null },
      refundAmount: moneyField(),
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      decidedAt: { type: Date, default: null },
    },

    /**
     * Where the order was before the dispute froze it, so a rejected dispute
     * can put it back rather than guessing.
     */
    orderStatusBefore: { type: String, trim: true, default: null },

    openedAt: { type: Date, default: Date.now },
    respondedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/**
 * ONE LIVE DISPUTE PER ORDER.
 *
 * Partial, filtered to the states that are still open, so a resolved dispute
 * legitimately leaves a row behind and a genuinely new problem with the same
 * order can be raised later. Without it, a double-clicked "Open dispute"
 * produces two cases and the supplier answers one of them.
 */
disputeSchema.index(
  { order: 1 },
  {
    unique: true,
    name: 'one_live_dispute_per_order',
    partialFilterExpression: {
      status: { $in: [DISPUTE_STATUS.OPEN, DISPUTE_STATUS.SELLER_RESPONDED, DISPUTE_STATUS.UNDER_REVIEW] },
    },
  },
);
disputeSchema.index({ buyer: 1, createdAt: -1 });
disputeSchema.index({ seller: 1, status: 1, createdAt: -1 });
disputeSchema.index({ status: 1, createdAt: -1 });

disputeSchema.statics.LIVE = Object.freeze([
  DISPUTE_STATUS.OPEN,
  DISPUTE_STATUS.SELLER_RESPONDED,
  DISPUTE_STATUS.UNDER_REVIEW,
]);

disputeSchema.statics.TERMINAL = Object.freeze([
  DISPUTE_STATUS.RESOLVED,
  DISPUTE_STATUS.REJECTED,
  DISPUTE_STATUS.CLOSED,
]);

/**
 * The shared view.
 *
 * Both parties see the same case — a dispute one side can read differently from
 * the other is not a process, it is two arguments. Evidence exposes an id and a
 * filename and never the `publicId`: a Cloudinary handle is enough to build a
 * delivery URL against, so it stays on the server and the client asks for a
 * signed link by id.
 */
function baseJSON(doc) {
  return {
    id: doc._id.toString(),
    disputeNumber: doc.disputeNumber,
    orderId: doc.order?.toString?.() ?? String(doc.order),
    reason: doc.reason,
    description: doc.description,
    claimedAmount: doc.claimedAmount ?? null,
    status: doc.status,
    evidence: doc.evidence.map((item) => ({
      id: item._id.toString(),
      filename: item.filename,
      contentType: item.contentType,
      addedByType: item.addedByType,
      addedAt: item.addedAt,
    })),
    responses: doc.responses.map((response) => ({
      id: response._id.toString(),
      authorType: response.authorType,
      body: response.body,
      proposedResolution: response.proposedResolution,
      at: response.at,
    })),
    resolution: doc.resolution?.outcome
      ? {
          outcome: doc.resolution.outcome,
          note: doc.resolution.note,
          refundAmount: doc.resolution.refundAmount ?? null,
          decidedAt: doc.resolution.decidedAt,
        }
      : null,
    timeline: doc.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      byType: event.byType,
      note: event.note,
    })),
    isLive: disputeSchema.statics.LIVE.includes(doc.status),
    openedAt: doc.openedAt,
    respondedAt: doc.respondedAt,
    closedAt: doc.closedAt,
    createdAt: doc.createdAt,
  };
}

disputeSchema.methods.toBuyerJSON = function toBuyerJSON() {
  return { ...baseJSON(this), sellerId: this.seller?.toString?.() ?? String(this.seller) };
};

/**
 * The seller's view. The case and its order, not the buyer's account id: the
 * delivery details a seller needs are on their own order (Security Fix 3).
 */
disputeSchema.methods.toSellerJSON = function toSellerJSON() {
  return baseJSON(this);
};

/**
 * The administrative view (Phase J).
 *
 * An adjudicator needs BOTH parties, which is the one thing neither party's own
 * shape carries. `decidedBy` is included here and nowhere else: the buyer and
 * the seller see that a decision was made and what it was, not which member of
 * staff made it.
 */
disputeSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...baseJSON(this),
    buyerId: this.buyer?.toString?.() ?? String(this.buyer),
    sellerId: this.seller?.toString?.() ?? String(this.seller),
    resolvedBy: this.resolution?.decidedBy?.toString?.() ?? null,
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
 * A seller's dispute list, unfiltered. The buyer side already had its
 * two-key index, which is why only one direction was slow.
 */
disputeSchema.index({ seller: 1, createdAt: -1 }, { name: 'seller_disputes_recent' });

/**
 * The admin dispute queue, unfiltered.
 */
disputeSchema.index({ createdAt: -1 }, { name: 'disputes_recent' });

const Dispute = mongoose.models.Dispute ?? mongoose.model('Dispute', disputeSchema);

export default Dispute;
