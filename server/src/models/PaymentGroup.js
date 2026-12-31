import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { PAYMENT_METHOD_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYMENT GROUP — one gateway payment for several orders
 * ==========================================================================
 *
 * The customer of a multi-seller checkout pays ONCE. The gateway sees one
 * order (one Razorpay order, one amount, one capture) and this record is it.
 *
 * Behind it there is still ONE Payment PER ORDER, exactly as for a single
 * order. That is the whole design: every rule in payment.service.js —
 * one live attempt per order, the stock hold, late and surplus captures,
 * refunds that never exceed what an order was charged, the ledger reversal
 * that follows a refund — keeps working order by order, because each child
 * order still has its own Payment with its own amount.
 *
 *   PaymentGroup   amount = Σ payments' amounts      what the gateway holds
 *   Payment (×N)   amount = its order's grandTotal   what each order owes
 *
 * A refund of one seller's order is a PARTIAL refund of the one capture, made
 * through that order's Payment, capped at that order's own amount. It can
 * never reach another seller's order, and never more than was captured in all.
 *
 * ONE RECORD PER ATTEMPT. A customer whose attempt failed or expired opens a
 * new one — a new gateway order, a new group, new Payments — just as a single
 * order does. Only the gateway identifiers live here; statuses stay on the
 * Payments, where every existing reader already looks.
 */

const { Schema } = mongoose;

const unattributedRefundSchema = new Schema(
  {
    providerRefundId: { type: String, required: true, trim: true },
    amount: moneyField({ required: true }),
    status: { type: String, enum: ['PENDING', 'COMPLETED', 'FAILED'], required: true },
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

/**
 * The Cashfree Easy Split request this attempt was opened with: every
 * vendor's amount in the one gateway order, and the platform's part (the
 * affiliate commissions — never a product commission). A record of what was
 * sent, for an operator and for comparing a retry; each order's own plan, the
 * one refunds and settlement read, stays on that order's Payment.
 */
const groupSplitVendorSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },
    cashfreeVendorId: { type: String, required: true },
    amount: moneyField({ required: true }),
  },
  { _id: false },
);

const groupSplitSchema = new Schema(
  {
    version: { type: Number, required: true },
    settledBy: { type: String, enum: ['CASHFREE_EASY_SPLIT'], required: true },
    productCommission: moneyField({ required: true, default: 0 }),
    platformAmount: moneyField({ required: true, default: 0 }),
    vendors: { type: [groupSplitVendorSchema], required: true },
    total: moneyField({ required: true }),
    fingerprint: { type: String, required: true },
    computedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const paymentGroupSchema = new Schema(
  {
    checkoutGroup: { type: Schema.Types.ObjectId, ref: 'CheckoutGroup', required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    /** One Payment per order, same order as `orders`. */
    payments: [{ type: Schema.Types.ObjectId, ref: 'Payment', required: true }],
    orders: [{ type: Schema.Types.ObjectId, ref: 'Order', required: true }],

    /** What the gateway is asked for: the sum of the payments' amounts. Integer paise. */
    amount: moneyField({ required: true }),
    currency: { type: String, default: 'INR' },

    provider: { type: String, required: true, trim: true },
    method: { type: String, enum: PAYMENT_METHOD_VALUES, required: true },

    /** The gateway's own handles for this attempt. Never sent to a browser except inside `checkout`. */
    providerPaymentId: { type: String, default: null, trim: true },
    providerOrderId: { type: String, default: null, trim: true },
    redirectUrl: { type: String, default: null },
    /**
     * A gateway's checkout session for this attempt (Cashfree's
     * `payment_session_id`), which its browser SDK needs to open. Not a
     * credential: it opens checkout for this one gateway order, at the
     * group's amount. Given only to the paying customer, through
     * `checkoutParams` (payment.service gatewayView).
     */
    providerSessionId: { type: String, default: null, trim: true },
    /** Cashfree Easy Split only; null for every other provider. */
    split: { type: groupSplitSchema, default: null },

    /** Unique per checkout: a resent "Pay now" resolves to this group, not a second one. */
    idempotencyKey: { type: String, required: true, trim: true },
    attempt: { type: Number, required: true, min: 1 },
    expiresAt: { type: Date, default: null },

    /**
     * A refund the GATEWAY reported that no Payment of ours claims yet — one
     * made in the gateway's own dashboard, or a callback that overtook the
     * response of a refund we asked for. Never applied to a seller by guessing:
     * a refund of the one capture could belong to any of the orders. The refund
     * we asked for picks its own entry up when it is recorded
     * (paymentService.refund); anything left here is for an operator.
     */
    unattributedRefunds: { type: [unattributedRefundSchema], default: [] },
  },
  { timestamps: true, strict: 'throw' },
);

paymentGroupSchema.index(
  { checkoutGroup: 1, idempotencyKey: 1 },
  { unique: true, name: 'one_group_attempt_per_key' },
);
/** A webhook is matched to its group by the gateway's id. */
paymentGroupSchema.index(
  { provider: 1, providerPaymentId: 1 },
  {
    unique: true,
    name: 'unique_group_provider_payment',
    partialFilterExpression: { providerPaymentId: { $type: 'string' } },
  },
);
paymentGroupSchema.index({ checkoutGroup: 1, createdAt: -1 }, { name: 'checkout_attempts_recent' });

/**
 * The reconciliation handles of the ONE gateway attempt a grouped Payment is
 * part of — what an operator looks the payment up by at the gateway. Shown to
 * administrators only, beside the part (`Payment.toAdminJSON`).
 */
paymentGroupSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    id: String(this._id),
    checkoutId: String(this.checkoutGroup),
    paymentIds: this.payments.map(String),
    orderIds: this.orders.map(String),
    amount: this.amount,
    currency: this.currency,
    provider: this.provider,
    method: this.method,
    providerPaymentId: this.providerPaymentId,
    providerOrderId: this.providerOrderId,
    attempt: this.attempt,
    idempotencyKey: this.idempotencyKey,
    unattributedRefunds: this.unattributedRefunds.map((entry) => ({
      providerRefundId: entry.providerRefundId,
      amount: entry.amount,
      status: entry.status,
      at: entry.at,
    })),
    createdAt: this.createdAt,
  };
};

const PaymentGroup = mongoose.models.PaymentGroup ?? mongoose.model('PaymentGroup', paymentGroupSchema);

export default PaymentGroup;
