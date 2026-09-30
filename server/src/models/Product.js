import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  CHANNELS,
  CHANNEL_VALUES,
  INVENTORY_MODE,
  INVENTORY_MODE_VALUES,
  PRODUCT_STATUS,
  PRODUCT_STATUS_VALUES,
  WARRANTY_PROVIDER,
  WARRANTY_PROVIDER_VALUES,
} from '../constants/status.js';

/**
 * ONE PRODUCT (§8, §68.6-10).
 *
 * ==========================================================================
 *  FROZEN SCHEMA — Phase 0 contract.
 *
 *  Both engineers depend on this shape. Person 2 owns this file — the vendor
 *  catalog is the supply side. Person 1 reads it only through productService,
 *  which returns an immutable ProductDTO, never by writing to this collection
 *  directly. Changing a field here is a cross-team decision, not a local edit.
 *  See docs/PRODUCT_SERVICE_CONTRACT.md.
 * ==========================================================================
 *
 * The architecture the spec demands, and the reason for it
 * -------------------------------------------------------
 * A product is ONE document. Common data is stored once; the retail and
 * wholesale offers are embedded CONFIGURATIONS on it, not separate products and
 * not separate collections. A vendor listing the same machine to consumers and
 * to distributors maintains one SKU, one description, one image set — and two
 * independent commercial configurations.
 *
 *   PRODUCT
 *   ├── common data ....... name, category, media, specs, variants
 *   ├── channels[] ........ which marketplaces this listing appears in
 *   ├── b2c {} ............ retail price, delivery, returns, support
 *   └── b2b {} ............ wholesale price, MOQ, tiers, lead time, terms
 *
 * §68.9-10: the two configurations never overwrite each other. They are
 * separate sub-documents precisely so a retail repricing cannot touch a
 * wholesale contract price.
 *
 * Money
 * -----
 * Every amount below is an INTEGER in minor units (paise) via moneyField().
 * The validator rejects decimals at the schema level, so no service can
 * persist a float even by mistake. See utils/money.js.
 *
 * NOT in Phase 0: routes, controller, service. This is the schema only.
 */

const { Schema } = mongoose;

/* ------------------------------------------------------------------------ *
 * B2C configuration (§11)
 * ------------------------------------------------------------------------ */

const b2cConfigSchema = new Schema(
  {
    // Pricing — all minor units
    mrp: moneyField({ required: true }),
    retailPrice: moneyField({ required: true }),
    offerPrice: moneyField(),
    taxRateBasisPoints: { type: Number, min: 0, max: 10_000, default: 0 },

    // Inventory intent (actual counts live in the Inventory collection)
    minimumOrderQuantity: { type: Number, min: 1, default: 1 },
    unit: { type: String, trim: true, default: 'piece' },

    // Delivery
    deliveryAvailable: { type: Boolean, default: true },
    deliveryChargeMinor: moneyField({ default: 0 }),
    freeDeliveryThresholdMinor: moneyField(),
    estimatedDeliveryDays: { type: Number, min: 0 },
    serviceablePincodes: [{ type: String, trim: true }],
    serviceableLocations: [{ type: String, trim: true }],

    // Packaging
    packSize: { type: Number, min: 1, default: 1 },
    unitsPerPack: { type: Number, min: 1, default: 1 },
    packagingNotes: { type: String, trim: true, maxlength: 500 },

    // Returns
    returnAvailable: { type: Boolean, default: false },
    replacementAvailable: { type: Boolean, default: false },
    refundAvailable: { type: Boolean, default: false },
    returnWindowDays: { type: Number, min: 0, default: 0 },
    returnConditions: { type: String, trim: true, maxlength: 2000 },

    // Customer support
    support: {
      contactName: { type: String, trim: true },
      phone: { type: String, trim: true },
      email: { type: String, trim: true, lowercase: true },
      whatsapp: { type: String, trim: true },
      businessHours: { type: String, trim: true },
    },
  },
  { _id: false },
);

