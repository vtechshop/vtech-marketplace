import mongoose from 'mongoose';
import GatewaySettlement, { GATEWAY_SETTLEMENT_STATUS } from '../models/GatewaySettlement.js';
import Payment from '../models/Payment.js';
import Order from '../models/Order.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  GATEWAY-SETTLED SALES — the vendor-facing record of Cashfree Easy Split
 * ==========================================================================
 *
 * See models/GatewaySettlement.js. This service keeps one record per vendor
 * per split payment in step with the Payment: created when the payment is
 * captured, and updated after every refund the payment records.
 *
 * IDEMPOTENT AND DERIVABLE. `syncForPayment` reads the Payment's stored split
 * plan and refund entries and writes the records to match, so calling it
 * twice, or long after the fact, gives the same answer. That is what lets it
 * be called after the fact from the payment service without a transaction: a
 * call that is lost is repaired by the next one.
 *
 * It never touches the seller ledger and moves no money.
 */

const CAPTURED_STATUSES = ['PAID', 'REFUNDED'];
const idOf = (value) => value?.toString?.() ?? String(value);

/** One vendor's refund parts, from the Payment's refund entries. */
function refundPartsFor(payment, sellerId) {
  const parts = [];
  for (const refund of payment.refunds ?? []) {
    const part = (refund.splits ?? []).find((entry) => idOf(entry.seller) === sellerId);
    if (!part || !(part.amount > 0)) continue;
    parts.push({
      refundId: refund._id,
      amount: part.amount,
      status: refund.status,
      providerRefundId: refund.providerRefundId ?? null,
      createdAt: refund.createdAt ?? null,
      completedAt: refund.completedAt ?? null,
    });
  }
  return parts;
}

function statusFor(grossSettled, refundedAmount) {
  if (refundedAmount <= 0) return GATEWAY_SETTLEMENT_STATUS.CAPTURED;
  if (refundedAmount >= grossSettled) return GATEWAY_SETTLEMENT_STATUS.REFUNDED;
  return GATEWAY_SETTLEMENT_STATUS.PARTIALLY_REFUNDED;
}

/**
 * Bring the records for this payment in line with it.
 *
 * Does nothing for a payment without an Easy Split plan, or one that was never
 * captured. Returns the records written (or an empty list).
 */
