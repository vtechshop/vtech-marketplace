import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { SPACE_BID_STATUS, SPACE_BID_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  SPACE BID — one vendor's offer for one space-month. Append-only.
 * ==========================================================================
 *
 * A BID IS NEVER EDITED
 * ---------------------
 * Re-bidding is allowed, and a raise is a NEW ROW rather than a change to the
 * old one. The previous bid becomes OUTBID and stays exactly as it was placed.
 *
 * That is what makes the history worth having. A mutable "current bid per
 * vendor" would answer "what is their bid now" and nothing else — it could not
 * answer who led at any point, how the price moved, or whether a disputed
 * outcome was fair. Only `status` moves after insert, and only to record what
 * the auction decided about a row that is otherwise frozen.
 *
 * THE AMOUNT IS INTEGER PAISE
 * ---------------------------
 * As everywhere else in this codebase. A rupee-denominated float in an auction
 * would produce bids that compare unequal to the amount displayed.
 *
 * WHAT A BID DOES NOT CARRY
 * -------------------------
 * No product, no creative, no payment. A bid is an offer for a PLACEMENT; what
 * eventually runs in it is chosen after the winner has paid, by a later step
 * that does not exist yet.
 */

const { Schema } = mongoose;

const spaceBidSchema = new Schema(
  {
    auction: { type: Schema.Types.ObjectId, ref: 'SpaceAuction', required: true },

    /**
     * Denormalised from the auction so "my bids across every space" and "this
     * space's bidding history" are one indexed read rather than a join. Both
     * are immutable on the auction, so neither can drift.
     */
    space: { type: Schema.Types.ObjectId, ref: 'SponsoredSpace', required: true },
    period: { type: String, required: true, trim: true },

    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    /** The person at the seller who placed it. Audit needs both. */
    placedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    amount: moneyField({ required: true, min: 1 }),

    status: {
      type: String,
      enum: SPACE_BID_STATUS_VALUES,
      default: SPACE_BID_STATUS.PLACED,
    },

    placedAt: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: true } },
);

/* ========================================================================== *
 * Immutability
 * ========================================================================== */

/** Everything except `status` is frozen once written. See the header. */
const FROZEN_PATHS = Object.freeze([
  'auction',
  'space',
  'period',
  'seller',
  'placedBy',
  'amount',
  'placedAt',
]);

spaceBidSchema.pre('save', function preventBidEdit() {
  if (this.isNew) return;

  const edited = FROZEN_PATHS.filter((path) => this.isModified(path));
  if (edited.length > 0) {
    throw new Error(
      `A bid is immutable. Refusing to modify: ${edited.join(', ')}. Place a new bid instead.`,
    );
  }
});

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/**
 * Ranking, and the deterministic tie-break.
 *
 * Amount descending, then the EARLIER bid first: two vendors offering the same
 * amount are separated by who committed to it first, which is the only
 * tie-break that cannot be gamed by resubmitting.
 */
spaceBidSchema.index({ auction: 1, amount: -1, placedAt: 1 }, { name: 'bid_ranking' });

/** "My bids." */
spaceBidSchema.index({ seller: 1, placedAt: -1 });
/** One vendor's history on one auction. */
spaceBidSchema.index({ auction: 1, seller: 1, placedAt: -1 });
/** The award scan: live bids on a closed auction. */
spaceBidSchema.index({ auction: 1, status: 1, amount: -1 });

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * The bidder's own row.
 *
 * Only ever returned for the seller who placed it — there is no code path that
 * hands one vendor another's bid, because open bidding publishes the leading
 * AMOUNT and nothing about who offered it.
 */
spaceBidSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    auctionId: this.auction?.toString() ?? null,
    spaceId: this.space?.toString() ?? null,
    period: this.period,
    amount: this.amount,
    status: this.status,
    placedAt: this.placedAt,
  };
};

/** The moderator's row. Adds the bidder, which is the whole difference. */
spaceBidSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    sellerId: this.seller?.toString() ?? null,
    placedBy: this.placedBy?.toString() ?? null,
  };
};

const SpaceBid = mongoose.models.SpaceBid ?? mongoose.model('SpaceBid', spaceBidSchema);

export default SpaceBid;