// The offer price is what the customer pays; it must not exceed the list price.
b2cConfigSchema.pre('validate', function validateB2cPricing() {
  if (this.retailPrice != null && this.mrp != null && this.retailPrice > this.mrp) {
    this.invalidate('retailPrice', 'Retail price cannot exceed MRP');
  }
  if (this.offerPrice != null && this.retailPrice != null && this.offerPrice > this.retailPrice) {
    this.invalidate('offerPrice', 'Offer price cannot exceed the retail price');
  }
});

/* ------------------------------------------------------------------------ *
 * B2B configuration (§12)
 * ------------------------------------------------------------------------ */

/**
 * A quantity band. `maxQuantity: null` means "and above" — the open-ended top
 * tier. Tier pricing is resolved SERVER-SIDE only (§68.13); the client never
 * computes which band applies.
 */
const tierPriceSchema = new Schema(
  {
    minQuantity: { type: Number, required: true, min: 1 },
    maxQuantity: { type: Number, default: null, min: 1 },
    unitPrice: moneyField({ required: true }),
  },
  { _id: false },
);

const b2bConfigSchema = new Schema(
  {
    // Pricing
    wholesalePrice: moneyField({ required: true }),
    moq: { type: Number, required: true, min: 1 },
    maxOrderQuantity: { type: Number, default: null, min: 1 },
    moqUnit: { type: String, trim: true, default: 'piece' },
    tierPrices: { type: [tierPriceSchema], default: [] },
    taxRateBasisPoints: { type: Number, min: 0, max: 10_000, default: 0 },

    // Supply
    leadTimeDays: { type: Number, min: 0 },
    readyStock: { type: Boolean, default: false },
    madeToOrder: { type: Boolean, default: false },
    productionCapacity: { type: Number, min: 0 },
    monthlyCapacity: { type: Number, min: 0 },

    // Packaging
    wholesalePackaging: { type: String, trim: true, maxlength: 500 },
    packSize: { type: Number, min: 1 },
    cartonSize: { type: String, trim: true },
    unitsPerCarton: { type: Number, min: 1 },
    customPackagingAvailable: { type: Boolean, default: false },

    // Samples
    sampleAvailable: { type: Boolean, default: false },
    samplePriceMinor: moneyField(),
    sampleShippingMinor: moneyField(),
    sampleLeadTimeDays: { type: Number, min: 0 },

    // Delivery
    deliveryLocations: [{ type: String, trim: true }],
    deliveryTimeDays: { type: Number, min: 0 },
    shippingTerms: { type: String, trim: true, maxlength: 1000 },
    minimumShippingQuantity: { type: Number, min: 1 },

    // Payment
    advancePaymentRequired: { type: Boolean, default: false },
    advancePercentBasisPoints: { type: Number, min: 0, max: 10_000, default: 0 },
    paymentTerms: { type: String, trim: true, maxlength: 1000 },
    creditAvailable: { type: Boolean, default: false },
    creditTerms: { type: String, trim: true, maxlength: 1000 },

    // Enquiry capabilities — these gate the RFQ and chat entry points (§21)
    quoteAvailable: { type: Boolean, default: true },
    bulkInquiryEnabled: { type: Boolean, default: true },
    rfqEnabled: { type: Boolean, default: true },
    negotiationEnabled: { type: Boolean, default: true },
    chatEnabled: { type: Boolean, default: true },

    // Business contact
    contact: {
      personName: { type: String, trim: true },
      designation: { type: String, trim: true },
      salesManager: { type: String, trim: true },
      email: { type: String, trim: true, lowercase: true },
      phone: { type: String, trim: true },
      whatsapp: { type: String, trim: true },
      procurementContact: { type: String, trim: true },
      businessHours: { type: String, trim: true },
    },

    // Wholesale terms
    terms: {
      quality: { type: String, trim: true, maxlength: 2000 },
      delivery: { type: String, trim: true, maxlength: 2000 },
      payment: { type: String, trim: true, maxlength: 2000 },
      packaging: { type: String, trim: true, maxlength: 2000 },
      cancellation: { type: String, trim: true, maxlength: 2000 },
      notes: { type: String, trim: true, maxlength: 2000 },
    },
  },
  { _id: false },
);

/**
 * Tier bands must be contiguous-or-gapped but never OVERLAPPING — two bands
 * matching one quantity means two possible prices for the same order, which is
 * a dispute waiting to happen.
 */
