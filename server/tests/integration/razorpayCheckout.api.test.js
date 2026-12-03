import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';

/**
 * ==========================================================================
 *  RAZORPAY STANDARD CHECKOUT — the backend, end to end (Task 1, B1–B8)
 * ==========================================================================
 *
 * The whole server runs with `PAYMENT_PROVIDER=razorpay` (through the same
 * env-mock pattern the AI-review specs use, so nothing leaks into other files),
 * against a FAKE Razorpay that lives in this file: every call the adapter makes
 * to `https://api.razorpay.com/v1` is answered by `gateway` below. No request
 * ever leaves the process, and no real key exists here — the key pair is the
 * test pair `tests/setup.js` sets.
 *
 * WHAT THIS PROVES, AND WHAT IT CANNOT
 * ------------------------------------
 * It proves the BUSINESS rules hold for a Razorpay attempt: what the client is
 * given, what a browser callback can and cannot do, how a failed try, a delayed
 * capture, a second capture and a refund move through the ONE payment
 * lifecycle. It cannot prove the fake matches Razorpay byte for byte — that is
 * what the human sandbox run behind PROVIDER_SANDBOX_VERIFIED is for.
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
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
} from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';
import Inventory from '../../src/models/Inventory.js';
import User from '../../src/models/User.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import razorpay from '../../src/services/payment/providers/razorpay.provider.js';
import { PROVIDER_OUTCOME, normalizeFailure } from '../../src/services/payment/provider.contract.js';
import { ROLES } from '../../src/constants/roles.js';
/* eslint-enable import/first */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/razorpay';
const API_BASE = 'https://api.razorpay.com/v1';

// The test pair from tests/setup.js. Never a real credential.
const KEY_ID = 'rzp_test_abcdefgh';
const KEY_SECRET = 'razorpay-test-secret-value';
const WEBHOOK_SECRET = 'razorpay-webhook-secret-value';
const MINUTE = 60_000;

/* ========================================================================== *
 * The fake Razorpay
 * ========================================================================== */

/** The key Razorpay should receive for one of ours (computed independently of the adapter). */
const razorpayRefundKey = (key) => crypto.createHash('sha256').update(key, 'utf8').digest('hex');

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Razorpay's side of the world: its orders, the payments filed under them, and
 * every refund it was asked for. The adapter can only reach it through `fetch`.
 */
const gateway = {
  seq: 0,
  orders: new Map(),
  payments: new Map(),
  refundCalls: [],
  refundsByKey: new Map(),
  /** 'TIMEOUT' | '503' | null — how every lookup fails while set. */
  lookupsDown: null,
  calls: [],

  reset() {
    this.seq = 0;
    this.orders.clear();
    this.payments.clear();
    this.refundCalls = [];
    this.refundsByKey.clear();
    this.lookupsDown = null;
    this.calls = [];
  },

  /** A payment the customer made inside Checkout, filed under `orderId`. */
  pay(orderId, { status = 'captured', amount, currency = 'INR', errorCode, errorDescription } = {}) {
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
      error_code: errorCode ?? null,
      error_description: errorDescription ?? null,
    };
    this.payments.set(entity.id, entity);
    return entity;
  },
};

let realFetch;

function lookupFailure(options) {
  if (gateway.lookupsDown === 'TIMEOUT') {
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  }
  return jsonResponse(503, { error: { description: 'Service unavailable' } });
}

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
    gateway.orders.set(id, { id, amount: body.amount, currency: body.currency, receipt: body.receipt });
    return jsonResponse(200, { id, entity: 'order', amount: body.amount, currency: body.currency, status: 'created' });
  }

  let match = path.match(/^\/orders\/([^/]+)\/payments$/);
  if (method === 'GET' && match) {
    if (gateway.lookupsDown) return lookupFailure(options);
    const orderId = decodeURIComponent(match[1]);
    const items = [...gateway.payments.values()].filter((p) => p.order_id === orderId);
    return jsonResponse(200, { entity: 'collection', count: items.length, items });
  }

  match = path.match(/^\/payments\/([^/]+)\/refund$/);
  if (method === 'POST' && match) {
    const paymentId = decodeURIComponent(match[1]);
    // Razorpay's documented header and key alphabet (refunds/create-normal):
    // anything else is refused, as the real gateway would.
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
      gateway.refundsByKey.set(key, { id: `rfnd_T${gateway.seq}`, status: 'processed', amount: body.amount, payment_id: paymentId });
    }
    return jsonResponse(200, gateway.refundsByKey.get(key));
  }

  match = path.match(/^\/payments\/([^/]+)$/);
  if (method === 'GET' && match) {
    if (gateway.lookupsDown) return lookupFailure(options);
    const payment = gateway.payments.get(decodeURIComponent(match[1]));
    return payment ? jsonResponse(200, payment) : jsonResponse(404, { error: { description: 'not found' } });
  }

  return jsonResponse(404, { error: { description: `fake razorpay has no ${method} ${path}` } });
}

