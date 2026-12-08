import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';

/**
 * ==========================================================================
 *  PAYMENT RECOVERY — may an order be paid again, or cancelled? (Task 2B)
 * ==========================================================================
 *
 * The whole server runs with `PAYMENT_PROVIDER=razorpay` against a FAKE Razorpay
 * that lives in this file: every call the adapter makes to
 * `https://api.razorpay.com/v1` is answered by `gateway` below. No request leaves
 * the process, and the key pair is the test pair from `tests/setup.js`.
 *
 * The rules under test are the server's own: the clients render this decision,
 * and these specs call the endpoints directly, as a stale or hostile client would.
 */

const env = vi.hoisted(() => ({ provider: 'razorpay' }));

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
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  PRODUCT_STATUS,
} from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import paymentRecovery, { RETRY_BLOCK_REASON as REASON } from '../../src/services/paymentRecovery.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { __resetMockGateway, __setMockStatusLookupDown } from '../../src/services/payment/providers/mock.provider.js';
/* eslint-enable import/first */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/razorpay';
const API_BASE = 'https://api.razorpay.com/v1';
const WEBHOOK_SECRET = 'razorpay-webhook-secret-value';

/* ========================================================================== *
 * The fake Razorpay
 * ========================================================================== */

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const gateway = {
  seq: 0,
  orders: new Map(),
  payments: new Map(),
  /** 'TIMEOUT' | '503' | null */
  lookupsDown: null,
  lookups: 0,
  orderCreates: 0,
  /** Runs once, inside the next lookup, before it answers. */
  duringLookup: null,

  reset() {
    this.seq = 0;
    this.orders.clear();
    this.payments.clear();
    this.lookupsDown = null;
    this.lookups = 0;
    this.orderCreates = 0;
    this.duringLookup = null;
  },

  pay(orderId, { status = 'captured', amount, currency = 'INR' } = {}) {
    this.seq += 1;
    const entity = {
      id: `pay_R${String(this.seq).padStart(6, '0')}`,
      entity: 'payment',
      order_id: orderId,
      status,
      amount: amount ?? this.orders.get(orderId)?.amount,
      currency,
      created_at: 1_700_000_000 + this.seq,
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

  if (method === 'POST' && path === '/orders') {
    const body = JSON.parse(options.body);
    gateway.orderCreates += 1;
    gateway.seq += 1;
    const id = `order_R${String(gateway.seq).padStart(6, '0')}`;
    gateway.orders.set(id, { id, amount: body.amount, currency: body.currency });
    return jsonResponse(200, { id, entity: 'order', amount: body.amount, currency: body.currency, status: 'created' });
  }

  const match = path.match(/^\/orders\/([^/]+)\/payments$/);
  if (method === 'GET' && match) {
    gateway.lookups += 1;
    if (gateway.lookupsDown === 'TIMEOUT') {
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }
    if (gateway.lookupsDown) return jsonResponse(503, { error: { description: 'Service unavailable' } });

    const orderId = decodeURIComponent(match[1]);
    const items = [...gateway.payments.values()].filter((p) => p.order_id === orderId);
    if (gateway.duringLookup) {
      const hook = gateway.duringLookup;
      gateway.duringLookup = null;
      await hook();
    }
    return jsonResponse(200, { entity: 'collection', count: items.length, items });
  }

  return jsonResponse(404, { error: { description: `fake razorpay has no ${method} ${path}` } });
}

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

let seller;

beforeEach(async () => {
  env.provider = 'razorpay';
  gateway.reset();
  paymentRecovery.clearRecoveryCache();
  __resetMockGateway();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeRazorpay);
  ({ seller } = await makeSeller());
});

afterEach(() => {
  vi.restoreAllMocks();
  env.provider = 'razorpay';
  __resetMockGateway();
});

async function publishedProduct(stock = 10) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );
  return product;
}

async function placedOrder({ quantity = 2, stock = 10 } = {}) {
  const session = await registerAndLogin();
  const product = await publishedProduct(stock);
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, product, orderId: placed.body.data.order.id };
}

const initiate = (token, orderId, body = {}) =>
  authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', ...body });

