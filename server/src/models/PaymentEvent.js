import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  PAYMENT EVENT — replay protection, enforced by the database.
 * ==========================================================================
 *
 * Every gateway retries its webhooks. That is not a bug in the gateway; it is
 * how at-least-once delivery works, and it means the same "payment succeeded"
 * notification WILL arrive more than once. Processing it twice would commit the
 * same inventory reservation twice and, once refunds exist, could pay a refund
 * out twice.
 *
 * The guard is a unique index rather than an `if (alreadySeen)` check, because
 * two copies of the same webhook can arrive concurrently on two instances and
 * both would read "not seen yet" before either wrote. An insert that violates a
 * unique index is decided by the database, once, for all callers.
 *
 * So the processing order is: INSERT FIRST, act second. A duplicate key error
 * on the insert is not a failure — it is the correct answer, "already handled",
 * and the handler returns success so the gateway stops retrying.
 *
 * Rows are kept rather than expired: they are the audit trail of what the
 * gateway told us and when, which is the first thing anyone asks for during a
 * payment dispute.
 */

const { Schema } = mongoose;

const paymentEventSchema = new Schema(
  {
    provider: { type: String, required: true, trim: true, index: true },
    /**
     * The provider's own event id. Where a provider does not issue one, the
     * service derives a stable key from the fields that define the event
     * (payment id + reported status), so a genuine retry still collides while a
     * genuinely new event does not.
     */
    eventId: { type: String, required: true, trim: true },
    eventType: { type: String, trim: true, default: null },

    payment: { type: Schema.Types.ObjectId, ref: 'Payment', default: null, index: true },
    providerPaymentId: { type: String, trim: true, default: null },

    /** What the event said. Redacted of anything secret before it gets here. */
    payload: { type: Schema.Types.Mixed, default: null },

    /** Set once the event has been applied, so a crash mid-apply is visible. */
    processedAt: { type: Date, default: null },
    /** What applying it actually changed, for reconciliation. */
    outcome: { type: String, trim: true, default: null },

    receivedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

/** THE replay guard. Nothing else in this file matters as much as this line. */
paymentEventSchema.index(
  { provider: 1, eventId: 1 },
  { unique: true, name: 'one_event_per_provider_event_id' },
);

const PaymentEvent =
  mongoose.models.PaymentEvent ?? mongoose.model('PaymentEvent', paymentEventSchema);

export default PaymentEvent;
