import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT FOR A MULTI-SELLER CHECKOUT PAID AT ONCE — end to end
 * ==========================================================================
 *
 * A cart from several sellers becomes one order per seller under a
 * CheckoutGroup, paid with ONE gateway payment (a PaymentGroup with one
 * Payment per order). Under Cashfree that one payment is split by Easy Split:
 * each order's Payment carries its own one-vendor plan and its own locked
 * affiliate commission, and Cashfree is sent the plans combined.
 *
 * The server runs with `PAYMENT_PROVIDER=cashfree` (env-mocked) against the
 * FAKE Cashfree below — nothing leaves the process — and with the
 * `multiSellerCheckout` switch made available through FEATURE_PREVIEW and
 * turned on by an administrator, as Person 1's multiSellerCheckout spec does.
 */

const env = vi.hoisted(() => ({ provider: 'cashfree', preview: ['multiSellerCheckout'] }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    ...actual,
    default: {
      ...actual.default,
      get PAYMENT_PROVIDER() {
        return env.provider;
      },
      get featurePreview() {
        return env.preview;
      },
    },
  };
});

/* eslint-disable import/first */
import { api, authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, ORDER_STATUS, PAYMENT_STATUS, PAYMENT_TXN_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentGroup from '../../src/models/PaymentGroup.js';
import CheckoutGroup from '../../src/models/CheckoutGroup.js';
import Inventory from '../../src/models/Inventory.js';
import EasySplitVendor, { EASY_SPLIT_STATUS } from '../../src/models/EasySplitVendor.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import GatewaySettlement from '../../src/models/GatewaySettlement.js';
import Commission from '../../src/models/Commission.js';
import Referral from '../../src/models/Referral.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import commissionService from '../../src/services/commission.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { clearRecoveryCache } from '../../src/services/paymentRecovery.service.js';
import { __resetMockGateway } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
/* eslint-enable import/first */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const CHECKOUTS = '/api/v1/customer/checkouts';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const CASHFREE_WEBHOOK = '/api/v1/payments/webhook/cashfree';
const API_BASE = 'https://sandbox.cashfree.com/pg';
const TEST_SECRET = 'cashfree-test-client-secret';

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const paise = (rupees) => Math.round(rupees * 100);

/* ========================================================================== *
 * The fake Cashfree (as in easySplitPayment.api.test.js)
 * ========================================================================== */

const gateway = {
  seq: 0,
  orders: new Map(),
  payments: new Map(),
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
    list.push({ cf_payment_id: 9_100_000 + this.seq, payment_status: status, payment_amount: order.order_amount });
    this.payments.set(orderId, list);
  },
  creates() {
    return this.calls.filter((call) => call.method === 'POST' && call.path === '/orders');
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

/** A Cashfree webhook, signed as Cashfree signs it (timestamp + raw body). */
function postCashfreeWebhook(payload) {
  const raw = JSON.stringify(payload);
  const ts = String(Date.now());
  const signature = crypto.createHmac('sha256', TEST_SECRET).update(`${ts}${raw}`).digest('base64');
  return api()
    .post(CASHFREE_WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('x-webhook-timestamp', ts)
    .set('x-webhook-signature', signature)
    .send(raw);
}

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

let admin;

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

beforeEach(async () => {
  env.provider = 'cashfree';
  env.preview = ['multiSellerCheckout'];
  gateway.reset();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeCashfree);
  platformSettingsService.invalidate();
  clearRecoveryCache();
  __resetMockGateway();
  admin = await adminAccount();
  const on = await authed(admin.token).patch('/api/v1/admin/features/multiSellerCheckout').send({ enabled: true });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  platformSettingsService.invalidate();
});

afterEach(() => {
  vi.restoreAllMocks();
  env.provider = 'cashfree';
});

async function registerVendor(seller, status = EASY_SPLIT_STATUS.ACTIVE) {
  await EasySplitVendor.create({
    seller: seller._id,
    cashfreeVendorId: `vtv_${seller._id}`,
    status,
    gatewayStatus: status === EASY_SPLIT_STATUS.ACTIVE ? 'ACTIVE' : null,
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
    { $set: { trackInventory: true, 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } },
  );
  return product;
}

/**
 * Sellers, each with one product and its own delivery charge, and their
 * Easy Split registrations (`statuses[i]`, ACTIVE unless given; `null` for
 * none at all).
 */
async function sellersWithProducts({ deliveries = [paise(40), paise(25), 0], statuses = [], prices = [] } = {}) {
  const out = [];
  for (const [index, delivery] of deliveries.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const { seller } = await makeSeller();
    const status = statuses[index] === undefined ? EASY_SPLIT_STATUS.ACTIVE : statuses[index];
    // eslint-disable-next-line no-await-in-loop
    if (status !== null) await registerVendor(seller, status);
    // eslint-disable-next-line no-await-in-loop
    const product = await publishedProduct(seller, {
      deliveryChargeMinor: delivery,
      ...(prices[index] !== undefined && { priceMinor: prices[index] }),
    });
    out.push({ seller, product });
  }
  return out;
}

async function shopperWithCart(products, { session: given, quantities = [] } = {}) {
  const customer = given ?? (await registerAndLogin());
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  for (const [index, product] of products.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const added = await authed(customer.token)
      .post(`${CART}/items`)
      .send({ productId: product.id, quantity: quantities[index] ?? 2 });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
  }
  return { ...customer, addressId: address.body.data.address.id };
}

/** A placed multi-seller checkout: one order per seller. */
async function placedCheckout(options = {}) {
  const sellers = await sellersWithProducts(options);
  const customer = await shopperWithCart(
    sellers.map((entry) => entry.product),
    { session: options.session, quantities: options.quantities },
  );
  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: customer.addressId, splitBySeller: true });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const { checkout } = placed.body.data;
  const orders = await Order.find({ _id: { $in: (await CheckoutGroup.findById(checkout.id)).orders } });
  const orderOf = (seller) => orders.find((order) => String(order.sellers[0]) === String(seller._id));
  return { sellers, customer, checkout, checkoutId: checkout.id, orders, orderOf };
}

const openPayment = (customer, checkoutId, key = `chk-key-${checkoutId}`) =>
  authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/payments`).send({ method: 'UPI', idempotencyKey: key });

async function openedCheckout(options = {}) {
  const placed = await placedCheckout(options);
  const opened = await openPayment(placed.customer, placed.checkoutId);
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const group = await PaymentGroup.findById(opened.body.data.payment.paymentGroupId);
  const parts = await Payment.find({ paymentGroup: group._id });
  const partOf = (seller) => parts.find((part) => String(part.sellers[0]) === String(seller._id));
  return { ...placed, opened, group, parts, partOf };
}

/** Paid through the customer's return from Cashfree (verify), as the app does. */
async function paidCheckout(options = {}) {
  const opened = await openedCheckout(options);
  gateway.pay(opened.group.providerOrderId);
  const verified = await authed(opened.customer.token)
    .post(`${PAYMENTS}/${opened.parts[0]._id}/verify`)
    .send({ providerPayload: {} });
  expect(verified.status, JSON.stringify(verified.body)).toBe(200);
  const parts = await Payment.find({ paymentGroup: opened.group._id });
  return { ...opened, parts, partOf: (seller) => parts.find((part) => String(part.sellers[0]) === String(seller._id)) };
}

/** A buyer referred by an ACTIVE affiliate at `rate` basis points. */
async function referredBuyer(rate = 750) {
  const affiliate = await applyAsAffiliate();
  await AffiliateProfile.updateOne(
    { _id: affiliate.affiliateId },
    { $set: { status: 'ACTIVE', commissionRateBasisPoints: rate, eligibleChannels: [CHANNELS.B2C] } },
  );
  const buyer = await registerAndLogin();
  await Referral.create({
    affiliate: affiliate.affiliateId,
    code: affiliate.code,
    customer: buyer.user.id,
    status: 'ACTIVE',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return { buyer, affiliate };
}

const sentSplits = (group) => gateway.orders.get(group.providerOrderId).order_splits;
const splitFor = (group, seller) => sentSplits(group).find((entry) => entry.vendor_id === `vtv_${seller._id}`);

/* ========================================================================== *
 * Opening the one payment
 * ========================================================================== */

describe('a three-seller checkout paid at once through Cashfree', () => {
  it('opens ONE Cashfree order for the whole checkout, split to every vendor exactly', async () => {
    const { sellers, checkout, group, parts, partOf, orderOf } = await openedCheckout();

    // One gateway order, for the checkout's whole amount.
    expect(gateway.creates()).toHaveLength(1);
    const sent = gateway.orders.get(group.providerOrderId);
    expect(group.providerOrderId).toBe(`vt_${group._id}`);
    expect(paise(sent.order_amount)).toBe(checkout.totals.grandTotal);
    expect(group.amount).toBe(checkout.totals.grandTotal);

    // Every vendor gets its own order's whole amount: goods + tax + its own delivery.
    expect(sent.order_splits).toHaveLength(3);
    for (const { seller } of sellers) {
      const order = orderOf(seller);
      expect(paise(splitFor(group, seller).amount)).toBe(order.totals.grandTotal);
      expect(order.deliveryBySeller.map((entry) => entry.amount)).toEqual([order.totals.deliveryTotal]);
    }
    const vendorTotal = sent.order_splits.reduce((sum, entry) => sum + paise(entry.amount), 0);
    expect(vendorTotal).toBe(group.amount);

    // Each order's Payment carries its own one-vendor plan, as for an order paid alone.
    expect(parts).toHaveLength(3);
    for (const { seller } of sellers) {
      const part = partOf(seller);
      const order = orderOf(seller);
      expect(part.split).toMatchObject({
        settledBy: 'CASHFREE_EASY_SPLIT',
        productCommission: 0,
        platformAmount: 0,
        total: order.totals.grandTotal,
      });
      expect(part.split.vendors).toHaveLength(1);
      expect(part.split.vendors[0]).toMatchObject({
        cashfreeVendorId: `vtv_${seller._id}`,
        delivery: order.totals.deliveryTotal,
        tax: order.totals.taxTotal,
        affiliateDeduction: 0,
        amount: order.totals.grandTotal,
      });
      // Locked with the attempt: no affiliate.
      expect(part.affiliateLockedAt).toBeInstanceOf(Date);
      expect(part.affiliateCommission).toBeNull();
    }
    // The deliveries were really different, and each went to its own vendor.
    expect(new Set(sellers.map(({ seller }) => orderOf(seller).totals.deliveryTotal)).size).toBe(3);

    // The group records what was sent: 0 product commission, 0 to the platform.
    expect(group.split).toMatchObject({
      settledBy: 'CASHFREE_EASY_SPLIT',
      productCommission: 0,
      platformAmount: 0,
      total: group.amount,
    });
    expect(group.split.vendors).toHaveLength(3);
  });

  it('names the customer to Cashfree and sends them back to the checkout’s own payment page', async () => {
    const { checkoutId, group } = await openedCheckout();
    const sent = gateway.orders.get(group.providerOrderId);

    expect(sent.customer_details.customer_phone).toMatch(/^\d{10}$/);
    expect(sent.customer_details.customer_id.length).toBeGreaterThanOrEqual(3);
    expect(sent.order_meta.return_url).toMatch(new RegExp(`/checkouts/${checkoutId}/pay$`));
    expect(sent.order_meta.return_url).not.toMatch(/\/orders\//);
  });

  it('keeps the Cashfree session on the group and hands it to the customer, whichever part they hold', async () => {
    const { opened, group, parts, customer } = await openedCheckout();

    expect(group.providerSessionId).toBe(`session_vt_${group._id}`);
    expect(opened.body.data.payment.checkout).toMatchObject({
      gateway: 'cashfree',
      paymentSessionId: group.providerSessionId,
      orderId: group.providerOrderId,
      amount: group.amount,
    });
    // Nothing about vendors or splits reaches the buyer.
    expect(JSON.stringify(opened.body)).not.toMatch(/vtv_|split/i);

    // Any part's own read opens the same one checkout.
    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop
      const read = await authed(customer.token).get(`${PAYMENTS}/${part._id}`);
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      expect(read.body.data.payment.checkout?.paymentSessionId).toBe(group.providerSessionId);
    }
  });
});

/* ========================================================================== *
 * Who may be paid through Easy Split
 * ========================================================================== */

describe('vendor eligibility', () => {
  for (const [label, status] of [
    ['PENDING', EASY_SPLIT_STATUS.PENDING],
    ['never registered', null],
  ]) {
    it(`refuses the whole checkout payment when one seller is ${label}, opening and holding nothing`, async () => {
      const { customer, checkoutId, orders } = await placedCheckout({ statuses: [undefined, status, undefined] });

      const res = await openPayment(customer, checkoutId);
      expect(res.status).toBe(409);
      expect(res.body.errors?.[0]?.message).toBe('SELLER_NOT_SETTLEMENT_READY');

      expect(await PaymentGroup.countDocuments({})).toBe(0);
      expect(await Payment.countDocuments({ order: { $in: orders.map((order) => order._id) } })).toBe(0);
      expect(gateway.creates()).toHaveLength(0);
      for (const order of await Order.find({ _id: { $in: orders.map((entry) => entry._id) } })) {
        expect(order.paymentStatus).not.toBe(PAYMENT_STATUS.PROCESSING);
      }
    });
  }
});

/* ========================================================================== *
 * The affiliate's commission
 * ========================================================================== */

describe('affiliate commission on a checkout', () => {
  it('is locked per order, deducted from each vendor, and kept by the platform in exactly that amount', async () => {
    const { buyer, affiliate } = await referredBuyer(750);
    const { sellers, orderOf, partOf, group } = await openedCheckout({ session: buyer, quantities: [1, 2, 3] });

    let platform = 0;
    for (const { seller } of sellers) {
      const order = orderOf(seller);
      const part = partOf(seller);
      const commission = Math.round(order.totals.subtotal * 0.075);
      expect(commission).toBeGreaterThan(0);

      expect(part.affiliateLockedAt).toBeInstanceOf(Date);
      expect(part.affiliateCommission.amount).toBe(commission);
      expect(String(part.affiliateCommission.affiliate)).toBe(String(affiliate.affiliateId));
      expect(part.split.affiliate.amount).toBe(commission);
      expect(part.split.platformAmount).toBe(commission);
      expect(part.split.vendors[0].affiliateDeduction).toBe(commission);
      expect(part.split.vendors[0].amount).toBe(order.totals.grandTotal - commission);
      expect(paise(splitFor(group, seller).amount)).toBe(order.totals.grandTotal - commission);
      platform += commission;
    }

    // Vendors + platform = exactly what the customer paid. No product commission.
    const vendorTotal = sentSplits(group).reduce((sum, entry) => sum + paise(entry.amount), 0);
    expect(group.split.platformAmount).toBe(platform);
    expect(group.split.productCommission).toBe(0);
    expect(vendorTotal + platform).toBe(group.amount);
  });

  it('is not changed by a rate change, a suspension or a lapsed referral after the payment opened', async () => {
    const { buyer, affiliate } = await referredBuyer(750);
    const opened = await openedCheckout({ session: buyer });
    const locked = new Map(opened.parts.map((part) => [String(part.order), part.affiliateCommission.amount]));

    await AffiliateProfile.updateOne(
      { _id: affiliate.affiliateId },
      { $set: { commissionRateBasisPoints: 2000, status: 'SUSPENDED' } },
    );
    await Referral.updateMany({ customer: buyer.user.id }, { $set: { status: 'EXPIRED' } });

    gateway.pay(opened.group.providerOrderId);
    const verified = await authed(buyer.token)
      .post(`${PAYMENTS}/${opened.parts[0]._id}/verify`)
      .send({ providerPayload: {} });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);

    for (const order of opened.orders) {
      // eslint-disable-next-line no-await-in-loop
      await commissionService.ensureForOrder(order._id);
      // eslint-disable-next-line no-await-in-loop
      const commission = await Commission.findOne({ order: order._id });
      expect(commission?.amount).toBe(locked.get(String(order._id)));
    }
  });
});

/* ========================================================================== *
 * Confirmation: webhook and the customer's return
 * ========================================================================== */

describe('confirming the payment', () => {
  it('a verified return confirms every order, records each vendor’s Cashfree sale, and books no ledger row', async () => {
    const { sellers, orders, parts, group, orderOf } = await paidCheckout();

    expect(parts.every((part) => part.status === PAYMENT_TXN_STATUS.PAID)).toBe(true);
    for (const order of await Order.find({ _id: { $in: orders.map((entry) => entry._id) } })) {
      expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    }

    // One Cashfree-settled sales record per vendor, each for its own order.
    const records = await GatewaySettlement.find({}).lean();
    expect(records).toHaveLength(3);
    for (const { seller } of sellers) {
      const record = records.find((entry) => String(entry.seller) === String(seller._id));
      expect(record.grossSettled).toBe(orderOf(seller).totals.grandTotal);
      expect(record.productCommission).toBe(0);
      expect(record.providerOrderId).toBe(group.providerOrderId);
    }

    // Delivered: still nothing on the seller ledger — Cashfree paid them.
    await Order.updateMany(
      { _id: { $in: orders.map((order) => order._id) } },
      { $set: { status: ORDER_STATUS.DELIVERED, 'fulfillment.deliveredAt': new Date() } },
    );
    for (const order of orders) {
      // eslint-disable-next-line no-await-in-loop
      const result = await settlementService.recordEarningsForOrder(order._id);
      expect(result).toMatchObject({ created: false, reason: 'SETTLED_BY_GATEWAY' });
    }
    expect(await SettlementLedgerEntry.countDocuments({})).toBe(0);
  });

  it('a signed Cashfree webhook alone confirms every order, once', async () => {
    const { group, parts } = await openedCheckout();
    const payload = {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: group.providerOrderId, order_amount: group.amount / 100 },
        payment: {
          cf_payment_id: 77_000_001,
          payment_status: 'SUCCESS',
          payment_amount: group.amount / 100,
          payment_currency: 'INR',
        },
      },
    };

    const first = await postCashfreeWebhook(payload);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const after = await Payment.find({ _id: { $in: parts.map((part) => part._id) } });
    expect(after.every((part) => part.status === PAYMENT_TXN_STATUS.PAID)).toBe(true);
    expect(await GatewaySettlement.countDocuments({})).toBe(3);

    const again = await postCashfreeWebhook(payload);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ processed: false, reason: 'DUPLICATE_EVENT' });
    expect(await GatewaySettlement.countDocuments({})).toBe(3);
  });

  it('a webhook for the wrong amount confirms nothing', async () => {
    const { group, parts } = await openedCheckout();
    const res = await postCashfreeWebhook({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: {
        order: { order_id: group.providerOrderId },
        payment: { cf_payment_id: 77_000_002, payment_status: 'SUCCESS', payment_amount: group.amount / 100 - 1 },
      },
    });
    expect(res.status).toBe(200);
    const after = await Payment.find({ _id: { $in: parts.map((part) => part._id) } });
    expect(after.some((part) => part.status === PAYMENT_TXN_STATUS.PAID)).toBe(false);
    expect(await GatewaySettlement.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * Refunds, per vendor
 * ========================================================================== */

describe('refunding one seller’s order', () => {
  it('recovers only from that vendor, on the checkout’s one Cashfree order, and leaves the others untouched', async () => {
    const { sellers, group, partOf } = await paidCheckout();
    const [first, second] = sellers.map((entry) => entry.seller);
    const part = partOf(second);

    const partial = 10_001;
    await paymentService.refund({ paymentId: part._id, amount: partial, idempotencyKey: 'cf-chk-r1', reason: 'test' });
    await paymentService.refund({ paymentId: part._id, idempotencyKey: 'cf-chk-r2', reason: 'test' });

    expect(gateway.refundCalls).toHaveLength(2);
    for (const call of gateway.refundCalls) {
      expect(call.orderId).toBe(group.providerOrderId);
      expect(call.refund_splits).toHaveLength(1);
      expect(call.refund_splits[0].vendor_id).toBe(`vtv_${second._id}`);
    }
    expect(gateway.refundCalls.reduce((sum, call) => sum + paise(call.refund_splits[0].amount), 0)).toBe(part.amount);

    // A refund larger than this order's own amount is refused: the cap is the order's.
    await expect(
      paymentService.refund({ paymentId: partOf(first)._id, amount: partOf(first).amount + 1, idempotencyKey: 'cf-chk-big' }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const records = await GatewaySettlement.find({}).lean();
    const recordOf = (seller) => records.find((entry) => String(entry.seller) === String(seller._id));
    expect(recordOf(second)).toMatchObject({ refundedAmount: part.amount, netSettled: 0, status: 'REFUNDED' });
    for (const other of [first, sellers[2].seller]) {
      expect(recordOf(other)).toMatchObject({ refundedAmount: 0, status: 'CAPTURED' });
    }
  });

  it('a referred checkout’s full refund returns each vendor’s split and the affiliate share exactly', async () => {
    const { buyer } = await referredBuyer(750);
    const { parts } = await paidCheckout({ session: buyer, quantities: [1, 2, 3] });

    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop
      await paymentService.refund({ paymentId: part._id, amount: 7_777, idempotencyKey: `cf-aff-a-${part._id}` });
      // eslint-disable-next-line no-await-in-loop
      await paymentService.refund({ paymentId: part._id, idempotencyKey: `cf-aff-b-${part._id}` });
      // eslint-disable-next-line no-await-in-loop
      const after = await Payment.findById(part._id);
      const vendorBack = after.refunds.reduce((sum, entry) => sum + entry.splits[0].amount, 0);
      const platformBack = after.refunds.reduce((sum, entry) => sum + entry.platformAmount, 0);
      expect(vendorBack).toBe(part.split.vendors[0].amount);
      expect(platformBack).toBe(part.split.platformAmount);
      expect(vendorBack + platformBack).toBe(part.amount);
    }
  });

  it('a Cashfree refund webhook is recorded on the order that asked for it', async () => {
    const { sellers, group, partOf } = await paidCheckout();
    const part = partOf(sellers[1].seller);
    await paymentService.refund({ paymentId: part._id, idempotencyKey: 'cf-chk-wh', reason: 'test' });
    const refundId = gateway.refundCalls[0].refund_id;

    const res = await postCashfreeWebhook({
      type: 'REFUND_STATUS_WEBHOOK',
      data: {
        refund: {
          refund_id: refundId,
          cf_refund_id: `cf_${refundId}`,
          order_id: group.providerOrderId,
          refund_amount: part.amount / 100,
          refund_currency: 'INR',
          refund_status: 'SUCCESS',
        },
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.paymentId).toBe(String(part._id));
    expect((await PaymentGroup.findById(group._id)).unattributedRefunds).toHaveLength(0);
  });
});

/* ========================================================================== *
 * Idempotency
 * ========================================================================== */

describe('opening again', () => {
  it('a resend reuses the one attempt; a retry after a failure carries the same split', async () => {
    const { customer, checkoutId, opened, group, parts } = await openedCheckout();

    const again = await openPayment(customer, checkoutId);
    const other = await openPayment(customer, checkoutId, 'chk-another-key');
    for (const res of [again, other]) {
      expect(res.status).toBe(200);
      expect(res.body.data.payment.reused).toBe(true);
      expect(res.body.data.payment.paymentGroupId).toBe(opened.body.data.payment.paymentGroupId);
    }
    expect(gateway.creates()).toHaveLength(1);
    expect(await PaymentGroup.countDocuments({})).toBe(1);

    // Cashfree reports the attempt failed (webhook, through the same entry point).
    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop
      await paymentService.applyOutcome({
        paymentId: part._id,
        outcome: PROVIDER_OUTCOME.FAILED,
        failure: { code: 'PAYMENT_FAILED', message: 'Declined' },
        source: 'WEBHOOK',
      });
    }
    clearRecoveryCache();

    const retry = await openPayment(customer, checkoutId, 'chk-retry-key');
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.data.payment.paymentGroupId).not.toBe(opened.body.data.payment.paymentGroupId);
    const second = await PaymentGroup.findById(retry.body.data.payment.paymentGroupId);
    expect(second.split.fingerprint).toBe(group.split.fingerprint);
    expect(sentSplits(second)).toEqual(sentSplits(group));
    expect(second.providerSessionId).toBe(`session_vt_${second._id}`);
  });
});

/* ========================================================================== *
 * What does not change
 * ========================================================================== */

describe('regressions', () => {
  it('a single-seller cart through Cashfree is paid exactly as before: one order, its own split and page', async () => {
    const [{ seller, product }] = await sellersWithProducts({ deliveries: [paise(40)] });
    const customer = await shopperWithCart([product]);
    const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: customer.addressId });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const orderId = placed.body.data.order.id;

    const res = await authed(customer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const payment = await Payment.findById(res.body.data.payment.paymentId);
    expect(payment.paymentGroup).toBeNull();
    expect(await PaymentGroup.countDocuments({})).toBe(0);

    const sent = gateway.orders.get(payment.providerOrderId);
    expect(sent.order_id).toBe(`vt_${payment._id}`);
    expect(sent.order_meta.return_url).toMatch(new RegExp(`/orders/${orderId}/pay$`));
    expect(sent.order_splits).toEqual([{ vendor_id: `vtv_${seller._id}`, amount: payment.amount / 100 }]);
    expect(payment.providerSessionId).toBe(`session_vt_${payment._id}`);
  });

  it('the mock provider: one group payment with no split, no session and no Cashfree call', async () => {
    env.provider = 'mock';
    const { buyer } = await referredBuyer(750);
    const { group, parts } = await openedCheckout({ session: buyer, statuses: [null, null, null] });

    expect(gateway.calls).toHaveLength(0);
    expect(group.provider).toBe('mock');
    expect(group.split).toBeNull();
    expect(group.providerSessionId).toBeNull();
    for (const part of parts) {
      expect(part.split).toBeNull();
      // The affiliate commission is locked per order whatever the provider.
      expect(part.affiliateLockedAt).toBeInstanceOf(Date);
      expect(part.affiliateCommission.amount).toBeGreaterThan(0);
    }
  });
});