async function startPayment(token, orderId) {
  const res = await initiate(token, orderId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.payment;
}

const readOrder = async (token, orderId) => {
  paymentRecovery.clearRecoveryCache();
  const res = await authed(token).get(`${ORDERS}/${orderId}`);
  expect(res.status).toBe(200);
  return res.body.data;
};
const recoveryOf = async (token, orderId) => (await readOrder(token, orderId)).paymentRecovery;
const cancelOrder = (token, orderId) => authed(token).post(`${ORDERS}/${orderId}/cancel`).send({});

/** Close an attempt on the record, as the sweep or a customer's cancel would have. */
async function closeAttempt(paymentId, status = PAYMENT_TXN_STATUS.FAILED, code = 'EXPIRED') {
  const payment = await Payment.findById(paymentId);
  await paymentService.applyOutcome({
    paymentId: payment._id,
    outcome: status,
    failure: { code, message: 'closed in a test' },
    source: 'SYSTEM',
  });
}

/** One attempt, opened at the gateway and closed on our record. */
async function closedAttempt(token, orderId, status, code) {
  const attempt = await startPayment(token, orderId);
  await closeAttempt(attempt.paymentId, status, code);
  return attempt;
}

const bucketOf = async (productId) => (await Inventory.findOne({ product: productId }).lean()).buckets.ALL;

const stockAndOrder = async (orderId, productId) => {
  const order = await Order.findById(orderId).lean();
  return {
    status: order.status,
    paymentStatus: order.paymentStatus,
    stockReserved: order.stockReserved,
    bucket: await bucketOf(productId),
  };
};

function expectBlocked(res, reason, code = 'PAYMENT_RETRY_BLOCKED') {
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  expect(res.body.code).toBe(code);
  if (reason) expect(res.body.errors?.[0]?.code).toBe(reason);
}

function postCapture(entity) {
  const raw = JSON.stringify({ entity: 'event', event: 'payment.captured', payload: { payment: { entity } } });
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('x-razorpay-signature', crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw, 'utf8').digest('hex'))
    .set('x-razorpay-event-id', `evt_${crypto.randomUUID()}`)
    .send(raw);
}

/* ========================================================================== *
 * 1–2. Eligible
 * ========================================================================== */

describe('when another payment may be started', () => {
  it('1 — a first attempt on a payable order', async () => {
    const { token, orderId } = await placedOrder();

    expect(await recoveryOf(token, orderId)).toEqual({
      retryEligible: true,
      retryBlockReason: null,
      requiresGatewayConfirmation: false,
    });

    const attempt = await startPayment(token, orderId);
    expect(attempt.reused).toBe(false);
    expect(attempt.checkout.orderId).toMatch(/^order_/);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('2 — every attempt failed, and the gateway confirms every payment on it failed', async () => {
    const { token, orderId } = await placedOrder();
    const first = await startPayment(token, orderId);
    gateway.pay(first.checkout.orderId, { status: 'failed' });
    await closeAttempt(first.paymentId);

    expect(await recoveryOf(token, orderId)).toEqual({
      retryEligible: true,
      retryBlockReason: null,
      requiresGatewayConfirmation: true,
    });

    const second = await startPayment(token, orderId);
    expect(second.reused).toBe(false);
    expect(second.paymentId).not.toBe(first.paymentId);
  });

  it('2 — the gateway has no payment at all on the closed attempt', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId);

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
    expect((await initiate(token, orderId)).status).toBe(200);
  });

  it('a customer-cancelled attempt is eligible only because the GATEWAY confirms it', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId, PAYMENT_TXN_STATUS.CANCELLED, 'CANCELLED_BY_CUSTOMER');

    gateway.pay(attempt.checkout.orderId, { status: 'authorized' });
    expect((await recoveryOf(token, orderId)).retryEligible).toBe(false);

    gateway.payments.clear();
    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
  });

  it('an attempt that never opened at the gateway needs no lookup', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId, PAYMENT_TXN_STATUS.FAILED, 'PROVIDER_UNAVAILABLE');
    await Payment.updateOne(
      { _id: attempt.paymentId },
      { $set: { providerPaymentId: null, providerOrderId: null } },
    );
    gateway.lookups = 0;

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
    expect(gateway.lookups).toBe(0);
  });

  it('the wording of a failure plays no part in the decision', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);

    await Payment.updateOne({ _id: attempt.paymentId }, { $set: { 'failure.message': 'The payment attempt expired.' } });
    gateway.pay(attempt.checkout.orderId, { status: 'authorized' });
    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.PAYMENT_UNRESOLVED);

    gateway.payments.clear();
    await Payment.updateOne({ _id: attempt.paymentId }, { $set: { 'failure.message': 'Anything at all.' } });
    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
  });
});

