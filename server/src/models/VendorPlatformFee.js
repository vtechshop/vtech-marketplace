import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';

/**
 * ==========================================================================
 *  VENDOR PLATFORM FEE — one seller's annual-fee account.
 * ==========================================================================
 *
 * One document per seller. It holds DATES, not a status: whether the seller
 * may sell is computed from these dates and the settings at read time
 * (`platformFee.service.js::feeState`). That keeps a lapse from needing a job
 * to "flip" anything, and keeps the fee entirely apart from
 * `SellerProfile.status` — an expired fee is not a suspension.
 *
 *   paidThrough   the end of the last period paid for (exclusive)
 *   firstDueAt    a per-seller first due date; overrides the settings' one
 *   waivedUntil   an admin waiver; the seller may sell until then
 *
 * `history` is the append-only record of every change to the period: a paid
 * period, an admin extension, a waiver, a refund that took a period back.
 */

const { Schema } = mongoose;

export const FEE_HISTORY_KIND = Object.freeze({
  PAID: 'PAID',
  EXTENDED: 'EXTENDED',
  WAIVED: 'WAIVED',
  WAIVER_CLEARED: 'WAIVER_CLEARED',
  FIRST_DUE_SET: 'FIRST_DUE_SET',
  REFUNDED: 'REFUNDED',
});

const historySchema = new Schema(
  {
    kind: { type: String, enum: Object.values(FEE_HISTORY_KIND), required: true },
    at: { type: Date, default: Date.now },
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    payment: { type: Schema.Types.ObjectId, ref: 'PlatformFeePayment', default: null },
    amount: moneyField({ default: 0 }),
    from: { type: Date, default: null },
    to: { type: Date, default: null },
    previousPaidThrough: { type: Date, default: null },
    note: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false },
);

const vendorPlatformFeeSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    paidThrough: { type: Date, default: null },
    firstDueAt: { type: Date, default: null },
    waivedUntil: { type: Date, default: null },
    waiverReason: { type: String, trim: true, maxlength: 300, default: null },
    lastPaidAt: { type: Date, default: null },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

vendorPlatformFeeSchema.index({ seller: 1 }, { unique: true, name: 'one_fee_account_per_seller' });
/** The reminder and lapse sweeps walk by date. */
vendorPlatformFeeSchema.index({ paidThrough: 1 });

const VendorPlatformFee =
  mongoose.models.VendorPlatformFee || mongoose.model('VendorPlatformFee', vendorPlatformFeeSchema);

export default VendorPlatformFee;
