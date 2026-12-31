import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';

/**
 * The annual platform fee on CASHFREE: Vendor → Cashfree → VTECH's own account.
 *
 *   - the order is `vt_pf_<paymentId>`, for the server's ₹5,000, with NO
 *     `order_splits` — the fee is never split to anyone
 *   - `notify_url` points at the fee webhook when PUBLIC_API_URL is set
 *   - a fee event arriving at the ORDER webhook is forwarded, not lost, and
 *     touches no order
 *   - verify asks Cashfree; refunds carry NO `refund_splits`
 *
 * Cashfree is a fake on `fetch`, as in `easySplitCheckout.api.test.js`.
 */

const env = vi.hoisted(() => ({ provider: 'cashfree', publicApiUrl: 'https://api.example.test' }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    ...actual,
    default: {
      ...actual.default,
      get PAYMENT_PROVIDER() {
        return env.provider;
      },
      get publicApiUrl() {
        return env.publicApiUrl;
      },
    },
  };
});

/* eslint-disable import/first */
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { PAYMENT_TXN_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_TERMS_VERSION } from '../../src/constants/sellerTerms.js';
import User from '../../src/models/User.js';
import Payment from '../../src/models/Payment.js';
import PaymentGroup from '../../src/models/PaymentGroup.js';
import Order from '../../src/models/Order.js';
import VendorPlatformFee from '../../src/models/VendorPlatformFee.js';
import PlatformFeePayment from '../../src/models/PlatformFeePayment.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';
import cashfreeProvider from '../../src/services/payment/providers/cashfree.provider.js';
import platformFeeService from '../../src/services/platformFee.service.js';
/* eslint-enable import/first */

const FEE = '/api/v1/vendor/platform-fee';
const ORDER_WEBHOOK = '/api/v1/payments/webhook/cashfree';
const FEE_WEBHOOK = '/api/v1/vendor-fees/payments/webhook/cashfree';
const API_BASE = 'https://sandbox.cashfree.com/pg';
const TEST_SECRET = 'cashfree-test-client-secret';
const AMOUNT = 500_000;

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const gateway = {
  orders: new Map(),
  payments: new Map(),
  createBodies: [],
  refundBodies: [],
  reset() {
    this.orders.clear();
    this.payments.clear();
    this.createBodies = [];
    this.refundBodies = [];
  },
  pay(orderId) {
    const order = this.orders.get(orderId);
    this.payments.set(orderId, [
      { cf_payment_id: 5_500_001, order_id: orderId, payment_status: 'SUCCESS', payment_amount: order.order_amount, payment_currency: 'INR' },
    ]);
  },
};

let realFetch;
async function fakeCashfree(url, options = {}) {
  const href = String(url);
  if (!href.startsWith(API_BASE)) return realFetch(url, options);
  const method = (options.method ?? 'GET').toUpperCase();
  const path = href.slice(API_BASE.length);

  if (method === 'POST' && path === '/orders') {
    const body = JSON.parse(options.body);
    gateway.createBodies.push(body);
    gateway.orders.set(body.order_id, body);
    return json(200, {
      order_id: body.order_id,
      order_amount: body.order_amount,
      order_currency: body.order_currency,
      order_status: 'ACTIVE',
      payment_session_id: `session_${body.order_id}`,
    });
  }
  let match = path.match(/^\/orders\/([^/]+)\/payments$/);
  if (method === 'GET' && match) return json(200, gateway.payments.get(decodeURIComponent(match[1])) ?? []);
  match = path.match(/^\/orders\/([^/]+)\/refunds$/);
  if (method === 'POST' && match) {
    const body = JSON.parse(options.body);
    gateway.refundBodies.push(body);
    return json(200, { refund_id: body.refund_id, cf_refund_id: `cf_${body.refund_id}`, refund_amount: body.refund_amount, refund_status: 'SUCCESS' });
  }
  return json(404, { message: `fake cashfree has no ${method} ${path}` });
}

