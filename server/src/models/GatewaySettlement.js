import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';

const { Schema } = mongoose;

/**
 * ==========================================================================
 *  GATEWAY-SETTLED SALE — one vendor's share of one Cashfree Easy Split payment
 * ==========================================================================
 *
 * Cashfree pays a vendor their share of a split payment directly, so the sale
 * never enters the seller ledger (SettlementLedgerEntry): it is not part of
 * the pending payout balance and no RazorpayX payout can pay it again. This is
 * the separate, auditable record of it, so a vendor (and an administrator)
 * can still see what each sale was worth and what came back:
 *
 *   goods − discount + tax + delivery − affiliateDeduction = grossSettled
 *   netSettled = grossSettled − refunded − gatewayFee (when known)
 *
 * DERIVED, NOT AUTHORED. Every figure is copied from the Payment's stored
 * split plan and its refund entries by `gatewaySettlement.service.syncForPayment`,
 * which can rebuild the record at any time; nothing here is edited by hand.
 * One record per (payment, seller), enforced by a unique index.
 *
 * `gatewayFee` is Cashfree's charge on this vendor's settlement (vendor-borne).
 * Cashfree reports it in its settlement reconciliation, which is not read yet,
 * so it stays null ("not known") rather than 0 ("no fee").
 */

export const GATEWAY_SETTLEMENT_STATUS = Object.freeze({
  /** Captured and split; nothing refunded. */
  CAPTURED: 'CAPTURED',
  PARTIALLY_REFUNDED: 'PARTIALLY_REFUNDED',
  REFUNDED: 'REFUNDED',
});

const refundPartSchema = new Schema(
  {
    /** The refund entry on the Payment this part belongs to. */
    refundId: { type: Schema.Types.ObjectId, required: true },
    amount: moneyField({ required: true }),
    /** COMPLETED | PENDING | FAILED, as on the Payment's refund entry. */
    status: { type: String, required: true },
    providerRefundId: { type: String, default: null },
    createdAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { _id: false },
);

const gatewaySettlementSchema = new Schema(
  {
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, default: null },
    payment: { type: Schema.Types.ObjectId, ref: 'Payment', required: true },
    provider: { type: String, required: true },
    settledBy: { type: String, required: true },
    cashfreeVendorId: { type: String, required: true },
    /** Cashfree's order id for the payment (`vt_<paymentId>`). */
    providerOrderId: { type: String, default: null },
    currency: { type: String, default: 'INR' },

    goods: moneyField({ required: true }),
    discount: moneyField({ required: true, default: 0 }),
    tax: moneyField({ required: true, default: 0 }),
    delivery: moneyField({ required: true, default: 0 }),
    affiliateDeduction: moneyField({ required: true, default: 0 }),
    /** Always 0: no commission on product sales. Recorded so the record says so. */
    productCommission: moneyField({ required: true, default: 0 }),
    /** What Cashfree was told to settle to this vendor. */
    grossSettled: moneyField({ required: true }),

    gatewayFee: { ...moneyField(), default: null },
    gatewayFeeSource: { type: String, default: null },

    refunds: { type: [refundPartSchema], default: [] },
    /** Completed refunds taken from this vendor. */
    refundedAmount: moneyField({ required: true, default: 0 }),
    /** Refunds asked of Cashfree and not yet confirmed. */
    pendingRefundAmount: moneyField({ required: true, default: 0 }),
    /** grossSettled − refundedAmount − (gatewayFee ?? 0). May be negative after a refund. */
    netSettled: { type: Number, required: true },

    status: {
      type: String,
      enum: Object.values(GATEWAY_SETTLEMENT_STATUS),
      default: GATEWAY_SETTLEMENT_STATUS.CAPTURED,
    },
    capturedAt: { type: Date, default: null },
    lastSyncedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

gatewaySettlementSchema.index({ payment: 1, seller: 1 }, { unique: true, name: 'one_record_per_vendor_payment' });
gatewaySettlementSchema.index({ seller: 1, capturedAt: -1 });

/** The vendor's view: their own figures, no other vendor's and no buyer details. */
gatewaySettlementSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    id: this._id.toString(),
    orderId: this.order.toString(),
    orderNumber: this.orderNumber,
    provider: this.provider,
    settledBy: this.settledBy,
    currency: this.currency,
    goods: this.goods,
    discount: this.discount,
    tax: this.tax,
    delivery: this.delivery,
    affiliateDeduction: this.affiliateDeduction,
    productCommission: this.productCommission,
    grossSettled: this.grossSettled,
    gatewayFee: this.gatewayFee,
    refundedAmount: this.refundedAmount,
    pendingRefundAmount: this.pendingRefundAmount,
    netSettled: this.netSettled,
    status: this.status,
    refunds: this.refunds.map((part) => ({
      amount: part.amount,
      status: part.status,
      createdAt: part.createdAt,
      completedAt: part.completedAt,
    })),
    capturedAt: this.capturedAt,
    updatedAt: this.updatedAt,
  };
};

const GatewaySettlement =
  mongoose.models.GatewaySettlement ?? mongoose.model('GatewaySettlement', gatewaySettlementSchema);

export default GatewaySettlement;
