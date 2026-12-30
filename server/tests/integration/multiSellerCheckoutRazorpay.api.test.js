import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';

/**
 * ==========================================================================
 *  A MULTI-SELLER CHECKOUT PAID THROUGH RAZORPAY
 * ==========================================================================
 *
 * `multiSellerCheckout.api.test.js` proves the checkout rules on the mock
 * gateway. This file runs the SAME flow through the real Razorpay adapter
 * (`razorpay.provider.js`) — order creation, Checkout signature, payment
 * lookups, refunds with their idempotency header, signed webhooks — against
 * the fake Razorpay that `razorpayCheckout.api.test.js` uses: every call to
 * `https://api.razorpay.com/v1` is answered in this process. No request leaves
 * it and no real key exists here (the test pair from tests/setup.js).
 *
 * Questions answered, each against the DATABASE afterwards:
 *
 *   - is ONE Razorpay order opened, for the checkout's whole amount?
 *   - does one capture (browser or webhook) confirm every seller's order?
 *   - does a redelivered or second callback settle anything twice?
 *   - is a partial refund of one seller's order sent against the one capture,
 *     capped at that order, and reversed in that seller's ledger only?
 *   - does the expiry sweep ask Razorpay once for the checkout, and capture or
 *     expire every order together?
 *
 * What it cannot prove is that the fake matches Razorpay byte for byte. That
 * needs a run in Razorpay test mode with the owner's test keys.
 */

const flags = vi.hoisted(() => ({ preview: ['multiSellerCheckout'] }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    ...actual,
    default: {
      ...actual.default,
      get PAYMENT_PROVIDER() {
        return 'razorpay';
      },
      get featurePreview() {
        return flags.preview;
      },
    },
  };
});

/* eslint-disable import/first */
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentGroup from '../../src/models/PaymentGroup.js';
import Inventory from '../../src/models/Inventory.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { clearRecoveryCache } from '../../src/services/paymentRecovery.service.js';
/* eslint-enable import/first */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const CHECKOUTS = '/api/v1/customer/checkouts';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/razorpay';
const API_BASE = 'https://api.razorpay.com/v1';

// The test pair from tests/setup.js. Never a real credential.
const KEY_SECRET = 'razorpay-test-secret-value';
const WEBHOOK_SECRET = 'razorpay-webhook-secret-value';

/* ========================================================================== *
 * The fake Razorpay (as in razorpayCheckout.api.test.js)
 * ========================================================================== */

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const gateway = {
  seq: 0,
  orders: new Map(),
  payments: new Map(),
  refundCalls: [],
  refundsByKey: new Map(),
  calls: [],

  reset() {
    this.seq = 0;
    this.orders.clear();
    this.payments.clear();
    this.refundCalls = [];
    this.refundsByKey.clear();
    this.calls = [];
  },

  /** A payment the customer made inside Checkout, filed under a Razorpay order. */
  pay(orderId, { status = 'captured', amount, currency = 'INR' } = {}) {
    this.seq += 1;
    const order = this.orders.get(orderId);
    const entity = {
      id: `pay_T${String(this.seq).padStart(6, '0')}`,
      entity: 'payment',
      order_id: orderId,
      status,
      amount: amount ?? order?.amount,
      currency,
      created_at: 1_700_000_000 + this.seq,
      error_code: null,
      error_description: null,
    };
    this.payments.set(entity.id, entity);
    return entity;
  },
};

let realFetch;