/* ========================================================================== *
 * 3–7. Blocked
 * ========================================================================== */

describe('when it may not', () => {
  it('3 — PENDING: the live attempt is reused, never doubled', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await startPayment(token, orderId);

    expect(await recoveryOf(token, orderId)).toEqual({
      retryEligible: false,
      retryBlockReason: REASON.PAYMENT_UNRESOLVED,
      requiresGatewayConfirmation: true,
    });

    const again = await startPayment(token, orderId);
    expect(again.reused).toBe(true);
    expect(again.paymentId).toBe(attempt.paymentId);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
    expect(gateway.orderCreates).toBe(1);
  });

  it.each(['authorized', 'created', 'pending', 'a_state_razorpay_adds_later'])(
    '3 — the gateway reports a payment that is %s',
    async (status) => {
      const { token, orderId } = await placedOrder();
      const attempt = await closedAttempt(token, orderId);
      gateway.pay(attempt.checkout.orderId, { status });

      expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.PAYMENT_UNRESOLVED);
      expectBlocked(await initiate(token, orderId), REASON.PAYMENT_UNRESOLVED);
      expect(await Payment.countDocuments({ order: orderId })).toBe(1);
    },
  );

  it('3 — a status this server does not recognise on the record', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    await Payment.collection.updateOne(
      { _id: new Payment.base.Types.ObjectId(attempt.paymentId) },
      { $set: { status: 'UNKNOWN' } },
    );

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.HISTORY_UNAVAILABLE);
    expectBlocked(await initiate(token, orderId), REASON.HISTORY_UNAVAILABLE);
  });

  it('4 — the gateway is down', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId);
    gateway.lookupsDown = '503';

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.GATEWAY_UNAVAILABLE);
    expectBlocked(await initiate(token, orderId), REASON.GATEWAY_UNAVAILABLE);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('4 — the gateway times out', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId);
    gateway.lookupsDown = 'TIMEOUT';

    expectBlocked(await initiate(token, orderId), REASON.GATEWAY_UNAVAILABLE);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  }, 40_000);

  it('5 — the gateway says captured, though our record says the attempt closed', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'captured' });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.PAYMENT_CAPTURED);
    expectBlocked(await initiate(token, orderId), REASON.PAYMENT_CAPTURED);
  });

  it('5 — an order already paid', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await startPayment(token, orderId);
    await paymentService.applyOutcome({
      paymentId: attempt.paymentId,
      outcome: 'PAID',
      reference: 'pay_RPAID',
      source: 'WEBHOOK',
    });

    expect(await recoveryOf(token, orderId)).toMatchObject({
      retryEligible: false,
      retryBlockReason: REASON.PAYMENT_CAPTURED,
    });
    expect((await initiate(token, orderId)).status).toBe(409);
  });

  it('5 — a refunded attempt on an order still awaiting payment', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    await Payment.collection.updateOne(
      { _id: new Payment.base.Types.ObjectId(attempt.paymentId) },
      { $set: { status: PAYMENT_TXN_STATUS.REFUNDED } },
    );

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.PAYMENT_REFUNDED);
    expectBlocked(await initiate(token, orderId), REASON.PAYMENT_REFUNDED);
  });

  it('6 — a recorded amount mismatch needs reconciliation, whatever the gateway says now', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId, PAYMENT_TXN_STATUS.FAILED, 'AMOUNT_MISMATCH');
    gateway.lookups = 0;

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.RECONCILIATION_REQUIRED);
    expectBlocked(await initiate(token, orderId), REASON.RECONCILIATION_REQUIRED);
    expect(gateway.lookups).toBe(0);
  });

  it('6 — the gateway captured a different amount', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'captured', amount: 1 });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.RECONCILIATION_REQUIRED);
    expectBlocked(await initiate(token, orderId), REASON.RECONCILIATION_REQUIRED);
  });

  it('6 — the gateway captured a different currency', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'captured', currency: 'USD' });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.RECONCILIATION_REQUIRED);
  });

  it('6 — the gateway captured twice', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'captured' });
    gateway.pay(attempt.checkout.orderId, { status: 'captured' });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.RECONCILIATION_REQUIRED);
  });

  it.each([
    ['expired', PAYMENT_TXN_STATUS.FAILED, 'EXPIRED'],
    ['cancelled by the customer', PAYMENT_TXN_STATUS.CANCELLED, 'CANCELLED_BY_CUSTOMER'],
  ])('7 — %s, with no gateway confirmation', async (_label, status, code) => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId, status, code);
    gateway.lookupsDown = '503';

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(false);
    expectBlocked(await initiate(token, orderId), REASON.GATEWAY_UNAVAILABLE);
    const cancel = await cancelOrder(token, orderId);
    expectBlocked(cancel, REASON.GATEWAY_UNAVAILABLE, 'PAYMENT_UNRESOLVED');
  });

  it('a record that contradicts itself needs reconciliation', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    await Payment.updateOne({ _id: attempt.paymentId }, { $set: { 'verification.reference': 'pay_RGHOST' } });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.RECONCILIATION_REQUIRED);
  });

  it('an order pointing at an attempt missing from its history is held', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    await Payment.deleteOne({ _id: attempt.paymentId });

    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.HISTORY_UNAVAILABLE);
    expectBlocked(await initiate(token, orderId), REASON.HISTORY_UNAVAILABLE);
  });

  it('a history that cannot be read is held', async () => {
    const { token, orderId } = await placedOrder();
    const order = await Order.findById(orderId);
    const find = vi.spyOn(Payment, 'find').mockImplementationOnce(() => ({
      select: () => ({ session: () => ({ lean: () => Promise.reject(new Error('read failed')) }) }),
    }));

    const decision = await paymentRecovery.decideRetry(order);
    find.mockRestore();
    expect(decision).toMatchObject({
      retryEligible: false,
      retryBlockReason: REASON.HISTORY_UNAVAILABLE,
    });
  });

  it('an order that may not be paid at all says so', async () => {
    const { token, orderId } = await placedOrder();
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.CANCELLED } });

    expect(await recoveryOf(token, orderId)).toMatchObject({
      retryEligible: false,
      retryBlockReason: REASON.ORDER_NOT_PAYABLE,
    });
  });
});

