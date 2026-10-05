import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  PAYMENT_METHOD_VALUES,
  PAYMENT_TXN_STATUS,
  PAYMENT_TXN_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SPACE PAYMENT — one attempt by a vendor to pay for one won placement.
 * ==========================================================================
 *
 * A SEPARATE MODEL FROM `Payment`, DELIBERATELY
 * ---------------------------------------------
 * `Payment` is documented as "one attempt to pay for one order", and both
 * `order` and `customer` are required on it. Relaxing either to accommodate a
 * vendor paying the platform would weaken the invariant on the most
 * safety-critical money path in the repository — the one that decides whether a
 * customer's order is paid for.
 *
 * What IS reused is the part worth reusing: the provider abstraction. The same
 * six-function contract, the same signature verification, the same normalised
 * outcomes. A gateway swap touches neither this model nor the order one.
 *
 * SEVERAL ATTEMPTS, ONE BOOKING
 * -----------------------------
 * A failed attempt does not end the matter — the vendor may try again until the
 * payment window closes. So a booking has many payments and at most one that
 * reached PAID, exactly as an order does. Reusing the same status vocabulary
 * means a reader who knows one knows the other.
 *
 * THE AMOUNT IS COPIED FROM THE BOOKING, SERVER-SIDE
 * --------------------------------------------------
 * `amount` is written from `SpaceBooking.winningAmount` and never from a
 * request. The webhook then re-checks what the gateway reports against this
 * stored figure, so a callback claiming ₹1 for a ₹2,500 placement fails
 * verification rather than settling it — the same defence `payment.service.js`
 * applies to an order total.
 *
 * WHAT IS NOT STORED
 * ------------------
 * No card numbers, no UPI handles, no API keys, no webhook secrets, no raw
 * signatures. The provider's own identifiers and a reference string are enough
 * to reconcile, and everything else is somebody else's secret.
 */

const { Schema } = mongoose;

const failureSchema = new Schema(
  {
    code: { type: String, trim: true, maxlength: 80, default: null },
    message: { type: String, trim: true, maxlength: 300, default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: PAYMENT_TXN_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    source: { type: String, enum: ['VENDOR', 'WEBHOOK', 'ADMIN', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false },
);

const spacePaymentSchema = new Schema(
  {
    booking: { type: Schema.Types.ObjectId, ref: 'SpaceBooking', required: true },
    /** Denormalised so "what has this seller paid" needs no join. Immutable. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** The person who pressed pay. Audit needs both. */
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    /** Integer paise, copied from the booking. See the header. */
    amount: moneyField({ required: true, min: 1 }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    provider: { type: String, required: true, trim: true },
    providerPaymentId: { type: String, default: null, trim: true },
    providerOrderId: { type: String, default: null, trim: true },

    method: { type: String, enum: PAYMENT_METHOD_VALUES, required: true },

    status: {
      type: String,
      enum: PAYMENT_TXN_STATUS_VALUES,
      default: PAYMENT_TXN_STATUS.INITIATED,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    redirectUrl: { type: String, default: null, trim: true },
    expiresAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },

    failure: { type: failureSchema, default: null },

    /** What the gateway called it. Reconciliation reads this years later. */
    reference: { type: String, default: null, trim: true },

    /**
     * Unique per attempt. A double-submitted "Pay now" — two tabs, an impatient
     * click — must not open two gateway sessions for one booking.
     */
    idempotencyKey: { type: String, required: true, trim: true },

    /* --- Refund foundation ------------------------------------------------- */

    refundedAmount: moneyField({ required: true, default: 0 }),
    /**
     * Set when a refund is CLAIMED, before the gateway is asked. One refund may
     * be in flight per payment; a second request finds this set and is refused
     * rather than asking the gateway again. Cleared if the gateway refuses.
     */
    refundRequestedAt: { type: Date, default: null },
    providerRefundId: { type: String, default: null, trim: true },
    refundedAt: { type: Date, default: null },
    refundReason: { type: String, trim: true, maxlength: 300, default: null },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/** THE double-submit guard. */
spacePaymentSchema.index(
  { idempotencyKey: 1 },
  { unique: true, name: 'one_attempt_per_idempotency_key' },
);

/**
 * The webhook's lookup: a gateway id identifies exactly one attempt.
 *
 * PARTIAL, ON A REAL ID ONLY. An attempt exists locally before the gateway has
 * given it an id, and one the gateway could not be reached for never gets one;
 * several such rows must not collide.
 *
 * This used to be `sparse`, on the belief that sparse does that. It does not:
 * a sparse index skips a document that LACKS the field, and this field is
 * always present — it defaults to null — so every id-less row was indexed under
 * null and the second one was a duplicate key. One attempt the gateway could
 * not be reached for was therefore enough to refuse every later attempt, by any
 * seller. The filter names what uniqueness is actually about: a non-empty
 * string. It is the same shape `Payment` uses for the same reason.
 *
 * Renamed, because an index cannot change its options under the same name.
 * Migration 023 drops the old one.
 */
spacePaymentSchema.index(
  { providerPaymentId: 1 },
  {
    unique: true,
    name: 'one_payment_per_real_provider_id',
    partialFilterExpression: { providerPaymentId: { $type: 'string', $gt: '' } },
  },
);

/** A booking's attempts, newest first. */
spacePaymentSchema.index({ booking: 1, createdAt: -1 });
/** "What has this seller paid." */
spacePaymentSchema.index({ seller: 1, createdAt: -1 });
/** Reconciliation, and the stale-attempt sweep. */
spacePaymentSchema.index({ status: 1, createdAt: 1 });

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

/** Statuses from which an attempt might still become PAID. */
spacePaymentSchema.statics.LIVE_STATUSES = Object.freeze([
  PAYMENT_TXN_STATUS.INITIATED,
  PAYMENT_TXN_STATUS.PENDING,
]);

spacePaymentSchema.methods.isLive = function isLive() {
  return [PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING].includes(this.status);
};

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * The paying vendor's view.
 *
 * Carries what they need to complete or understand the attempt and nothing
 * about the gateway's internals beyond the reference they would quote to
 * support. No signature, no secret, no raw provider payload.
 */
spacePaymentSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    bookingId: this.booking?.toString() ?? null,
    amount: this.amount,
    currency: this.currency,
    provider: this.provider,
    method: this.method,
    status: this.status,
    redirectUrl: this.redirectUrl,
    expiresAt: this.expiresAt,
    paidAt: this.paidAt,
    reference: this.reference,
    failure: this.failure
      ? { code: this.failure.code, message: this.failure.message, at: this.failure.at }
      : null,
    refundedAmount: this.refundedAmount,
    refundedAt: this.refundedAt,
    createdAt: this.createdAt,
  };
};

/** The moderator's view. Adds the seller and the attempt's own history. */
spacePaymentSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    sellerId: this.seller?.toString() ?? null,
    requestedBy: this.requestedBy?.toString() ?? null,
    providerPaymentId: this.providerPaymentId,
    providerOrderId: this.providerOrderId,
    providerRefundId: this.providerRefundId,
    refundReason: this.refundReason,
    refundRequestedAt: this.refundRequestedAt,
    bookingId: this.booking?.toString() ?? null,
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      source: event.source,
      note: event.note,
    })),
  };
};

const SpacePayment =
  mongoose.models.SpacePayment ?? mongoose.model('SpacePayment', spacePaymentSchema);

export default SpacePayment;