beforeEach(async () => {
  env.provider = 'razorpay';
  gateway.reset();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeRazorpay);
  ({ seller } = await makeSeller());
});

afterEach(() => {
  vi.restoreAllMocks();
  env.provider = 'razorpay';
});

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

let seller;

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

async function placedOrder({ quantity = 2, stock = 10, product: existing } = {}) {
  const session = await registerAndLogin();
  const product = existing ?? (await publishedProduct(stock));
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, product, orderId: placed.body.data.order.id, order: placed.body.data.order };
}

async function startPayment(token, orderId, body = {}) {
  const res = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.payment;
}

const checkoutSignature = (orderId, paymentId, secret = KEY_SECRET) =>
  crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

/** What Razorpay Checkout's success handler hands the browser. */
const checkoutResponse = (orderId, paymentId, secret) => ({
  razorpay_order_id: orderId,
  razorpay_payment_id: paymentId,
  razorpay_signature: checkoutSignature(orderId, paymentId, secret),
});

const verify = (token, paymentId, providerPayload) =>
  authed(token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload });

/** A signed Razorpay webhook, as Razorpay would deliver it. */
function postWebhook(event, entity, eventId = `evt_${crypto.randomUUID()}`) {
  const raw = JSON.stringify({ entity: 'event', event, payload: { payment: { entity } } });
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('x-razorpay-signature', crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw, 'utf8').digest('hex'))
    .set('x-razorpay-event-id', eventId)
    .send(raw);
}

const bucketOf = async (productId) => (await Inventory.findOne({ product: productId }).lean()).buckets.ALL;
const expireAttempt = (paymentId, minutes = 0.05) =>
  Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - minutes * MINUTE) } });

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

/** Everything about an attempt that must NOT move when a callback is refused. */
async function snapshot(paymentId, orderId, productId) {
  const payment = await Payment.findById(paymentId).lean();
  const order = await Order.findById(orderId).lean();
  return {
    paymentStatus: payment.status,
    failure: payment.failure?.code ?? null,
    historyLength: payment.statusHistory.length,
    orderStatus: order.status,
    orderPayment: order.paymentStatus,
    stockReserved: order.stockReserved,
    bucket: await bucketOf(productId),
  };
}

/* ========================================================================== *
 * B1 — the checkout details a client is given
 * ========================================================================== */

