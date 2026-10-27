import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  STOREFRONT BANNER — a Home banner an administrator manages
 * ==========================================================================
 *
 * The artwork IS the banner: an image uploaded through the platform's own
 * storage (never a URL a client typed), shown in full on the Home of its
 * channel — the retail Home (website and app alike; one record drives both) or
 * the Wholesale Home.
 *
 * `product` is optional. When set, the banner leads to that product — and is
 * shown only while the product is itself visible on the storefront, so a banner
 * can never become a way round the catalogue's own rules.
 *
 * `image.width`/`height` are the upload's own dimensions, so a page can reserve
 * exactly the right shape and show the image whole, never stretched.
 *
 * Deleting a banner removes the record (the audit log keeps its history) and
 * its own image; nothing else ever references either.
 */

const { Schema } = mongoose;

const storefrontBannerSchema = new Schema(
  {
    /** The administrators' own label for it. Never shown to shoppers. */
    name: { type: String, required: true, trim: true, maxlength: 120 },
    /** What a screen reader says for the image — the image is the whole banner. */
    altText: { type: String, required: true, trim: true, maxlength: 250 },

    image: {
      url: { type: String, required: true },
      publicId: { type: String, required: true },
      width: { type: Number, default: null, min: 1 },
      height: { type: Number, default: null, min: 1 },
      format: { type: String, default: null },
      bytes: { type: Number, default: null, min: 0 },
    },

    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },

    /**
     * Which Home shows it: the retail Home (B2C — the website and the app) or
     * the Wholesale Home (B2B). Each banner is for exactly one. A record from
     * before this field existed has none, and is read as B2C — it was a retail
     * Home banner — so no data had to change.
     */
    channel: { type: String, enum: ['B2C', 'B2B'], default: 'B2C' },

    isActive: { type: Boolean, default: true },
    /** Lower first. Ties fall back to the oldest first. */
    position: { type: Number, default: 0, min: 0 },
    /** Optional window. Outside it the banner is not shown, whatever `isActive` says. */
    startAt: { type: Date, default: null },
    endAt: { type: Date, default: null },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

// The storefront read: live banners in order.
storefrontBannerSchema.index({ isActive: 1, position: 1, createdAt: 1 });

const StorefrontBanner =
  mongoose.models.StorefrontBanner || mongoose.model('StorefrontBanner', storefrontBannerSchema);

export default StorefrontBanner;
