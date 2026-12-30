import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import {
  PAYMENT_METHOD_VALUES,
  PAYMENT_TXN_STATUS,
  PAYMENT_TXN_STATUS_VALUES,
  REFUND_STATUS,
  REFUND_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYMENT — one attempt to pay for one order. Person 2 owns this domain.
 * ==========================================================================
 *
 * WHY THIS IS NOT PART OF ORDER
 * -----------------------------
 * An order is one commercial agreement; paying for it can take several tries.
 * A declined card followed by a successful UPI attempt is two payment records
 * against one order, each with its own provider reference, its own failure
 * reason and its own audit trail. Folding that into `Order` would mean either
 * overwriting the record of the decline — losing exactly the evidence a
 * chargeback needs — or growing an unbounded array inside the order document.
 *
 * `Order.paymentStatus` stays as the order's own summary and is what the order
 * state machine reads. This collection is the ledger behind it.
 *
 * THE AMOUNT IS NEVER SUPPLIED BY A CLIENT
 * ----------------------------------------
 * `amount` is copied from `order.totals.grandTotal` inside paymentService.
 * There is no request field anywhere in the system that sets it. Verification
 * then re-checks the provider's reported amount against this stored value, so a
 * gateway (or a tampered callback) reporting ₹1 for a ₹10,000 order fails
 * verification rather than confirming the order.
 *
 * WHAT IS DELIBERATELY NOT STORED
 * -------------------------------
 * No card numbers, no UPI handles, no provider API keys, no webhook secrets,
 * no raw signatures. The provider's own id and a reference string are enough to
 * reconcile, and anything more would turn this collection into a breach target.
 *
 * IDEMPOTENCY
 * -----------
 * `idempotencyKey` is unique per order. A double-submitted "Pay now" — the
 * classic impatient double click, or a mobile browser replaying the request on
 * reconnect — resolves to the SAME payment record rather than two attempts
 * charging the customer twice.
 */

const { Schema } = mongoose;

/**
 * A refund against this payment. Append-only: refunds are historical financial
 * records, so a correction is another entry, never an edit to an existing one
 * (rule 25).
 */
const refundSchema = new Schema(
  {
    amount: moneyField({ required: true }),
    reason: { type: String, trim: true, maxlength: 500, default: null },
    status: {
      type: String,
      enum: REFUND_STATUS_VALUES,
      default: REFUND_STATUS.PENDING,
    },
    provider: { type: String, default: null },
    providerRefundId: { type: String, default: null },
    /** Supplied by the caller so a retried refund request cannot pay twice. */
    idempotencyKey: { type: String, required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /**
     * Easy Split payments only: how much of this refund each vendor funds
     * (sent to Cashfree as `refund_splits`), and how much the platform funds
     * (its retained affiliate share). Sums to `amount`. Absent otherwise.
     */
    splits: {
      type: [
        new Schema(
          {
            seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
            cashfreeVendorId: { type: String, required: true },
            amount: moneyField({ required: true }),
          },
          { _id: false },
        ),
      ],
      default: undefined,
    },
    platformAmount: moneyField(),
    createdAt: { type: Date, default: Date.now },
    completedAt: { type: Date, default: null },
  },
  { _id: true },
);

/**
 * One vendor's share of an Easy Split payment, and how it was reached. Every
 * figure is integer paise:
 *   amount = goods − discount + tax + delivery − affiliateDeduction
 */
const splitVendorSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    cashfreeVendorId: { type: String, required: true },
    goods: moneyField({ required: true }),
    discount: moneyField({ required: true, default: 0 }),
    tax: moneyField({ required: true, default: 0 }),
    delivery: moneyField({ required: true, default: 0 }),
    affiliateDeduction: moneyField({ required: true, default: 0 }),
    amount: moneyField({ required: true }),
  },
  { _id: false },
);

/**
 * The Cashfree Easy Split plan this attempt was opened with
 * (services/easySplit/splitPlan.js). Computed on the server from the order,
 * the vendors' Easy Split registrations and the affiliate attribution, never
 * from a request. Its presence is what tells settlement that Cashfree, not the
 * platform's ledger, pays the sellers of this payment.
 */
