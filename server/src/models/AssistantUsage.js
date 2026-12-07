import mongoose from 'mongoose';

/**
 * How many questions one person has put to "Ask AI" on one UTC day.
 *
 * One document per person per day. `count` only ever moves by an atomic `$inc`
 * whose filter also says `count < limit`, so two questions sent at once cannot
 * both take the last one left — there is no read-then-add-one.
 *
 * Nothing about the questions themselves is kept here (or anywhere): only how
 * many there were. Each document removes itself a few days after its day, by
 * the TTL index on `expiresAt`.
 */

const { Schema } = mongoose;

const assistantUsageSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** The UTC day, as `YYYY-MM-DD`. */
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    count: { type: Number, required: true, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

assistantUsageSchema.index({ user: 1, day: 1 }, { unique: true, name: 'unique_user_day' });
assistantUsageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'usage_expiry' });

const AssistantUsage =
  mongoose.models.AssistantUsage || mongoose.model('AssistantUsage', assistantUsageSchema);

export default AssistantUsage;
