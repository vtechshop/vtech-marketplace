import mongoose from 'mongoose';
import { SELLER_STATUS } from '../constants/status.js';

/**
 * One verification submission, and the decision taken on it.
 * Person 2 (supply side).
 *
 * A ROW PER ROUND, NOT A MUTABLE RECORD
 * -------------------------------------
 * A seller who is asked for changes resubmits, and that resubmission is a NEW
 * round rather than an edit of the last one. The reason is the same one behind
 * append-only quote versions (§39): a rejection and the evidence it was based
 * on must remain readable afterwards. If round 2 overwrote round 1, nobody
 * could later answer "what exactly were they asked to fix, and what did they
 * send the first time?" — which is the question that matters in a dispute or
 * an audit.
 *
 * The seller's CURRENT state lives on SellerProfile.status. This collection is
 * the history of how it got there.
 */

const { Schema } = mongoose;

export const VERIFICATION_DECISION = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CHANGES_REQUIRED: 'CHANGES_REQUIRED',
});

const sellerVerificationSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    /** 1-based. Incremented per resubmission. */
    round: { type: Number, required: true, min: 1 },

    submittedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    submittedAt: { type: Date, default: Date.now },

    /** Documents as they stood at submission time. */
    documents: [{ type: Schema.Types.ObjectId, ref: 'SellerDocument' }],

    /**
     * Business facts copied in, so the reviewer's basis is reconstructable.
     *
     * Contact details and PAN are copied for the same reason the rest already
     * were: these are now MANDATORY for approval, so a reviewer looking at
     * round 1 after the seller has edited their profile must see what was
     * actually submitted, not what the profile says today. Every field is
     * `default: null`, so rounds recorded before this existed still read.
     *
     * The PAN NUMBER is here; the PAN CARD is not. Documents are referenced by
     * id in `documents` above and carry no URL — the reviewer gets a signed,
     * short-lived link minted per request after the permission check.
     */
    submittedSnapshot: {
      businessName: { type: String, default: null },
      sellerType: { type: String, default: null },
      gstNumber: { type: String, default: null },
      panNumber: { type: String, default: null },
      businessRegistrationNumber: { type: String, default: null },
      contactPerson: { type: String, default: null },
      businessEmail: { type: String, default: null },
      businessPhone: { type: String, default: null },
    },

    decision: {
      type: String,
      enum: Object.values(VERIFICATION_DECISION),
      default: VERIFICATION_DECISION.PENDING,
      index: true,
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, maxlength: 2000, default: null },

    /** What the seller must fix, when the decision is CHANGES_REQUIRED. */
    changesRequested: [{ type: String, trim: true, maxlength: 300 }],
  },
  { timestamps: true },
);

// One record per round per seller — a double-submit cannot create two.
sellerVerificationSchema.index(
  { seller: 1, round: 1 },
  { unique: true, name: 'one_verification_per_round' },
);

// The admin review queue: everything still waiting, oldest first.
sellerVerificationSchema.index({ decision: 1, submittedAt: 1 });

/** Which seller status this decision produces. */
export function statusForDecision(decision) {
  switch (decision) {
    case VERIFICATION_DECISION.APPROVED:
      return SELLER_STATUS.APPROVED;
    case VERIFICATION_DECISION.REJECTED:
      return SELLER_STATUS.REJECTED;
    case VERIFICATION_DECISION.CHANGES_REQUIRED:
      return SELLER_STATUS.CHANGES_REQUIRED;
    default:
      return SELLER_STATUS.UNDER_REVIEW;
  }
}

sellerVerificationSchema.methods.toJSONSafe = function toJSONSafe() {
  return {
    id: this._id.toString(),
    round: this.round,
    decision: this.decision,
    submittedAt: this.submittedAt,
    reviewedAt: this.reviewedAt,
    reviewNote: this.reviewNote,
    changesRequested: [...this.changesRequested],
    documentCount: this.documents.length,
  };
};

const SellerVerification =
  mongoose.models.SellerVerification ??
  mongoose.model('SellerVerification', sellerVerificationSchema);

export default SellerVerification;
