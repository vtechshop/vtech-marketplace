import mongoose from 'mongoose';
import { BUYER_APPLICATION_STATUS, maskGstin, maskPan } from '../constants/b2bVerification.js';

/**
 * ==========================================================================
 *  A BUSINESS BUYER APPLICATION (Phase 3)
 * ==========================================================================
 *
 * One record per application. A rejected or revoked application is FINAL and
 * kept; a new application is a new record. A correction asked for by an
 * administrator happens on the SAME record, as a new round
 * (`BuyerVerificationRound`).
 *
 * The B2B_BUYER role follows the decision: it is added on APPROVED and removed
 * on REVOKED, in the same transaction as the status change. Until then the
 * account keeps the CUSTOMER role it already had.
 *
 * PAN and GSTIN are stored in full (they are what is checked, and what a
 * reviewer compares with the documents) and are MASKED in every list and in
 * every view but the access-logged administrative detail.
 */
const { Schema } = mongoose;

const historySchema = new Schema(
  {
    status: { type: String, enum: Object.values(BUYER_APPLICATION_STATUS), required: true },
    at: { type: Date, required: true },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 1000, default: null },
  },
  { _id: false },
);

const addressSchema = new Schema(
  {
    line1: { type: String, trim: true, maxlength: 200, default: null },
    line2: { type: String, trim: true, maxlength: 200, default: null },
    city: { type: String, trim: true, maxlength: 60, default: null },
    state: { type: String, trim: true, maxlength: 60, default: null },
    pincode: { type: String, trim: true, maxlength: 6, default: null },
    country: { type: String, trim: true, default: 'India' },
  },
  { _id: false },
);

const businessBuyerApplicationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    status: {
      type: String,
      enum: Object.values(BUYER_APPLICATION_STATUS),
      default: BUYER_APPLICATION_STATUS.DRAFT,
      index: true,
    },

    // What the business is. Optional on the record (a DRAFT may be partly
    // filled); complete at submission, which the service enforces.
    legalName: { type: String, trim: true, maxlength: 150, default: null },
    gstin: { type: String, trim: true, uppercase: true, maxlength: 15, default: null, index: true },
    pan: { type: String, trim: true, uppercase: true, maxlength: 10, default: null, index: true },
    address: { type: addressSchema, default: () => ({}) },
    contactPerson: { type: String, trim: true, maxlength: 100, default: null },

    /** Where it was started: SIGNUP, ACCOUNT, MIGRATION or LEGACY_SIGNUP (an old app). */
    source: {
      type: String,
      enum: ['SIGNUP', 'ACCOUNT', 'MIGRATION', 'LEGACY_SIGNUP'],
      default: 'ACCOUNT',
    },

    round: { type: Number, default: 0, min: 0 },
    submittedAt: { type: Date, default: null },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** The last reason given (rejection, changes requested, revocation). Shown to the applicant. */
    decisionReason: { type: String, trim: true, maxlength: 1000, default: null },

    /** GSTIN/PAN also used by another account's open or approved application. Shown to reviewers. */
    duplicateFlags: [
      {
        _id: false,
        field: { type: String, enum: ['gstin', 'pan'] },
        otherApplication: { type: Schema.Types.ObjectId, ref: 'BusinessBuyerApplication' },
        otherStatus: { type: String },
      },
    ],

    /** Set by an administrator: no new application may be started by this account. */
    reapplyBlock: {
      at: { type: Date, default: null },
      by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      reason: { type: String, trim: true, maxlength: 1000, default: null },
    },

    /**
     * Migration 031 — an existing business buyer moved to verification.
     *
     * `payableOrders` are the unpaid wholesale orders that came from a
     * quotation accepted BEFORE the move: the only orders such an account may
     * still pay before approval (owner's decision 3). Nothing else is exempt.
     */
    legacy: {
      migratedAt: { type: Date, default: null },
      payableOrders: [{ type: Schema.Types.ObjectId, ref: 'Order' }],
      /** One-time notice: PREPARED by the migration, SENT only by the reviewed script. */
      noticeStatus: { type: String, enum: ['NONE', 'PREPARED', 'SENT'], default: 'NONE' },
      noticeSentAt: { type: Date, default: null },
    },

    statusHistory: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

businessBuyerApplicationSchema.index({ user: 1, createdAt: -1 });
businessBuyerApplicationSchema.index({ status: 1, submittedAt: 1 });

/** The applicant's own view: their own PAN and GSTIN in full, nothing about others. */
businessBuyerApplicationSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    status: this.status,
    legalName: this.legalName,
    gstin: this.gstin,
    pan: this.pan,
    address: {
      line1: this.address?.line1 ?? null,
      line2: this.address?.line2 ?? null,
      city: this.address?.city ?? null,
      state: this.address?.state ?? null,
      pincode: this.address?.pincode ?? null,
      country: this.address?.country ?? 'India',
    },
    contactPerson: this.contactPerson,
    source: this.source,
    round: this.round,
    submittedAt: this.submittedAt,
    decidedAt: this.decidedAt,
    decisionReason: this.decisionReason,
    isLegacy: Boolean(this.legacy?.migratedAt),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

/** A queue row: masked, no address. */
businessBuyerApplicationSchema.methods.toAdminListJSON = function toAdminListJSON() {
  return {
    id: this._id.toString(),
    userId: this.user?._id?.toString?.() ?? this.user?.toString?.() ?? null,
    status: this.status,
    legalName: this.legalName,
    gstin: maskGstin(this.gstin),
    pan: maskPan(this.pan),
    round: this.round,
    source: this.source,
    isLegacy: Boolean(this.legacy?.migratedAt),
    hasDuplicates: (this.duplicateFlags ?? []).length > 0,
    submittedAt: this.submittedAt,
    decidedAt: this.decidedAt,
    createdAt: this.createdAt,
  };
};

/** The administrative detail: full values. Served only through an access-logged route. */
businessBuyerApplicationSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    userId: this.user?._id?.toString?.() ?? this.user?.toString?.() ?? null,
    decidedBy: this.decidedBy?.toString?.() ?? null,
    duplicateFlags: (this.duplicateFlags ?? []).map((flag) => ({
      field: flag.field,
      otherApplicationId: flag.otherApplication?.toString?.() ?? null,
      otherStatus: flag.otherStatus,
    })),
    reapplyBlocked: Boolean(this.reapplyBlock?.at),
    reapplyBlockReason: this.reapplyBlock?.reason ?? null,
    legacy: {
      migratedAt: this.legacy?.migratedAt ?? null,
      payableOrders: (this.legacy?.payableOrders ?? []).map((id) => id.toString()),
      noticeStatus: this.legacy?.noticeStatus ?? 'NONE',
    },
    statusHistory: (this.statusHistory ?? []).map((entry) => ({
      status: entry.status,
      at: entry.at,
      by: entry.by?.toString?.() ?? null,
      note: entry.note,
    })),
  };
};

const BusinessBuyerApplication =
  mongoose.models.BusinessBuyerApplication ??
  mongoose.model('BusinessBuyerApplication', businessBuyerApplicationSchema);

export default BusinessBuyerApplication;