async function fakeRazorpay(url, options = {}) {
  const href = String(url);
  if (!href.startsWith(API_BASE)) return realFetch(url, options);

  const method = (options.method ?? 'GET').toUpperCase();
  const path = href.slice(API_BASE.length);
  gateway.calls.push({ method, path });

  if (method === 'POST' && path === '/orders') {
    const body = JSON.parse(options.body);
    gateway.seq += 1;
    const id = `order_T${String(gateway.seq).padStart(6, '0')}`;
    gateway.orders.set(id, { id, amount: body.amount, currency: body.currency, receipt: body.receipt, notes: body.notes });
    return jsonResponse(200, { id, entity: 'order', amount: body.amount, currency: body.currency, status: 'created' });
  }

  let match = path.match(/^\/orders\/([^/]+)\/payments$/);
  if (method === 'GET' && match) {
    const orderId = decodeURIComponent(match[1]);
    const items = [...gateway.payments.values()].filter((p) => p.order_id === orderId);
    return jsonResponse(200, { entity: 'collection', count: items.length, items });
  }

  match = path.match(/^\/payments\/([^/]+)\/refund$/);
  if (method === 'POST' && match) {
    const paymentId = decodeURIComponent(match[1]);
    const key = options.headers?.['X-Refund-Idempotency'];
    const body = JSON.parse(options.body);
    gateway.refundCalls.push({ paymentId, key, amount: body.amount });
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{10,}$/.test(key)) {
      return jsonResponse(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'Invalid idempotency key' } });
    }
    if (!gateway.payments.has(paymentId)) {
      return jsonResponse(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'The id provided does not exist' } });
    }
    if (!gateway.refundsByKey.has(key)) {
      gateway.seq += 1;
      gateway.refundsByKey.set(key, {
        id: `rfnd_T${gateway.seq}`,
        entity: 'refund',
        status: 'processed',
        amount: body.amount,
        currency: 'INR',
        payment_id: paymentId,
      });
    }
    return jsonResponse(200, gateway.refundsByKey.get(key));
  }

  match = path.match(/^\/payments\/([^/]+)$/);
  if (method === 'GET' && match) {
    const payment = gateway.payments.get(decodeURIComponent(match[1]));
    return payment ? jsonResponse(200, payment) : jsonResponse(404, { error: { description: 'not found' } });
  }

  return jsonResponse(404, { error: { description: `fake razorpay has no ${method} ${path}` } });
}

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function retailProduct(seller, { stock = 50, ...overrides } = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig(overrides) });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { trackInventory: true, 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );
  return product;
}

const stockOf = async (product) => (await Inventory.findOne({ product: product._id }).lean()).buckets.ALL;

/** Two sellers, one product each, two of each in one customer's cart, placed as a checkout. */
async function placedCheckout() {
  const { seller: alice } = await makeSeller();
  const { seller: bob } = await makeSeller();
  const drill = await retailProduct(alice);
  const helmet = await retailProduct(bob);
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  for (const product of [drill, helmet]) {
    // eslint-disable-next-line no-await-in-loop
    const added = await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
  }
  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id, splitBySeller: true });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const { checkout } = placed.body.data;
  const orders = await Order.find({ 'checkout.group': checkout.id }).sort({ 'checkout.sellerIndex': 1 });
  return { alice, bob, drill, helmet, customer, checkout, checkoutId: checkout.id, orderA: orders[0], orderB: orders[1] };
}

async function openPayment(customer, checkoutId, key = `rzp-chk-${checkoutId}`) {
  const res = await authed(customer.token)
    .post(`${CHECKOUTS}/${checkoutId}/payments`)
    .send({ method: 'UPI', idempotencyKey: key });
  return res;
}

const partsOf = async (placed) => {
  const parts = await Promise.all([placed.orderA, placed.orderB].map((order) => Payment.findOne({ order: order._id }).sort({ createdAt: -1 })));
  return { partA: parts[0], partB: parts[1] };
};

/** What Razorpay Checkout's success handler hands the browser. */
const checkoutResponse = (orderId, paymentId) => ({
  razorpay_order_id: orderId,
  razorpay_payment_id: paymentId,
  razorpay_signature: crypto.createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex'),
});

/** A signed Razorpay webhook, as Razorpay would deliver it. */
function postWebhook(event, payload, eventId = `evt_${crypto.randomUUID()}`) {
  const raw = JSON.stringify({ entity: 'event', event, payload });
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('x-razorpay-signature', crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw, 'utf8').digest('hex'))
    .set('x-razorpay-event-id', eventId)
    .send(raw);
}
const capturedHook = (entity, eventId) => postWebhook('payment.captured', { payment: { entity } }, eventId);