const splitSchema = new Schema(
  {
    version: { type: Number, required: true },
    settledBy: { type: String, enum: ['CASHFREE_EASY_SPLIT'], required: true },
    /** Always 0: the platform takes no commission on product sales. */
    productCommission: moneyField({ required: true, default: 0 }),
    /** Retained by the platform: the affiliate commission it pays on. */
    platformAmount: moneyField({ required: true, default: 0 }),
    affiliate: {
      type: new Schema(
        {
          affiliate: { type: Schema.Types.ObjectId, ref: 'AffiliateProfile', required: true },
          rateBasisPoints: { type: Number, required: true, min: 0, max: 10_000 },
          basisAmount: moneyField({ required: true }),
          amount: moneyField({ required: true }),
        },
        { _id: false },
      ),
      default: null,
    },
    vendors: { type: [splitVendorSchema], required: true },
    total: moneyField({ required: true }),
    /** sha256 of the plan's figures: what a retry is compared against. */
    fingerprint: { type: String, required: true },
    computedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const paymentSchema = new Schema(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    /**
     * The one gateway payment this order's payment is part of, when the
     * customer paid for a multi-seller checkout at once (models/PaymentGroup.js).
     * Null for every other payment. This payment's `amount` is still its own
     * order's; the gateway was asked for the group's.
     */
    paymentGroup: { type: Schema.Types.ObjectId, ref: 'PaymentGroup', default: null },
    /** The buyer. Every customer-facing query scopes on this, never on a param. */
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    /** Denormalised from the order so seller payment views need no join. */
    sellers: [{ type: Schema.Types.ObjectId, ref: 'SellerProfile' }],

    /** Integer minor units (paise). Copied from the order, never from a request. */
    amount: moneyField({ required: true }),
    currency: { type: String, default: 'INR', uppercase: true, trim: true },

    provider: { type: String, required: true, trim: true },
    /** The gateway's own identifier. Unique per provider where present. */
    providerPaymentId: { type: String, default: null, trim: true },
    /** Some gateways issue an "order"/intent id distinct from the payment id. */
    providerOrderId: { type: String, default: null, trim: true },
    /**
     * A gateway's checkout session for this attempt (Cashfree's
     * `payment_session_id`), which its browser SDK needs to open. Not a
     * credential: it opens checkout for this one order, at this order's amount.
     * Given only to the paying customer, through `checkoutParams`.
     */
    providerSessionId: { type: String, default: null, trim: true },

    method: { type: String, enum: PAYMENT_METHOD_VALUES, required: true },

    status: {
      type: String,
      enum: PAYMENT_TXN_STATUS_VALUES,
      default: PAYMENT_TXN_STATUS.INITIATED,
      index: true,
    },
    statusHistory: {
      type: [
        new Schema(
          {
            status: { type: String, enum: PAYMENT_TXN_STATUS_VALUES, required: true },
            at: { type: Date, default: Date.now },
            note: { type: String, trim: true, maxlength: 300, default: null },
            /** 'CLIENT_VERIFY' | 'WEBHOOK' | 'ADMIN' | 'SYSTEM' — who moved it. */
            source: { type: String, trim: true, maxlength: 40, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    /** Why it failed, in terms safe to show a customer. No provider internals. */
    failure: {
      code: { type: String, default: null, trim: true, maxlength: 80 },
      message: { type: String, default: null, trim: true, maxlength: 300 },
      at: { type: Date, default: null },
    },

    /**
     * Proof the money moved, as far as this system is concerned. `reference` is
     * whatever the provider hands back for reconciliation; `verifiedAt` is set
     * ONLY by a server-side verification or a signed webhook.
     */
    verification: {
      reference: { type: String, default: null, trim: true },
      verifiedAt: { type: Date, default: null },
      /** 'CLIENT_VERIFY' or 'WEBHOOK'. Which path actually confirmed it. */
      verifiedVia: { type: String, default: null, trim: true, maxlength: 40 },
    },

    /** Unique per order. See the idempotency note in the header. */
    idempotencyKey: { type: String, required: true, trim: true },
    /** 1 for the first attempt on an order, 2 for the next, and so on. */
    attempt: { type: Number, default: 1, min: 1 },

    refunds: { type: [refundSchema], default: [] },
    /** Sum of COMPLETED refunds. Maintained by the service, never by a client. */
    refundedAmount: moneyField({ required: true, default: 0 }),

    /** Cashfree Easy Split only; null for every other payment. See splitSchema. */
    split: { type: splitSchema, default: null },

    /**
     * THE AFFILIATE COMMISSION, LOCKED WHEN THIS ATTEMPT WAS OPENED.
     *
     * Decided once, by the existing attribution rules, and never again: the
     * commission created when this payment succeeds is exactly this, whatever
     * the affiliate's rate, status or referral becomes later. `null` with
     * `affiliateLockedAt` set means "no affiliate at payment" — a referral that
     * appears afterwards earns nothing on this order. Both null: an attempt
     * opened before the lock existed, which keeps the old behaviour.
     */
    affiliateCommission: {
      type: new Schema(
        {
          affiliate: { type: Schema.Types.ObjectId, ref: 'AffiliateProfile', required: true },
          referral: { type: Schema.Types.ObjectId, ref: 'Referral', required: true },
          rateBasisPoints: { type: Number, required: true, min: 0, max: 10_000 },
          basisAmount: moneyField({ required: true }),
          amount: moneyField({ required: true }),
        },
        { _id: false },
      ),
      default: null,
    },
    affiliateLockedAt: { type: Date, default: null },

    /** Where the buyer was sent to pay. Not a secret, and not reusable as one. */
    redirectUrl: { type: String, default: null },
    expiresAt: { type: Date, default: null },

    initiatedAt: { type: Date, default: Date.now },
    paidAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/** One attempt per idempotency key, per order. The double-click guard. */
paymentSchema.index({ order: 1, idempotencyKey: 1 }, { unique: true, name: 'one_attempt_per_key' });
/** A gateway id identifies exactly one payment, so reconciliation cannot fork. */
paymentSchema.index(
  { provider: 1, providerPaymentId: 1 },
  {
    unique: true,
    name: 'unique_provider_payment',
    partialFilterExpression: { providerPaymentId: { $type: 'string' } },
  },
);
/** The customer's payment history, and the "is this order paid?" lookup. */
paymentSchema.index({ customer: 1, createdAt: -1 });
paymentSchema.index({ order: 1, status: 1 });
/** Admin and reconciliation filtering. */
paymentSchema.index({ status: 1, createdAt: -1 });

/** What is still owed back to the buyer on a paid payment. Integer paise. */
paymentSchema.virtual('refundableAmount').get(function refundableAmount() {
  if (this.status !== PAYMENT_TXN_STATUS.PAID && this.status !== PAYMENT_TXN_STATUS.REFUNDED) {
    return 0;
  }
  return Math.max(0, this.amount - this.refundedAmount);
});

/**
 * The customer's view. No provider order id, no seller list, no internal notes
 * — a buyer needs to know what they paid, whether it worked, and what to do
 * next.
 */
paymentSchema.methods.toCustomerJSON = function toCustomerJSON() {
  return {
    id: this._id.toString(),
    orderId: this.order?.toString?.() ?? String(this.order),
    amount: this.amount,
    currency: this.currency,
    provider: this.provider,
    method: this.method,
    status: this.status,
    redirectUrl: this.redirectUrl,
    expiresAt: this.expiresAt,
    reference: this.verification?.reference ?? null,
    failure: this.failure?.code
      ? { code: this.failure.code, message: this.failure.message }
      : null,
    refundedAmount: this.refundedAmount,
    attempt: this.attempt,
    initiatedAt: this.initiatedAt,
    paidAt: this.paidAt,
    updatedAt: this.updatedAt,
  };
};

/** The administrative view: everything above plus reconciliation handles. */
paymentSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toCustomerJSON(),
    customerId: this.customer?.toString?.() ?? String(this.customer),
    providerPaymentId: this.providerPaymentId,
    providerOrderId: this.providerOrderId,
    // One order's part of a multi-seller checkout's single payment: the gateway
    // ids are the group's (PaymentGroup), this record carries this order's share.
    paymentGroupId: this.paymentGroup ? String(this.paymentGroup) : null,
    idempotencyKey: this.idempotencyKey,
    verifiedVia: this.verification?.verifiedVia ?? null,
    verifiedAt: this.verification?.verifiedAt ?? null,
    statusHistory: this.statusHistory.map((event) => ({
      status: event.status,
      at: event.at,
      note: event.note,
      source: event.source,
    })),
    refunds: this.refunds.map((refund) => ({
      id: refund._id.toString(),
      amount: refund.amount,
      status: refund.status,
      reason: refund.reason,
      providerRefundId: refund.providerRefundId,
      splits: refund.splits?.map((part) => ({
        sellerId: part.seller.toString(),
        cashfreeVendorId: part.cashfreeVendorId,
        amount: part.amount,
      })) ?? null,
      platformAmount: refund.platformAmount ?? null,
      createdAt: refund.createdAt,
      completedAt: refund.completedAt,
    })),
    refundableAmount: this.refundableAmount,
    split: this.split
      ? {
        settledBy: this.split.settledBy,
        productCommission: this.split.productCommission,
        platformAmount: this.split.platformAmount,
        affiliateCommission: this.split.affiliate?.amount ?? 0,
        total: this.split.total,
        vendors: this.split.vendors.map((vendor) => ({
          sellerId: vendor.seller.toString(),
          cashfreeVendorId: vendor.cashfreeVendorId,
          goods: vendor.goods,
          discount: vendor.discount,
          tax: vendor.tax,
          delivery: vendor.delivery,
          affiliateDeduction: vendor.affiliateDeduction,
          amount: vendor.amount,
        })),
      }
      : null,
  };
};

const Payment = mongoose.models.Payment ?? mongoose.model('Payment', paymentSchema);

export default Payment;