/* ========================================================================== *
 * 8. The whole history
 * ========================================================================== */

describe('8 — the whole attempt history is read', () => {
  async function seedClosedAttempts(orderId, customer, count) {
    const docs = Array.from({ length: count }, (_, index) => ({
      order: orderId,
      customer,
      amount: 1000,
      currency: 'INR',
      provider: 'razorpay',
      method: 'UPI',
      status: PAYMENT_TXN_STATUS.FAILED,
      idempotencyKey: `seeded-attempt-${index}`,
      attempt: index + 1,
      providerPaymentId: `order_SEED${orderId.slice(-6)}${index}`,
      providerOrderId: `order_SEED${orderId.slice(-6)}${index}`,
      failure: { code: 'EXPIRED', message: 'closed', at: new Date() },
      createdAt: new Date(Date.now() - (count - index) * 60_000),
    }));
    return Payment.insertMany(docs);
  }

  it('an unresolved attempt OLDER than the newest 20 still blocks', async () => {
    const { token, orderId } = await placedOrder();
    const order = await Order.findById(orderId);
    const seeded = await seedClosedAttempts(orderId, order.user, 25);

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);

    // The oldest of them, outside any page of twenty a client would read.
    gateway.pay(seeded[0].providerOrderId, { status: 'authorized' });
    expect((await recoveryOf(token, orderId)).retryBlockReason).toBe(REASON.PAYMENT_UNRESOLVED);
    expectBlocked(await initiate(token, orderId), REASON.PAYMENT_UNRESOLVED);
  });

  it('every attempt beyond the first 20 is asked about', async () => {
    const { token, orderId } = await placedOrder();
    const order = await Order.findById(orderId);
    await seedClosedAttempts(orderId, order.user, 25);
    gateway.lookups = 0;

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
    expect(gateway.lookups).toBe(25);
  });
});

