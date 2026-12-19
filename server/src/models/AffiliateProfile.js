import mongoose from 'mongoose';
import { AFFILIATE_STATUS, AFFILIATE_STATUS_VALUES, CHANNELS, CHANNEL_VALUES } from '../constants/status.js';
import { basisPointsField, moneyField } from '../utils/money.js';

/**
 * ==========================================================================
 *  AFFILIATE PROFILE — a promotion account. Person 2 owns it.
 * ==========================================================================
 *
 * ONE PERSON, ONE ACCOUNT, SEVERAL CAPABILITIES
 * ---------------------------------------------
 * Joining the affiliate programme does NOT create a second login. It creates a
 * profile against the user who is already signed in and adds the AFFILIATE role
 * to their existing roles array — exactly the arrangement `SellerProfile` uses.
 * Somebody who shops, sells and promotes has one email, one password and one
 * session, and the unique index on `user` makes a second affiliate identity
 * impossible at the database level rather than by convention.
 *
 * AN AFFILIATE IS NOT A SELLER
 * ----------------------------
 * Nothing here grants a seller capability, and the AFFILIATE permission bundle
 * deliberately contains no seller, admin or sponsorship permission. The two
 * profiles are separate collections against the same user precisely so that
 * neither can quietly inherit the other's powers.
 *
 * THE REFERRAL CODE IS SERVER-GENERATED
 * -------------------------------------
 * Never chosen by the applicant. A user-picked code is either a collision
 * problem or an impersonation problem — "amazon", "official", a competitor's
 * brand — and neither is worth the convenience. It is generated from a
 * restricted alphabet, stored uppercase, and carries a unique index.
 *
 * Once the code has attributed anything it is frozen: `codeLockedAt` is set on
 * first attribution and `affiliateService` refuses to rotate a locked code.
 * Rotating a code that is already in circulation would orphan every link
 * already published.
 *
 * THE TOTALS ARE A CACHE
 * ----------------------
 * `stats` is a roll-up of the Commission collection so a dashboard renders
 * without an aggregation per view. The commissions are the record; these are
 * derived, and `affiliateService.recomputeStats` rebuilds them from scratch.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: AFFILIATE_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

const affiliateProfileSchema = new Schema(
  {
    /** One profile per account. The unique index is the guarantee. */
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },

    /** How the affiliate wants to be identified in reports. Not an identity. */
    displayName: { type: String, required: true, trim: true, maxlength: 120 },
    website: { type: String, trim: true, maxlength: 300, default: null },
    promotionMethod: { type: String, trim: true, maxlength: 1000, default: null },

    /** Server-generated, uppercase, unique. See the header. */
    referralCode: { type: String, required: true, unique: true, trim: true, uppercase: true },
    /** Set at first attribution. After this the code cannot be rotated. */
    codeLockedAt: { type: Date, default: null },

    status: {
      type: String,
      enum: AFFILIATE_STATUS_VALUES,
      default: AFFILIATE_STATUS.PENDING,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    /**
     * Commission configuration.
     *
     * INTEGER BASIS POINTS, never a percentage float. 500 = 5%. An affiliate
     * may be given their own rate; absent one, `affiliateService` falls back to
     * the platform default from the environment.
     */
    commissionRateBasisPoints: basisPointsField(),
    /** An optional override for wholesale orders, which carry thinner margins. */
    b2bCommissionRateBasisPoints: basisPointsField(),

    /**
     * Which channels this affiliate may earn from.
     *
     * B2C only by default. Wholesale commission is opt-in per affiliate because
     * a B2B order can be a hundred times the size of a retail one, and a rate
     * that is sensible for the first is ruinous for the second.
     */
    eligibleChannels: {
      type: [{ type: String, enum: CHANNEL_VALUES }],
      default: () => [CHANNELS.B2C],
    },

    /** Days a referral keeps attributing. Null falls back to the platform default. */
    attributionWindowDays: { type: Number, min: 1, max: 365, default: null },

    /**
     * Anonymous click counter.
     *
     * A COUNTER, not a table of visits. Recording every click as a row would be
     * the high-volume analytics infrastructure this phase was told not to
     * build, and it would mean storing a visitor trail for people who never
     * became customers. This is enough to answer "is the link working?".
     */
    clickCount: { type: Number, default: 0, min: 0 },

    /** Derived from Commission. See the header — this is a cache. */
    stats: {
      referrals: { type: Number, default: 0, min: 0 },
      conversions: { type: Number, default: 0, min: 0 },
      pendingAmount: moneyField({ required: true, default: 0 }),
      approvedAmount: moneyField({ required: true, default: 0 }),
      payableAmount: moneyField({ required: true, default: 0 }),
      paidAmount: moneyField({ required: true, default: 0 }),
      reversedAmount: moneyField({ required: true, default: 0 }),
      lifetimeEarned: moneyField({ required: true, default: 0 }),
      recomputedAt: { type: Date, default: null },
    },

    approvedAt: { type: Date, default: null },
    suspendedAt: { type: Date, default: null },
    suspensionReason: { type: String, trim: true, maxlength: 500, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/** Resolving a referral code to an affiliate — the hottest read in the phase. */
affiliateProfileSchema.index({ referralCode: 1, status: 1 });
/** The admin list. */
affiliateProfileSchema.index({ status: 1, createdAt: -1 });

/** Only an ACTIVE affiliate can attribute or earn. */
affiliateProfileSchema.virtual('isActive').get(function isActive() {
  return this.status === AFFILIATE_STATUS.ACTIVE;
});

/**
 * The affiliate's own view.
 *
 * Carries the referral code and the earnings roll-up. Carries no customer, no
 * order and no other affiliate's figures — the commission list is a separate,
 * separately scoped read.
 */
affiliateProfileSchema.methods.toOwnerJSON = function toOwnerJSON({ referralUrl = null } = {}) {
  return {
    id: this._id.toString(),
    displayName: this.displayName,
    website: this.website,
    promotionMethod: this.promotionMethod,
    referralCode: this.referralCode,
    referralUrl,
    codeLocked: this.codeLockedAt !== null,
    status: this.status,
    isActive: this.status === AFFILIATE_STATUS.ACTIVE,
    commissionRateBasisPoints: this.commissionRateBasisPoints ?? null,
    b2bCommissionRateBasisPoints: this.b2bCommissionRateBasisPoints ?? null,
    eligibleChannels: [...this.eligibleChannels],
    attributionWindowDays: this.attributionWindowDays,
    clickCount: this.clickCount,
    stats: {
      referrals: this.stats?.referrals ?? 0,
      conversions: this.stats?.conversions ?? 0,
      pendingAmount: this.stats?.pendingAmount ?? 0,
      approvedAmount: this.stats?.approvedAmount ?? 0,
      payableAmount: this.stats?.payableAmount ?? 0,
      paidAmount: this.stats?.paidAmount ?? 0,
      reversedAmount: this.stats?.reversedAmount ?? 0,
      lifetimeEarned: this.stats?.lifetimeEarned ?? 0,
      recomputedAt: this.stats?.recomputedAt ?? null,
    },
    suspensionReason: this.suspensionReason,
    // What the applicant is told on a rejection: the reason from its history.
    rejectionReason:
      this.status === AFFILIATE_STATUS.REJECTED
        ? (this.statusHistory?.at?.(-1)?.note ?? null)
        : null,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

/** The administrative view. Adds the account behind the profile. */
affiliateProfileSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    userId: this.user?.toString?.() ?? String(this.user),
    approvedAt: this.approvedAt,
    suspendedAt: this.suspendedAt,
    statusHistory: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: event.note,
    })),
  };
};

const AffiliateProfile =
  mongoose.models.AffiliateProfile ??
  mongoose.model('AffiliateProfile', affiliateProfileSchema);

export default AffiliateProfile;