describe('B1 — checkout details for Razorpay Standard Checkout', () => {
  it('a fresh attempt carries everything Checkout needs, built from server records', async () => {
    const { token, orderId, order } = await placedOrder();

    const payment = await startPayment(token, orderId);
    const stored = await Payment.findById(payment.paymentId);

    expect(payment.provider).toBe('razorpay');
    expect(payment.reused).toBe(false);
    expect(payment.checkout).toEqual({
      keyId: KEY_ID,
      orderId: stored.providerOrderId,
      amount: order.totals.grandTotal,
      currency: 'INR',
      name: 'Marketplace',
      description: `Order ${order.orderNumber}`,
      // The customer's OWN details, for their own checkout.
      prefill: { name: 'Api Tester', email: expect.stringMatching(/@example\.test$/) },
    });
    // The Razorpay order was opened for exactly the stored amount.
    expect(gateway.orders.get(stored.providerOrderId).amount).toBe(order.totals.grandTotal);
  });

  it('a reused attempt can be paid exactly like a fresh one — same order, same amount, an expiry', async () => {
    const { token, orderId } = await placedOrder();
    const first = await startPayment(token, orderId);
    const second = await startPayment(token, orderId);

    expect(second.reused).toBe(true);
    expect(second.paymentId).toBe(first.paymentId);
    expect(second.checkout).toEqual(first.checkout);
    expect(second.expiresAt).toBeTruthy();
    // One Razorpay order, not two.
    expect(gateway.orders.size).toBe(1);
  });

  it('a resumed attempt can reopen Checkout from GET /customer/payments/:id and the list', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);

    const one = (await authed(token).get(`${PAYMENTS}/${started.paymentId}`)).body.data.payment;
    const listed = (await authed(token).get(`${PAYMENTS}?orderId=${orderId}`)).body.data[0];

    expect(one.checkout).toEqual(started.checkout);
    expect(listed.checkout).toEqual(started.checkout);
  });

  it('the second initiate route returns the same checkout details', async () => {
    const { token, orderId } = await placedOrder();
    const res = await authed(token).post(`${ORDERS}/${orderId}/payment/initiate`).send({ method: 'UPI' });

    expect(res.status).toBe(200);
    expect(res.body.data.payment.checkout).toMatchObject({ keyId: KEY_ID, orderId: expect.stringMatching(/^order_/) });
  });

  it('never carries a secret, a signature, or the gateway internals the customer view leaves out', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);
    const read = await authed(token).get(`${PAYMENTS}/${started.paymentId}`);

    for (const body of [started, read.body.data.payment]) {
      const printed = JSON.stringify(body);
      expect(printed).not.toContain(KEY_SECRET);
      expect(printed).not.toContain(WEBHOOK_SECRET);
      expect(printed).not.toContain(Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64'));
    }
    const view = read.body.data.payment;
    expect(view).not.toHaveProperty('providerPaymentId');
    expect(view).not.toHaveProperty('providerOrderId');
    expect(view).not.toHaveProperty('idempotencyKey');
    expect(view).not.toHaveProperty('sellers');
  });

  it('a settled attempt has nothing left to open', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);
    const { orderId: rzpOrder } = started.checkout;
    const paid = gateway.pay(rzpOrder);
    await verify(token, started.paymentId, checkoutResponse(rzpOrder, paid.id));

    const view = (await authed(token).get(`${PAYMENTS}/${started.paymentId}`)).body.data.payment;
    expect(view.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(view.checkout).toBeNull();
  });

  it('the mock provider describes no checkout, and its flows are unchanged', async () => {
    env.provider = 'mock';
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);

    expect(started.provider).toBe('mock');
    expect(started.checkout).toBeNull();
    expect((await authed(token).get(`${PAYMENTS}/${started.paymentId}`)).body.data.payment.checkout).toBeNull();
    // Nothing was asked of Razorpay.
    expect(gateway.calls).toHaveLength(0);
  });
});

/* ========================================================================== *
 * B2 / B3 — a browser callback can confirm a capture and NOTHING else
 * ========================================================================== */

