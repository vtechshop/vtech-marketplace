import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT ON PRODUCT PAYMENTS — end to end
 * ==========================================================================
 *
 * The server runs with `PAYMENT_PROVIDER=cashfree` (the env-mock pattern of the
 * Razorpay spec) against a FAKE Cashfree in this file: every call the adapter
 * makes to the sandbox URL is answered by `gateway` below and nothing leaves
 * the process. The key pair is the test pair from tests/setup.js.
 *
 * It proves the business rules: the split is computed on the server and sent
 * with the order, an ineligible vendor stops the payment, a retry carries the
 * same split, the seller ledger records nothing for a Cashfree-settled sale,
 * refunds carry `refund_splits`, and the affiliate commission is the amount the
 * split kept back. It cannot prove the fake matches Cashfree byte for byte.
 */

const env = vi.hoisted(() => ({ provider: 'cashfree' }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    ...actual,
    default: {
      ...actual.default,
      get PAYMENT_PROVIDER() {
        return env.provider;
      },
    },
  };
});

/* eslint-disable import/first */
import { authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, PAYMENT_TXN_STATUS } from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import EasySplitVendor, { EASY_SPLIT_STATUS } from '../../src/models/EasySplitVendor.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import Commission from '../../src/models/Commission.js';
import Referral from '../../src/models/Referral.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import orderService from '../../src/services/order.service.js';
import paymentService from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import commissionService from '../../src/services/commission.service.js';
import easySplitOrder from '../../src/services/easySplitOrder.service.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import GatewaySettlement from '../../src/models/GatewaySettlement.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import { ROLES } from '../../src/constants/roles.js';
/* eslint-enable import/first */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const API_BASE = 'https://sandbox.cashfree.com/pg';

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const paise = (rupees) => Math.round(rupees * 100);

/* ========================================================================== *
 * The fake Cashfree
 * ========================================================================== */

const gateway = {
  seq: 0,
  orders: new Map(),
  payments: new Map(), // orderId -> [payment]
  refundCalls: [],
  calls: [],
  reset() {
    this.seq = 0;
    this.orders.clear();
    this.payments.clear();
    this.refundCalls = [];
    this.calls = [];
  },
  pay(orderId, status = 'SUCCESS') {
    this.seq += 1;
    const order = this.orders.get(orderId);
    const list = this.payments.get(orderId) ?? [];
    list.push({ cf_payment_id: 9_000_000 + this.seq, payment_status: status, payment_amount: order.order_amount });
    this.payments.set(orderId, list);
  },
};

let realFetch;

async function fakeCashfree(url, options = {}) {
  const href = String(url);
  if (!href.startsWith(API_BASE)) return realFetch(url, options);
  const method = (options.method ?? 'GET').toUpperCase();
  const path = href.slice(API_BASE.length);
  gateway.calls.push({ method, path });

  if (method === 'POST' && path === '/orders') {
    const body = JSON.parse(options.body);
    gateway.orders.set(body.order_id, body);
    return json(200, {
      order_id: body.order_id,
      order_amount: body.order_amount,
      order_currency: body.order_currency,
      order_status: 'ACTIVE',
      payment_session_id: `session_${body.order_id}`,
      order_splits: body.order_splits ?? [],
    });
  }

  let match = path.match(/^\/orders\/([^/]+)\/payments$/);
  if (method === 'GET' && match) {
    return json(200, gateway.payments.get(decodeURIComponent(match[1])) ?? []);
  }

  match = path.match(/^\/orders\/([^/]+)\/refunds$/);
  if (method === 'POST' && match) {
    const body = JSON.parse(options.body);
    gateway.refundCalls.push({ orderId: decodeURIComponent(match[1]), ...body });
    return json(200, {
      refund_id: body.refund_id,
      cf_refund_id: `cf_${body.refund_id}`,
      refund_amount: body.refund_amount,
      refund_status: 'SUCCESS',
      refund_splits: body.refund_splits ?? [],
    });
  }

  match = path.match(/^\/orders\/([^/]+)$/);
  if (method === 'GET' && match) {
    const order = gateway.orders.get(decodeURIComponent(match[1]));
    return order
      ? json(200, { ...order, payment_session_id: `session_${order.order_id}` })
      : json(404, { message: 'order not found' });
  }

  return json(404, { message: `fake cashfree has no ${method} ${path}` });
}

