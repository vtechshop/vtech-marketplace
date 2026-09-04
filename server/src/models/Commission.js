import mongoose from 'mongoose';
import { basisPointsField, moneyField } from '../utils/money.js';
import {
  CHANNEL_VALUES,
  COMMISSION_STATUS,
  COMMISSION_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  COMMISSION — what one affiliate earned from one order.
 * ==========================================================================
 *
 * ONE COMMISSION PER ORDER, ENFORCED BY THE DATABASE
 * --------------------------------------------------
 * The unique index on `order` is the whole idempotency story. An order event
 * delivered twice, a retried request, two instances processing the same
 * webhook — none of them can produce a second commission, because the second
 * insert is refused by MongoDB rather than by an `if (!existing)` that both
 * copies would pass.
 *
 * Unique on ORDER alone, not on `{affiliate, order}`: a compound key would let
 * two affiliates both earn from one sale, which is precisely the "one order
 * must not accidentally produce multiple affiliate commissions" failure.
 *
 * EVERYTHING IS A SNAPSHOT
 * ------------------------
 * `rateBasisPoints`, `basisAmount` and `amount` are copied at creation. An
 * affiliate whose rate changes next month does not retroactively earn more on
 * last month's sales, and an order whose totals were somehow edited cannot
 * change what was already earned. Same principle as the order line prices.
 *
 * REVERSAL IS AN ENTRY, NOT A DELETION
 * ------------------------------------
 * A cancelled or refunded order reverses the commission by recording a reversal
 * and moving the status — the row stays. Deleting it would destroy the evidence
 * that the commission ever existed, which is the one thing an affiliate will
 * ask about when their balance drops.
 *
 * MONEY
 * -----
 * Integer paise throughout. `amount` is computed with `applyRate` (HALF_UP) and
 * is never derived on a client. `netAmount` — what is actually owed — is
 * `amount − reversedAmount`, and the schema-level `min: 0` on both means it can
 * never go negative.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: COMMISSION_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

/**
 * One reversal event. Append-only: a partial refund followed by another partial
 * refund is two entries, and the sum is what was clawed back.
 */
const reversalSchema = new Schema(
  {
    amount: moneyField({ required: true }),
    reason: { type: String, trim: true, maxlength: 300, required: true },
    /** The order's refunded total at the moment of this reversal, for audit. */
    refundedTotalAtReversal: moneyField(),
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { _id: true },
);

const commissionSchema = new Schema(
  {
    affiliate: {
      type: Schema.Types.ObjectId,
      ref: 'AffiliateProfile',
      required: true,
      index: true,
    },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    /** Denormalised so a list renders without joining Order. */
    orderNumber: { type: String, required: true, trim: true },
    channel: { type: String, enum: CHANNEL_VALUES, required: true },
    /** The evidence for this attribution. */
    referral: { type: Schema.Types.ObjectId, ref: 'Referral', default: null },

    /**
     * What the commission was calculated ON.
     *
     * The order SUBTOTAL — goods only. Not tax, which the marketplace remits to
     * the government and never keeps, and not delivery, which pays a courier.
     * Paying commission on either would mean paying out money the business
     * never earned.
     */
    basisAmount: moneyField({ required: true }),
    rateBasisPoints: basisPointsField({ required: true }),
    amount: moneyField({ required: true }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    status: {
      type: String,
      enum: COMMISSION_STATUS_VALUES,
      default: COMMISSION_STATUS.PENDING,
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    reversals: { type: [reversalSchema], default: [] },
    /** Sum of `reversals`. Maintained by the service; never by a client. */
    reversedAmount: moneyField({ required: true, default: 0 }),

    /** When the goods were delivered — the moment the sale became real. */
    eligibleAt: { type: Date, default: null },
    approvedAt: { type: Date, default: null },
    /** When the return window closed and this became payable. */
    payableAt: { type: Date, default: null },

    /**
     * Filled by Phase K when a payout settles this. Phase H writes nothing
     * here; the field exists so settlement adds an endpoint rather than a
     * schema change.
     */
    payout: { type: Schema.Types.ObjectId, ref: 'Payout', default: null },
    paidAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/**
 * THE idempotency guard. One commission per order, full stop.
 * See the header for why this is on `order` alone.
 */
commissionSchema.index({ order: 1 }, { unique: true, name: 'one_commission_per_order' });
/** The affiliate's own list, filtered by state — the dashboard's main query. */
commissionSchema.index({ affiliate: 1, status: 1, createdAt: -1 });
/** The sweep that promotes APPROVED commissions to PAYABLE. */
commissionSchema.index({ status: 1, approvedAt: 1 });
/** Phase K will settle by payout. Indexed now because the field exists now. */
commissionSchema.index({ payout: 1 });

/** States in which the commission can still move. */
commissionSchema.statics.LIVE = Object.freeze([
  COMMISSION_STATUS.PENDING,
  COMMISSION_STATUS.APPROVED,
  COMMISSION_STATUS.PAYABLE,
]);

commissionSchema.statics.TERMINAL = Object.freeze([
  COMMISSION_STATUS.PAID,
  COMMISSION_STATUS.REVERSED,
  COMMISSION_STATUS.CANCELLED,
]);

/** What is actually owed. Cannot go negative — both operands are `min: 0`. */
commissionSchema.virtual('netAmount').get(function netAmount() {
  return Math.max(0, this.amount - this.reversedAmount);
});

/**
 * The affiliate's view.
 *
 * Carries the order NUMBER but not the customer, not the seller and not the
 * order's contents. An affiliate is owed a figure and an explanation of how it
 * was reached; they are not entitled to the buyer's shopping.
 */
commissionSchema.methods.toAffiliateJSON = function toAffiliateJSON() {
  return {
    id: this._id.toString(),
    orderNumber: this.orderNumber,
    channel: this.channel,
    basisAmount: this.basisAmount,
    rateBasisPoints: this.rateBasisPoints,
    amount: this.amount,
    reversedAmount: this.reversedAmount,
    netAmount: Math.max(0, this.amount - this.reversedAmount),
    currency: this.currency,
    status: this.status,
    reversals: this.reversals.map((reversal) => ({
      id: reversal._id.toString(),
      amount: reversal.amount,
      reason: reversal.reason,
      at: reversal.at,
    })),
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: event.note,
    })),
    eligibleAt: this.eligibleAt,
    approvedAt: this.approvedAt,
    payableAt: this.payableAt,
    paidAt: this.paidAt,
    createdAt: this.createdAt,
  };
};

/** The administrative view. Adds the ids an affiliate has no business seeing. */
commissionSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toAffiliateJSON(),
    affiliateId: this.affiliate?.toString?.() ?? String(this.affiliate),
    orderId: this.order?.toString?.() ?? String(this.order),
    referralId: this.referral?.toString() ?? null,
    payoutId: this.payout?.toString() ?? null,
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
 * An affiliate's earnings list, unfiltered.
 */
commissionSchema.index({ affiliate: 1, createdAt: -1 }, { name: 'affiliate_recent' });

/**
 * The admin commission list, unfiltered.
 */
commissionSchema.index({ createdAt: -1 }, { name: 'commissions_recent' });

const Commission = mongoose.models.Commission ?? mongoose.model('Commission', commissionSchema);

export default Commission;
