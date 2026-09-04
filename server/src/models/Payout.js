import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { PAYEE_TYPE, PAYEE_TYPE_VALUES, PAYOUT_STATUS, PAYOUT_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYOUT — money leaving the business.
 * ==========================================================================
 *
 * WHY ONE MODEL FOR SELLERS AND AFFILIATES
 * ----------------------------------------
 * A seller payout and an affiliate payout are the same operation: claim payable
 * records, call a provider with a deterministic idempotency key, and mark them
 * paid only if it succeeded. Two models would mean two lifecycles, two
 * provider integrations, two idempotency stories, two reconciliation screens
 * and two places for the double-payment bug to live — and only one of them
 * would get the next fix.
 *
 * `payeeType` distinguishes them, and it distinguishes them completely:
 *
 *   - Every query is scoped by it, so a seller payout can never claim an
 *     affiliate's commission or vice versa.
 *   - The BALANCES stay entirely separate. A seller's payable is a sum of
 *     ledger entries; an affiliate's is a sum of PAYABLE commissions. They are
 *     different collections and no code adds them together.
 *
 * Phase H already wrote `Commission.payout -> ref: 'Payout'` in anticipation of
 * this, which is the other reason the model is named `Payout`.
 *
 * -------------------------------------------------------------------------
 * THIS DOCUMENT IS THE BATCH
 * -------------------------------------------------------------------------
 * A payout covers MANY payable records — that is the normal case, not the
 * exception, because a seller with thirty settled orders wants one bank
 * transfer. `lines[]` snapshots exactly which records were claimed, at claim
 * time, with their amounts.
 *
 * There is no separate `PayoutItem` collection, deliberately. The linkage
 * already exists on both sides — `SettlementLedgerEntry.payout` and
 * `Commission.payout` — and those back-references are what the atomic claim
 * writes, so they are authoritative. A third collection restating the same fact
 * would be a third thing to keep consistent and the first thing to drift.
 * `lines[]` is a snapshot for the record, not a second source of truth.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY, TWICE
 * -------------------------------------------------------------------------
 * `idempotencyKey` is UNIQUE per payee. A retried "request payout" with the same
 * key returns the payout that already exists rather than creating a second one.
 *
 * `providerIdempotencyKey` is derived from `_id` and never regenerated — a
 * retry against the provider MUST reuse it, or the provider treats the retry as
 * a fresh instruction and sends the money twice. That is the single most
 * expensive bug this file exists to prevent, which is why the key is derived
 * rather than stored-and-hoped-for.
 *
 * -------------------------------------------------------------------------
 * WHY `UNKNOWN` IS A STATUS
 * -------------------------------------------------------------------------
 * A provider call that times out may or may not have moved money. Recording it
 * as FAILED risks paying twice; recording it as PAID risks never paying at all.
 * So it parks in UNKNOWN, KEEPS its claim on the underlying records — nobody
 * else can spend that money — and waits for a verify or a human. An
 * unrecoverable guess is worse than an open question.
 */

const { Schema } = mongoose;

const statusEventSchema = new Schema(
  {
    status: { type: String, enum: PAYOUT_STATUS_VALUES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    note: { type: String, trim: true, maxlength: 500, default: null },
  },
  { _id: false },
);

/**
 * One claimed record inside the batch.
 *
 * A snapshot: `amount` is what the record was worth when it was claimed, so the
 * payout total is reconstructible from the payout alone years later.
 */
const payoutLineSchema = new Schema(
  {
    /** 'LEDGER_ENTRY' for a seller payout, 'COMMISSION' for an affiliate one. */
    kind: { type: String, enum: ['LEDGER_ENTRY', 'COMMISSION'], required: true },
    ledgerEntry: { type: Schema.Types.ObjectId, ref: 'SettlementLedgerEntry', default: null },
    commission: { type: Schema.Types.ObjectId, ref: 'Commission', default: null },
    /** Signed: a claimed DEBIT (a claw-back) reduces the payout. */
    amount: { type: Number, required: true, validate: { validator: Number.isInteger } },
    reference: { type: String, trim: true, default: null },
  },
  { _id: false },
);

const payoutSchema = new Schema(
  {
    /**
     * Human-readable, safe to quote in an email. Uniqueness is declared once,
     * in the index block below — see the note on SellerBalance.seller.
     */
    payoutNumber: { type: String, required: true, trim: true },

    /**
     * No `index: true` on these three: the compound indexes below already begin
     * with them, and a compound index serves queries on its prefix. Declaring
     * both would build duplicate indexes that cost writes and answer nothing
     * extra.
     */
    payeeType: { type: String, enum: PAYEE_TYPE_VALUES, required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    affiliate: { type: Schema.Types.ObjectId, ref: 'AffiliateProfile', default: null },

    /**
     * The net sum of `lines`. Always positive — a payout for zero or less is
     * refused before it is created, because "send ₹0 to the bank" is not an
     * operation and a negative one is a debt, not a transfer.
     */
    amount: moneyField({ required: true, min: 1 }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    status: {
      type: String,
      enum: PAYOUT_STATUS_VALUES,
      default: PAYOUT_STATUS.REQUESTED,
      required: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },

    lines: { type: [payoutLineSchema], default: [] },

    /* --- Idempotency ------------------------------------------------------ */

    /** Caller-supplied, unique per payee. See the header. */
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 128 },

    /* --- Provider --------------------------------------------------------- */

    provider: { type: String, required: true, trim: true },
    /** The provider's own id for the transfer. Null until it accepts one. */
    providerReference: { type: String, default: null, trim: true },
    /** The provider's last verbatim status string, for reconciliation. */
    providerStatus: { type: String, default: null, trim: true, maxlength: 100 },

    /**
     * The destination, SNAPSHOTTED and already masked.
     *
     * Never a full account number — see `PayoutProfile`. What is stored is what
     * a statement needs to say ("HDFC ••••4321") plus the provider's beneficiary
     * token, which is useless outside that provider's own API.
     */
    destination: {
      profile: { type: Schema.Types.ObjectId, ref: 'PayoutProfile', default: null },
      accountHolderName: { type: String, trim: true, default: null },
      bankName: { type: String, trim: true, default: null },
      last4: { type: String, trim: true, maxlength: 4, default: null },
      providerBeneficiaryId: { type: String, trim: true, default: null },
    },

    /* --- Outcome ---------------------------------------------------------- */

    /** Operator-facing. Never a provider stack trace or a raw credential. */
    failureReason: { type: String, trim: true, maxlength: 500, default: null },
    attempts: { type: Number, default: 0, min: 0 },

    /** Who asked. Null when a sweep or an automated release created it. */
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** Set when an administrator initiated this on the payee's behalf. */
    initiatedByAdmin: { type: Boolean, default: false },

    requestedAt: { type: Date, default: Date.now },
    processedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/**
 * THE payout idempotency guard.
 *
 * Scoped per payee rather than global: two different sellers may each use the
 * key "monthly-2026-09" without colliding, and the same seller sending it twice
 * gets one payout. `payeeType` is in the key so a seller and an affiliate with
 * the same underlying user cannot collide either.
 */
payoutSchema.index(
  { payeeType: 1, seller: 1, affiliate: 1, idempotencyKey: 1 },
  { unique: true, name: 'one_payout_per_idempotency_key' },
);

payoutSchema.index({ payoutNumber: 1 }, { unique: true });
/** The payee's own history, and the admin queue filtered by payee. */
payoutSchema.index({ seller: 1, status: 1, createdAt: -1 });
payoutSchema.index({ affiliate: 1, status: 1, createdAt: -1 });
/** The admin payout queue and the reconciliation screen. */
payoutSchema.index({ status: 1, createdAt: -1 });
/**
 * Provider lookup during reconciliation. Partial, because most payouts have no
 * reference until the provider accepts them and indexing thousands of nulls
 * buys nothing.
 */
payoutSchema.index(
  { provider: 1, providerReference: 1 },
  { name: 'provider_reference', partialFilterExpression: { providerReference: { $type: 'string' } } },
);

/* ========================================================================== *
 * Lifecycle
 * ========================================================================== */

/** Statuses from which a payout can still move. */
payoutSchema.statics.LIVE = Object.freeze([
  PAYOUT_STATUS.REQUESTED,
  PAYOUT_STATUS.PROCESSING,
  PAYOUT_STATUS.UNKNOWN,
]);

payoutSchema.statics.TERMINAL = Object.freeze([
  PAYOUT_STATUS.PAID,
  PAYOUT_STATUS.FAILED,
  PAYOUT_STATUS.CANCELLED,
]);

/**
 * Statuses that still HOLD a claim on the underlying records.
 *
 * UNKNOWN is in this list and that is the entire point of it: money whose fate
 * we do not know must not become spendable again.
 */
payoutSchema.statics.HOLDS_CLAIM = Object.freeze([
  PAYOUT_STATUS.REQUESTED,
  PAYOUT_STATUS.PROCESSING,
  PAYOUT_STATUS.UNKNOWN,
  PAYOUT_STATUS.PAID,
]);

/**
 * The provider-facing idempotency key.
 *
 * DERIVED from `_id`, never stored and never regenerated. A retry computes the
 * same string, so a provider that already accepted the instruction recognises
 * the retry as a duplicate instead of sending a second transfer. Storing it
 * would invite a code path that "refreshes" it.
 */
payoutSchema.methods.providerIdempotencyKey = function providerIdempotencyKey() {
  const scope = this.payeeType === PAYEE_TYPE.AFFILIATE ? 'affiliate-payout' : 'seller-payout';
  return `${scope}:${this._id.toString()}`;
};

/** No hard delete. Financial history stays auditable. */
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  payoutSchema.pre(hook, function preventDelete() {
    throw new Error('Payouts are never deleted. Cancel or fail them instead.');
  });
}

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * What the payee sees.
 *
 * The destination is ALREADY masked in storage, and this exposes only the last
 * four digits and the bank name — enough for a seller to confirm it is going to
 * the right account, useless to anybody who intercepts it. The provider
 * beneficiary token is NOT exposed: it is an identifier in the provider's API
 * and there is no reason for a browser to hold one.
 */
payoutSchema.methods.toPayeeJSON = function toPayeeJSON() {
  return {
    id: this._id.toString(),
    payoutNumber: this.payoutNumber,
    amount: this.amount,
    currency: this.currency,
    status: this.status,
    lineCount: this.lines.length,
    destination: {
      accountHolderName: this.destination?.accountHolderName ?? null,
      bankName: this.destination?.bankName ?? null,
      last4: this.destination?.last4 ?? null,
    },
    failureReason: this.failureReason,
    timeline: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: event.note,
    })),
    requestedAt: this.requestedAt,
    processedAt: this.processedAt,
    completedAt: this.completedAt,
    createdAt: this.createdAt,
  };
};

/**
 * The administrative view.
 *
 * Adds the reconciliation handles: the provider, its reference, its verbatim
 * status and the attempt count. Still no credential — the provider's API secret
 * lives in the environment and was never on this document.
 */
payoutSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toPayeeJSON(),
    payeeType: this.payeeType,
    sellerId: this.seller?.toString() ?? null,
    affiliateId: this.affiliate?.toString() ?? null,
    provider: this.provider,
    providerReference: this.providerReference,
    providerStatus: this.providerStatus,
    idempotencyKey: this.idempotencyKey,
    attempts: this.attempts,
    initiatedByAdmin: this.initiatedByAdmin,
    requestedBy: this.requestedBy?.toString() ?? null,
    lines: this.lines.map((line) => ({
      kind: line.kind,
      refId: (line.ledgerEntry ?? line.commission)?.toString() ?? null,
      amount: line.amount,
      reference: line.reference,
    })),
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
 * A seller's payout history, unfiltered.
 */
payoutSchema.index({ seller: 1, createdAt: -1 }, { name: 'seller_payouts_recent' });

/**
 * An affiliate's payout history, unfiltered.
 */
payoutSchema.index({ affiliate: 1, createdAt: -1 }, { name: 'affiliate_payouts_recent' });

/**
 * The admin payout queue, unfiltered.
 */
payoutSchema.index({ createdAt: -1 }, { name: 'payouts_recent' });

const Payout = mongoose.models.Payout ?? mongoose.model('Payout', payoutSchema);

export default Payout;
