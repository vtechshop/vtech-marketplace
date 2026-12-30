import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS, LEDGER_ENTRY_TYPE } from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Commission from '../../src/models/Commission.js';
import Referral from '../../src/models/Referral.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import commissionService from '../../src/services/commission.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  PRODUCT COMMISSION RULES — the seller ledger path (Razorpay, mock, COD)
 * ==========================================================================
 *
 *   - The platform takes NO commission on a product sale.
 *   - The affiliate commission is LOCKED when the payment attempt opens, by
 *     the existing attribution rules; later changes to the rate, the
 *     affiliate or the referral do not touch it.
 *   - The seller FUNDS the affiliate commission: an AFFILIATE_DEDUCTION debit
 *     on their ledger, returned in proportion when goods come back.
 *
 * Runs on the mock provider (tests/setup.js), paid through its real signed
 * webhook. The Cashfree Easy Split path is easySplitPayment.api.test.js.
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';

let seller;
let product;
let affiliate;

beforeEach(async () => {
  ({ seller } = await makeSeller());
  product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } },
  );

  affiliate = await applyAsAffiliate();
  await AffiliateProfile.updateOne(
    { _id: affiliate.affiliateId },
    { $set: { status: 'ACTIVE', commissionRateBasisPoints: 500, eligibleChannels: [CHANNELS.B2C] } },
  );
});