function cashfreeWebhook(path, orderId, rupees = AMOUNT / 100) {
  const raw = JSON.stringify({
    type: 'PAYMENT_SUCCESS_WEBHOOK',
    data: {
      order: { order_id: orderId, order_amount: rupees },
      payment: { cf_payment_id: 88_000_001, payment_status: 'SUCCESS', payment_amount: rupees, payment_currency: 'INR' },
    },
  });
  const ts = String(Date.now());
  const signature = crypto.createHmac('sha256', TEST_SECRET).update(`${ts}${raw}`).digest('base64');
  return api()
    .post(path)
    .set('Content-Type', 'application/json')
    .set('x-webhook-timestamp', ts)
    .set('x-webhook-signature', signature)
    .send(raw);
}

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount({ phone = '9876543210' } = {}) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, businessPhone: null });
  await User.updateOne({ _id: account.user.id }, { $set: { phone } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken, seller };
}

const pay = (vendor) =>
  authed(vendor.token).post(`${FEE}/payments`).send({ acceptTerms: true, termsVersion: SELLER_TERMS_VERSION });

let admin;

beforeEach(async () => {
  env.provider = 'cashfree';
  env.publicApiUrl = 'https://api.example.test';
  gateway.reset();
  realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeCashfree);
  platformSettingsService.invalidate();
  sellerVisibilityService.invalidate();
  await Promise.all([VendorPlatformFee.init(), PlatformFeePayment.init()]);
  admin = await adminAccount();
  const on = await authed(admin.token).patch('/api/v1/admin/features/vendorPlatformFee').send({ enabled: true });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  platformSettingsService.invalidate();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the Cashfree order for the fee', () => {
  it('is vt_pf_<id> for ₹5,000 from the settings, with NO order_splits, a notify_url and the fee return path', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    expect(gateway.createBodies).toHaveLength(1);
    const body = gateway.createBodies[0];
    const payment = await PlatformFeePayment.findById(res.body.data.payment.id);
    expect(body.order_id).toBe(`vt_pf_${payment._id}`);
    expect(body.order_amount).toBe(5000);
    expect(body).not.toHaveProperty('order_splits');
    expect(body.order_meta.return_url).toMatch(/\/vendor\/platform-fee$/);
    expect(body.order_meta.notify_url).toBe('https://api.example.test/api/v1/vendor-fees/payments/webhook/cashfree');
    expect(body.order_tags).toEqual({ paymentId: String(payment._id), purpose: 'PLATFORM_FEE' });
    expect(body.customer_details.customer_phone).toBe('9876543210');
    expect(body.order_note).toBe('Annual platform fee');

    // The browser gets a Cashfree checkout, and nothing about splits.
    expect(res.body.data.checkout).toMatchObject({
      gateway: 'cashfree',
      paymentSessionId: `session_vt_pf_${payment._id}`,
      orderId: `vt_pf_${payment._id}`,
      amount: AMOUNT,
      description: 'Annual platform fee',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/split/i);
  });

  it('without PUBLIC_API_URL, no notify_url is sent (the order webhook forwards instead)', async () => {
    env.publicApiUrl = null;
    const vendor = await sellerAccount();
    expect((await pay(vendor)).status).toBe(201);
    expect(gateway.createBodies[0].order_meta).not.toHaveProperty('notify_url');
  });

  it('without a phone number the attempt is closed and the vendor told why', async () => {
    const vendor = await sellerAccount({ phone: null });
    const res = await pay(vendor);
    expect(res.status).toBe(400);
    const attempt = await PlatformFeePayment.findOne({ seller: vendor.seller._id });
    expect(attempt.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(attempt.failure.code).toBe('NOT_OPENED');
  });

  it('the adapter itself refuses splits on a platform fee order', async () => {
    await expect(
      cashfreeProvider.createPayment({
        payment: { _id: 'a'.repeat(24), amount: AMOUNT, currency: 'INR' },
        order: { purpose: 'PLATFORM_FEE' },
        customer: { _id: 'b'.repeat(24), phone: '9876543210' },
        splits: [{ vendorId: 'vtv_x', amount: AMOUNT }],
      }),
    ).rejects.toThrow(/must not carry splits/);
    expect(gateway.createBodies).toHaveLength(0);
  });
});