describe('B2/B3 — client verification is evidence, never a verdict', () => {
  it('a captured payment confirms the order and commits the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    const paid = gateway.pay(started.checkout.orderId);

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));

    expect(res.status).toBe(200);
    expect(res.body.data.verified).toBe(true);
    const payment = await Payment.findById(started.paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    // The pay_ id: what every later refund is issued against (B4).
    expect(payment.verification.reference).toBe(paid.id);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, reserved: 0 });
  });

  it('AUTHORIZED is not paid: nothing changes, the stock stays held', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    const held = gateway.pay(started.checkout.orderId, { status: 'authorized' });

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, held.id));

    expect(res.status).toBe(200);
    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('PAYMENT_NOT_CAPTURED');
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });

  it.each([
    ['times out', 'TIMEOUT'],
    ['answers 503', '503'],
  ])('the gateway %s after a valid signature: nothing changes', async (_label, mode) => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    const paid = gateway.pay(started.checkout.orderId);
    gateway.lookupsDown = mode;

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('PROVIDER_UNCONFIRMED');
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  }, 30_000);

  it('a FORGED signature is refused and changes nothing', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    const paid = gateway.pay(started.checkout.orderId);

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id, 'not-the-secret'));

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('SIGNATURE_MISMATCH');
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
    // Refused before the gateway was asked anything.
    expect(gateway.calls.filter((c) => c.path.startsWith('/payments/'))).toHaveLength(0);
  });

  it('another order\'s genuine signature is refused and changes nothing', async () => {
    const victim = await placedOrder();
    const cheap = await placedOrder({ quantity: 1 });
    const victimPay = await startPayment(victim.token, victim.orderId);
    const cheapPay = await startPayment(cheap.token, cheap.orderId);
    const cheapCapture = gateway.pay(cheapPay.checkout.orderId);
    const before = await snapshot(victimPay.paymentId, victim.orderId, victim.product._id);

    // A REAL signature — for the other order.
    const res = await verify(victim.token, victimPay.paymentId, checkoutResponse(cheapPay.checkout.orderId, cheapCapture.id));

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('ORDER_MISMATCH');
    expect(await snapshot(victimPay.paymentId, victim.orderId, victim.product._id)).toEqual(before);
  });

  it('a payment the gateway files under ANOTHER order is refused, even with our order id signed', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    // The gateway's record says this pay_ id belongs to a different order.
    const stray = gateway.pay('order_SOMEWHERE_ELSE');

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, stray.id));

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('ORDER_MISMATCH');
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });

  it.each([
    ['amount', { amount: 100 }],
    ['currency', { currency: 'USD' }],
  ])('a capture of the wrong %s is refused with 400 and changes nothing', async (_label, override) => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    const wrong = gateway.pay(started.checkout.orderId, override);

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, wrong.id));

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/does not match this order/i);
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });

  it('B3 — with no stored Razorpay order id, verification is refused: the client\'s order id is never used instead', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    // An attempt that never finished opening: no order id of ours to bind to.
    await Payment.updateOne({ _id: started.paymentId }, { $set: { providerOrderId: null } });
    const before = await snapshot(started.paymentId, orderId, product._id);
    // A perfectly genuine signature over the client's order id.
    const paid = gateway.pay(started.checkout.orderId);
    gateway.calls = [];

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));

    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.reason).toBe('NOT_INITIATED');
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
    expect(gateway.calls).toHaveLength(0);
  });

  it('B3 — a stored order id that is not a Razorpay order id is refused the same way', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);
    await Payment.updateOne({ _id: started.paymentId }, { $set: { providerOrderId: 'not-an-order' } });
    const paid = gateway.pay(started.checkout.orderId);

    const res = await verify(token, started.paymentId, checkoutResponse('not-an-order', paid.id));

    expect(res.body.data.reason).toBe('NOT_INITIATED');
    expect((await Payment.findById(started.paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('a duplicate verification commits the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3, stock: 10 });
    const started = await startPayment(token, orderId);
    const paid = gateway.pay(started.checkout.orderId);
    const evidence = checkoutResponse(started.checkout.orderId, paid.id);

    const [a, b] = await Promise.all([
      verify(token, started.paymentId, evidence),
      verify(token, started.paymentId, evidence),
    ]);
    const c = await verify(token, started.paymentId, evidence);

    for (const res of [a, b, c]) expect(res.body.data.verified).toBe(true);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 7, reserved: 0 });
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('one customer cannot verify another customer\'s attempt', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);
    const paid = gateway.pay(started.checkout.orderId);
    const intruder = await registerAndLogin();

    const res = await verify(intruder.token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));

    expect(res.status).toBe(404);
    expect((await Payment.findById(started.paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });
});

/* ========================================================================== *
 * B5 — the Razorpay status lookup (adapter)
 * ========================================================================== */

