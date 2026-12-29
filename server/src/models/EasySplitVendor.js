import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  EASY SPLIT VENDOR — a seller's registration as a Cashfree Easy Split vendor
 * ==========================================================================
 *
 * A seller can receive a share of a customer's payment (an `order_split`) only
 * once Cashfree knows them as a vendor and has verified them. This document is
 * our record of that registration. Person 2 owns it (payment/settlement lane).
 *
 * WHY NOT ON SellerProfile: SellerProfile is frozen, and this is a payment
 * rail's state, not the business itself. One document per seller.
 *
 * WHAT IS DELIBERATELY NOT STORED
 *   - The bank account number. It is typed by the seller, sent to Cashfree in
 *     one request and dropped. Only its last four digits and a keyed HMAC
 *     fingerprint (the same one payout destinations use) are kept.
 *   - The full PAN. Only a masked form.
 *   - Anything from Cashfree's vendor response beyond its status and remarks.
 *     Cashfree echoes the full account number back; it is never read.
 *
 * STATUS — ours, in five words. Only ACTIVE is eligible for splits.
 *   NOT_SUBMITTED  a record exists, nothing has been sent yet
 *   PENDING        Cashfree has the details and is verifying them, or a
 *                  submission's answer was lost and is being confirmed
 *   ACTIVE         Cashfree verified the vendor: eligible for Easy Split
 *   REJECTED       Cashfree refused, blocked or wants changes (see `reason`);
 *                  the seller may correct and resubmit
 *   FAILED         the submission did not go through (invalid input, an
 *                  outage); the seller may submit again
 *
 * IDEMPOTENCY
 *   `cashfreeVendorId` is derived from the seller id, never random, so however
 *   many times a submission is retried it names the SAME vendor at Cashfree.
 *   `lockedAt` is an atomic claim: one submission at a time per seller.
 */

const { Schema } = mongoose;

export const EASY_SPLIT_STATUS = Object.freeze({
  NOT_SUBMITTED: 'NOT_SUBMITTED',
  PENDING: 'PENDING',
  ACTIVE: 'ACTIVE',
  REJECTED: 'REJECTED',
  FAILED: 'FAILED',
});

export const EASY_SPLIT_STATUS_VALUES = Object.freeze(Object.values(EASY_SPLIT_STATUS));

/** States from which a seller may (re)submit details. */
export const SUBMITTABLE_STATUSES = Object.freeze([
  EASY_SPLIT_STATUS.NOT_SUBMITTED,
  EASY_SPLIT_STATUS.REJECTED,
  EASY_SPLIT_STATUS.FAILED,
]);

/** Cashfree's vendor_id for a seller: letters, digits and underscores. */
export function cashfreeVendorIdFor(sellerId) {
  return `vtv_${String(sellerId)}`;
}

const historySchema = new Schema(
  {
    status: { type: String, enum: EASY_SPLIT_STATUS_VALUES, required: true },
    gatewayStatus: { type: String, trim: true, maxlength: 60, default: null },
    at: { type: Date, default: Date.now },
    source: { type: String, trim: true, maxlength: 40, default: null },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false },
);

const easySplitVendorSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, unique: true },
    cashfreeVendorId: { type: String, required: true, unique: true, trim: true, maxlength: 50 },

    status: {
      type: String,
      enum: EASY_SPLIT_STATUS_VALUES,
      default: EASY_SPLIT_STATUS.NOT_SUBMITTED,
      index: true,
    },
    /** Cashfree's own word (ACTIVE, IN_BENE_CREATION, ACTION_REQUIRED, ...). */
    gatewayStatus: { type: String, trim: true, maxlength: 60, default: null },
    /** Why it is not ACTIVE, in words safe to show the seller. Bounded, scrubbed. */
    reason: { type: String, trim: true, maxlength: 300, default: null },

    /** What was submitted, masked. Never the account number. */
    bank: {
      last4: { type: String, trim: true, maxlength: 4, default: null },
      ifsc: { type: String, trim: true, uppercase: true, maxlength: 11, default: null },
      accountHolderName: { type: String, trim: true, maxlength: 140, default: null },
    },
    /** HMAC(ifsc:account) under PAYOUT_FINGERPRINT_SECRET. One-way. */
    fingerprint: { type: String, default: null, index: true },

    kyc: {
      panMasked: { type: String, trim: true, maxlength: 10, default: null },
      gstin: { type: String, trim: true, uppercase: true, maxlength: 20, default: null },
      accountType: { type: String, trim: true, maxlength: 20, default: null },
      businessType: { type: String, trim: true, maxlength: 120, default: null },
    },

    submissionCount: { type: Number, default: 0, min: 0 },
    lastSubmittedAt: { type: Date, default: null },
    lastSubmittedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    activatedAt: { type: Date, default: null },
    lastCheckedAt: { type: Date, default: null },

    /** Set while one submission is in flight. A claim older than LOCK_TTL is stale. */
    lockedAt: { type: Date, default: null },

    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

easySplitVendorSchema.index({ status: 1, updatedAt: -1 });

/** Eligible for Easy Split settlement. */
easySplitVendorSchema.methods.isActive = function isActive() {
  return this.status === EASY_SPLIT_STATUS.ACTIVE;
};

/** The seller's view. No vendor id, no fingerprint, no raw history. */
easySplitVendorSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    status: this.status,
    eligible: this.status === EASY_SPLIT_STATUS.ACTIVE,
    canSubmit: SUBMITTABLE_STATUSES.includes(this.status),
    reason: this.reason,
    bank: this.bank?.last4
      ? { last4: this.bank.last4, ifsc: this.bank.ifsc, accountHolderName: this.bank.accountHolderName }
      : null,
    kyc: { panMasked: this.kyc?.panMasked ?? null, gstin: this.kyc?.gstin ?? null },
    submissionCount: this.submissionCount,
    lastSubmittedAt: this.lastSubmittedAt,
    activatedAt: this.activatedAt,
    lastCheckedAt: this.lastCheckedAt,
  };
};

/** The operator's view: plus the Cashfree id, its own status and the history. */
easySplitVendorSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toSafeJSON(),
    id: this._id.toString(),
    sellerId: this.seller?._id?.toString?.() ?? String(this.seller),
    cashfreeVendorId: this.cashfreeVendorId,
    gatewayStatus: this.gatewayStatus,
    kyc: {
      panMasked: this.kyc?.panMasked ?? null,
      gstin: this.kyc?.gstin ?? null,
      accountType: this.kyc?.accountType ?? null,
      businessType: this.kyc?.businessType ?? null,
    },
    history: (this.history ?? []).map((entry) => ({
      status: entry.status,
      gatewayStatus: entry.gatewayStatus,
      at: entry.at,
      source: entry.source,
      note: entry.note,
    })),
    updatedAt: this.updatedAt,
  };
};

const EasySplitVendor =
  mongoose.models.EasySplitVendor ?? mongoose.model('EasySplitVendor', easySplitVendorSchema);

export default EasySplitVendor;