/** One declined try inside Cashfree's checkout, as Cashfree reports it. */
function cashfreeFailedTry(path, orderId, cfPaymentId = 88_000_002) {
  const raw = JSON.stringify({
    type: 'PAYMENT_FAILED_WEBHOOK',
    data: {
      order: { order_id: orderId, order_amount: AMOUNT / 100 },
      payment: { cf_payment_id: cfPaymentId, payment_status: 'FAILED', payment_amount: AMOUNT / 100, payment_currency: 'INR', payment_message: 'UPI request declined' },
    },
  });
  const ts = String(Date.now());
  const signature = crypto.createHmac('sha256', TEST_SECRET).update(`${ts}${raw}`).digest('base64');
  return api()
    .post(path)
    .set('Content-Type', 'application/json')
    .set('x-webhook-timestamp', ts)
    .set('x-webhook-signature', signature)
    .send(raw);
}

describe('capture', () => {
  it('a fee event delivered to the ORDER webhook is forwarded and pays the fee; no order record is touched', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    const orderId = res.body.data.checkout.orderId;

    const hook = await cashfreeWebhook(ORDER_WEBHOOK, orderId);
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);

    const payment = await PlatformFeePayment.findById(res.body.data.payment.id);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough).not.toBeNull();
    expect(await Payment.countDocuments({})).toBe(0);
    expect(await PaymentGroup.countDocuments({})).toBe(0);
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('the fee webhook (notify_url) pays it too, and a replay through the other path settles nothing twice', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    const orderId = res.body.data.checkout.orderId;
    expect((await cashfreeWebhook(FEE_WEBHOOK, orderId)).status).toBe(200);
    const once = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    await cashfreeWebhook(ORDER_WEBHOOK, orderId);
    const twice = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    expect(twice.paidThrough.toISOString()).toBe(once.paidThrough.toISOString());
    expect(twice.history).toHaveLength(1);
  });

  it('a Cashfree event for less than the fee fails the attempt', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    await cashfreeWebhook(FEE_WEBHOOK, res.body.data.checkout.orderId, 1);
    const payment = await PlatformFeePayment.findById(res.body.data.payment.id);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(payment.failure.code).toBe('AMOUNT_MISMATCH');
  });

  it('verify asks Cashfree, and only its answer pays the fee', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    const { id } = res.body.data.payment;
    const orderId = res.body.data.checkout.orderId;

    const early = await authed(vendor.token).post(`${FEE}/payments/${id}/verify`).send({ providerPayload: { order_id: orderId } });
    expect(early.status).toBe(200);
    expect(early.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);

    gateway.pay(orderId);
    const done = await authed(vendor.token).post(`${FEE}/payments/${id}/verify`).send({ providerPayload: { order_id: orderId } });
    expect(done.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(done.body.data.fee.state).toBe('ACTIVE');
  });

  it('an admin refund goes to Cashfree for the full fee with NO refund_splits', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    await cashfreeWebhook(FEE_WEBHOOK, res.body.data.checkout.orderId);
    const refund = await authed(admin.token)
      .post(`/api/v1/admin/platform-fee/payments/${res.body.data.payment.id}/refund`)
      .send({ reason: 'Requested by seller' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(200);
    expect(gateway.refundBodies).toHaveLength(1);
    expect(gateway.refundBodies[0].refund_amount).toBe(5000);
    expect(gateway.refundBodies[0]).not.toHaveProperty('refund_splits');
  });
});