describe('B5 — getPaymentStatus asks about every payment on OUR order', () => {
  const record = (overrides = {}) => ({
    _id: '65f0c0ffee0c0ffee0c0ffe1',
    amount: 49_900,
    currency: 'INR',
    providerPaymentId: 'order_LOOK1',
    providerOrderId: 'order_LOOK1',
    ...overrides,
  });
  const seed = (items) => {
    gateway.orders.set('order_LOOK1', { id: 'order_LOOK1', amount: 49_900, currency: 'INR' });
    for (const item of items) gateway.pay(item.order ?? 'order_LOOK1', item);
  };

  it('a capture is PAID, with the gateway\'s own amount, currency and pay_ reference', async () => {
    seed([{ status: 'failed' }, { status: 'captured' }]);
    const answer = await razorpay.getPaymentStatus({ payment: record() });
    expect(answer).toMatchObject({ status: PROVIDER_OUTCOME.PAID, amount: 49_900, currency: 'INR', extraCaptures: [] });
    expect(answer.reference).toMatch(/^pay_/);
    // Asked with the order id we stored.
    expect(gateway.calls.at(-1)).toEqual({ method: 'GET', path: '/orders/order_LOOK1/payments' });
  });

  it('several captures: the EARLIEST settles it, the rest are reported, never applied', async () => {
    seed([{ status: 'captured' }, { status: 'captured' }]);
    const answer = await razorpay.getPaymentStatus({ payment: record() });
    const ids = [...gateway.payments.keys()];
    expect(answer.reference).toBe(ids[0]);
    expect(answer.extraCaptures).toEqual([ids[1]]);
  });

  it.each([
    ['authorized', [{ status: 'authorized' }]],
    ['a failed card, then one still processing', [{ status: 'failed' }, { status: 'created' }]],
    ['a state Razorpay adds later', [{ status: 'quantum' }]],
  ])('%s: PENDING and unresolved — money in flight is waited on', async (_label, items) => {
    seed(items);
    expect(await razorpay.getPaymentStatus({ payment: record() })).toEqual({
      status: PROVIDER_OUTCOME.PENDING,
      unresolved: true,
    });
  });

  it('every payment failed: FAILED, a terminal answer from the gateway itself', async () => {
    seed([{ status: 'failed' }, { status: 'failed' }]);
    expect(await razorpay.getPaymentStatus({ payment: record() })).toEqual({ status: PROVIDER_OUTCOME.FAILED });
  });

  it('nothing paid at all: plain PENDING — the attempt expires as it always has', async () => {
    seed([]);
    expect(await razorpay.getPaymentStatus({ payment: record() })).toEqual({ status: PROVIDER_OUTCOME.PENDING });
  });

  it('a payment Razorpay files under another order is not evidence about ours', async () => {
    gateway.orders.set('order_LOOK1', { id: 'order_LOOK1', amount: 49_900 });
    // A payment that names another order, smuggled into our order's list.
    const stray = gateway.pay('order_OTHER', { status: 'captured' });
    globalThis.fetch.mockImplementationOnce(async () =>
      jsonResponse(200, { entity: 'collection', count: 1, items: [stray] }),
    );
    expect(await razorpay.getPaymentStatus({ payment: record() })).toEqual({ status: PROVIDER_OUTCOME.PENDING });
  });

  it.each([
    ['a timeout', 'TIMEOUT'],
    ['a 503', '503'],
  ])('%s throws, which the sweep reads as UNKNOWN — never failed', async (_label, mode) => {
    seed([{ status: 'captured' }]);
    gateway.lookupsDown = mode;
    await expect(razorpay.getPaymentStatus({ payment: record() })).rejects.toThrow();
  }, 30_000);

  it('an unreadable answer throws rather than being read as anything', async () => {
    globalThis.fetch.mockImplementationOnce(async () => jsonResponse(200, { entity: 'collection' }));
    await expect(razorpay.getPaymentStatus({ payment: record() })).rejects.toThrow(/unreadable/);
  });

  it('refuses to look anything up without a Razorpay order id of ours', async () => {
    await expect(razorpay.getPaymentStatus({ payment: record({ providerOrderId: null }) })).rejects.toThrow();
    expect(gateway.calls).toHaveLength(0);
  });
});

/* ========================================================================== *
 * B5 / B6 — the expiry sweep and failed tries
 * ========================================================================== */

describe('B6 — a failed try inside Checkout does not fail the attempt', () => {
  it('several declined cards: recorded, de-duplicated, and the attempt stays open with its stock', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);

    const declinedA = gateway.pay(started.checkout.orderId, { status: 'failed', errorCode: 'BAD_REQUEST_ERROR', errorDescription: 'Card declined' });
    const declinedB = gateway.pay(started.checkout.orderId, { status: 'failed', errorDescription: 'Insufficient funds' });

    expect((await postWebhook('payment.failed', declinedA, 'evt_fail_a')).status).toBe(200);
    expect((await postWebhook('payment.failed', declinedB, 'evt_fail_b')).status).toBe(200);
    // A redelivery of the first: de-duplicated by the event id, as before.
    expect((await postWebhook('payment.failed', declinedA, 'evt_fail_a')).status).toBe(200);

    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
    const events = await PaymentEvent.find({ payment: started.paymentId }).lean();
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.outcome === 'ATTEMPT_FAILED_RECORDED' && e.processedAt)).toBe(true);
  });

  it('a declined card, then a successful payment, confirms the order once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    const declined = gateway.pay(started.checkout.orderId, { status: 'failed', errorDescription: 'Card declined' });
    await postWebhook('payment.failed', declined, 'evt_declined');
    const paid = gateway.pay(started.checkout.orderId);

    await postWebhook('payment.captured', paid, 'evt_captured');
    // The browser's success handler arrives too.
    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));

    expect(res.body.data.verified).toBe(true);
    const payment = await Payment.findById(started.paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.verification.reference).toBe(paid.id);
    expect(payment.statusHistory.map((h) => h.status)).not.toContain(PAYMENT_TXN_STATUS.FAILED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, reserved: 0 });
  });

  it('the browser verifying a DECLINED payment changes nothing either', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    const before = await snapshot(started.paymentId, orderId, product._id);
    const declined = gateway.pay(started.checkout.orderId, { status: 'failed', errorCode: 'GATEWAY_ERROR' });

    const res = await verify(token, started.paymentId, checkoutResponse(started.checkout.orderId, declined.id));

    expect(res.body.data.verified).toBe(false);
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });
});

