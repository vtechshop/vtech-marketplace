import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  STORE IMAGE (SaaS S6b): a picture a seller uploaded for their sections
 * ==========================================================================
 *
 * The record of an upload: which store it belongs to, and the address the
 * storage service gave it. A section names a picture by its `publicId`; the
 * server accepts it only if this store has a record for it, and always takes
 * the address from here, never from a request. So a section can only show the
 * store's own uploads, and never an outside address.
 */

const { Schema } = mongoose;

const storeImageSchema = new Schema(
  {
    store: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    publicId: { type: String, required: true },
    url: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw' },
);

storeImageSchema.index(
  { store: 1, publicId: 1 },
  { unique: true, name: 'storeimage_store_public_id' },
);

const StoreImage = mongoose.models.StoreImage ?? mongoose.model('StoreImage', storeImageSchema);

export default StoreImage;