async function referred(buyer) {
  await Referral.create({
    affiliate: affiliate.affiliateId,
    code: affiliate.code,
    customer: buyer.user.id,
    status: 'ACTIVE',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

async function placedOrder(buyer) {
  const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
  await authed(buyer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  const placed = await authed(buyer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return placed.body.data.order.id;
}

async function openPayment(buyer, orderId) {
  const opened = await authed(buyer.token)
    .post(PAYMENTS)
    .send({ orderId, method: 'UPI', idempotencyKey: `pr-${orderId}` });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  return Payment.findById(opened.body.data.payment.paymentId);
}

async function capture(payment) {
  const raw = JSON.stringify({
    id: `evt_${payment._id}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: `ref_${payment._id}`,
    amount: payment.amount,
    currency: payment.currency,
  });
  const hook = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
  expect(hook.status, JSON.stringify(hook.body)).toBe(200);
}

async function deliverAndSettle(orderId) {
  await Order.updateOne(
    { _id: orderId },
    { $set: { status: ORDER_STATUS.DELIVERED, 'fulfillment.deliveredAt': new Date() } },
  );
  return settlementService.recordEarningsForOrder(orderId, { now: new Date(Date.now() + 30 * 86_400_000) });
}

const rowsOf = (orderId, type) => SettlementLedgerEntry.find({ order: orderId, ...(type && { type }) });

/* ========================================================================== *
 * The commission is locked at payment
 * ========================================================================== */

describe('the affiliate commission is locked when the payment opens', () => {
  it('keeps the locked amount when the rate and the affiliate change before capture', async () => {
    const buyer = await registerAndLogin();
    await referred(buyer);
    const orderId = await placedOrder(buyer);
    const payment = await openPayment(buyer, orderId);
    const order = await Order.findById(orderId);

    const locked = Math.round(order.totals.subtotal * 0.05);
    expect(payment.affiliateLockedAt).not.toBeNull();
    expect(payment.affiliateCommission).toMatchObject({ amount: locked, rateBasisPoints: 500 });

    // Afterwards: the rate quadruples and the affiliate is suspended.
    await AffiliateProfile.updateOne(
      { _id: affiliate.affiliateId },
      { $set: { commissionRateBasisPoints: 2000, status: 'SUSPENDED' } },
    );
    await capture(payment);
    await commissionService.ensureForOrder(orderId);

    const commission = await Commission.findOne({ order: orderId });
    expect(commission.amount).toBe(locked);
    expect(commission.rateBasisPoints).toBe(500);
  });

  it('creates no commission for a referral that appears after the payment opened', async () => {
    const buyer = await registerAndLogin();
    const orderId = await placedOrder(buyer);
    const payment = await openPayment(buyer, orderId);
    expect(payment.affiliateLockedAt).not.toBeNull();
    expect(payment.affiliateCommission).toBeNull();

    await referred(buyer);
    await capture(payment);
    const result = await commissionService.ensureForOrder(orderId);

    expect(result).toMatchObject({ created: false, reason: 'NOT_ATTRIBUTED_AT_PAYMENT' });
    expect(await Commission.countDocuments({ order: orderId })).toBe(0);
  });
});

/* ========================================================================== *
 * No product commission; the seller funds the affiliate
 * ========================================================================== */

describe('settling a paid order on the seller ledger', () => {
  it('writes no platform fee when there is no affiliate', async () => {
    const buyer = await registerAndLogin();
    const orderId = await placedOrder(buyer);
    await capture(await openPayment(buyer, orderId));
    await deliverAndSettle(orderId);

    const rows = await rowsOf(orderId);
    expect(rows.map((row) => row.type)).toEqual([LEDGER_ENTRY_TYPE.SELLER_EARNING]);
    expect(rows[0].feeBasisPoints).toBe(0);
    const order = await Order.findById(orderId);
    const balance = await SellerBalance.findOne({ seller: seller._id });
    expect(balance.held + balance.payable).toBe(order.totals.subtotal);
  });

  it('debits the seller their share of the locked affiliate commission', async () => {
    const buyer = await registerAndLogin();
    await referred(buyer);
    const orderId = await placedOrder(buyer);
    await capture(await openPayment(buyer, orderId));
    await commissionService.ensureForOrder(orderId);
    const commission = await Commission.findOne({ order: orderId });
    await deliverAndSettle(orderId);

    const order = await Order.findById(orderId);
    const deduction = await SettlementLedgerEntry.findOne({ order: orderId, type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION });
    expect(deduction).toMatchObject({ direction: 'DEBIT', amount: commission.amount });
    expect(await rowsOf(orderId, LEDGER_ENTRY_TYPE.PLATFORM_FEE)).toHaveLength(0);

    const balance = await SellerBalance.findOne({ seller: seller._id });
    expect(balance.held + balance.payable).toBe(order.totals.subtotal - commission.amount);
    const recomputed = await settlementService.recomputeBalance(seller._id);
    expect(recomputed.held + recomputed.payable).toBe(balance.held + balance.payable);
  });

  it('returns the affiliate deduction in proportion when part of the order is refunded', async () => {
    const buyer = await registerAndLogin();
    await referred(buyer);
    const orderId = await placedOrder(buyer);
    const payment = await openPayment(buyer, orderId);
    await capture(payment);
    await commissionService.ensureForOrder(orderId);
    await deliverAndSettle(orderId);
    const deduction = await SettlementLedgerEntry.findOne({ order: orderId, type: LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION });

    const half = Math.floor(payment.amount / 2);
    await paymentService.refund({ paymentId: payment._id, amount: half, idempotencyKey: 'pr-half-refund' });
    await settlementService.reverseForOrder(orderId, { reason: 'half back' });

    const [back] = await rowsOf(orderId, LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL);
    expect(back.direction).toBe('CREDIT');
    expect(String(back.reverses)).toBe(String(deduction._id));
    // About half, allowing for the paise rounding moves.
    expect(back.amount).toBeGreaterThanOrEqual(Math.floor(deduction.amount * 0.45));
    expect(back.amount).toBeLessThanOrEqual(Math.ceil(deduction.amount * 0.55));

    // A full refund leaves the seller owed nothing and owing nothing.
    await paymentService.refund({ paymentId: payment._id, idempotencyKey: 'pr-rest-refund' });
    await settlementService.reverseForOrder(orderId, { reason: 'rest back' });
    const balance = await settlementService.recomputeBalance(seller._id);
    expect(balance.held + balance.payable).toBe(0);
    const returned = (await rowsOf(orderId, LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL))
      .reduce((sum, row) => sum + row.amount, 0);
    expect(returned).toBe(deduction.amount);
  });
});