describe('B5 — the expiry sweep, with Razorpay answering', () => {
  it('a capture made just as the attempt expired is applied, not expired', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    const paid = gateway.pay(started.checkout.orderId);
    await expireAttempt(started.paymentId);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept).toMatchObject({ captured: 1, expired: 0 });
    const payment = await Payment.findById(started.paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.verification.reference).toBe(paid.id);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8 });
  });

  it('money still in flight (authorized) is waited on — not expired, stock still held', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    gateway.pay(started.checkout.orderId, { status: 'authorized' });
    await expireAttempt(started.paymentId);
    const before = await snapshot(started.paymentId, orderId, product._id);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept).toMatchObject({ deferred: 1, expired: 0, captured: 0 });
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });

  it('…but not for ever: past the grace window it expires as before', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);
    gateway.pay(started.checkout.orderId, { status: 'authorized' });
    await expireAttempt(started.paymentId, 61);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept.expired).toBe(1);
    expect((await Payment.findById(started.paymentId)).failure.code).toBe('EXPIRED');
  });

  it('every card declined: expired, and the stock given back', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    gateway.pay(started.checkout.orderId, { status: 'failed' });
    gateway.pay(started.checkout.orderId, { status: 'failed' });
    await expireAttempt(started.paymentId);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept.expired).toBe(1);
    expect((await Payment.findById(started.paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(await bucketOf(product._id)).toMatchObject({ available: 10, reserved: 0 });
  });

  it('Razorpay unreachable: deferred, never failed', async () => {
    const { token, orderId, product } = await placedOrder();
    const started = await startPayment(token, orderId);
    await expireAttempt(started.paymentId);
    gateway.lookupsDown = '503';
    const before = await snapshot(started.paymentId, orderId, product._id);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept).toMatchObject({ deferred: 1, expired: 0 });
    expect(await snapshot(started.paymentId, orderId, product._id)).toEqual(before);
  });

  it('two captures on one order settle it ONCE and raise the extra for an operator', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 1, stock: 10 });
    const started = await startPayment(token, orderId);
    const first = gateway.pay(started.checkout.orderId);
    const second = gateway.pay(started.checkout.orderId);
    await expireAttempt(started.paymentId);

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });
    expect(swept.captured).toBe(1);
    const payment = await Payment.findById(started.paymentId);
    expect(payment.verification.reference).toBe(first.id);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 9 });

    // The extra capture's own webhook: recorded, never applied a second time.
    const res = await postWebhook('payment.captured', second, 'evt_extra_capture');
    expect(res.status).toBe(200);
    expect((await PaymentEvent.findOne({ eventId: 'evt_extra_capture' }).lean()).outcome).toBe('EXTRA_CAPTURE');
    expect((await Payment.findById(started.paymentId)).verification.reference).toBe(first.id);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 9 });
  });
});

/* ========================================================================== *
 * Webhooks — duplicate, late capture, surplus
 * ========================================================================== */

