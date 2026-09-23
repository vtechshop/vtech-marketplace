import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  BOOKING_APPROVAL_STATUS,
  BOOKING_APPROVAL_STATUS_VALUES,
  BOOKING_DISPLAY_STATUS,
  BOOKING_DISPLAY_STATUS_VALUES,
  BOOKING_PAYMENT_STATUS,
  BOOKING_PAYMENT_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SPACE BOOKING — one vendor's won month on one sponsored space.
 * ==========================================================================
 *
 * WHAT A BOOKING IS
 * -----------------
 * The auction decides WHO won. The booking is the thing they won: a specific
 * space, a specific month, at a price that is already settled. Everything that
 * happens afterwards — paying, choosing what to show, moderation, going live —
 * hangs off this row, which is why it is created at the moment of award rather
 * than at the moment of payment. A winner with no booking would be a winner
 * with nothing to pay for.
 *
 * EVERY COMMERCIAL FIELD IS COPIED FROM THE AUCTION, SERVER-SIDE
 * --------------------------------------------------------------
 * `winningAmount` in particular. It is the price the vendor is about to be
 * asked for, and there is no path by which a client supplies it: the booking is
 * only ever created inside the award, from the auction's own winning bid. A
 * request body cannot reach this model.
 *
 * THE EXCLUSIVITY IS A PARTIAL UNIQUE INDEX, AND THE "PARTIAL" MATTERS
 * --------------------------------------------------------------------
 * `{ space, period }` is unique, but ONLY across bookings that are still
 * SCHEDULED or LIVE. A plain unique index would honour "one winner per month"
 * and then permanently block the slot the first time a winner failed to pay —
 * the runner-up could never be booked, because the dead booking would still
 * occupy the key. Filtering on the live statuses means a cancelled booking
 * steps aside, while two simultaneously-active bookings remain impossible at
 * the database level rather than by application agreement.
 *
 * `content` VERSUS `approvedContent`
 * ----------------------------------
 * `content` is the vendor's working copy. `approvedContent` is the frozen
 * snapshot that will actually serve. Editing an approved booking writes the
 * former and re-enters moderation, leaving the latter serving untouched — so a
 * vendor can never swap approved creative for unapproved creative, and can
 * never take their own live placement down by starting an edit.
 *
 * NEITHER IS WRITABLE YET. Content assignment opens once payment succeeds,
 * which is a later step; both fields are null on every booking this code
 * creates.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    /** Which axis moved — payment, approval or display. */
    axis: { type: String, enum: ['PAYMENT', 'APPROVAL', 'DISPLAY'], required: true },
    from: { type: String, default: null },
    to: { type: String, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byType: { type: String, enum: ['SELLER', 'ADMIN', 'SYSTEM'], default: 'SYSTEM' },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

/**
 * What runs in the space.
 *
 * A REFERENCE to a product, never a copy of one — the same rule the old
 * campaign model followed, and for the same reason: a placement must not be
 * able to keep showing a listing the seller has since unpublished.
 */
const contentSchema = new Schema(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    headline: { type: String, trim: true, maxlength: 200, default: null },
    subtext: { type: String, trim: true, maxlength: 300, default: null },
    imageUrl: { type: String, trim: true, maxlength: 500, default: null },
    imagePublicId: { type: String, trim: true, maxlength: 200, default: null },
    ctaUrl: { type: String, trim: true, maxlength: 500, default: null },
    submittedAt: { type: Date, default: null },
  },
  { _id: false },
);