const totalOf = async (orderId, type, seller) => {
  const rows = await SettlementLedgerEntry.find({ order: orderId, type, ...(seller && { seller }) }).lean();
  return rows.reduce((sum, row) => sum + row.amount, 0);
};

/** A placed checkout, ONE Razorpay attempt opened for it, and that attempt captured through Checkout. */
async function paidCheckout() {
  const placed = await placedCheckout();
  const opened = await openPayment(placed.customer, placed.checkoutId);
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const attempt = opened.body.data.payment;
  const rzpOrder = attempt.checkout.orderId;
  const captured = gateway.pay(rzpOrder);
  const verified = await authed(placed.customer.token)
    .post(`${PAYMENTS}/${attempt.paymentId}/verify`)
    .send({ providerPayload: checkoutResponse(rzpOrder, captured.id) });
  expect(verified.status, JSON.stringify(verified.body)).toBe(200);
  expect(verified.body.data.verified).toBe(true);
  const parts = await partsOf(placed);
  return { ...placed, attempt, rzpOrder, captured, ...parts };
}

let admin;

beforeEach(async () => {
  flags.preview = ['multiSellerCheckout'];
  gateway.reset();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeRazorpay);
  platformSettingsService.invalidate();
  clearRecoveryCache();
  admin = await adminAccount();
  const on = await authed(admin.token).patch('/api/v1/admin/features/multiSellerCheckout').send({ enabled: true });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  platformSettingsService.invalidate();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* ========================================================================== *
 * Opening the one payment
 * ========================================================================== */

describe('opening the checkout’s payment at Razorpay', () => {
  it('opens ONE Razorpay order for the whole checkout, and hands Checkout that amount', async () => {
    const placed = await placedCheckout();
    const opened = await openPayment(placed.customer, placed.checkoutId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const attempt = opened.body.data.payment;

    expect(attempt.provider).toBe('razorpay');
    expect(gateway.orders.size).toBe(1);
    const [rzpOrder] = [...gateway.orders.values()];
    const group = await PaymentGroup.findOne({});
    expect(rzpOrder.amount).toBe(placed.orderA.totals.grandTotal + placed.orderB.totals.grandTotal);
    expect(rzpOrder.amount).toBe(placed.checkout.totals.grandTotal);
    // Traceable from the Razorpay dashboard back to our records.
    expect(rzpOrder.receipt).toBe(String(group._id));
    expect(attempt.checkout).toMatchObject({ orderId: rzpOrder.id, amount: rzpOrder.amount, currency: 'INR' });
    expect(group.providerOrderId).toBe(rzpOrder.id);

    // Each order its own part, for its own amount, under the one Razorpay order.
    const { partA, partB } = await partsOf(placed);
    expect(partA.amount).toBe(placed.orderA.totals.grandTotal);
    expect(partB.amount).toBe(placed.orderB.totals.grandTotal);
    expect([partA.status, partB.status]).toEqual([PAYMENT_TXN_STATUS.PENDING, PAYMENT_TXN_STATUS.PENDING]);

    // A second "Pay now" reuses it: still one Razorpay order.
    const again = await openPayment(placed.customer, placed.checkoutId);
    expect(again.body.data.payment.reused).toBe(true);
    expect(again.body.data.payment.checkout.orderId).toBe(rzpOrder.id);
    expect(gateway.orders.size).toBe(1);
  });
});

/* ========================================================================== *
 * Capture, and callbacks that must not settle anything twice
 * ========================================================================== */

describe('capture through Razorpay', () => {
  it('a Checkout success, verified with Razorpay, confirms every order and commits each stock once', async () => {
    const { orderA, orderB, partA, partB, drill, helmet, captured } = await paidCheckout();

    expect([partA.status, partB.status]).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    // Every later refund is issued against the one pay_ id.
    expect(partA.verification.reference).toBe(captured.id);
    expect(partB.verification.reference).toBe(captured.id);
    for (const order of [orderA, orderB]) {
      // eslint-disable-next-line no-await-in-loop
      const stored = await Order.findById(order._id);
      expect(stored.status).toBe(ORDER_STATUS.CONFIRMED);
      expect(stored.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    }
    expect(await stockOf(drill)).toMatchObject({ onHand: 48, reserved: 0 });
    expect(await stockOf(helmet)).toMatchObject({ onHand: 48, reserved: 0 });
  });

  it('a signed payment.captured webhook alone confirms every order', async () => {
    const placed = await placedCheckout();
    const opened = await openPayment(placed.customer, placed.checkoutId);
    const captured = gateway.pay(opened.body.data.payment.checkout.orderId);

    const hook = await capturedHook(captured);
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);

    const { partA, partB } = await partsOf(placed);
    expect([partA.status, partB.status]).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    expect((await Order.findById(placed.orderA._id)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect((await Order.findById(placed.orderB._id)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('redelivered webhooks, and a webhook after the browser’s success, change nothing', async () => {
    const { drill, helmet, partA, partB, captured, customer, attempt, rzpOrder } = await paidCheckout();
    const before = {
      a: (await Payment.findById(partA._id)).statusHistory.length,
      b: (await Payment.findById(partB._id)).statusHistory.length,
    };

    // The same event twice, then a different delivery of the same capture.
    const first = await capturedHook(captured, 'evt_dup_1');
    const again = await capturedHook(captured, 'evt_dup_1');
    const other = await capturedHook(captured, 'evt_dup_2');
    for (const res of [first, again, other]) expect(res.status, JSON.stringify(res.body)).toBe(200);
    // And the browser's success sent once more.
    const resent = await authed(customer.token)
      .post(`${PAYMENTS}/${attempt.paymentId}/verify`)
      .send({ providerPayload: checkoutResponse(rzpOrder, captured.id) });
    expect(resent.status).toBe(200);

    expect((await Payment.findById(partA._id)).statusHistory.length).toBe(before.a);
    expect((await Payment.findById(partB._id)).statusHistory.length).toBe(before.b);
    // Stock committed once, not again.
    expect(await stockOf(drill)).toMatchObject({ onHand: 48, reserved: 0 });
    expect(await stockOf(helmet)).toMatchObject({ onHand: 48, reserved: 0 });
  });

  it('a SECOND capture under the same Razorpay order is not taken as another payment', async () => {
    const { partA, partB, rzpOrder, drill } = await paidCheckout();
    const extra = gateway.pay(rzpOrder);

    const hook = await capturedHook(extra);
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);

    const a = await Payment.findById(partA._id);
    const b = await Payment.findById(partB._id);
    expect([a.status, b.status]).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    // Still the first capture's reference; nothing was refunded or counted twice.
    expect(a.verification.reference).not.toBe(extra.id);
    expect(a.refundedAmount + b.refundedAmount).toBe(0);
    expect(await stockOf(drill)).toMatchObject({ onHand: 48, reserved: 0 });
  });

  it('a captured amount that is not the checkout’s confirms nothing', async () => {
    const placed = await placedCheckout();
    const opened = await openPayment(placed.customer, placed.checkoutId);
    const short = gateway.pay(opened.body.data.payment.checkout.orderId, { amount: placed.orderA.totals.grandTotal });

    const hook = await capturedHook(short);
    expect(hook.status).toBe(200);

    const { partA, partB } = await partsOf(placed);
    expect(partA.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
    expect(partB.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Order.findById(placed.orderA._id)).status).not.toBe(ORDER_STATUS.CONFIRMED);
    expect((await Order.findById(placed.orderB._id)).status).not.toBe(ORDER_STATUS.CONFIRMED);
  });
});

/* ========================================================================== *
 * Partial refunds, and each seller's settlement
 * ========================================================================== */

describe('refunds through Razorpay, and settlement', () => {
  it('a partial refund of one seller’s order goes against the one capture and reverses that seller only', async () => {
    const { orderA, orderB, partA, partB, alice, bob, captured } = await paidCheckout();

    // Delivered and settled, each to its own seller.
    await Order.updateMany({ _id: { $in: [orderA._id, orderB._id] } }, { $set: { status: ORDER_STATUS.DELIVERED } });
    await settlementService.recordEarningsForOrder(orderA._id);
    await settlementService.recordEarningsForOrder(orderB._id);
    const earnedA = await totalOf(orderA._id, 'SELLER_EARNING', alice._id);
    const earnedB = await totalOf(orderB._id, 'SELLER_EARNING', bob._id);
    expect(earnedA).toBeGreaterThan(0);
    expect(earnedB).toBeGreaterThan(0);
    // No seller is credited on the other's order.
    expect(await totalOf(orderA._id, 'SELLER_EARNING', bob._id)).toBe(0);
    expect(await totalOf(orderB._id, 'SELLER_EARNING', alice._id)).toBe(0);
    const bobRowsBefore = (await SettlementLedgerEntry.find({ seller: bob._id }).lean()).map((row) => String(row._id)).sort();

    // More than order A's share is refused before Razorpay is asked.
    await expect(
      paymentService.refund({ paymentId: partA._id, amount: partA.amount + 1, idempotencyKey: 'rzp-refund-too-much', actorId: admin.user.id }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(gateway.refundCalls).toHaveLength(0);

    // Half of order A.
    const half = Math.floor(partA.amount / 2);
    const refunded = await paymentService.refund({
      paymentId: partA._id,
      amount: half,
      idempotencyKey: 'rzp-refund-a-half',
      actorId: admin.user.id,
    });
    expect(refunded.amount).toBe(half);
    expect(gateway.refundCalls).toEqual([{ paymentId: captured.id, key: expect.any(String), amount: half }]);

    const a = await Payment.findById(partA._id);
    const b = await Payment.findById(partB._id);
    expect(a.refundedAmount).toBe(half);
    expect(a.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(b.refundedAmount).toBe(0);
    expect(b.refunds).toHaveLength(0);

    // Order A's seller is reversed for part of the sale; order B's ledger is untouched.
    await vi.waitFor(async () => expect(await totalOf(orderA._id, 'SELLER_REVERSAL', alice._id)).toBeGreaterThan(0));
    expect(await totalOf(orderA._id, 'SELLER_REVERSAL', alice._id)).toBeLessThan(earnedA);
    expect(await totalOf(orderB._id, 'SELLER_REVERSAL')).toBe(0);
    const bobRowsAfter = (await SettlementLedgerEntry.find({ seller: bob._id }).lean()).map((row) => String(row._id)).sort();
    expect(bobRowsAfter).toEqual(bobRowsBefore);

    // Razorpay's refund.processed for the same refund is recognised, not applied again.
    const refundEntity = gateway.refundsByKey.get(gateway.refundCalls[0].key);
    const hook = await postWebhook('refund.processed', { refund: { entity: refundEntity }, payment: { entity: captured } });
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);
    expect((await Payment.findById(partA._id)).refundedAmount).toBe(half);
    expect((await Payment.findById(partA._id)).refunds).toHaveLength(1);
    expect((await Payment.findById(partB._id)).refundedAmount).toBe(0);
    expect((await PaymentGroup.findById(partA.paymentGroup)).unattributedRefunds).toHaveLength(0);

    // The same refund asked for again (same key) is the first one, not a second.
    await paymentService.refund({ paymentId: partA._id, amount: half, idempotencyKey: 'rzp-refund-a-half', actorId: admin.user.id });
    expect((await Payment.findById(partA._id)).refundedAmount).toBe(half);
  });

  it('refunds of BOTH orders are separate partial refunds of the one capture, each capped at its order', async () => {
    const { partA, partB, captured } = await paidCheckout();

    await paymentService.refund({ paymentId: partA._id, idempotencyKey: 'rzp-refund-a-all', actorId: admin.user.id });
    await paymentService.refund({ paymentId: partB._id, idempotencyKey: 'rzp-refund-b-all', actorId: admin.user.id });

    expect(gateway.refundCalls.map((call) => [call.paymentId, call.amount])).toEqual([
      [captured.id, partA.amount],
      [captured.id, partB.amount],
    ]);
    // Two refunds, two different Razorpay idempotency keys.
    expect(new Set(gateway.refundCalls.map((call) => call.key)).size).toBe(2);
    expect((await Payment.findById(partA._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect((await Payment.findById(partB._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    // Never more than was captured.
    const total = gateway.refundCalls.reduce((sum, call) => sum + call.amount, 0);
    expect(total).toBe(captured.amount);
  });

  it('a refund made in the Razorpay dashboard is held for an operator, and refunds no seller', async () => {
    const { partA, partB, captured } = await paidCheckout();

    const hook = await postWebhook('refund.processed', {
      refund: { entity: { id: 'rfnd_dashboard_1', entity: 'refund', status: 'processed', amount: 1000, currency: 'INR', payment_id: captured.id } },
      payment: { entity: captured },
    });
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);

    expect((await Payment.findById(partA._id)).refundedAmount).toBe(0);
    expect((await Payment.findById(partB._id)).refundedAmount).toBe(0);
    const group = await PaymentGroup.findById(partA.paymentGroup);
    expect(group.unattributedRefunds).toHaveLength(1);
    expect(group.unattributedRefunds[0]).toMatchObject({ providerRefundId: 'rfnd_dashboard_1', amount: 1000 });
  });
});

/* ========================================================================== *
 * Recovery: the expiry sweep asks Razorpay about the checkout, once
 * ========================================================================== */

describe('recovery of an expired checkout attempt at Razorpay', () => {
  const expire = (placed) =>
    Payment.updateMany(
      { order: { $in: [placed.orderA._id, placed.orderB._id] } },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );

  it('captured at Razorpay meanwhile: every order is confirmed, after ONE lookup', async () => {
    const placed = await placedCheckout();
    const opened = await openPayment(placed.customer, placed.checkoutId);
    const rzpOrder = opened.body.data.payment.checkout.orderId;
    gateway.pay(rzpOrder);
    await expire(placed);
    gateway.calls = [];

    await paymentService.expireStaleAttempts({ limit: 10 });

    const lookups = gateway.calls.filter((call) => call.path === `/orders/${rzpOrder}/payments`);
    expect(lookups).toHaveLength(1);
    const { partA, partB } = await partsOf(placed);
    expect([partA.status, partB.status]).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    expect((await Order.findById(placed.orderA._id)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect((await Order.findById(placed.orderB._id)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('never paid at Razorpay: every part expires, each seller’s stock is released, and a new attempt may open', async () => {
    const placed = await placedCheckout();
    await openPayment(placed.customer, placed.checkoutId);
    await expire(placed);

    await paymentService.expireStaleAttempts({ limit: 10 });

    const { partA, partB } = await partsOf(placed);
    expect(partA.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
    expect(partB.status).not.toBe(PAYMENT_TXN_STATUS.PAID);
    expect([PAYMENT_TXN_STATUS.PENDING, PAYMENT_TXN_STATUS.INITIATED]).not.toContain(partA.status);
    expect([PAYMENT_TXN_STATUS.PENDING, PAYMENT_TXN_STATUS.INITIATED]).not.toContain(partB.status);
    expect((await stockOf(placed.drill)).reserved).toBe(0);
    expect((await stockOf(placed.helmet)).reserved).toBe(0);

    clearRecoveryCache();
    const retry = await openPayment(placed.customer, placed.checkoutId, 'rzp-chk-retry');
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(gateway.orders.size).toBe(2);
  });
});