b2bConfigSchema.pre('validate', function validateB2bTiers() {
  const tiers = [...(this.tierPrices ?? [])].sort((a, b) => a.minQuantity - b.minQuantity);

  for (let i = 0; i < tiers.length; i += 1) {
    const tier = tiers[i];

    if (tier.maxQuantity != null && tier.maxQuantity < tier.minQuantity) {
      this.invalidate(
        'tierPrices',
        `Tier starting at ${tier.minQuantity} ends below where it begins`,
      );
      return;
    }

    const next = tiers[i + 1];
    if (!next) continue;

    if (tier.maxQuantity == null) {
      this.invalidate('tierPrices', 'Only the highest tier may be open-ended');
      return;
    }
    if (next.minQuantity <= tier.maxQuantity) {
      this.invalidate(
        'tierPrices',
        `Tiers overlap: ${tier.minQuantity}-${tier.maxQuantity} and ${next.minQuantity}+`,
      );
      return;
    }
  }

  // The lowest band cannot start below the MOQ, or the tier table contradicts
  // the minimum order the seller declared.
  if (tiers.length > 0 && this.moq != null && tiers[0].minQuantity < this.moq) {
    this.invalidate('tierPrices', `The lowest tier starts below the MOQ of ${this.moq}`);
  }
});

/* ------------------------------------------------------------------------ *
 * Common product data (§8)
 * ------------------------------------------------------------------------ */

const specificationSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 120 },
    value: { type: String, required: true, trim: true, maxlength: 600 },
    group: { type: String, trim: true, maxlength: 120 },
  },
  { _id: false },
);

/**
 * The product's warranty, as its seller states it. OPTIONAL and additive: a
 * product without one simply has no `warranty`, and nothing is inferred for
 * it. Common data — a warranty belongs to the product, not to how it is sold,
 * so retail and wholesale buyers see the same one.
 */