const spaceBookingSchema = new Schema(
  {
    /* --- Copied from the auction at award. None of it is client-supplied. --- */

    auction: { type: Schema.Types.ObjectId, ref: 'SpaceAuction', required: true },
    space: { type: Schema.Types.ObjectId, ref: 'SponsoredSpace', required: true },
    period: { type: String, required: true, trim: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },

    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    winningBid: { type: Schema.Types.ObjectId, ref: 'SpaceBid', required: true },
    /** The price, settled by the auction. See the header. */
    winningAmount: moneyField({ required: true, min: 1 }),

    /* --- Payment. Step 4 owns everything that moves this. ------------------ */

    paymentStatus: {
      type: String,
      enum: BOOKING_PAYMENT_STATUS_VALUES,
      default: BOOKING_PAYMENT_STATUS.PENDING,
    },
    /** The attempt that settled it. Null until a payment rail exists. */
    payment: { type: Schema.Types.ObjectId, default: null },
    paidAt: { type: Date, default: null },

    /* --- Content and moderation. Step 4 opens these. ----------------------- */

    content: { type: contentSchema, default: null },
    /** The frozen snapshot that serves. Only ever written by an approval. */
    approvedContent: { type: contentSchema, default: null },

    approvalStatus: {
      type: String,
      enum: BOOKING_APPROVAL_STATUS_VALUES,
      default: BOOKING_APPROVAL_STATUS.DRAFT,
    },
    rejectionReason: { type: String, trim: true, maxlength: 500, default: null },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },

    /* --- Display ----------------------------------------------------------- */

    displayStatus: {
      type: String,
      enum: BOOKING_DISPLAY_STATUS_VALUES,
      default: BOOKING_DISPLAY_STATUS.SCHEDULED,
    },

    statusHistory: { type: [statusEventSchema], default: [] },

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
 * THE exclusivity rule: one live booking per space per month.
 *
 * Partial, so a cancelled booking releases the slot for the runner-up. See the
 * header — a plain unique index would be correct about the rule and wrong about
 * the recovery.
 */
spaceBookingSchema.index(
  { space: 1, period: 1 },
  {
    unique: true,
    name: 'one_live_booking_per_space_month',
    partialFilterExpression: {
      displayStatus: { $in: [BOOKING_DISPLAY_STATUS.SCHEDULED, BOOKING_DISPLAY_STATUS.LIVE] },
    },
  },
);

/**
 * One booking per auction, whatever happens.
 *
 * Partial for the same reason: an expired award's booking is cancelled and the
 * re-award writes a fresh one against the same auction.
 */
spaceBookingSchema.index(
  { auction: 1 },
  {
    unique: true,
    name: 'one_live_booking_per_auction',
    partialFilterExpression: {
      displayStatus: { $in: [BOOKING_DISPLAY_STATUS.SCHEDULED, BOOKING_DISPLAY_STATUS.LIVE] },
    },
  },
);

/** The vendor's own list. */
spaceBookingSchema.index({ seller: 1, period: -1 }, { name: 'booking_by_seller' });

/**
 * THE serving query, once serving exists: what is live in this space, now.
 * Equalities first, in the order the query supplies them.
 */
spaceBookingSchema.index(
  { space: 1, period: 1, displayStatus: 1, approvalStatus: 1 },
  { name: 'booking_serving' },
);

/** The payment follow-up: who still owes, oldest first. */
spaceBookingSchema.index({ paymentStatus: 1, createdAt: 1 }, { name: 'booking_unpaid' });

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

/**
 * May this booking's content be chosen yet?
 *
 * ONE PLACE, so the answer the vendor is shown and the answer the server would
 * enforce cannot drift. It is false for every booking today because payment
 * does not exist — and when it does, this function is what Step 4 calls before
 * accepting any content, rather than writing the rule a second time.
 */
spaceBookingSchema.methods.canAssignContent = function canAssignContent() {
  return (
    this.paymentStatus === BOOKING_PAYMENT_STATUS.PAID &&
    this.displayStatus !== BOOKING_DISPLAY_STATUS.CANCELLED &&
    this.displayStatus !== BOOKING_DISPLAY_STATUS.ENDED
  );
};

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/** The winning vendor's view. Their own booking, and nothing about anybody else. */
spaceBookingSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    auctionId: this.auction?.toString() ?? null,
    spaceId: this.space?._id?.toString?.() ?? this.space?.toString?.() ?? null,
    space: this.space?.key
      ? {
          id: this.space._id.toString(),
          key: this.space.key,
          name: this.space.name,
          placement: this.space.placement,
        }
      : null,
    period: this.period,
    periodStart: this.periodStart,
    periodEnd: this.periodEnd,
    winningAmount: this.winningAmount,
    paymentStatus: this.paymentStatus,
    paidAt: this.paidAt,
    approvalStatus: this.approvalStatus,
    rejectionReason: this.rejectionReason,
    displayStatus: this.displayStatus,
    /**
     * Stated rather than left for the client to infer. A page that worked out
     * for itself whether content may be submitted would be the server's rule
     * written twice, and the second copy would eventually disagree.
     */
    canAssignContent: this.canAssignContent(),
    contentBlockedReason: this.canAssignContent()
      ? null
      : 'Content can be added once payment is complete.',
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

/** The moderator's view. Adds the seller and the audit trail. */
spaceBookingSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toOwnerJSON(),
    sellerId: this.seller?.toString() ?? null,
    winningBidId: this.winningBid?.toString() ?? null,
    paymentId: this.payment?.toString() ?? null,
    approvedAt: this.approvedAt,
    approvedBy: this.approvedBy?.toString() ?? null,
    cancelledAt: this.cancelledAt,
    cancelReason: this.cancelReason,
    timeline: this.statusHistory.map((event) => ({
      axis: event.axis,
      from: event.from,
      to: event.to,
      at: event.at,
      byType: event.byType,
      note: event.note,
    })),
  };
};

const SpaceBooking =
  mongoose.models.SpaceBooking ?? mongoose.model('SpaceBooking', spaceBookingSchema);

export default SpaceBooking;
