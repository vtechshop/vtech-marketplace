import mongoose from 'mongoose';
import {
  SLUG_REQUEST_STATUS_VALUES,
  STORE_LIMITS,
  STORE_STATUS,
  STORE_STATUS_VALUES,
} from '../constants/stores.js';
import { storeConfigSchema } from './storeConfig.schema.js';

/**
 * ==========================================================================
 *  STORE (SaaS S3): a seller's store at khirana.in/store/<slug>
 * ==========================================================================
 *
 * ONE PER SELLER. `seller` is the tenant key the rest of the platform already
 * uses (SellerProfile._id), and it is unique here. Nothing existing points at
 * a store: products, orders and settlements stay keyed by `seller`.
 *
 * CREATED ONLY WHEN A SELLER FIRST OPENS STORE SETTINGS, as a DRAFT nobody
 * else can see. No account is converted by a migration.
 *
 * THE ADDRESS. `slug` is unique, and so is `slugKey`, its look-alike-folded
 * form (services/storeSlug.js), so two stores cannot have addresses a person
 * would confuse. `slugHistory` keeps addresses a PUBLISHED store gave up (S5),
 * so they keep leading to the store and nobody else can take them. A live
 * store's address changes only through `slugRequest`, which an administrator
 * approves (S5).
 *
 * THE DESIGN (S6a). `design.draft` is what the seller edits; `design.published`
 * is what shoppers see, copied from the draft only when the seller publishes
 * (each publish is kept in StoreRevision, for rolling back). Name, contact and
 * pictures are NOT part of the design: they are the store's identity, shown
 * as soon as they are saved, as before.
 *
 * Sections (S6b), menus and the About page (S6c) are part of the design.
 * WHAT IS NOT HERE YET: membership (S12). `strict: 'throw'` means it cannot be
 * written by accident before then.
 */

const { Schema } = mongoose;

const imageSchema = new Schema(
  {
    publicId: { type: String, required: true },
    url: { type: String, required: true },
    alt: { type: String, trim: true, maxlength: STORE_LIMITS.bannerAltMax, default: null },
  },
  { _id: false, strict: 'throw' },
);

const storeSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    slug: { type: String, required: true, trim: true, lowercase: true },
    slugKey: { type: String, required: true },
    slugHistory: {
      type: [
        new Schema(
          {
            slug: { type: String, required: true },
            key: { type: String, required: true },
            changedAt: { type: Date, required: true },
            changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          },
          { _id: false, strict: 'throw' },
        ),
      ],
      default: [],
    },

    /**
     * S5. A live store's address can change only with an administrator's
     * approval. One request at a time; null when there is none.
     */
    slugRequest: {
      type: new Schema(
        {
          slug: { type: String, required: true },
          key: { type: String, required: true },
          note: {
            type: String,
            trim: true,
            maxlength: STORE_LIMITS.slugRequestNoteMax,
            default: '',
          },
          status: { type: String, enum: SLUG_REQUEST_STATUS_VALUES, required: true },
          requestedAt: { type: Date, required: true },
          requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          decidedAt: { type: Date, default: null },
          decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          reason: {
            type: String,
            trim: true,
            maxlength: STORE_LIMITS.moderationReasonMax,
            default: null,
          },
        },
        { _id: false, strict: 'throw' },
      ),
      default: null,
    },

    name: {
      type: String,
      required: true,
      trim: true,
      minlength: STORE_LIMITS.nameMin,
      maxlength: STORE_LIMITS.nameMax,
    },
    description: { type: String, trim: true, maxlength: STORE_LIMITS.descriptionMax, default: '' },

    contact: {
      email: {
        type: String,
        trim: true,
        lowercase: true,
        maxlength: STORE_LIMITS.emailMax,
        default: null,
      },
      phone: { type: String, trim: true, maxlength: STORE_LIMITS.phoneMax, default: null },
      addressLine: {
        type: String,
        trim: true,
        maxlength: STORE_LIMITS.addressLineMax,
        default: null,
      },
      city: { type: String, trim: true, maxlength: STORE_LIMITS.cityMax, default: null },
      state: { type: String, trim: true, maxlength: STORE_LIMITS.stateMax, default: null },
      pincode: { type: String, trim: true, maxlength: STORE_LIMITS.pincodeMax, default: null },
      /** Whether the address is shown on the store's page. Off unless the seller chooses. */
      showAddress: { type: Boolean, default: false },
    },

    branding: {
      logo: { type: imageSchema, default: null },
      banner: { type: imageSchema, default: null },
    },

    status: { type: String, enum: STORE_STATUS_VALUES, default: STORE_STATUS.DRAFT },
    suspension: {
      type: new Schema(
        {
          reason: { type: String, trim: true, maxlength: 500, required: true },
          by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          at: { type: Date, required: true },
        },
        { _id: false, strict: 'throw' },
      ),
      default: null,
    },
    publishedAt: { type: Date, default: null },
    pausedAt: { type: Date, default: null },

    /** S6a. The store page's design: what the seller edits, and what shoppers see. */
    design: {
      type: new Schema(
        {
          draft: { type: storeConfigSchema, default: () => ({}) },
          published: { type: storeConfigSchema, default: null },
          /** How many times the design has been published; 0 = never. */
          version: { type: Number, default: 0, min: 0 },
          publishedAt: { type: Date, default: null },
          publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
          draftUpdatedAt: { type: Date, default: null },
          /** The revision the draft was restored from, until it is edited or published. */
          restoredFrom: { type: Number, default: null },
          /**
           * S6d. An administrator took the published design down: shoppers see
           * the marketplace's look. Cleared when the seller publishes again.
           */
          removal: {
            type: new Schema(
              {
                reason: { type: String, trim: true, maxlength: 500, required: true },
                by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
                at: { type: Date, required: true },
                /** The version that was live when it was removed. */
                version: { type: Number, default: null },
              },
              { _id: false, strict: 'throw' },
            ),
            default: null,
          },
        },
        { _id: false, strict: 'throw' },
      ),
      default: () => ({}),
    },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, strict: 'throw', minimize: false },
);

storeSchema.index({ seller: 1 }, { unique: true, name: 'store_seller_unique' });
storeSchema.index({ slug: 1 }, { unique: true, name: 'store_slug_unique' });
storeSchema.index({ slugKey: 1 }, { unique: true, name: 'store_slugkey_unique' });
storeSchema.index({ 'slugHistory.key': 1 }, { name: 'store_slug_history' });
storeSchema.index({ status: 1, updatedAt: -1 }, { name: 'store_status' });

const Store = mongoose.models.Store ?? mongoose.model('Store', storeSchema);

export default Store;