beforeEach(() => {
  env.provider = 'cashfree';
  gateway.reset();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeCashfree);
});

afterEach(() => {
  vi.restoreAllMocks();
  env.provider = 'cashfree';
});

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function activeVendor(seller) {
  await EasySplitVendor.create({
    seller: seller._id,
    cashfreeVendorId: `vtv_${seller._id}`,
    status: EASY_SPLIT_STATUS.ACTIVE,
    gatewayStatus: 'ACTIVE',
  });
}

async function publishedProduct(seller, b2c = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig(b2c) });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } },
  );
  return product;
}

async function placedOrder({ session: given, product, quantity = 2 } = {}) {
  const session = given ?? (await registerAndLogin());
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, orderId: placed.body.data.order.id };
}

const startPayment = (token, orderId) => authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });

async function paidOrder({ seller, product, session } = {}) {
  const placed = await placedOrder({ product, session });
  const started = await startPayment(placed.token, placed.orderId);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const paymentId = started.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);
  gateway.pay(payment.providerOrderId);
  const verified = await authed(placed.token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: {} });
  expect(verified.status, JSON.stringify(verified.body)).toBe(200);
  return { ...placed, paymentId, seller };
}

/* ========================================================================== *
 * Opening a payment
 * ========================================================================== */

describe('a single-vendor order', () => {
  it('opens the Cashfree order with the whole amount split to the vendor', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);
    const { token, orderId } = await placedOrder({ product, quantity: 2 });

    const res = await startPayment(token, orderId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    const order = await Order.findById(orderId);
    const payment = await Payment.findById(res.body.data.payment.paymentId);
    const sent = gateway.orders.get(payment.providerOrderId);

    // ₹229 × 2 goods, 18% tax, ₹40 delivery — all the vendor's.
    const goods = paise(458);
    const tax = Math.round(goods * 0.18);
    expect(order.deliveryBySeller.map((entry) => entry.amount)).toEqual([paise(40)]);
    expect(order.totals.grandTotal).toBe(goods + tax + paise(40));

    expect(sent.order_splits).toEqual([
      { vendor_id: `vtv_${seller._id}`, amount: order.totals.grandTotal / 100 },
    ]);
    expect(payment.split).toMatchObject({
      settledBy: 'CASHFREE_EASY_SPLIT',
      productCommission: 0,
      platformAmount: 0,
      total: order.totals.grandTotal,
    });
    expect(payment.split.vendors[0]).toMatchObject({
      goods,
      tax,
      delivery: paise(40),
      affiliateDeduction: 0,
      amount: order.totals.grandTotal,
    });
    // Nothing about the split reaches the buyer.
    expect(JSON.stringify(res.body)).not.toMatch(/vtv_|split/i);
  });
});

describe('an ineligible vendor', () => {
  it('refuses the payment before anything is opened at Cashfree', async () => {
    const { seller } = await makeSeller();
    await EasySplitVendor.create({
      seller: seller._id,
      cashfreeVendorId: `vtv_${seller._id}`,
      status: EASY_SPLIT_STATUS.PENDING,
    });
    const product = await publishedProduct(seller);
    const { token, orderId } = await placedOrder({ product });

    const res = await startPayment(token, orderId);
    expect(res.status).toBe(409);
    expect(res.body.errors?.[0]?.message).toBe('SELLER_NOT_SETTLEMENT_READY');
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
    expect(gateway.calls.filter((call) => call.path === '/orders')).toHaveLength(0);
  });

  it('refuses a seller who never registered', async () => {
    const { seller } = await makeSeller();
    const product = await publishedProduct(seller);
    const { token, orderId } = await placedOrder({ product });

    const res = await startPayment(token, orderId);
    expect(res.status).toBe(409);
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
  });
});

