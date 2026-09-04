import mongoose from 'mongoose';
import { REFERRAL_STATUS, REFERRAL_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  REFERRAL — one customer's current attribution to one affiliate.
 * ==========================================================================
 *
 * THE ATTRIBUTION RULE: LAST VALID REFERRAL WINS
 * ----------------------------------------------
 * A customer who follows two affiliates' links is attributed to the SECOND one,
 * and the window restarts from that moment. The earlier referral is marked
 * SUPERSEDED and kept — it is not deleted, because "which affiliate did this
 * customer come through, and when did that change?" is the first question asked
 * when a commission is queried.
 *
 * The rule is enforced by the partial unique index below: at most one ACTIVE
 * referral per customer. Two concurrent clicks on two different links cannot
 * both end up active; the database picks one.
 *
 * ATTRIBUTION BINDS TO AN AUTHENTICATED CUSTOMER, NOT A COOKIE
 * ------------------------------------------------------------
 * A row is written only when a real, signed-in account follows a referral link.
 * Anonymous clicks increment a counter on the affiliate's profile and are not
 * recorded individually.
 *
 * That is a deliberate trade. Cookie-based attribution converts a few more
 * anonymous visitors, at the cost of a bearer token that anyone can copy into
 * their own checkout, and a visit trail for people who never became customers.
 * Binding to the account means an attribution can only ever be claimed by the
 * person it belongs to, and there is no anonymous identifier to protect.
 *
 * WHAT IS DELIBERATELY NOT STORED
 * -------------------------------
 * No IP address, no user agent, no device fingerprint, no full URL with its
 * query string. `source` is a short free-text label the affiliate puts on their
 * own link, and `landingPath` is a path with no query. None of it identifies a
 * person beyond the customer reference that is the point of the record.
 */

const { Schema } = mongoose;

const referralSchema = new Schema(
  {
    affiliate: {
      type: Schema.Types.ObjectId,
      ref: 'AffiliateProfile',
      required: true,
      index: true,
    },
    /** The code as it was used. Kept because a code can, before lock, change. */
    code: { type: String, required: true, trim: true, uppercase: true },

    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },

    status: {
      type: String,
      enum: REFERRAL_STATUS_VALUES,
      default: REFERRAL_STATUS.ACTIVE,
      index: true,
    },

    /** Where the affiliate sent them. A path, never a query string. */
    landingPath: { type: String, trim: true, maxlength: 300, default: null },
    /** The affiliate's own campaign label, e.g. "newsletter-march". */
    source: { type: String, trim: true, maxlength: 80, default: null },

    attributedAt: { type: Date, default: Date.now },
    /** After this the referral stops attributing. Set from the window at write. */
    expiresAt: { type: Date, required: true, index: true },

    /** Set when this referral actually attributed an order. */
    convertedOrder: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    convertedAt: { type: Date, default: null },
    /** Which referral replaced this one, when it was superseded. */
    supersededBy: { type: Schema.Types.ObjectId, ref: 'Referral', default: null },
  },
  { timestamps: true },
);

/**
 * ONE ACTIVE REFERRAL PER CUSTOMER.
 *
 * Partial, filtered to ACTIVE, because a customer legitimately accumulates
 * superseded, expired and converted rows over time — those are the history. A
 * plain unique index would make the first referral the only one a customer
 * could ever have.
 *
 * This is what makes "last valid referral wins" a property of the data rather
 * than a rule the service has to remember: two concurrent attributions cannot
 * both be active.
 */
referralSchema.index(
  { customer: 1 },
  {
    unique: true,
    name: 'one_active_referral_per_customer',
    partialFilterExpression: { status: REFERRAL_STATUS.ACTIVE },
  },
);
/** The affiliate's own referral list, and the conversion count. */
referralSchema.index({ affiliate: 1, createdAt: -1 });
referralSchema.index({ affiliate: 1, status: 1 });
/** The expiry sweep. */
referralSchema.index({ status: 1, expiresAt: 1 });
/** Resolving the attribution for an order that was just placed. */
referralSchema.index({ customer: 1, status: 1, expiresAt: -1 });

/** Still inside its window and not yet used. */
referralSchema.virtual('isLive').get(function isLive() {
  return this.status === REFERRAL_STATUS.ACTIVE && this.expiresAt > new Date();
});

/**
 * The affiliate's view.
 *
 * Carries NO customer identity. An affiliate is told that a referral converted
 * and what it earned; they are not told who the customer is, because that is
 * the marketplace's relationship, not theirs. `customerRef` is a short opaque
 * suffix so two rows can be told apart in a list without naming anybody.
 */
referralSchema.methods.toAffiliateJSON = function toAffiliateJSON() {
  return {
    id: this._id.toString(),
    code: this.code,
    status: this.status,
    customerRef: this.customer.toString().slice(-6),
    source: this.source,
    landingPath: this.landingPath,
    attributedAt: this.attributedAt,
    expiresAt: this.expiresAt,
    converted: this.convertedOrder !== null,
    convertedAt: this.convertedAt,
    createdAt: this.createdAt,
  };
};

const Referral = mongoose.models.Referral ?? mongoose.model('Referral', referralSchema);

export default Referral;
