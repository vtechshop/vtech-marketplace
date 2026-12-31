import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  PAYMENT_METHOD_VALUES,
  PAYMENT_TXN_STATUS,
  PAYMENT_TXN_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  PLATFORM FEE PAYMENT — one attempt by a vendor to pay the annual fee.
 * ==========================================================================
 *
 * The vendor pays VTECH. Not a customer paying for an order. So, like
 * `SpacePayment`, this is its own model: `Payment` requires an order and a
 * customer, and that invariant guards the order money path.
 *
 * NO SPLITS, EVER
 * ---------------
 * The fee is VTECH revenue and settles into VTECH's own merchant account. The
 * gateway is called with no `splits`. Nothing here is a vendor earning, a
 * GatewaySettlement, a seller payout, or a product commission.
 *
 * THE AMOUNT COMES FROM THE SERVER'S SETTINGS
 * -------------------------------------------
 * `amount` is copied from `PlatformSetting.vendorPlatformFee.annualAmount` when
 * the attempt is created, never from a request. The webhook and verify paths
 * re-check the gateway's figure against it.
 *
 * `periodFrom` / `periodTo` are the period this attempt WOULD buy if it were
 * paid now. They are recomputed on capture, because the vendor may have paid in
 * another tab, or been extended by an admin, in between.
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

const platformFeePaymentSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** The person who pressed pay. */
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    /** Integer paise, from the server's settings. */
    amount: moneyField({ required: true, min: 1 }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },
    /** The period length in force when the attempt was created. */
    periodMonths: { type: Number, required: true, min: 1, max: 36 },

    provider: { type: String, required: true, trim: true },
    providerPaymentId: { type: String, default: null, trim: true },
    providerOrderId: { type: String, default: null, trim: true },
    /** Cashfree's checkout session. Not a secret: the browser needs it. */
    providerSessionId: { type: String, default: null, trim: true },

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

    /** The period this payment bought. Set on capture. */
    periodFrom: { type: Date, default: null },
    periodTo: { type: Date, default: null },

    failure: { type: failureSchema, default: null },
    reference: { type: String, default: null, trim: true },

    /**
     * The Seller Terms version the vendor accepted when pressing Pay. Copied to
     * `SellerProfile.sellerTermsAcceptance` when the payment is captured.
     */
    termsVersion: { type: String, required: true, trim: true, maxlength: 40 },
    termsAcceptedAt: { type: Date, required: true },

    /** Unique per attempt: a double-submitted "Pay" must not open two sessions. */
    idempotencyKey: { type: String, required: true, trim: true },

    /* --- Refunds (admin action, or an automatic duplicate-capture refund) -- */
    refundedAmount: moneyField({ required: true, default: 0 }),
    refundRequestedAt: { type: Date, default: null },
    providerRefundId: { type: String, default: null, trim: true },
    refundedAt: { type: Date, default: null },
    refundReason: { type: String, trim: true, maxlength: 300, default: null },
    /** True when a second capture was refunded because the period was already paid. */
    duplicateCapture: { type: Boolean, default: false },
    /** Automatic refund tries for a duplicate capture (the sweep stops at a cap; the admin can always refund). */
    autoRefundAttempts: { type: Number, min: 0, default: 0 },
    /** When the sweep last asked the gateway about this CLOSED attempt (a late capture). Asked once. */
    lateCheckedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

platformFeePaymentSchema.index(
  { idempotencyKey: 1 },
  { unique: true, name: 'one_fee_attempt_per_idempotency_key' },
);

/** The webhook's lookup. Partial on a real id, as on `Payment` and `SpacePayment`. */
platformFeePaymentSchema.index(
  { providerPaymentId: 1 },
  {
    unique: true,
    name: 'one_fee_payment_per_real_provider_id',
    partialFilterExpression: { providerPaymentId: { $type: 'string', $gt: '' } },
  },
);

/**
 * At most ONE open attempt per seller. Two tabs pressing "Pay" race on this
 * index and the loser reuses the winner's attempt.
 */
platformFeePaymentSchema.index(
  { seller: 1 },
  {
    unique: true,
    name: 'one_open_fee_attempt_per_seller',
    partialFilterExpression: {
      status: { $in: [PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING] },
    },
  },
);

/**
 * One APPLIED payment per period start: a period cannot be bought twice.
 *
 * Only a PAID payment that actually bought a period (`periodFrom` is a date)
 * is in this index. A duplicate capture is PAID with `periodFrom: null` and
 * stays PAID if its automatic refund fails, so the admin can refund it; were
 * it in the index, `(seller, null)` would collide with the next duplicate and
 * every later capture for the seller would fail. Replaces the earlier
 * `one_paid_fee_per_period` (status-only filter), which migration 042 drops.
 */
export const LEGACY_PERIOD_INDEX = 'one_paid_fee_per_period';
platformFeePaymentSchema.index(
  { seller: 1, periodFrom: 1 },
  {
    unique: true,
    name: 'one_applied_fee_per_period',
    partialFilterExpression: { status: PAYMENT_TXN_STATUS.PAID, periodFrom: { $type: 'date' } },
  },
);

platformFeePaymentSchema.index({ seller: 1, createdAt: -1 });
platformFeePaymentSchema.index({ status: 1, createdAt: 1 });
platformFeePaymentSchema.index({ status: 1, paidAt: -1 });

/* ========================================================================== *
 * Helpers and DTOs
 * ========================================================================== */

platformFeePaymentSchema.statics.LIVE_STATUSES = Object.freeze([
  PAYMENT_TXN_STATUS.INITIATED,
  PAYMENT_TXN_STATUS.PENDING,
]);

platformFeePaymentSchema.methods.isLive = function isLive() {
  return [PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING].includes(this.status);
};

/** The paying vendor's view. No signature, no secret, no raw provider payload. */
platformFeePaymentSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    amount: this.amount,
    currency: this.currency,
    periodMonths: this.periodMonths,
    provider: this.provider,
    method: this.method,
    status: this.status,
    reference: this.reference,
    expiresAt: this.expiresAt,
    paidAt: this.paidAt,
    periodFrom: this.periodFrom,
    periodTo: this.periodTo,
    failure: this.failure ? { code: this.failure.code, message: this.failure.message } : null,
    refundedAmount: this.refundedAmount,
    refundedAt: this.refundedAt,
    duplicateCapture: this.duplicateCapture,
    createdAt: this.createdAt,
  };
};

/** The admin's view adds who, the gateway ids and the history. */
platformFeePaymentSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    sellerId: this.seller?._id?.toString?.() ?? this.seller?.toString() ?? null,
    sellerName: this.seller?.businessName ?? null,
    requestedBy: this.requestedBy?.toString() ?? null,
    providerPaymentId: this.providerPaymentId,
    providerOrderId: this.providerOrderId,
    providerRefundId: this.providerRefundId,
    refundReason: this.refundReason,
    autoRefundAttempts: this.autoRefundAttempts ?? 0,
    statusHistory: (this.statusHistory ?? []).map((event) => ({
      status: event.status,
      at: event.at,
      source: event.source,
      note: event.note,
    })),
    updatedAt: this.updatedAt,
  };
};

const PlatformFeePayment =
  mongoose.models.PlatformFeePayment ||
  mongoose.model('PlatformFeePayment', platformFeePaymentSchema);

export default PlatformFeePayment;