describe('retries', () => {
  it('reuses the live attempt, and a new attempt carries the same split', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);
    const { token, orderId } = await placedOrder({ product });

    const first = await startPayment(token, orderId);
    const again = await startPayment(token, orderId);
    expect(again.body.data.payment.reused).toBe(true);
    expect(again.body.data.payment.paymentId).toBe(first.body.data.payment.paymentId);
    expect(gateway.calls.filter((call) => call.method === 'POST' && call.path === '/orders')).toHaveLength(1);

    // The customer's payment fails at Cashfree; the next try is a new attempt.
    const firstPayment = await Payment.findById(first.body.data.payment.paymentId);
    gateway.pay(firstPayment.providerOrderId, 'FAILED');
    // Cashfree reports the failure by webhook; applied through the same entry point.
    await paymentService.applyOutcome({
      paymentId: firstPayment._id,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: { code: 'PAYMENT_FAILED', message: 'Declined' },
      source: 'WEBHOOK',
    });
    expect((await Payment.findById(firstPayment._id)).status).toBe(PAYMENT_TXN_STATUS.FAILED);

    const retry = await startPayment(token, orderId);
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    const secondPayment = await Payment.findById(retry.body.data.payment.paymentId);
    expect(String(secondPayment._id)).not.toBe(String(firstPayment._id));
    expect(secondPayment.split.fingerprint).toBe(firstPayment.split.fingerprint);
    expect(gateway.orders.get(secondPayment.providerOrderId).order_splits).toEqual(
      gateway.orders.get(firstPayment.providerOrderId).order_splits,
    );
  });
});

/* ========================================================================== *
 * After payment
 * ========================================================================== */

describe('the seller ledger', () => {
  it('records nothing for a Cashfree-settled sale, so no payout can pay it again', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);
    const { orderId } = await paidOrder({ seller, product });

    await Order.updateOne(
      { _id: orderId },
      { $set: { status: ORDER_STATUS.DELIVERED, 'fulfillment.deliveredAt': new Date() } },
    );
    const result = await settlementService.recordEarningsForOrder(orderId);

    expect(result).toMatchObject({ created: false, reason: 'SETTLED_BY_GATEWAY' });
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);
    const balance = await settlementService.balanceFor(seller._id);
    expect(balance.payable + balance.held).toBe(0);
  });
});

describe('refunds', () => {
  it('sends refund_splits from the stored plan, and the parts add up', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);
    const { paymentId } = await paidOrder({ seller, product });
    const payment = await Payment.findById(paymentId);

    const partial = 10_001;
    await paymentService.refund({ paymentId, amount: partial, idempotencyKey: 'refund-part-one', reason: 'test' });
    await paymentService.refund({ paymentId, idempotencyKey: 'refund-rest-two', reason: 'test' });

    expect(gateway.refundCalls).toHaveLength(2);
    expect(gateway.refundCalls[0].refund_splits).toEqual([{ vendor_id: `vtv_${seller._id}`, amount: partial / 100 }]);
    const sent = gateway.refundCalls.reduce((sum, call) => sum + paise(call.refund_splits[0].amount), 0);
    expect(sent).toBe(payment.amount);

    const after = await Payment.findById(paymentId);
    expect(after.refunds.map((entry) => entry.splits[0].amount)).toEqual([partial, payment.amount - partial]);
    expect(after.refunds.every((entry) => entry.platformAmount === 0)).toBe(true);

    // A replayed refund key is answered from the record, not sent again.
    await paymentService.refund({ paymentId, amount: partial, idempotencyKey: 'refund-part-one' });
    expect(gateway.refundCalls).toHaveLength(2);
  });
});