describe('one failed try inside Cashfree checkout (attemptOnly)', () => {
  it('keeps the attempt open, and the capture that follows pays the fee (both webhook paths)', async () => {
    for (const path of [FEE_WEBHOOK, ORDER_WEBHOOK]) {
      // eslint-disable-next-line no-await-in-loop
      const vendor = await sellerAccount();
      // eslint-disable-next-line no-await-in-loop
      const res = await pay(vendor);
      const { id } = res.body.data.payment;
      const orderId = res.body.data.checkout.orderId;
      // eslint-disable-next-line no-await-in-loop
      const before = (await PlatformFeePayment.findById(id)).status;

      // eslint-disable-next-line no-await-in-loop
      const declined = await cashfreeFailedTry(path, orderId);
      expect(declined.status, JSON.stringify(declined.body)).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      const open = await PlatformFeePayment.findById(id);
      expect(open.status, path).toBe(before);
      expect([PAYMENT_TXN_STATUS.INITIATED, PAYMENT_TXN_STATUS.PENDING]).toContain(open.status);

      // eslint-disable-next-line no-await-in-loop
      expect((await cashfreeWebhook(path, orderId)).status).toBe(200);
      // eslint-disable-next-line no-await-in-loop
      const paid = await PlatformFeePayment.findById(id);
      expect(paid.status, path).toBe(PAYMENT_TXN_STATUS.PAID);
      expect(paid.duplicateCapture).toBe(false);
      // eslint-disable-next-line no-await-in-loop
      expect((await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough).not.toBeNull();
    }
    // The fee path never touched an order record.
    expect(await Payment.countDocuments({})).toBe(0);
  });

  it('a failed try, then a capture whose webhook is lost: the vendor’s verify recovers it', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    const { id } = res.body.data.payment;
    const orderId = res.body.data.checkout.orderId;
    await cashfreeFailedTry(FEE_WEBHOOK, orderId);

    gateway.pay(orderId); // captured at Cashfree; the PAID webhook never arrives
    const done = await authed(vendor.token).post(`${FEE}/payments/${id}/verify`).send({ providerPayload: { order_id: orderId } });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(done.body.data.fee.state).toBe('ACTIVE');
  });

  it('an attempt already CLOSED as failed, captured at the gateway: verify and the sweep both recover it', async () => {
    // verify
    const viaVerify = await sellerAccount();
    const first = await pay(viaVerify);
    await platformFeeService.applyOutcome({ paymentId: first.body.data.payment.id, outcome: 'FAILED', source: 'SYSTEM' });
    gateway.pay(first.body.data.checkout.orderId);
    const verified = await authed(viaVerify.token)
      .post(`${FEE}/payments/${first.body.data.payment.id}/verify`)
      .send({ providerPayload: { order_id: first.body.data.checkout.orderId } });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);

    // sweep
    const viaSweep = await sellerAccount();
    const second = await pay(viaSweep);
    const { id } = second.body.data.payment;
    await platformFeeService.applyOutcome({ paymentId: id, outcome: 'FAILED', source: 'SYSTEM' });
    gateway.pay(second.body.data.checkout.orderId);

    // Too soon after closing: money may still be in flight, so not asked yet.
    expect(await platformFeeService.recheckClosedAttempts({})).toMatchObject({ examined: 0 });

    const closedAt = new Date(Date.now() - 45 * 60 * 1000);
    await PlatformFeePayment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { updatedAt: closedAt } });
    expect(await platformFeeService.recheckClosedAttempts({})).toMatchObject({ examined: 1, captured: 1 });
    const recovered = await PlatformFeePayment.findById(id);
    expect(recovered.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(recovered.periodFrom).not.toBeNull();
    expect((await VendorPlatformFee.findOne({ seller: viaSweep.seller._id })).paidThrough).not.toBeNull();
  });

  it('the sweep asks about a closed attempt ONCE, and never about an amount mismatch', async () => {
    const vendor = await sellerAccount();
    const res = await pay(vendor);
    const { id } = res.body.data.payment;
    await platformFeeService.applyOutcome({ paymentId: id, outcome: 'FAILED', source: 'SYSTEM' });
    const old = new Date(Date.now() - 45 * 60 * 1000);
    await PlatformFeePayment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { updatedAt: old } });
    expect(await platformFeeService.recheckClosedAttempts({})).toMatchObject({ examined: 1, captured: 0 });
    expect((await PlatformFeePayment.findById(id)).lateCheckedAt).not.toBeNull();
    await PlatformFeePayment.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { updatedAt: old } });
    expect(await platformFeeService.recheckClosedAttempts({})).toMatchObject({ examined: 0 });

    const mismatch = await sellerAccount();
    const short = await pay(mismatch);
    await cashfreeWebhook(FEE_WEBHOOK, short.body.data.checkout.orderId, 1);
    expect((await PlatformFeePayment.findById(short.body.data.payment.id)).failure.code).toBe('AMOUNT_MISMATCH');
    await PlatformFeePayment.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(short.body.data.payment.id) },
      { $set: { updatedAt: old } },
    );
    expect(await platformFeeService.recheckClosedAttempts({})).toMatchObject({ examined: 0 });
  });
});
