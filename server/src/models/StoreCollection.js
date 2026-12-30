import mongoose from 'mongoose';
import {
  STORE_COLLECTION_HANDLE_PATTERN,
  STORE_COLLECTION_KINDS,
  STORE_COLLECTION_KIND_VALUES,
  STORE_COLLECTION_LIMITS,
} from '../constants/storeSections.js';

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
 * PUBLISHED section uses it.
 *
 * S6c. Each collection has a page, /store/<slug>/collections/<handle>, and
 * comes in two kinds: MANUAL (the products picked here) and CATEGORY (every
 * product of the seller in a platform category and its subcategories, worked
 * out when the page is drawn; `products` stays empty). A HIDDEN collection
 * (`visible: false`) shows nowhere: its page is "not found", and sections and
 * menu links that name it are left out.
 *
 * `handle` is unique per seller (migration 040 backfills collections made
 * before S6c; until then a collection without one is reached by its id).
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
    handle: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: STORE_COLLECTION_LIMITS.handleMax,
      match: STORE_COLLECTION_HANDLE_PATTERN,
      default: undefined,
    },
    kind: {
      type: String,
      enum: STORE_COLLECTION_KIND_VALUES,
      default: STORE_COLLECTION_KINDS.MANUAL,
    },
    /** CATEGORY collections: the platform category (its subcategories included). */
    category: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    visible: { type: Boolean, default: true },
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
// S6c (migration 040). Partial: collections made before S6c have no handle until 040 runs.
storeCollectionSchema.index(
  { seller: 1, handle: 1 },
  {
    name: 'storecollection_seller_handle',
    unique: true,
    partialFilterExpression: { handle: { $type: 'string' } },
  },
);

const StoreCollection =
  mongoose.models.StoreCollection ?? mongoose.model('StoreCollection', storeCollectionSchema);

export default StoreCollection;