describe('affiliate commission', () => {
  it('is deducted from the vendor split, and the commission is exactly that amount', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);

    const affiliate = await applyAsAffiliate();
    await AffiliateProfile.updateOne(
      { _id: affiliate.affiliateId },
      { $set: { status: 'ACTIVE', commissionRateBasisPoints: 750, eligibleChannels: [CHANNELS.B2C] } },
    );
    const buyer = await registerAndLogin();
    await Referral.create({
      affiliate: affiliate.affiliateId,
      code: affiliate.code,
      customer: buyer.user.id,
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const { orderId, paymentId } = await paidOrder({ seller, product, session: buyer });
    const order = await Order.findById(orderId);
    const payment = await Payment.findById(paymentId);

    const commission = Math.round(order.totals.subtotal * 0.075);
    expect(payment.split.affiliate.amount).toBe(commission);
    expect(payment.split.platformAmount).toBe(commission);
    expect(payment.split.vendors[0].amount).toBe(order.totals.grandTotal - commission);
    expect(gateway.orders.get(payment.providerOrderId).order_splits[0].amount).toBe(
      (order.totals.grandTotal - commission) / 100,
    );

    await commissionService.ensureForOrder(orderId);
    const created = await Commission.findOne({ order: orderId });
    expect(created?.amount).toBe(commission);

    // Changing the rate afterwards does not change what was kept back.
    await AffiliateProfile.updateOne({ _id: affiliate.affiliateId }, { $set: { commissionRateBasisPoints: 2000 } });
    expect((await Commission.findOne({ order: orderId })).amount).toBe(commission);
  });
});

/* ========================================================================== *
 * The vendor's separate record of a Cashfree-settled sale
 * ========================================================================== */

describe('the Cashfree-settled sales record', () => {
  async function vendorAccount() {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({ user: { _id: account.user.id } });
    return { ...account, seller };
  }

  it('records each sale with its figures, follows refunds, and stays out of the payout balance', async () => {
    const vendor = await vendorAccount();
    await activeVendor(vendor.seller);
    const product = await publishedProduct(vendor.seller);
    const { orderId, paymentId } = await paidOrder({ seller: vendor.seller, product });
    const order = await Order.findById(orderId);
    const payment = await Payment.findById(paymentId);
    const planned = payment.split.vendors[0];

    let [record] = await GatewaySettlement.find({ payment: paymentId });
    expect(record).toMatchObject({
      seller: vendor.seller._id,
      orderNumber: order.orderNumber,
      settledBy: 'CASHFREE_EASY_SPLIT',
      cashfreeVendorId: `vtv_${vendor.seller._id}`,
      goods: planned.goods,
      tax: planned.tax,
      delivery: planned.delivery,
      affiliateDeduction: 0,
      productCommission: 0,
      grossSettled: order.totals.grandTotal,
      refundedAmount: 0,
      netSettled: order.totals.grandTotal,
      gatewayFee: null,
      status: 'CAPTURED',
    });

    // A partial refund, taken from this vendor.
    await paymentService.refund({ paymentId, amount: 5_000, idempotencyKey: 'gs-partial-refund' });
    [record] = await GatewaySettlement.find({ payment: paymentId });
    expect(record.refundedAmount).toBe(5_000);
    expect(record.netSettled).toBe(order.totals.grandTotal - 5_000);
    expect(record.status).toBe('PARTIALLY_REFUNDED');
    expect(record.refunds).toHaveLength(1);

    // Not in the ledger, not in the payout balance.
    expect(await SettlementLedgerEntry.countDocuments({ seller: vendor.seller._id })).toBe(0);
    const balance = await SellerBalance.findOne({ seller: vendor.seller._id });
    expect((balance?.held ?? 0) + (balance?.payable ?? 0)).toBe(0);

    // The vendor reads it; another vendor sees none of it.
    const mine = await authed(vendor.token).get('/api/v1/vendor/settlements/gateway');
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ grossSettled: order.totals.grandTotal, refundedAmount: 5_000 });
    expect(mine.body.meta.totals.netSettled).toBe(order.totals.grandTotal - 5_000);
    expect(JSON.stringify(mine.body)).not.toMatch(/cashfreeVendorId|vtv_|providerOrderId/);

    const other = await vendorAccount();
    const theirs = await authed(other.token).get('/api/v1/vendor/settlements/gateway');
    expect(theirs.status).toBe(200);
    expect(theirs.body.data).toHaveLength(0);
  });

  it('is rebuilt identically however often it is synced', async () => {
    const { seller } = await makeSeller();
    await activeVendor(seller);
    const product = await publishedProduct(seller);
    const { paymentId } = await paidOrder({ seller, product });
    const { default: gatewaySettlementService } = await import('../../src/services/gatewaySettlement.service.js');

    const first = (await GatewaySettlement.findOne({ payment: paymentId })).toObject();
    await gatewaySettlementService.syncForPayment(paymentId);
    await gatewaySettlementService.syncForPayment(paymentId);
    const records = await GatewaySettlement.find({ payment: paymentId });
    expect(records).toHaveLength(1);
    expect(records[0].netSettled).toBe(first.netSettled);
  });
});

