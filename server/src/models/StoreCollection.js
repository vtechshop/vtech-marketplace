import mongoose from 'mongoose';
import { STORE_COLLECTION_LIMITS } from '../constants/storeSections.js';

/**
 * ==========================================================================
 *  STORE COLLECTION (SaaS S6b): a store's own hand-picked set of products
 * ==========================================================================
 *
 * A seller groups some of their own products ("Festive picks") and shows the
 * group on their home page with a Featured collection section. Only the
 * seller's own products can be in it (checked by the service), and shoppers
 * see only the ones on sale, by the marketplace's usual rules.
 *
 * Collections are content, like products: a change shows at once wherever a
 * PUBLISHED section uses it. Category collections, collection pages and
 * navigation come with S6c.
 *
 * `seller` is the tenant key, as on every seller-owned collection.
 */

const { Schema } = mongoose;

const storeCollectionSchema = new Schema(
  {
    store: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: STORE_COLLECTION_LIMITS.titleMin,
      maxlength: STORE_COLLECTION_LIMITS.titleMax,
    },
    description: {
      type: String,
      trim: true,
      maxlength: STORE_COLLECTION_LIMITS.descriptionMax,
      default: '',
    },
    products: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
      default: [],
      validate: {
        validator: (value) => value.length <= STORE_COLLECTION_LIMITS.productsMax,
        message: `A collection holds at most ${STORE_COLLECTION_LIMITS.productsMax} products`,
      },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw' },
);

storeCollectionSchema.index({ seller: 1, updatedAt: -1 }, { name: 'storecollection_seller' });

const StoreCollection =
  mongoose.models.StoreCollection ?? mongoose.model('StoreCollection', storeCollectionSchema);

export default StoreCollection;
