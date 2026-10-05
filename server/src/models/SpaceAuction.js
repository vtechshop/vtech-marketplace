import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { AUCTION_STATUS, AUCTION_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  SPACE AUCTION — one sponsored space, one calendar month, one winner.
 * ==========================================================================
 *
 * THE UNIQUENESS IS THE PRODUCT RULE, AND IT LIVES IN THE DATABASE
 * ----------------------------------------------------------------
 * `{ space, period }` is unique. That is not an optimisation: "one space plus
 * one month equals one winning vendor" is the rule the whole system exists to
 * honour, and application logic cannot honour it under concurrency. If only one
 * auction row can exist for a space-month, only one winner can ever be produced
 * from it — the guarantee holds even if two administrators, two sweeps and two
 * generators all run at once.
 *
 * `period` IS A STRING, DELIBERATELY
 * ----------------------------------
 * `'2026-10'` is an exact bucket identity, indexes cleanly, and is unambiguous
 * in a log. `periodStart`/`periodEnd` are stored beside it as real Dates for
 * range queries, derived ONCE at creation from Asia/Kolkata. Deriving the month
 * from a Date at read time would mean every reader agreeing about the timezone,
 * and one of them eventually would not.
 *
 * THE HIGHEST BID IS A CACHE, AND IT MOVES ATOMICALLY
 * ---------------------------------------------------
 * `SpaceBid` rows are the record; `highestBid` is a denormalised copy so a
 * listing page does not aggregate the bid collection per row. It is only ever
 * moved by a CONDITIONAL update that requires the new amount to clear the
 * current one by the configured increment —
 *
 *     updateOne({ _id, status: OPEN, 'highestBid.amount': { $lte: amount - inc } },
 *               { $set: { highestBid: {...} } })
 *
 * — so two bids arriving together cannot both become highest. The same shape
 * `Inventory.available` and the old campaign budget already use.
 *
 * WHAT THIS MODEL DOES NOT KNOW
 * -----------------------------
 * Nothing about payment, product content or serving. The winner is recorded
 * here because awarding is the auction's own outcome; everything that happens
 * after the winner pays belongs to the booking that a later step will build.
 * `winnerSettledAt` is the single seam between the two: null means the winner
 * has not yet completed what they owe, and the unpaid-winner sweep reads it.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: AUCTION_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: ['ADMIN', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

/** A denormalised copy of the leading bid. The SpaceBid rows remain the record. */
const highestBidSchema = new Schema(
  {
    bid: { type: Schema.Types.ObjectId, ref: 'SpaceBid', required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    amount: moneyField({ required: true, min: 1 }),
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const spaceAuctionSchema = new Schema(
  {
    space: { type: Schema.Types.ObjectId, ref: 'SponsoredSpace', required: true },

    /** `YYYY-MM`, in Asia/Kolkata. See the header. */
    period: {
      type: String,
      required: true,
      trim: true,
      match: [/^\d{4}-(0[1-9]|1[0-2])$/, 'period must be YYYY-MM'],
    },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },

    bidsOpenAt: { type: Date, required: true },
    bidsCloseAt: { type: Date, required: true },

    status: {
      type: String,
      enum: AUCTION_STATUS_VALUES,
      default: AUCTION_STATUS.SCHEDULED,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    /**
     * Snapshotted from the space when the auction is generated.
     *
     * An administrator raising a space's reserve tomorrow must not silently
     * change the floor of an auction vendors are already bidding in — the same
     * reasoning the settlement ledger uses for the fee rate.
     */
    reservePrice: moneyField({ required: true, default: 0 }),

    highestBid: { type: highestBidSchema, default: null },
    bidCount: { type: Number, default: 0, min: 0 },

    /* --- The outcome ------------------------------------------------------ */

    winner: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    winningBid: { type: Schema.Types.ObjectId, ref: 'SpaceBid', default: null },
    /**
     * Not `moneyField`, because this one is legitimately NULL until an award
     * happens — and that helper's integer validator rejects null rather than
     * skipping it. Same discipline, one extra clause: integer paise, or
     * nothing at all.
     */
    winningAmount: {
      type: Number,
      default: null,
      validate: {
        validator: (value) => value === null || Number.isInteger(value),
        message: '{PATH} must be an integer number of paise, or null before an award',
      },
    },
    awardedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },

    /**
     * When the current winner's right to this slot lapses if they have not
     * settled. Set at award from the configured window (48 hours).
     */
    paymentDeadlineAt: { type: Date, default: null },

    /**
     * THE SEAM TO THE PAYMENT STEP, WHICH DOES NOT EXIST YET.
     *
     * Null means "this winner still owes". The unpaid-winner sweep expires an
     * award only while this is null, so the step that introduces payment has
     * exactly one field to set and no sweep to rewrite.
     */
    winnerSettledAt: { type: Date, default: null },

    /**
     * Set when the winner's payment was REFUNDED, and cleared by the next award.
     *
     * A refunded award and an unpaid one look identical on every other field:
     * AWARDED, a winner, and `winnerSettledAt` null. They are not the same
     * event. The unpaid-winner sweep takes the slot away, tells the seller they
     * did not pay, and hands it to the next bidder — none of which is true of,
     * or decided for, somebody whose money was sent back. This is what tells
     * the two apart, so the sweeps leave a refunded award where it is until an
     * administrator decides what becomes of it.
     */
    winnerRefundedAt: { type: Date, default: null },

    /** How many winners this auction has been through. Diagnostics, not logic. */
    awardAttempts: { type: Number, default: 0, min: 0 },

    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, maxlength: 500, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/**
 * THE product rule. One space, one month, one auction — therefore one winner.
 * Nothing else in this file matters as much as this line.
 */
spaceAuctionSchema.index({ space: 1, period: 1 }, { unique: true, name: 'one_auction_per_space_month' });

/** The open sweep: SCHEDULED auctions whose bidding window has arrived. */
spaceAuctionSchema.index({ status: 1, bidsOpenAt: 1 }, { name: 'auction_open_sweep' });
/** The close sweep: OPEN auctions whose window has elapsed. */
spaceAuctionSchema.index({ status: 1, bidsCloseAt: 1 }, { name: 'auction_close_sweep' });
/** The unpaid-winner sweep: AWARDED, unsettled, past the deadline. */
spaceAuctionSchema.index(
  { status: 1, winnerSettledAt: 1, paymentDeadlineAt: 1 },
  { name: 'auction_unpaid_sweep' },
);
/** The vendor's "what can I bid on" list, and the admin console's. */
spaceAuctionSchema.index({ status: 1, period: 1 });
/** A space's own history. */
spaceAuctionSchema.index({ space: 1, period: -1 });
/** "What did this seller win." */
spaceAuctionSchema.index({ winner: 1, period: -1 });

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

/** Is bidding actually possible right now? Re-checks the clock, not just status. */
spaceAuctionSchema.methods.isBiddable = function isBiddable(now = new Date()) {
  return (
    this.status === AUCTION_STATUS.OPEN && this.bidsOpenAt <= now && this.bidsCloseAt > now
  );
};

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * The VENDOR's view. Open bidding, closed identities.
 *
 * The highest AMOUNT is published — that is what open bidding means, and a
 * vendor cannot bid sensibly without it. The bidder's IDENTITY is not, and
 * neither is the bid list: knowing who you are bidding against turns an auction
 * into a negotiation, and knowing a competitor's bidding pattern is commercial
 * intelligence they never agreed to share.
 *
 * `yourHighestBid` and `youAreHighestBidder` are the caller's OWN facts, which
 * is why they are computed from a seller id the caller could not forge — it
 * comes from `req.sellerId`, never from the request.
 */
spaceAuctionSchema.methods.toVendorJSON = function toVendorJSON({
  sellerId,
  yourHighestBid = null,
  minimumNextBid = null,
} = {}) {
  const mine = sellerId ? String(sellerId) : null;

  return {
    id: this._id.toString(),
    spaceId: this.space?._id?.toString?.() ?? this.space?.toString?.() ?? null,
    space: this.space?.toAdminJSON
      ? {
          id: this.space._id.toString(),
          key: this.space.key,
          name: this.space.name,
          placement: this.space.placement,
          categoryId: this.space.category?.toString() ?? null,
        }
      : null,
    period: this.period,
    periodStart: this.periodStart,
    periodEnd: this.periodEnd,
    bidsOpenAt: this.bidsOpenAt,
    bidsCloseAt: this.bidsCloseAt,
    status: this.status,
    reservePrice: this.reservePrice,
    // The amount only. Never `highestBid.seller`.
    highestBidAmount: this.highestBid?.amount ?? null,
    /**
     * What this auction would accept next, computed by the service that
     * enforces it. Carried rather than derived on the client, so the screen
     * cannot show a figure the server disagrees with — and so the increment
     * itself, which is platform configuration, stays off the wire.
     */
    minimumNextBid,
    bidCount: this.bidCount,
    isBiddable: this.isBiddable(),
    youAreHighestBidder: Boolean(mine && this.highestBid && String(this.highestBid.seller) === mine),
    yourHighestBid,
    // Their own outcome, and nobody else's.
    youWon: Boolean(mine && this.winner && String(this.winner) === mine),
    winningAmount: mine && this.winner && String(this.winner) === mine ? this.winningAmount : null,
    paymentDeadlineAt:
      mine && this.winner && String(this.winner) === mine ? this.paymentDeadlineAt : null,
  };
};

/** The moderator's view. Adds the bidders, which the vendor's view withholds. */
spaceAuctionSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    id: this._id.toString(),
    spaceId: this.space?._id?.toString?.() ?? this.space?.toString?.() ?? null,
    space: this.space?.key
      ? { id: this.space._id.toString(), key: this.space.key, name: this.space.name }
      : null,
    period: this.period,
    periodStart: this.periodStart,
    periodEnd: this.periodEnd,
    bidsOpenAt: this.bidsOpenAt,
    bidsCloseAt: this.bidsCloseAt,
    status: this.status,
    reservePrice: this.reservePrice,
    highestBid: this.highestBid
      ? {
          bidId: this.highestBid.bid?.toString() ?? null,
          sellerId: this.highestBid.seller?.toString() ?? null,
          amount: this.highestBid.amount,
          at: this.highestBid.at,
        }
      : null,
    bidCount: this.bidCount,
    winnerId: this.winner?.toString() ?? null,
    winningBidId: this.winningBid?.toString() ?? null,
    winningAmount: this.winningAmount,
    awardedAt: this.awardedAt,
    closedAt: this.closedAt,
    paymentDeadlineAt: this.paymentDeadlineAt,
    winnerSettledAt: this.winnerSettledAt,
    winnerRefundedAt: this.winnerRefundedAt ?? null,
    awardAttempts: this.awardAttempts,
    cancelledAt: this.cancelledAt,
    cancelReason: this.cancelReason,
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

const SpaceAuction =
  mongoose.models.SpaceAuction ?? mongoose.model('SpaceAuction', spaceAuctionSchema);

export default SpaceAuction;
