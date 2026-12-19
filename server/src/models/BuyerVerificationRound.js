import mongoose from 'mongoose';

/**
 * One submission of a business buyer application, and the decision on it.
 *
 * A correction is a NEW round, never an edit of the last one, so what a
 * reviewer decided on stays readable afterwards — including which documents
 * were in front of them.
 */
const { Schema } = mongoose;

const buyerVerificationRoundSchema = new Schema(
  {
    application: {
      type: Schema.Types.ObjectId,
      ref: 'BusinessBuyerApplication',
      required: true,
      index: true,
    },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    round: { type: Number, required: true, min: 1 },
    submittedAt: { type: Date, required: true },
    documents: [{ type: Schema.Types.ObjectId, ref: 'BuyerDocument' }],
    /** What was submitted, as it was: masked numbers only (the full ones live on the application). */
    snapshot: {
      legalName: { type: String, default: null },
      gstinMasked: { type: String, default: null },
      panMasked: { type: String, default: null },
    },
    decision: {
      type: String,
      enum: ['APPROVED', 'CHANGES_REQUESTED', 'REJECTED', null],
      default: null,
    },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reason: { type: String, trim: true, maxlength: 1000, default: null },
  },
  { timestamps: true },
);

buyerVerificationRoundSchema.index({ application: 1, round: 1 }, { unique: true });

const BuyerVerificationRound =
  mongoose.models.BuyerVerificationRound ??
  mongoose.model('BuyerVerificationRound', buyerVerificationRoundSchema);

export default BuyerVerificationRound;