/* ========================================================================== *
 * 9–10. Concurrency and direct calls
 * ========================================================================== */

describe('9, 10 — the initiation endpoint enforces it', () => {
  it('9 — concurrent requests with DIFFERENT keys open one attempt', async () => {
    const { token, orderId } = await placedOrder();

    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) => initiate(token, orderId, { idempotencyKey: `concurrent-key-${index}` })),
    );

    answers.forEach((res) => expect(res.status, JSON.stringify(res.body)).toBe(200));
    const ids = new Set(answers.map((res) => res.body.data.payment.paymentId));
    expect(ids.size).toBe(1);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
    expect(gateway.orderCreates).toBe(1);
  });

  it('9 — concurrent requests with the SAME key open one attempt', async () => {
    const { token, orderId } = await placedOrder();

    const answers = await Promise.all(
      Array.from({ length: 4 }, () => initiate(token, orderId, { idempotencyKey: 'the-same-key-1' })),
    );

    answers.forEach((res) => expect(res.status).toBe(200));
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('9 — concurrent retries after a confirmed failure open one new attempt', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId);

    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, index) => initiate(token, orderId, { idempotencyKey: `retry-key-${index}` })),
    );

    answers.forEach((res) => expect(res.status, JSON.stringify(res.body)).toBe(200));
    expect(await Payment.countDocuments({ order: orderId })).toBe(2);
    expect(await Payment.countDocuments({ order: orderId, status: { $in: ['INITIATED', 'PENDING'] } })).toBe(1);
  });

  it('9 — a capture landing between the decision and the attempt stops it', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);

    // The gateway answers "nothing paid", and the capture arrives just after.
    gateway.duringLookup = () =>
      paymentService.applyOutcome({
        paymentId: attempt.paymentId,
        outcome: 'PAID',
        reference: 'pay_RLATE',
        source: 'WEBHOOK',
      });

    const res = await initiate(token, orderId);
    expect(res.status).toBe(409);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('10 — an unsafe retry is refused on a direct call, whatever the client sends', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'authorized' });

    const forged = await authed(token).post(PAYMENTS).send({
      orderId,
      method: 'UPI',
      idempotencyKey: 'brand-new-key-1',
      retryEligible: true,
      retryBlockReason: null,
      status: 'FAILED',
    });

    expectBlocked(forged, REASON.PAYMENT_UNRESOLVED);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
    expect(gateway.orderCreates).toBe(1);
  });

  it('10 — the order-scoped initiation route enforces it too', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'authorized' });

    const res = await authed(token)
      .post(`${ORDERS}/${orderId}/payment/initiate`)
      .send({ method: 'UPI', idempotencyKey: 'brand-new-key-2' });

    expectBlocked(res, REASON.PAYMENT_UNRESOLVED);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('10 — a read that said "eligible" does not carry past a change at the gateway', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);

    // The read is remembered briefly. Starting a payment never uses that memory.
    gateway.pay(attempt.checkout.orderId, { status: 'captured' });
    expectBlocked(await initiate(token, orderId), REASON.PAYMENT_CAPTURED);
  });
});

/* ========================================================================== *
 * 11–12. Cancellation
 * ========================================================================== */

