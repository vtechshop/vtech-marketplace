import mongoose from 'mongoose';
import { moneyField, basisPointsField } from '../utils/money.js';
import {
  LEDGER_DIRECTION,
  LEDGER_DIRECTION_VALUES,
  LEDGER_ENTRY_TYPE,
  LEDGER_ENTRY_TYPE_VALUES,
  LEDGER_STATE,
  LEDGER_STATE_VALUES,
  PAYEE_TYPE,
  PAYEE_TYPE_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  SETTLEMENT LEDGER — the authoritative financial history.
 * ==========================================================================
 *
 * THE ONE RULE THIS WHOLE PHASE RESTS ON
 * --------------------------------------
 * A balance is not a number somebody increments. It is the SUM OF THESE ROWS.
 *
 * The alternative — `balance += amount` as the only record — is how money
 * quietly disappears: a crash between two writes, a retried request, a double
 * event, and the number is wrong with nothing to reconcile it against. Nobody
 * discovers it until a seller complains, and by then there is no way to work
 * out what the right figure was. Here, every paise a seller is owed traces to a
 * row that names the order it came from.
 *
 * `SellerBalance` exists as a CACHE for fast reads, written in the same
 * transaction as the entry it reflects, and `settlement.service.js` can
 * recompute it from these rows at any time. If the two ever disagree, these
 * rows are right.
 *
 * -------------------------------------------------------------------------
 * WHAT IS IMMUTABLE, AND WHAT IS NOT
 * -------------------------------------------------------------------------
 * The FINANCIAL CONTENT of an entry — `amount`, `direction`, `type`, `payeeType`
 * and every reference — can never change once written. The pre-hooks at the
 * bottom of this file refuse it: not by convention, not by code review, but by
 * throwing on any update that touches a frozen path. A correction to a
 * financial record is another record, never an edit.
 *
 * `state` is the one mutable axis, and it is a lifecycle rather than a value:
 *
 *     HELD  ->  PAYABLE  ->  PROCESSING  ->  PAID
 *                                |
 *                                +-------->  PAYABLE   (payout failed)
 *
 * Moving HELD -> PAYABLE does not change what is owed. It changes when it can
 * be collected.
 *
 * -------------------------------------------------------------------------
 * WHY DIRECTION INSTEAD OF SIGNED AMOUNTS
 * -------------------------------------------------------------------------
 * `amount` is always positive and `direction` says which way it moves. A signed
 * amount invites a bug where a missing minus sign turns a claw-back into a
 * payment, and it makes every query say `{ amount: { $lt: 0 } }` to mean
 * "reversal". Direction is explicit, indexable and impossible to get backwards
 * silently. `signedAmount` derives one from the other in the one place it is
 * needed.
 *
 * -------------------------------------------------------------------------
 * WHY THERE ARE NO ZERO-VALUE COUNTER ENTRIES
 * -------------------------------------------------------------------------
 * This is not double-entry bookkeeping and does not pretend to be. A sale
 * produces a CREDIT to the seller and a DEBIT for the platform's fee — two rows
 * that are each a real movement somebody would ask about. Adding mirrored
 * contra-rows to make debits equal credits would double the collection and
 * halve its readability without answering a single question a marketplace
 * actually asks. The objective is an auditable settlement ledger, not a general
 * ledger replacement.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY: `referenceKey`
 * -------------------------------------------------------------------------
 * UNIQUE. Every entry is derived from a source event and its key is derived
 * from that event's identity, never from a clock or a counter:
 *
 *     settlement:order:<orderId>:seller:<sellerId>:earning
 *     settlement:order:<orderId>:seller:<sellerId>:fee
 *     settlement:order:<orderId>:seller:<sellerId>:reversal:<refundedTotal>
 *
 * A replayed `order.paid`, a retried sweep, two instances handling the same
 * event — the second insert is refused by MongoDB, not by an `if (!existing)`
 * that both copies would pass. The reversal key carries the ORDER'S REFUNDED
 * TOTAL, which is what makes partial refunds work: a repeat of the same refund
 * produces the same key and is refused, while a genuinely new partial refund
 * has a new cumulative total and so a new key.
 */

const { Schema } = mongoose;

/** Paths that may never change after the document is created. */
const FROZEN_PATHS = Object.freeze([
  'referenceKey',
  'type',
  'direction',
  'payeeType',
  'amount',
  'currency',
  'seller',
  'affiliate',
  'order',
  'orderNumber',
  'payment',
  'commission',
  'campaign',
  'adEvent',
  'grossAmount',
  'feeBasisPoints',
  'sourceEvent',
]);

const settlementLedgerEntrySchema = new Schema(
  {
    /**
     * THE idempotency guard. Deterministic, derived from the source event.
     * See the header.
     */
    referenceKey: { type: String, required: true, trim: true, maxlength: 200 },

    type: { type: String, enum: LEDGER_ENTRY_TYPE_VALUES, required: true },
    direction: { type: String, enum: LEDGER_DIRECTION_VALUES, required: true },
    payeeType: { type: String, enum: PAYEE_TYPE_VALUES, required: true },

    /**
     * `seller` carries no `index: true` because the compound indexes below both
     * begin with it, and a compound index serves queries on its prefix.
     * `affiliate` keeps one: nothing compound starts with it.
     */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    affiliate: { type: Schema.Types.ObjectId, ref: 'AffiliateProfile', default: null, index: true },

    /** Always positive. `direction` carries the sign. See the header. */
    amount: moneyField({ required: true, min: 0 }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    state: {
      type: String,
      enum: LEDGER_STATE_VALUES,
      default: LEDGER_STATE.HELD,
      required: true,
    },

    /* --- Provenance: what this entry came from --------------------------- */

    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    /** Denormalised so a statement renders without joining Order. */
    orderNumber: { type: String, trim: true, default: null },
    payment: { type: Schema.Types.ObjectId, ref: 'Payment', default: null },
    commission: { type: Schema.Types.ObjectId, ref: 'Commission', default: null },
    /**
     * Advertising provenance. A row can come from something that is not a sale:
     * an ad charge belongs to a campaign and to the one billable event that
     * produced it, and naming both is what lets a seller's statement explain a
     * debit that has no order behind it.
     */
    campaign: { type: Schema.Types.ObjectId, ref: 'SponsoredCampaign', default: null },
    adEvent: { type: Schema.Types.ObjectId, ref: 'AdEvent', default: null },

    /** The domain event that produced this row, for tracing a replay. */
    sourceEvent: { type: String, trim: true, maxlength: 60, default: null },

    /* --- The arithmetic, snapshotted -------------------------------------- */

    /**
     * SNAPSHOTS, not live lookups.
     *
     * `feeBasisPoints` is copied at settlement time so that changing the
     * platform fee tomorrow does not retroactively alter what was earned last
     * month — the same principle as the order's line prices and the
     * commission's rate. Without this, every historical figure would silently
     * move whenever an administrator edited a setting.
     */
    grossAmount: moneyField({ min: 0 }),
    feeBasisPoints: basisPointsField(),

    /**
     * Free-form provenance for reconciliation. Never contains a bank detail, a
     * provider secret or a customer identity — see the DTOs.
     */
    metadata: { type: Schema.Types.Mixed, default: null },

    /* --- Lifecycle -------------------------------------------------------- */

    /**
     * When this becomes claimable. SERVER-COMPUTED from the settlement hold,
     * never accepted from a request (K8). A client that could name its own
     * `releaseAt` could name yesterday.
     */
    releaseAt: { type: Date, default: null },
    payableAt: { type: Date, default: null },

    /** Set when a payout claims this entry, and cleared if that payout fails. */
    payout: { type: Schema.Types.ObjectId, ref: 'Payout', default: null },
    paidAt: { type: Date, default: null },

    /** Points at the entry this one reverses, when it is a reversal. */
    reverses: { type: Schema.Types.ObjectId, ref: 'SettlementLedgerEntry', default: null },
  },
  { timestamps: true, minimize: false },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/** THE idempotency guard. See the header. */
settlementLedgerEntrySchema.index(
  { referenceKey: 1 },
  { unique: true, name: 'one_entry_per_reference' },
);

/** The seller's balance query, and the payout claim. Order is deliberate: */
/** two equalities narrow to a handful of rows before anything is summed. */
settlementLedgerEntrySchema.index({ seller: 1, payeeType: 1, state: 1 });
/** The seller's statement, newest first. */
settlementLedgerEntrySchema.index({ seller: 1, createdAt: -1 });
/** The sweep: HELD entries whose hold has elapsed. */
settlementLedgerEntrySchema.index({ state: 1, releaseAt: 1 });
/** "What did this order settle to" — reconciliation and reversal. */
settlementLedgerEntrySchema.index({ order: 1, type: 1 });
/** Platform revenue reporting. */
settlementLedgerEntrySchema.index({ payeeType: 1, type: 1, createdAt: -1 });
/** "What did this payout actually cover" — the payout detail screen. */
settlementLedgerEntrySchema.index({ payout: 1, state: 1 });

/* ========================================================================== *
 * Immutability
 * ========================================================================== */

/**
 * The financial content cannot be edited. Ever.
 *
 * Enforced on BOTH paths a write can take — a loaded document being saved, and
 * a query-level update — because guarding only one of them is guarding
 * neither. `findOneAndUpdate`, `updateOne`, `updateMany` and `save` all land
 * here.
 *
 * `state`, `payout`, `paidAt`, `payableAt` and `releaseAt` are deliberately not
 * frozen: they are the lifecycle, not the money. See the header.
 */
function assertNoFrozenPathsInUpdate(update) {
  const touched = new Set();

  for (const [operator, payload] of Object.entries(update ?? {})) {
    if (!payload || typeof payload !== 'object') continue;
    // $setOnInsert only applies when creating, so it is not a mutation.
    if (operator === '$setOnInsert') continue;

    for (const path of Object.keys(payload)) {
      const root = path.split('.')[0];
      if (FROZEN_PATHS.includes(root)) touched.add(root);
    }
  }

  if (touched.size > 0) {
    throw new Error(
      `A settlement ledger entry is immutable. Refusing to modify: ${[...touched].join(', ')}. ` +
        'Record a compensating entry instead.',
    );
  }
}

settlementLedgerEntrySchema.pre('save', function preventFinancialEdit() {
  if (this.isNew) return;

  const edited = FROZEN_PATHS.filter((path) => this.isModified(path));
  if (edited.length > 0) {
    throw new Error(
      `A settlement ledger entry is immutable. Refusing to modify: ${edited.join(', ')}. ` +
        'Record a compensating entry instead.',
    );
  }
});

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  settlementLedgerEntrySchema.pre(hook, function preventFinancialUpdate() {
    assertNoFrozenPathsInUpdate(this.getUpdate());
  });
}

/**
 * There is no delete, at any level.
 *
 * Historical finance stays auditable — a deleted entry is a balance nobody can
 * explain. These hooks make that a property of the model rather than a rule
 * somebody has to remember.
 */
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  settlementLedgerEntrySchema.pre(hook, function preventDelete() {
    throw new Error(
      'Settlement ledger entries are never deleted. Record a compensating entry instead.',
    );
  });
}

/* ========================================================================== *
 * Derived values
 * ========================================================================== */

/** CREDIT is positive, DEBIT negative. The one place the sign is applied. */
settlementLedgerEntrySchema.virtual('signedAmount').get(function signedAmount() {
  return this.direction === LEDGER_DIRECTION.CREDIT ? this.amount : -this.amount;
});

/** States whose entries still count toward money the payee will receive. */
settlementLedgerEntrySchema.statics.OPEN_STATES = Object.freeze([
  LEDGER_STATE.HELD,
  LEDGER_STATE.PAYABLE,
  LEDGER_STATE.PROCESSING,
]);

settlementLedgerEntrySchema.statics.FROZEN_PATHS = FROZEN_PATHS;

/**
 * The `$sum` expression that turns rows into a balance.
 *
 * Exported as a static so the balance cache, the recompute, the reconciliation
 * check and the tests all use ONE definition of what a balance means. Three
 * copies of this expression would be three chances for them to disagree, and
 * the whole point of the cache is that it agrees.
 */
settlementLedgerEntrySchema.statics.signedSumExpression = function signedSumExpression() {
  return {
    $sum: {
      $cond: [{ $eq: ['$direction', LEDGER_DIRECTION.CREDIT] }, '$amount', { $multiply: ['$amount', -1] }],
    },
  };
};

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * The seller's own statement line.
 *
 * Carries the order NUMBER, never the order id, the customer, the buyer's
 * address or anything about another seller. A seller is owed a figure and an
 * explanation of how it was reached.
 */
settlementLedgerEntrySchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    id: this._id.toString(),
    type: this.type,
    direction: this.direction,
    amount: this.amount,
    signedAmount: this.direction === LEDGER_DIRECTION.CREDIT ? this.amount : -this.amount,
    currency: this.currency,
    state: this.state,
    orderNumber: this.orderNumber,
    grossAmount: this.grossAmount ?? null,
    feeBasisPoints: this.feeBasisPoints ?? null,
    releaseAt: this.releaseAt,
    payableAt: this.payableAt,
    paidAt: this.paidAt,
    createdAt: this.createdAt,
  };
};

/**
 * The administrative view.
 *
 * Adds the internal ids an operator needs to trace a figure back to its order
 * and payout. Still carries no bank detail and no provider secret — those are
 * not on this model at all, so there is nothing here to leak.
 */
settlementLedgerEntrySchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toSellerJSON(),
    referenceKey: this.referenceKey,
    payeeType: this.payeeType,
    sellerId: this.seller?.toString() ?? null,
    affiliateId: this.affiliate?.toString() ?? null,
    orderId: this.order?.toString() ?? null,
    paymentId: this.payment?.toString() ?? null,
    commissionId: this.commission?.toString() ?? null,
    payoutId: this.payout?.toString() ?? null,
    reversesId: this.reverses?.toString() ?? null,
    sourceEvent: this.sourceEvent,
    metadata: this.metadata ?? null,
  };
};

const SettlementLedgerEntry =
  mongoose.models.SettlementLedgerEntry ??
  mongoose.model('SettlementLedgerEntry', settlementLedgerEntrySchema);

export { LEDGER_STATE, LEDGER_DIRECTION, LEDGER_ENTRY_TYPE, PAYEE_TYPE };
export default SettlementLedgerEntry;
