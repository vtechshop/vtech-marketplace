import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';

/**
 * ==========================================================================
 *  SELLER BALANCE — a cache, and nothing more.
 * ==========================================================================
 *
 * THIS DOCUMENT IS NOT THE FINANCIAL RECORD
 * -----------------------------------------
 * `SettlementLedgerEntry` is. This is a materialised sum of those rows, kept so
 * a dashboard does not aggregate a growing collection on every page load.
 *
 * That distinction is the whole reason this file can exist safely. A system
 * whose only record is `balance += amount` cannot answer "why is it this
 * number", cannot survive a duplicate event, and cannot be repaired once it
 * drifts. Here, if this document is ever wrong, `settlement.service.js`
 * recomputes it from the ledger and the ledger wins.
 *
 * HOW IT STAYS CORRECT
 * --------------------
 * Every write happens in the SAME TRANSACTION as the ledger entry it reflects.
 * There is no path in the codebase that writes one without the other, and the
 * test suite asserts the two agree after every scenario it exercises — including
 * the concurrent ones, which is where a cache like this normally breaks.
 *
 * WHY THE FIGURES ARE SPLIT BY STATE
 * ----------------------------------
 * One ambiguous "balance" is what K8 exists to prevent. A seller looking at
 * ₹40,000 needs to know whether they can have it today, whether it is inside
 * the hold window, or whether a payout is already carrying it to their bank.
 * Those are three different answers and they get three different fields.
 *
 *   held        earned, inside the settlement hold window
 *   payable     claimable right now
 *   processing  claimed by a payout that has not completed
 *   paid        lifetime total actually sent
 *
 * NEGATIVE PAYABLE IS LEGAL, AND MEANS SOMETHING
 * ----------------------------------------------
 * If an order is refunded after the seller has already been paid for it, the
 * claw-back is a DEBIT entry that nets against future earnings. `payable` goes
 * negative and that negative IS the debt — explicit, traceable to the entry that
 * caused it, and cleared automatically by the next sale. `min` is deliberately
 * removed from `payable` for exactly this case; every other figure is a
 * lifetime total and cannot go below zero.
 */

const { Schema } = mongoose;

const sellerBalanceSchema = new Schema(
  {
    /**
     * One per seller. The named unique index below is the guarantee — declared
     * there rather than as `unique: true` here, because declaring the same key
     * in both places makes Mongoose build two indexes on it and the second
     * fails.
     */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    /* --- Current position, by settlement state ---------------------------- */

    held: moneyField({ required: true, default: 0, min: null }),
    /** May be NEGATIVE. See the header — that is a recoverable debt, not a bug. */
    payable: moneyField({ required: true, default: 0, min: null }),
    processing: moneyField({ required: true, default: 0, min: null }),

    /* --- Lifetime totals, for the seller's own reporting ------------------ */

    lifetimeGross: moneyField({ required: true, default: 0 }),
    lifetimeFees: moneyField({ required: true, default: 0 }),
    lifetimeReversed: moneyField({ required: true, default: 0 }),
    lifetimePaid: moneyField({ required: true, default: 0 }),

    /** When the cache last moved. Not when it was last verified. */
    lastEntryAt: { type: Date, default: null },
    /** When `recompute()` last rebuilt this from the ledger. */
    lastRecomputedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

sellerBalanceSchema.index({ seller: 1 }, { unique: true, name: 'one_balance_per_seller' });
/** The admin payout queue: "who is owed money", largest first. */
sellerBalanceSchema.index({ payable: -1 });

/**
 * The seller's own view.
 *
 * `available` is the figure a payout button acts on, and it is `payable`
 * floored at zero — a seller carrying a debt is owed nothing, not a negative
 * amount, and showing them "-₹500 available" would be both alarming and
 * meaningless. The debt itself is shown separately and honestly.
 */
sellerBalanceSchema.methods.toSellerJSON = function toSellerJSON() {
  const payable = this.payable ?? 0;

  return {
    currency: this.currency,
    held: this.held,
    payable,
    /** What can actually be requested right now. */
    available: Math.max(0, payable),
    /** Present and positive only when past payouts must be recovered. */
    recoverable: payable < 0 ? -payable : 0,
    processing: this.processing,
    lifetime: {
      gross: this.lifetimeGross,
      fees: this.lifetimeFees,
      reversed: this.lifetimeReversed,
      paid: this.lifetimePaid,
      net: this.lifetimeGross - this.lifetimeFees - this.lifetimeReversed,
    },
    lastEntryAt: this.lastEntryAt,
    updatedAt: this.updatedAt,
  };
};

/** The administrative view. Adds the seller id and the reconciliation stamp. */
sellerBalanceSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toSellerJSON(),
    sellerId: this.seller?.toString() ?? String(this.seller),
    lastRecomputedAt: this.lastRecomputedAt,
  };
};

const SellerBalance =
  mongoose.models.SellerBalance ?? mongoose.model('SellerBalance', sellerBalanceSchema);

export default SellerBalance;