describe('11 — cancellation while a payment is unresolved', () => {
  it('a live attempt: refused, with nothing changed and nothing released', async () => {
    const { token, orderId, product } = await placedOrder();
    await startPayment(token, orderId);
    const before = await stockAndOrder(orderId, product._id);

    const res = await cancelOrder(token, orderId);

    expectBlocked(res, REASON.PAYMENT_UNRESOLVED, 'PAYMENT_UNRESOLVED');
    expect(res.body.message).not.toMatch(/refund/i);
    expect(res.body.message).not.toMatch(/nothing has been charged/i);
    expect(await stockAndOrder(orderId, product._id)).toEqual(before);
    expect((await readOrder(token, orderId)).canCancel).toBe(false);
  });

  it('money in flight at the gateway: refused', async () => {
    const { token, orderId, product } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);
    gateway.pay(attempt.checkout.orderId, { status: 'authorized' });
    const before = await stockAndOrder(orderId, product._id);

    expectBlocked(await cancelOrder(token, orderId), REASON.PAYMENT_UNRESOLVED, 'PAYMENT_UNRESOLVED');
    expect(await stockAndOrder(orderId, product._id)).toEqual(before);
  });

  it('the gateway is down: refused', async () => {
    const { token, orderId, product } = await placedOrder();
    await closedAttempt(token, orderId);
    gateway.lookupsDown = '503';
    const before = await stockAndOrder(orderId, product._id);

    expectBlocked(await cancelOrder(token, orderId), REASON.GATEWAY_UNAVAILABLE, 'PAYMENT_UNRESOLVED');
    expect(await stockAndOrder(orderId, product._id)).toEqual(before);
  });

  it('cancelling a live Razorpay attempt directly is refused, and releases nothing', async () => {
    const { token, orderId, product } = await placedOrder();
    const attempt = await startPayment(token, orderId);
    const before = await stockAndOrder(orderId, product._id);

    const res = await authed(token).post(`${PAYMENTS}/${attempt.paymentId}/cancel`).send({});

    expectBlocked(res, REASON.PAYMENT_UNRESOLVED, 'PAYMENT_UNRESOLVED');
    expect((await Payment.findById(attempt.paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(await stockAndOrder(orderId, product._id)).toEqual(before);
  });

  describe('with cash on delivery switched on', () => {
    beforeEach(async () => {
      platformSettingsService.invalidate();
      const admin = await registerAndLogin();
      await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
      const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
      const res = await authed(login.body.data.accessToken)
        .patch('/api/v1/admin/settings')
        .send({ cod: { enabled: true, maxOrderAmount: null } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });

    afterEach(() => platformSettingsService.invalidate());

    it('it cannot be chosen while a payment is unresolved, and is not offered', async () => {
      const { token, orderId, product } = await placedOrder();
      const attempt = await closedAttempt(token, orderId);
      gateway.pay(attempt.checkout.orderId, { status: 'authorized' });
      const before = await stockAndOrder(orderId, product._id);
      paymentRecovery.clearRecoveryCache();

      const options = await authed(token).get(`${ORDERS}/${orderId}/payment-options`);
      expect(options.body.data.methods.every((entry) => entry.available === false)).toBe(true);

      const res = await authed(token).post(`${ORDERS}/${orderId}/cod`).send({});

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('PAYMENT_UNRESOLVED');
      expect((await Order.findById(orderId)).payment?.method).not.toBe('COD');
      expect(await Payment.countDocuments({ order: orderId, method: 'COD' })).toBe(0);
      expect(await stockAndOrder(orderId, product._id)).toEqual(before);
    });

    it('it can be chosen once the gateway confirms nothing can settle', async () => {
      const { token, orderId } = await placedOrder();
      await closedAttempt(token, orderId);

      const res = await authed(token).post(`${ORDERS}/${orderId}/cod`).send({});

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    });

    it('with no online attempt, it works exactly as before', async () => {
      const { token, orderId } = await placedOrder();

      const res = await authed(token).post(`${ORDERS}/${orderId}/cod`).send({});

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await Order.findById(orderId)).payment.method).toBe('COD');
    });
  });

  it('confirmed over at the gateway: the order can be cancelled', async () => {
    const { token, orderId } = await placedOrder();
    await closedAttempt(token, orderId);

    expect((await readOrder(token, orderId)).canCancel).toBe(true);
    const res = await cancelOrder(token, orderId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
  });

  it('an order with no attempt at all cancels and releases its stock, as before', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    expect((await bucketOf(product._id)).available).toBe(8);

    expect((await cancelOrder(token, orderId)).status).toBe(200);
    expect((await bucketOf(product._id)).available).toBe(10);
  });
});

describe('12 — cancellation racing a capture', () => {
  it('a capture landing after the gateway check: the cancel is refused, the capture stands', async () => {
    const { token, orderId, product } = await placedOrder();
    const attempt = await closedAttempt(token, orderId);

    gateway.duringLookup = async () => {
      await paymentService.applyOutcome({
        paymentId: attempt.paymentId,
        outcome: 'PAID',
        reference: 'pay_RRACE',
        source: 'WEBHOOK',
      });
    };

    const res = await cancelOrder(token, orderId);

    expect(res.status).toBeGreaterThanOrEqual(400);
    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect((await Payment.findById(attempt.paymentId)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    // Taken off the shelf once, and not given back.
    expect((await bucketOf(product._id)).onHand).toBe(8);
  });

  it('run together, repeatedly: never cancelled-and-paid, and stock always adds up', async () => {
    for (let round = 0; round < 5; round += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
      // eslint-disable-next-line no-await-in-loop
      const attempt = await closedAttempt(token, orderId);
      const entity = gateway.pay(attempt.checkout.orderId, { status: 'failed' });

      // eslint-disable-next-line no-await-in-loop
      const [cancelled] = await Promise.all([
        cancelOrder(token, orderId),
        postCapture({ ...entity, status: 'captured' }),
      ]);

      // eslint-disable-next-line no-await-in-loop
      const order = await Order.findById(orderId);
      // eslint-disable-next-line no-await-in-loop
      const bucket = await bucketOf(product._id);

      if (order.status === ORDER_STATUS.CONFIRMED) {
        // The capture won: paid, and the units are gone.
        expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
        expect(bucket.onHand).toBe(8);
      } else {
        // The cancel won before the capture: the money is recorded, and refunded.
        expect(cancelled.status).toBe(200);
        expect(order.status).toBe(ORDER_STATUS.CANCELLED);
        expect(order.paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);
        expect(bucket.onHand).toBe(10);
      }
    }
  });
});

/* ========================================================================== *
 * Other providers
 * ========================================================================== */

describe('the mock provider and cash on delivery keep their behaviour', () => {
  beforeEach(() => {
    env.provider = 'mock';
  });

  it('a mock attempt can still be cancelled, and retried, with no gateway lookup', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await startPayment(token, orderId);

    const cancel = await authed(token).post(`${PAYMENTS}/${attempt.paymentId}/cancel`).send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.CANCELLED);

    expect(await recoveryOf(token, orderId)).toEqual({
      retryEligible: true,
      retryBlockReason: null,
      requiresGatewayConfirmation: false,
    });
    const retried = await startPayment(token, orderId);
    expect(retried.paymentId).not.toBe(attempt.paymentId);
  });

  it('a live mock attempt is reported as in progress, not as unresolved', async () => {
    const { token, orderId } = await placedOrder();
    await startPayment(token, orderId);

    expect(await recoveryOf(token, orderId)).toEqual({
      retryEligible: false,
      retryBlockReason: REASON.ATTEMPT_IN_PROGRESS,
      requiresGatewayConfirmation: false,
    });
  });

  it('a mock order with a live attempt can still be cancelled', async () => {
    const { token, orderId } = await placedOrder();
    await startPayment(token, orderId);

    expect((await readOrder(token, orderId)).canCancel).toBe(true);
    expect((await cancelOrder(token, orderId)).status).toBe(200);
  });

  it('the mock gateway being down blocks nothing', async () => {
    const { token, orderId } = await placedOrder();
    const attempt = await startPayment(token, orderId);
    await closeAttempt(attempt.paymentId);
    __setMockStatusLookupDown(true);

    expect((await recoveryOf(token, orderId)).retryEligible).toBe(true);
    expect((await initiate(token, orderId)).status).toBe(200);
  });
});
