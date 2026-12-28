import mongoose from 'mongoose';
import { storeConfigSchema } from './storeConfig.schema.js';

/**
 * ==========================================================================
 *  STORE REVISION (SaaS S6a): one published version of a store's design
 * ==========================================================================
 *
 * Written each time a seller publishes their design, never changed after.
 * Restoring a revision copies it into the DRAFT; the seller then publishes it,
 * which makes a new revision. So the history only grows forward and always
 * says what shoppers saw, and when.
 *
 * The last STORE_REVISIONS_KEPT (20) per store are kept; older ones are
 * removed when a new one is written.
 *
 * `{ store, version }` is unique: two publishes at once cannot both become
 * version N (the second is refused and asked to try again).
 */

const { Schema } = mongoose;

const storeRevisionSchema = new Schema(
  {
    store: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    /** The tenant key, as on every seller-owned collection. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    version: { type: Number, required: true, min: 1 },
    config: { type: storeConfigSchema, required: true },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, required: true },
    /** When this version was a restored older one: which. */
    restoredFrom: { type: Number, default: null },
  },
  { timestamps: false, strict: 'throw' },
);

storeRevisionSchema.index(
  { store: 1, version: -1 },
  { unique: true, name: 'storerevision_store_version_unique' },
);

const StoreRevision =
  mongoose.models.StoreRevision ?? mongoose.model('StoreRevision', storeRevisionSchema);

export default StoreRevision;