const warrantySchema = new Schema(
  {
    /** Length of cover, in months: 12 is "1 year". */
    months: { type: Number, required: true, min: 1, max: 600 },
    provider: { type: String, enum: WARRANTY_PROVIDER_VALUES, default: WARRANTY_PROVIDER.MANUFACTURER },
    /** What is covered, in the seller's words. */
    coverage: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const mediaAssetSchema = new Schema(
  {
    url: { type: String, required: true, trim: true },
    publicId: { type: String, trim: true },
    kind: { type: String, enum: ['IMAGE', 'VIDEO', 'DOCUMENT'], required: true },
    alt: { type: String, trim: true, maxlength: 300 },
    position: { type: Number, default: 0 },
    /** Product media is public by design; private files never live here. */
    visibility: { type: String, enum: ['PUBLIC'], default: 'PUBLIC' },
  },
  { _id: false },
);

const productSchema = new Schema(
  {
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'SellerProfile',
      required: true,
      index: true,
    },

    // Identity
    name: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, trim: true, lowercase: true, index: true },
    brand: { type: String, trim: true, maxlength: 120 },
    sku: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    productCode: { type: String, trim: true, maxlength: 60 },

    // Classification
    category: { type: Schema.Types.ObjectId, ref: 'Category', required: true, index: true },
    subcategory: { type: Schema.Types.ObjectId, ref: 'Category', default: null },

    // Content
    description: { type: String, trim: true, maxlength: 20_000 },
    shortDescription: { type: String, trim: true, maxlength: 500 },
    features: [{ type: String, trim: true, maxlength: 300 }],
    specifications: { type: [specificationSchema], default: [] },
    warranty: { type: warrantySchema, default: undefined },
    media: { type: [mediaAssetSchema], default: [] },

    /**
     * Which marketplaces this listing appears in (§5, §10, §14).
     *
     * Backend enforces visibility from this field — a B2C buyer's query filters
     * on channels: 'B2C' server-side. §68.42: never a frontend-only filter.
     */
    channels: {
      type: [{ type: String, enum: CHANNEL_VALUES }],
      default: [CHANNELS.B2C],
      validate: {
        validator: (channels) => Array.isArray(channels) && channels.length > 0,
        message: 'A product must belong to at least one selling channel',
      },
      index: true,
    },

    // The two independent configurations. Present only when the channel is on.
    b2c: { type: b2cConfigSchema, default: undefined },
    b2b: { type: b2bConfigSchema, default: undefined },

    /**
     * Stored explicitly rather than inferred (decision C5, §43). SHARED draws
     * both channels from one pool; SPLIT keeps separate buckets.
     */
    inventoryMode: {
      type: String,
      enum: INVENTORY_MODE_VALUES,
      default: INVENTORY_MODE.SHARED,
    },

    // Lifecycle (§67). Product approval is INDEPENDENT of seller approval (§4).
    status: {
      type: String,
      enum: PRODUCT_STATUS_VALUES,
      default: PRODUCT_STATUS.DRAFT,
      index: true,
    },
    publishedAt: { type: Date, default: null },
    archivedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/* ------------------------------------------------------------------------ *
 * Indexes
 * ------------------------------------------------------------------------ */

// A seller's SKUs are unique to that seller, not globally.
productSchema.index({ seller: 1, sku: 1 }, { unique: true });
// The marketplace listing query: published products in a channel and category.
productSchema.index({ channels: 1, status: 1, category: 1 });
// The seller dashboard query.
productSchema.index({ seller: 1, status: 1, updatedAt: -1 });
productSchema.index({ name: 'text', description: 'text', brand: 'text' });

/**
 * Phase M. The storefront's DEFAULT ordering.
 *
 * This is the one index added to an otherwise frozen file, and it is a storage
 * concern only — no field, no type, no DTO and no API contract changes, so
 * nothing that the freeze exists to protect is touched.
 *
 * IT IS ADDED ON MEASURED EVIDENCE, not assumption. `explain()` on the default
 * listing — `{channels, status}` sorted by `publishedAt` — returned:
 *
 *     SORT -> FETCH -> IXSCAN   using channels_1_status_1_category_1
 *
 * The existing index serves the MATCH but not the ORDER, so every storefront
 * page load performed a blocking in-memory sort. That is invisible on a small
 * catalogue and fatal on a large one: a blocking sort has a 32MB ceiling and
 * fails the query outright once the matched set exceeds it. The busiest query
 * in the platform would start returning errors at exactly the point the
 * catalogue became worth having.
 *
 * THE KEY PATTERN MATCHES THE SORT SPEC EXACTLY, and it has to.
 *
 * MongoDB serves a sort from an index only when the sort is a continuation of
 * the key pattern. A first attempt at `{channels, status, publishedAt}` did NOT
 * work — the storefront sorts by `publishedAt, createdAt, _id` (the last two
 * being the tie-breakers that make pagination stable), and those extra keys put
 * the sort back in memory. Measured, both ways:
 *
 *     {channels, status, publishedAt}                   SORT -> FETCH -> IXSCAN
 *     {channels, status, publishedAt, createdAt, _id}   LIMIT -> FETCH -> IXSCAN
 *
 * The second has no SORT stage at all. Directions match the sort too: a
 * descending sort over an ascending key would force a reverse walk the planner
 * will not do for a compound suffix.
 */
productSchema.index(
  { channels: 1, status: 1, publishedAt: -1, createdAt: -1, _id: -1 },
  { name: 'storefront_recent' },
);

/**
 * PHASE N3 — the vendor's own catalogue, with no status filter.
 *
 * The second and last index added to this frozen file. No field, type,
 * validator, DTO or API shape changes; this is one line of index metadata,
 * added because measurement said the alternative does not exist.
 *
 * THE QUERY
 * ---------
 *   Product.find({ channels, seller }).sort({ updatedAt: -1 })
 *
 * `productService.list()` omits `status` entirely when the vendor dashboard
 * asks for `includeUnpublished` — which it always does, because a vendor's
 * catalogue screen must show their drafts. That is the view that opens by
 * default, so it is the one every vendor loads first.
 *
 * MEASURED, against Atlas
 * -----------------------
 *   before   SORT  -> FETCH -> IXSCAN(seller_1)
 *   after    LIMIT -> FETCH -> IXSCAN(seller_products_recent)
 *
 * `seller_1_status_1_updatedAt_-1` from Phase C cannot serve it: with `status`
 * absent from the query, `updatedAt` is not a continuation of the key pattern.
 *
 * THE SCHEMA-FREE ALTERNATIVE WAS TRIED AND FAILED
 * ------------------------------------------------
 * MongoDB can sometimes avoid a blocking sort without a new index by turning a
 * skipped equality key into a bounded `$in` — the "explode for sort" plan. So
 * the query was re-explained with `status: { $in: <every product status> }`,
 * which is the same result set expressed so the existing three-key index could
 * be used end to end:
 *
 *   Product.find({ channels, seller, status: { $in: [...] } })
 *     -> SORT -> FETCH -> IXSCAN(channels_1_status_1_category_1)
 *
 * Still blocking. `channels` is an ARRAY, so any index leading with it is
 * multikey, and a multikey key cannot provide an ordering for a field that
 * follows it — one document occupies several index entries. The same test on
 * `Order.find({ sellers, status: { $in: [...] } })` failed for the same reason.
 *
 * That is what makes this necessary rather than convenient: there is no way to
 * write the query that removes the blocking sort, and a blocking sort does not
 * degrade past MongoDB's 32MB ceiling — it fails outright. A vendor with a
 * large enough catalogue would find their product list simply stops loading.
 */
productSchema.index({ seller: 1, updatedAt: -1 }, { name: 'seller_products_recent' });

/* ------------------------------------------------------------------------ *
 * Cross-channel validation (§13)
 * ------------------------------------------------------------------------ */

/**
 * A declared channel must carry its configuration, and an undeclared channel
 * must not. This is what stops a half-configured listing reaching a
 * marketplace (§13, §68.17).
 */
productSchema.pre('validate', function validateChannelConfiguration() {
  const channels = this.channels ?? [];

  if (channels.includes(CHANNELS.B2C) && !this.b2c) {
    this.invalidate('b2c', 'B2C is enabled for this product but no B2C configuration was provided');
  }
  if (channels.includes(CHANNELS.B2B) && !this.b2b) {
    this.invalidate('b2b', 'B2B is enabled for this product but no B2B configuration was provided');
  }
  if (!channels.includes(CHANNELS.B2C) && this.b2c) {
    this.invalidate('b2c', 'B2C configuration is present but the B2C channel is not enabled');
  }
  if (!channels.includes(CHANNELS.B2B) && this.b2b) {
    this.invalidate('b2b', 'B2B configuration is present but the B2B channel is not enabled');
  }
});

/* ------------------------------------------------------------------------ *
 * Read helpers — the only sanctioned way to ask channel questions
 * ------------------------------------------------------------------------ */

productSchema.virtual('isRetail').get(function isRetail() {
  return this.channels?.includes(CHANNELS.B2C) ?? false;
});

productSchema.virtual('isWholesale').get(function isWholesale() {
  return this.channels?.includes(CHANNELS.B2B) ?? false;
});

/**
 * Resolve the applicable wholesale unit price for a quantity, SERVER-SIDE.
 * Returns minor units. Falls back to the base wholesale price when no band
 * matches. Never reimplement this in a controller or on the client (§68.13).
 */
productSchema.methods.resolveTierPrice = function resolveTierPrice(quantity) {
  if (!this.b2b) return null;
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new TypeError(`quantity must be a positive integer, received: ${quantity}`);
  }

  const match = (this.b2b.tierPrices ?? []).find(
    (tier) =>
      quantity >= tier.minQuantity && (tier.maxQuantity == null || quantity <= tier.maxQuantity),
  );

  return match ? match.unitPrice : this.b2b.wholesalePrice;
};

/** MOQ check, server-side (§68.12). */
productSchema.methods.meetsMoq = function meetsMoq(quantity) {
  if (!this.b2b) return false;
  return Number.isInteger(quantity) && quantity >= this.b2b.moq;
};

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.
const Product = mongoose.models.Product ?? mongoose.model('Product', productSchema);

export default Product;
export { b2cConfigSchema, b2bConfigSchema, tierPriceSchema };