describe('webhooks through the one lifecycle', () => {
  it('the same captured event delivered twice commits the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    const paid = gateway.pay(started.checkout.orderId);

    await postWebhook('payment.captured', paid, 'evt_dup');
    const again = await postWebhook('payment.captured', paid, 'evt_dup');

    expect(again.status).toBe(200);
    expect(await PaymentEvent.countDocuments({ eventId: 'evt_dup' })).toBe(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, reserved: 0 });
  });

  it('a webhook before the browser, or the browser before the webhook: settled once either way', async () => {
    const a = await placedOrder({ quantity: 1, stock: 10 });
    const aPay = await startPayment(a.token, a.orderId);
    const aCap = gateway.pay(aPay.checkout.orderId);
    await postWebhook('payment.captured', aCap, 'evt_first');
    await verify(a.token, aPay.paymentId, checkoutResponse(aPay.checkout.orderId, aCap.id));

    const b = await placedOrder({ quantity: 1, stock: 10 });
    const bPay = await startPayment(b.token, b.orderId);
    const bCap = gateway.pay(bPay.checkout.orderId);
    await verify(b.token, bPay.paymentId, checkoutResponse(bPay.checkout.orderId, bCap.id));
    await postWebhook('payment.captured', bCap, 'evt_second');

    for (const ctx of [a, b]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await bucketOf(ctx.product._id)).toMatchObject({ onHand: 9, reserved: 0 });
      // eslint-disable-next-line no-await-in-loop
      expect((await Order.findById(ctx.orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    }
  });

  it('LATE CAPTURE: an attempt the sweep expired is still settled by a capture that arrives later', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const started = await startPayment(token, orderId);
    await expireAttempt(started.paymentId);
    expect((await paymentService.expireStaleAttempts({ limit: 10 })).expired).toBe(1);
    expect((await Payment.findById(started.paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);

    const paid = gateway.pay(started.checkout.orderId);
    await postWebhook('payment.captured', paid, 'evt_late');

    const payment = await Payment.findById(started.paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.statusHistory.map((h) => h.status)).toEqual(
      expect.arrayContaining([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.PAID]),
    );
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8 });
  });

  it('SURPLUS: a late capture for an order another attempt already paid is refunded once, against its pay_ id', async () => {
    const { token, orderId } = await placedOrder({ quantity: 1, stock: 10 });
    const first = await startPayment(token, orderId);
    await expireAttempt(first.paymentId);
    await paymentService.expireStaleAttempts({ limit: 10 });

    const second = await startPayment(token, orderId);
    const secondCap = gateway.pay(second.checkout.orderId);
    await verify(token, second.paymentId, checkoutResponse(second.checkout.orderId, secondCap.id));
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);

    const lateCap = gateway.pay(first.checkout.orderId);
    await postWebhook('payment.captured', lateCap, 'evt_surplus_a');
    // Delivered again, under a new event id: still one refund.
    await postWebhook('payment.captured', lateCap, 'evt_surplus_b');

    const surplus = await Payment.findById(first.paymentId);
    expect(surplus.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(surplus.refunds).toHaveLength(1);
    expect(gateway.refundCalls).toEqual([
      { paymentId: lateCap.id, key: razorpayRefundKey(`payment:${first.paymentId}:surplus-capture`), amount: surplus.amount },
    ]);
    // The order stays paid by the other attempt.
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('STOCK SHORTFALL: a late capture whose stock sold out cancels the order and refunds against the pay_ id', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const started = await startPayment(first.token, first.orderId);
    await expireAttempt(started.paymentId);
    await paymentService.expireStaleAttempts({ limit: 10 });
    // Another buyer takes the last unit meanwhile.
    await placedOrder({ quantity: 1, product });

    const lateCap = gateway.pay(started.checkout.orderId);
    await postWebhook('payment.captured', lateCap, 'evt_shortfall');

    const order = await Order.findById(first.orderId);
    expect(order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(gateway.refundCalls).toEqual([
      { paymentId: lateCap.id, key: razorpayRefundKey(`order:${first.orderId}:stock-shortfall`), amount: (await Payment.findById(started.paymentId)).amount },
    ]);
  });
});

/* ========================================================================== *
 * B4 — refunds against the real payment reference
 * ========================================================================== */

describe('B4 — refunds go to the pay_ id, idempotently', () => {
  async function paidAttempt() {
    const ctx = await placedOrder({ quantity: 1, stock: 10 });
    const started = await startPayment(ctx.token, ctx.orderId);
    const paid = gateway.pay(started.checkout.orderId);
    await verify(ctx.token, started.paymentId, checkoutResponse(started.checkout.orderId, paid.id));
    return { ...ctx, paymentId: started.paymentId, paid };
  }

  it('an admin refund calls /payments/{pay_}/refund with the right amount and key', async () => {
    const { paymentId, paid } = await paidAttempt();
    const token = await adminToken();
    const payment = await Payment.findById(paymentId);

    const res = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: 1000, reason: 'Partial goodwill', idempotencyKey: 'admin-refund-key-1' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(gateway.refundCalls).toEqual([{ paymentId: paid.id, key: razorpayRefundKey('admin-refund-key-1'), amount: 1000 }]);
    // Never the order id.
    expect(gateway.calls.some((c) => c.path.includes(payment.providerOrderId) && c.path.endsWith('/refund'))).toBe(false);
    expect((await Payment.findById(paymentId)).refundedAmount).toBe(1000);
  });

  it('the same refund request twice reaches the gateway once', async () => {
    const { paymentId } = await paidAttempt();
    const token = await adminToken();
    const send = () => authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ reason: 'Returned', idempotencyKey: 'admin-refund-key-dup' });

    expect((await send()).status).toBe(200);
    const again = await send();

    expect(again.status).toBe(200);
    expect(gateway.refundCalls).toHaveLength(1);
    const payment = await Payment.findById(paymentId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });
});