export async function syncForPayment(paymentId) {
  if (!mongoose.isValidObjectId(paymentId)) return [];
  const payment = await Payment.findById(paymentId);
  if (!payment?.split?.settledBy || !CAPTURED_STATUSES.includes(payment.status)) return [];

  const order = await Order.findById(payment.order).select('orderNumber').lean();
  const now = new Date();
  const written = [];

  for (const vendor of payment.split.vendors) {
    const sellerId = idOf(vendor.seller);
    const refunds = refundPartsFor(payment, sellerId);
    const refundedAmount = refunds
      .filter((part) => part.status === 'COMPLETED')
      .reduce((sum, part) => sum + part.amount, 0);
    const pendingRefundAmount = refunds
      .filter((part) => part.status === 'PENDING')
      .reduce((sum, part) => sum + part.amount, 0);

    const existing = await GatewaySettlement.findOne({ payment: payment._id, seller: vendor.seller })
      .select('gatewayFee')
      .lean();
    const gatewayFee = existing?.gatewayFee ?? null;

    // eslint-disable-next-line no-await-in-loop
    const record = await GatewaySettlement.findOneAndUpdate(
      { payment: payment._id, seller: vendor.seller },
      {
        $set: {
          order: payment.order,
          orderNumber: order?.orderNumber ?? null,
          provider: payment.provider,
          settledBy: payment.split.settledBy,
          cashfreeVendorId: vendor.cashfreeVendorId,
          providerOrderId: payment.providerOrderId ?? null,
          currency: payment.currency,
          goods: vendor.goods,
          discount: vendor.discount,
          tax: vendor.tax,
          delivery: vendor.delivery,
          affiliateDeduction: vendor.affiliateDeduction,
          productCommission: payment.split.productCommission ?? 0,
          grossSettled: vendor.amount,
          refunds,
          refundedAmount,
          pendingRefundAmount,
          netSettled: vendor.amount - refundedAmount - (gatewayFee ?? 0),
          status: statusFor(vendor.amount, refundedAmount),
          capturedAt: payment.paidAt ?? payment.verification?.verifiedAt ?? now,
          lastSyncedAt: now,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    written.push(record);
  }

  return written;
}

/**
 * The same, never throwing: for the payment service, which calls it after its
 * own work has committed and must not fail because of it.
 */
export async function syncForPaymentSafely(paymentId) {
  try {
    return await syncForPayment(paymentId);
  } catch (error) {
    logger.error('Gateway settlement record could not be synced', {
      paymentId: String(paymentId),
      message: error.message,
    });
    return [];
  }
}

/** A vendor's gateway-settled sales, newest first, with running totals. */
export async function listForSeller(sellerId, { page = 1, limit = 20 } = {}) {
  const filter = { seller: sellerId };
  const [items, total, sums] = await Promise.all([
    GatewaySettlement.find(filter)
      .sort({ capturedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    GatewaySettlement.countDocuments(filter),
    GatewaySettlement.aggregate([
      { $match: { seller: new mongoose.Types.ObjectId(String(sellerId)) } },
      {
        $group: {
          _id: null,
          goods: { $sum: '$goods' },
          tax: { $sum: '$tax' },
          delivery: { $sum: '$delivery' },
          affiliateDeduction: { $sum: '$affiliateDeduction' },
          grossSettled: { $sum: '$grossSettled' },
          refundedAmount: { $sum: '$refundedAmount' },
          gatewayFee: { $sum: { $ifNull: ['$gatewayFee', 0] } },
          netSettled: { $sum: '$netSettled' },
        },
      },
    ]),
  ]);

  const { _id, ...totals } = sums[0] ?? {
    _id: null,
    goods: 0,
    tax: 0,
    delivery: 0,
    affiliateDeduction: 0,
    grossSettled: 0,
    refundedAmount: 0,
    gatewayFee: 0,
    netSettled: 0,
  };
  return { items, total, page, limit, totals };
}

/**
 * Every vendor's gateway-settled sales, for the admin console: newest first,
 * optionally one seller or one status, with totals over the same filter.
 * READ-ONLY: nothing here writes, and nothing touches the seller ledger.
 *
 *   collected        goods − discount + tax + delivery: what buyers paid for these items
 *   grossSettled     the vendors' share Cashfree was told to settle
 *   affiliateDeduction  kept from the vendors' share to pay affiliates (not platform revenue)
 *   gatewayFee       Cashfree charges reported so far (vendor-borne); `feesUnreported`
 *                    counts the records whose charge Cashfree has not reported yet
 */
export async function listForAdmin({ page = 1, limit = 20, sellerId, status } = {}) {
  const filter = {};
  if (sellerId) filter.seller = new mongoose.Types.ObjectId(String(sellerId));
  if (status) filter.status = status;

  const [items, total, sums] = await Promise.all([
    GatewaySettlement.find(filter)
      .sort({ capturedAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('seller', 'businessName'),
    GatewaySettlement.countDocuments(filter),
    GatewaySettlement.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          records: { $sum: 1 },
          goods: { $sum: '$goods' },
          discount: { $sum: '$discount' },
          tax: { $sum: '$tax' },
          delivery: { $sum: '$delivery' },
          affiliateDeduction: { $sum: '$affiliateDeduction' },
          grossSettled: { $sum: '$grossSettled' },
          refundedAmount: { $sum: '$refundedAmount' },
          pendingRefundAmount: { $sum: '$pendingRefundAmount' },
          gatewayFee: { $sum: { $ifNull: ['$gatewayFee', 0] } },
          feesUnreported: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$gatewayFee', null] }, null] }, 1, 0] } },
          netSettled: { $sum: '$netSettled' },
          sellers: { $addToSet: '$seller' },
        },
      },
    ]),
  ]);

  const row = sums[0];
  const totals = {
    records: row?.records ?? 0,
    sellers: row?.sellers?.length ?? 0,
    goods: row?.goods ?? 0,
    discount: row?.discount ?? 0,
    tax: row?.tax ?? 0,
    delivery: row?.delivery ?? 0,
    collected: (row?.goods ?? 0) - (row?.discount ?? 0) + (row?.tax ?? 0) + (row?.delivery ?? 0),
    affiliateDeduction: row?.affiliateDeduction ?? 0,
    grossSettled: row?.grossSettled ?? 0,
    refundedAmount: row?.refundedAmount ?? 0,
    pendingRefundAmount: row?.pendingRefundAmount ?? 0,
    gatewayFee: row?.gatewayFee ?? 0,
    feesUnreported: row?.feesUnreported ?? 0,
    netSettled: row?.netSettled ?? 0,
  };

  const view = (record) => ({
    ...record.toSellerJSON(),
    seller: {
      id: String(record.seller?._id ?? record.seller),
      businessName: record.seller?.businessName ?? null,
    },
  });

  return { items: items.map(view), total, page, limit, totals };
}

export const gatewaySettlementService = Object.freeze({
  syncForPayment,
  syncForPaymentSafely,
  listForSeller,
  listForAdmin,
});

export default gatewaySettlementService;
