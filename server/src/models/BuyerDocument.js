import mongoose from 'mongoose';
import { BUYER_DOCUMENT_STATUS, BUYER_DOCUMENT_TYPE_VALUES } from '../constants/b2bVerification.js';

/**
 * A private document attached to a business buyer application (Phase 3).
 *
 * Like `SellerDocument`: NO URL is ever stored. The record keeps the storage
 * handle only, in a folder `config/storage.js` forces to authenticated
 * delivery. A link is minted per request, after an ownership or permission
 * check, and expires in minutes.
 *
 * Deleting is soft (`deletedAt`): a document cited by a past decision must stay
 * explainable. `purgedAt` marks a file removed from storage by the retention
 * job; the record (type, dates, status) remains as the audit trace.
 */
const { Schema } = mongoose;

const buyerDocumentSchema = new Schema(
  {
    application: {
      type: Schema.Types.ObjectId,
      ref: 'BusinessBuyerApplication',
      required: true,
      index: true,
    },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: BUYER_DOCUMENT_TYPE_VALUES, required: true },
    label: { type: String, trim: true, maxlength: 120, default: null },
    storage: {
      publicId: { type: String, default: null },
      resourceType: { type: String, default: 'image' },
      format: { type: String, default: null },
      bytes: { type: Number, default: null },
      originalFilename: { type: String, default: null },
      visibility: { type: String, enum: ['PRIVATE'], default: 'PRIVATE' },
    },
    status: {
      type: String,
      enum: Object.values(BUYER_DOCUMENT_STATUS),
      default: BUYER_DOCUMENT_STATUS.SUBMITTED,
    },
    reviewNote: { type: String, trim: true, maxlength: 1000, default: null },
    /** The applicant confirmed the copy shows only the last 4 digits (masked Aadhaar only). */
    maskedConfirmed: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
    purgedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

buyerDocumentSchema.index({ application: 1, deletedAt: 1 });

/** No URL, no storage path. Opened through the permission-checked link route. */
buyerDocumentSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this._id.toString(),
    type: this.type,
    label: this.label,
    status: this.status,
    reviewNote: this.reviewNote,
    format: this.storage?.format ?? null,
    bytes: this.storage?.bytes ?? null,
    originalFilename: this.storage?.originalFilename ?? null,
    maskedConfirmed: this.maskedConfirmed,
    purged: Boolean(this.purgedAt),
    createdAt: this.createdAt,
  };
};

const BuyerDocument =
  mongoose.models.BuyerDocument ?? mongoose.model('BuyerDocument', buyerDocumentSchema);

export default BuyerDocument;