/* ========================================================================== *
 * B7 — failure shape, and nothing sensitive in it
 * ========================================================================== */

describe('B7 — failures are { code, message } and carry nothing sensitive', () => {
  it('normalizeFailure turns every provider shape into { code, message }', () => {
    expect(normalizeFailure('Card declined', 'DECLINED')).toEqual({ code: 'DECLINED', message: 'Card declined' });
    expect(normalizeFailure({ code: 'bad_request_error', message: 'x' })).toEqual({ code: 'BAD_REQUEST_ERROR', message: 'x' });
    expect(normalizeFailure({ code: 'not a code!', message: 'y' }, 'FAILED')).toEqual({ code: 'FAILED', message: 'y' });
    expect(normalizeFailure(null)).toBeNull();
    expect(normalizeFailure('z'.repeat(1000)).message).toHaveLength(300);
  });

  it('a gateway echoing our secrets in an error never carries them into the response', async () => {
    const { token, orderId } = await placedOrder();
    globalThis.fetch.mockImplementationOnce(async () =>
      jsonResponse(400, { error: { description: `bad key ${KEY_SECRET} and ${WEBHOOK_SECRET}` } }),
    );

    const res = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });

    expect(res.status).toBe(503);
    const printed = JSON.stringify(res.body);
    expect(printed).not.toContain(KEY_SECRET);
    expect(printed).not.toContain(WEBHOOK_SECRET);
    // The attempt was closed and its stock released, as before.
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.FAILED);
  });

  it('a plain-string failure reaching the lifecycle is stored as { code, message }, not lost', async () => {
    const { token, orderId } = await placedOrder();
    const started = await startPayment(token, orderId);

    // What a provider used to hand over: a bare string.
    await paymentService.applyOutcome({
      paymentId: started.paymentId,
      outcome: PROVIDER_OUTCOME.FAILED,
      failure: 'Card declined by the issuing bank',
      source: 'WEBHOOK',
    });

    const failure = (await Payment.findById(started.paymentId)).failure;
    expect(failure.code).toBe('FAILED');
    expect(failure.message).toBe('Card declined by the issuing bank');
  });
});

/* ========================================================================== *
 * COD — untouched by any of this
 * ========================================================================== */

describe('COD regression', () => {
  // Switched on exactly as cashOnDelivery.api.test.js does.
  beforeEach(async () => {
    platformSettingsService.invalidate();
    const admin = await adminToken();
    const res = await authed(admin).patch('/api/v1/admin/settings').send({ cod: { enabled: true, maxOrderAmount: null } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('cash on delivery still confirms with no gateway call and no checkout', async () => {
    const { token, orderId } = await placedOrder();

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`).send({});

    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    const payment = await Payment.findOne({ order: orderId });
    expect(payment.method).toBe('COD');
    const view = (await authed(token).get(`${PAYMENTS}/${payment._id}`)).body.data.payment;
    expect(view.checkout).toBeNull();
    expect(gateway.calls).toHaveLength(0);
  });

  it('a COD attempt cannot be verified online', async () => {
    const { token, orderId } = await placedOrder();
    await authed(token).post(`${ORDERS}/${orderId}/cod`).send({});
    const payment = await Payment.findOne({ order: orderId });

    const res = await verify(token, payment._id.toString(), checkoutResponse('order_X', 'pay_X'));
    expect(res.status).toBe(409);
  });
});
