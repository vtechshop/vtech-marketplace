import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  AI REVIEW USAGE — real provider requests made in one UTC day
 * ==========================================================================
 *
 * One document per day (`day` is `YYYY-MM-DD`, UTC), unique. A worker reserves
 * a request with ONE conditional, atomic `$inc` before every real provider
 * call, so the daily ceiling holds across every process: two workers racing
 * for the last slot cannot both get it.
 *
 * Counts only. No product, seller, prompt or result is recorded here.
 */

const { Schema } = mongoose;

const aiReviewUsageSchema = new Schema(
  {
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    requests: { type: Number, min: 0, default: 0 },
  },
  { timestamps: true },
);

// One counter per day. The reservation depends on it: a second document for
// the same day would be a second budget.
aiReviewUsageSchema.index({ day: 1 }, { unique: true });

const AiReviewUsage = mongoose.models.AiReviewUsage || mongoose.model('AiReviewUsage', aiReviewUsageSchema);

export default AiReviewUsage;