/* ========================================================================== *
 * Several vendors on one order
 * ========================================================================== */

describe('a multi-vendor order', () => {
  /**
   * Checkout still refuses a cart spanning sellers (the one-seller rule,
   * domain/singleSellerOrder.js), so this order is priced by the real
   * `priceLines` and written directly, and the plan is built by the real
   * service from the vendors' registrations.
   */
  async function sharedOrder(sellers, quantities) {
    const products = [];
    for (const [index, seller] of sellers.entries()) {
      // eslint-disable-next-line no-await-in-loop
      products.push(await publishedProduct(seller, index === 0 ? { freeDeliveryThresholdMinor: paise(100) } : {}));
    }
    const priced = await orderService.priceLines(
      products.map((product, index) => ({ productId: product.id, quantity: quantities[index] })),
    );
    const buyer = await registerAndLogin();
    const address = { ...addressInput(), recipientName: 'A Buyer' };
    return Order.create({
      user: buyer.user.id,
      orderNumber: `ES-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      channel: CHANNELS.B2C,
      status: ORDER_STATUS.PAYMENT_PENDING,
      items: priced.lines,
      sellers: sellers.map((seller) => seller._id),
      shippingAddress: address,
      billingAddress: address,
      totals: priced.totals,
      deliveryBySeller: priced.deliveryBySeller,
    });
  }

  it('splits to every vendor by their own goods, tax and delivery, with ₹0 to the platform', async () => {
    const sellers = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { seller } = await makeSeller();
      // eslint-disable-next-line no-await-in-loop
      await activeVendor(seller);
      sellers.push(seller);
    }
    const order = await sharedOrder(sellers, [3, 1, 2]);
    const plan = await easySplitOrder.planForOrder(order);

    expect(plan.vendors).toHaveLength(3);
    expect(plan.productCommission).toBe(0);
    expect(plan.platformAmount).toBe(0);
    // Seller 1 cleared their free-delivery threshold; the others pay ₹40 each.
    expect(plan.vendors.map((vendor) => vendor.delivery)).toEqual([0, paise(40), paise(40)]);
    expect(plan.vendors.reduce((sum, vendor) => sum + vendor.amount, 0)).toBe(order.totals.grandTotal);
    for (const vendor of plan.vendors) {
      expect(vendor.amount).toBe(vendor.goods + vendor.tax + vendor.delivery);
    }
  });

  it('fails the whole order when one vendor is not ACTIVE', async () => {
    const { seller: ready } = await makeSeller();
    await activeVendor(ready);
    const { seller: notReady } = await makeSeller();
    const order = await sharedOrder([ready, notReady], [1, 1]);

    await expect(easySplitOrder.planForOrder(order)).rejects.toMatchObject({
      statusCode: 409,
      errors: [{ field: 'order', message: 'SELLER_NOT_SETTLEMENT_READY' }],
    });
  });
});

/* ========================================================================== *
 * Other providers are untouched
 * ========================================================================== */

describe('the mock provider', () => {
  it('opens payments with no split and no Cashfree call', async () => {
    env.provider = 'mock';
    const { seller } = await makeSeller();
    const product = await publishedProduct(seller);
    const { token, orderId } = await placedOrder({ product });

    const res = await startPayment(token, orderId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const payment = await Payment.findById(res.body.data.payment.paymentId);
    expect(payment.provider).toBe('mock');
    expect(payment.split).toBeNull();
    expect(gateway.calls).toHaveLength(0);
  });
});
