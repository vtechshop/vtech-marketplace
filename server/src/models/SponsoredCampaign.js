import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  AD_PRICING_MODEL,
  AD_PRICING_MODEL_VALUES,
  CAMPAIGN_END_REASON_VALUES,
  CAMPAIGN_STATUS,
  CAMPAIGN_STATUS_VALUES,
  CAMPAIGN_TARGET_VALUES,
  CHANNELS,
  CHANNEL_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SPONSORED CAMPAIGN — paid placement for a product a seller already lists.
 * ==========================================================================
 *
 * SPONSOR IS NOT A ROLE
 * ---------------------
 * There is no sponsor account and no sponsor login. A campaign belongs to a
 * SellerProfile, and an authorised vendor user creates it with
 * `SPONSORSHIP_MANAGE` — a permission the VENDOR bundle already carries. An
 * administrator moderates it with `SPONSORSHIP_MODERATE`, which appears only in
 * the ADMIN row. Adding a role would have meant a second identity for the same
 * business, which is the thing this codebase has refused since Phase B.
 *
 * THIS IS NOT A SECOND PRODUCT SYSTEM
 * -----------------------------------
 * A campaign holds a REFERENCE to a product and nothing else about it — no
 * name, no price, no copy of the listing. `Product.js` is frozen and gains no
 * sponsorship field. Everything a served ad shows is read from the product
 * through the normal DTO at serve time, which is what makes it impossible for
 * a campaign to keep showing a listing the seller has since unpublished.
 *
 * THE BUDGET INVARIANT
 * --------------------
 *      budget = spend + remainingBudget
 *
 * `remainingBudget` is STORED rather than derived, and that is deliberate: it
 * is the field the atomic charge matches on. Exactly the arrangement
 * `Inventory.available` uses for the same reason —
 *
 *      updateOne({ remainingBudget: { $gte: charge } },
 *                { $inc: { spend: +charge, remainingBudget: -charge } })
 *
 * — is a single atomic operation that cannot oversell a budget however many
 * clicks arrive at once. Computing `budget - spend` in application code and
 * then writing would be the read-modify-write race that I14 forbids.
 *
 * MONEY
 * -----
 * Integer paise throughout: `budget`, `spend`, `remainingBudget`, `bidAmount`.
 * No float, no formatted string.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: CAMPAIGN_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: ['SELLER', 'ADMIN', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const sponsoredCampaignSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },
    /** The person at the seller who created it. Audit needs both. */
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    name: { type: String, required: true, trim: true, maxlength: 120 },

    status: {
      type: String,
      enum: CAMPAIGN_STATUS_VALUES,
      default: CAMPAIGN_STATUS.DRAFT,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    /* --- Targeting. Two options, not an engine. --------------------------- */

    targetType: { type: String, enum: CAMPAIGN_TARGET_VALUES, required: true },
    /** Set when targetType is PRODUCT. A reference — never a copy. */
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    /** Set when targetType is CATEGORY. The seller's products in it are eligible. */
    category: { type: Schema.Types.ObjectId, ref: 'Category', default: null },

    /**
     * Which storefront this serves on. B2C only in this phase.
     *
     * A wholesale placement would have to expose a wholesale price to be worth
     * anything, and the B2C catalogue must never carry one — so the schema
     * allows the value and the service refuses it, rather than the field
     * silently not existing when B2B placement is built.
     */
    channel: { type: String, enum: CHANNEL_VALUES, default: CHANNELS.B2C },

    /* --- Money. See the invariant in the header. -------------------------- */

    budget: moneyField({ required: true, min: 1 }),
    spend: moneyField({ required: true, default: 0 }),
    /** STORED, not derived. The field the atomic charge matches on. */
    remainingBudget: moneyField({ required: true }),

    pricingModel: {
      type: String,
      enum: AD_PRICING_MODEL_VALUES,
      default: AD_PRICING_MODEL.CPC,
    },
    /** What one charged event costs. Integer paise. */
    bidAmount: moneyField({ required: true, min: 1 }),

    /* --- Schedule --------------------------------------------------------- */

    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },

    /* --- Moderation ------------------------------------------------------- */

    submittedAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },

    pausedAt: { type: Date, default: null },
    pauseReason: { type: String, trim: true, maxlength: 500, default: null },

    endedAt: { type: Date, default: null },
    endReason: { type: String, enum: CAMPAIGN_END_REASON_VALUES, default: null },

    /**
     * Counters, incremented by the same atomic update that charges. Derived
     * figures like CTR are computed on read from these — never stored, because
     * a stored ratio is a number that can disagree with its own inputs.
     */
    stats: {
      impressions: { type: Number, default: 0, min: 0 },
      clicks: { type: Number, default: 0, min: 0 },
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/** The seller's own campaign list, filtered by state. */
sponsoredCampaignSchema.index({ seller: 1, status: 1, createdAt: -1 });
/**
 * THE serving query: live campaigns, in date, with money left.
 *
 * Field order matters — the equality on `status` and `channel` narrows first,
 * then the two range conditions. `remainingBudget` last, because it is the
 * least selective of the four.
 */
sponsoredCampaignSchema.index({ status: 1, channel: 1, startAt: 1, endAt: 1, remainingBudget: 1 });
/** Resolving which campaigns target a product, or a category. */
sponsoredCampaignSchema.index({ product: 1, status: 1 });
sponsoredCampaignSchema.index({ category: 1, status: 1 });
/** The administrator's moderation queue. */
sponsoredCampaignSchema.index({ status: 1, submittedAt: 1 });

/** States in which a campaign is finished. */
sponsoredCampaignSchema.statics.TERMINAL = Object.freeze([
  CAMPAIGN_STATUS.ENDED,
  CAMPAIGN_STATUS.REJECTED,
]);

/** States a seller may still edit the campaign's terms from. */
sponsoredCampaignSchema.statics.EDITABLE = Object.freeze([CAMPAIGN_STATUS.DRAFT]);

/**
 * Is this campaign servable RIGHT NOW?
 *
 * Re-checks the schedule against the clock rather than trusting the status. A
 * campaign that is still marked ACTIVE but whose `endAt` has passed must not
 * serve, and waiting for a sweep to notice would mean serving it in the
 * meantime (I17).
 */
sponsoredCampaignSchema.methods.isServable = function isServable(now = new Date()) {
  return (
    this.status === CAMPAIGN_STATUS.ACTIVE &&
    this.remainingBudget > 0 &&
    this.startAt <= now &&
    this.endAt > now
  );
};

/** Clicks per thousand impressions, in integer basis points. Derived on read. */
sponsoredCampaignSchema.virtual('ctrBasisPoints').get(function ctrBasisPoints() {
  const impressions = this.stats?.impressions ?? 0;
  if (impressions === 0) return 0;
  // Integer arithmetic: clicks ≤ 1e9, × 10000 = 1e13, well inside 2^53.
  return Math.round(((this.stats?.clicks ?? 0) * 10_000) / impressions);
});

/**
 * The seller's view.
 *
 * Carries the money because it is theirs. Carries no other seller's anything,
 * and nothing about who saw the ad — there is no viewer identity recorded
 * anywhere in this domain.
 */
sponsoredCampaignSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    id: this._id.toString(),
    name: this.name,
    status: this.status,
    targetType: this.targetType,
    productId: this.product?.toString() ?? null,
    categoryId: this.category?.toString() ?? null,
    channel: this.channel,
    budget: this.budget,
    spend: this.spend,
    remainingBudget: this.remainingBudget,
    pricingModel: this.pricingModel,
    bidAmount: this.bidAmount,
    startAt: this.startAt,
    endAt: this.endAt,
    submittedAt: this.submittedAt,
    approvedAt: this.approvedAt,
    rejectedAt: this.rejectedAt,
    rejectionReason: this.rejectionReason,
    pausedAt: this.pausedAt,
    endedAt: this.endedAt,
    endReason: this.endReason,
    stats: {
      impressions: this.stats?.impressions ?? 0,
      clicks: this.stats?.clicks ?? 0,
      ctrBasisPoints: this.ctrBasisPoints,
    },
    isServable: this.isServable(),
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      byType: event.byType,
      note: event.note,
    })),
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

/** The moderator's view. Adds the seller, which the seller's own view omits. */
sponsoredCampaignSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toSellerJSON(),
    sellerId: this.seller?.toString?.() ?? String(this.seller),
    createdBy: this.createdBy?.toString?.() ?? String(this.createdBy),
  };
};

/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * Ad serving, on the storefront's hot path. The eligibility index above
 * matches the filter exactly and provides no ordering, so every listing page
 * sorted the FULL eligible campaign set in memory to take the top few. This
 * one walks in bid order and stops, leaving the date and budget bounds as
 * residual filters — the right trade, because a campaign that is ACTIVE is
 * usually also in-window and in-budget.
 */
sponsoredCampaignSchema.index({ status: 1, channel: 1, bidAmount: -1, createdAt: 1 }, { name: 'serve_by_bid' });

const SponsoredCampaign =
  mongoose.models.SponsoredCampaign ??
  mongoose.model('SponsoredCampaign', sponsoredCampaignSchema);

export default SponsoredCampaign;
