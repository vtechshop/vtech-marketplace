import mongoose from 'mongoose';

/**
 * A private business document belonging to a seller. Person 2 (supply side).
 *
 * WHY THERE IS NO `url` FIELD
 * ---------------------------
 * These are GST certificates, PAN cards, bank proofs and business
 * registrations. §34 and §50 require they never be publicly reachable, so the
 * record stores only the storage `publicId` — there is no URL that would be
 * safe to persist, and therefore none to leak through a log, a backup or a
 * careless API response.
 *
 * Access is minted per request by `storage.signPrivateUrl()` AFTER an ownership
 * or admin-permission check, and the signature expires in minutes. Uploads go
 * to `FOLDERS.VERIFICATION` or `FOLDERS.SELLER_DOCUMENTS`, both of which
 * `config/storage.js` forces to authenticated delivery regardless of what the
 * caller asks for.
 */

const { Schema } = mongoose;

export const DOCUMENT_TYPES = Object.freeze([
  'GST_CERTIFICATE',
  'PAN_CARD',
  'BUSINESS_REGISTRATION',
  'BANK_PROOF',
  'ADDRESS_PROOF',
  'IDENTITY_PROOF',
  'CERTIFICATION',
  'OTHER',
]);

export const DOCUMENT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
});

const sellerDocumentSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    type: { type: String, enum: DOCUMENT_TYPES, required: true },
    label: { type: String, trim: true, maxlength: 120, default: null },

    /** Storage handle only — deliberately no URL. See the note above. */
    storage: {
      publicId: { type: String, required: true },
      resourceType: { type: String, default: 'image' },
      format: { type: String, default: null },
      bytes: { type: Number, default: null },
      originalFilename: { type: String, default: null },
      visibility: { type: String, enum: ['PRIVATE'], default: 'PRIVATE' },
    },

    status: {
      type: String,
      enum: Object.values(DOCUMENT_STATUS),
      default: DOCUMENT_STATUS.PENDING,
      index: true,
    },
    reviewNote: { type: String, trim: true, maxlength: 1000, default: null },

    /** Soft delete: a document cited in a past review decision must survive. */
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

sellerDocumentSchema.index({ seller: 1, type: 1, deletedAt: 1 });
sellerDocumentSchema.index({ seller: 1, createdAt: -1 });

/**
 * Safe projection. Carries no URL and no storage path — a caller that needs
 * to open the file asks for a signed URL through the endpoint that checks
 * permission first.
 */
sellerDocumentSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    id: this._id.toString(),
    type: this.type,
    label: this.label,
    status: this.status,
    reviewNote: this.reviewNote,
    originalFilename: this.storage.originalFilename,
    format: this.storage.format,
    bytes: this.storage.bytes,
    uploadedAt: this.createdAt,
  };
};

const SellerDocument =
  mongoose.models.SellerDocument ?? mongoose.model('SellerDocument', sellerDocumentSchema);

export default SellerDocument;
