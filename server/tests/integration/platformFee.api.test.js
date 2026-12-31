import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { PAYMENT_TXN_STATUS, SELLER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_TERMS_VERSION } from '../../src/constants/sellerTerms.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import VendorPlatformFee from '../../src/models/VendorPlatformFee.js';
import PlatformFeePayment from '../../src/models/PlatformFeePayment.js';
import Notification from '../../src/models/Notification.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import GatewaySettlement from '../../src/models/GatewaySettlement.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import Commission from '../../src/models/Commission.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import sellerVisibilityService from '../../src/services/sellerVisibility.service.js';
import platformFeeService, { DUPLICATE_REFUND_MAX_ATTEMPTS } from '../../src/services/platformFee.service.js';
import paymentService from '../../src/services/payment.service.js';
import { registerDomainSubscribers } from '../../src/domain/subscribers.js';
import { signWebhookBody, __resetMockGateway, __setMockRefundBehaviour } from '../../src/services/payment/providers/mock.provider.js';

/**
 * The annual vendor platform fee, end to end through the API, on the mock
 * gateway. The Cashfree specifics (no splits, `vt_pf_`, notify URL, the order
 * webhook forwarding) are in `platformFeeCashfree.api.test.js`.
 *
 * Assertions read the DATABASE after the fact.
 */

const FEE = '/api/v1/vendor/platform-fee';
const ADMIN = '/api/v1/admin/platform-fee';
const WEBHOOK = '/api/v1/vendor-fees/payments/webhook/mock';
const DAY = 86_400_000;
const AMOUNT = 500_000; // ₹5,000

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  // A fresh token, now that the account holds the vendor role.
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken, seller };
}

async function switchFee(admin, enabled) {
  const res = await authed(admin.token).patch('/api/v1/admin/features/vendorPlatformFee').send({ enabled });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  platformSettingsService.invalidate();
  sellerVisibilityService.invalidate();
}

/** Put a seller's paid-through date relative to now. */
async function paidThrough(seller, offsetMs) {
  await VendorPlatformFee.updateOne(
    { seller: seller._id },
    { $set: { paidThrough: new Date(Date.now() + offsetMs) } },
    { upsert: true },
  );
  sellerVisibilityService.invalidate();
}

const lapse = (seller) => paidThrough(seller, -11 * DAY);

function webhook({ providerPaymentId, status, amount = AMOUNT, path = WEBHOOK }) {
  const raw = JSON.stringify({
    id: `evt_${Math.random().toString(16).slice(2)}`,
    type: 'payment.update',
    paymentId: providerPaymentId,
    status,
    amount,
    currency: 'INR',
    reference: 'fee-ref',
  });
  return api().post(path).set('x-mock-signature', signWebhookBody(raw)).type('json').send(raw);
}

async function startPayment(account) {
  const res = await authed(account.token)
    .post(`${FEE}/payments`)
    .send({ acceptTerms: true, termsVersion: SELLER_TERMS_VERSION });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { res, payment: await PlatformFeePayment.findById(res.body.data.payment.id) };
}

let admin;

beforeEach(async () => {
  platformSettingsService.invalidate();
  sellerVisibilityService.invalidate();
  __resetMockGateway();
  await Promise.all([VendorPlatformFee.init(), PlatformFeePayment.init()]);
  admin = await adminAccount();
});

/* ========================================================================== */

describe('the switch is OFF by default and changes nothing', () => {
  it('reports NOT_REQUIRED, refuses payment, and blocks no selling route', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);

    const overview = await authed(vendor.token).get(FEE);
    expect(overview.status).toBe(200);
    expect(overview.body.data.fee).toMatchObject({ enabled: false, state: 'NOT_REQUIRED', sellable: true });

    const pay = await authed(vendor.token).post(`${FEE}/payments`).send({ acceptTerms: true, termsVersion: SELLER_TERMS_VERSION });
    expect(pay.status).toBe(409);

    // Reaches validation (422), not the fee guard (403).
    const product = await authed(vendor.token).post('/api/v1/vendor/products').send({});
    expect(product.status).not.toBe(403);
    expect(await sellerVisibilityService.isSellerSellable(vendor.seller._id)).toBe(true);
  });
});

describe('paying the fee (switch on)', () => {
  beforeEach(async () => switchFee(admin, true));

  it('the amount is ₹5,000 from the server settings, never from the request', async () => {
    const vendor = await sellerAccount();
    const sneaky = await authed(vendor.token)
      .post(`${FEE}/payments`)
      .send({ acceptTerms: true, termsVersion: SELLER_TERMS_VERSION, amount: 1 });
    expect(sneaky.status).toBe(422);

    const { payment } = await startPayment(vendor);
    expect(payment.amount).toBe(AMOUNT);
    expect(payment.periodMonths).toBe(12);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);

    await authed(admin.token).patch(`${ADMIN}/settings`).send({ annualAmount: 600_000 });
    const other = await sellerAccount();
    const second = await startPayment(other);
    expect(second.payment.amount).toBe(600_000);
  });

  it('requires accepting the CURRENT Seller Terms version', async () => {
    const vendor = await sellerAccount();
    const old = await authed(vendor.token).post(`${FEE}/payments`).send({ acceptTerms: true, termsVersion: '2020-01-01' });
    expect(old.status).toBe(400);
    expect(old.body.error?.code ?? old.body.code).toBe('SELLER_TERMS_NOT_ACCEPTED');
  });

  it('a second press reuses the open attempt instead of opening another', async () => {
    const vendor = await sellerAccount();
    const first = await startPayment(vendor);
    const again = await startPayment(vendor);
    expect(again.res.body.data.reused).toBe(true);
    expect(again.payment.id).toBe(first.payment.id);
    expect(await PlatformFeePayment.countDocuments({ seller: vendor.seller._id })).toBe(1);
  });

  it('a signed webhook marks it PAID, extends paidThrough 12 months, records history, terms, audit and a notice', async () => {
    registerDomainSubscribers();
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    const before = Date.now();

    const res = await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });
    expect(res.status).toBe(200);
    expect(res.body.data.processed).toBe(true);

    const paidPayment = await PlatformFeePayment.findById(payment._id);
    expect(paidPayment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(paidPayment.periodFrom.getTime()).toBeGreaterThanOrEqual(before - 1000);

    const account = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    expect(account.paidThrough.toISOString()).toBe(paidPayment.periodTo.toISOString());
    const months =
      (paidPayment.periodTo.getUTCFullYear() - paidPayment.periodFrom.getUTCFullYear()) * 12 +
      (paidPayment.periodTo.getUTCMonth() - paidPayment.periodFrom.getUTCMonth());
    expect(months).toBe(12);
    expect(account.history.map((entry) => entry.kind)).toEqual(['PAID']);

    const seller = await SellerProfile.findById(vendor.seller._id);
    expect(seller.sellerTermsAcceptance.version).toBe(SELLER_TERMS_VERSION);
    expect(seller.status).toBe(SELLER_STATUS.APPROVED);

    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PLATFORM_FEE_PAID, resourceId: payment._id })).toBe(1);
    expect(await Notification.countDocuments({ type: 'PLATFORM_FEE_PAID' })).toBe(1);
  });

  it('the fee is never a vendor earning, a settlement, a payout or a commission', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });
    expect(await GatewaySettlement.countDocuments({})).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ seller: vendor.seller._id })).toBe(0);
    expect(await Commission.countDocuments({})).toBe(0);
  });

  it('a replayed webhook settles once', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });
    const first = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    const replay = await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });
    expect(replay.status).toBe(200);
    expect(replay.body.data.processed).toBe(false);
    const after = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    expect(after.paidThrough.toISOString()).toBe(first.paidThrough.toISOString());
    expect(after.history).toHaveLength(1);
  });

  it('an unsigned or forged webhook changes nothing', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    const raw = JSON.stringify({ id: 'evt_x', paymentId: payment.providerPaymentId, status: 'PAID', amount: AMOUNT });
    const forged = await api().post(WEBHOOK).set('x-mock-signature', 'sha256=bad').type('json').send(raw);
    expect(forged.status).toBe(401);
    expect((await PlatformFeePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('a webhook for the wrong amount fails the attempt rather than paying it', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID', amount: 100 });
    const failed = await PlatformFeePayment.findById(payment._id);
    expect(failed.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(failed.failure.code).toBe('AMOUNT_MISMATCH');
    expect(await VendorPlatformFee.findOne({ seller: vendor.seller._id, paidThrough: { $ne: null } })).toBeNull();
  });

  it('verify from the browser: an unsigned mock result proves nothing and changes nothing', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    const res = await authed(vendor.token).post(`${FEE}/payments/${payment._id}/verify`).send({ providerPayload: { status: 'PAID' } });
    expect(res.status).toBe(200);
    expect(res.body.data.changed).toBe(false);
    expect((await PlatformFeePayment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it("a vendor cannot read or verify another seller's payment (404)", async () => {
    const owner = await sellerAccount();
    const other = await sellerAccount();
    const { payment } = await startPayment(owner);
    expect((await authed(other.token).get(`${FEE}/payments/${payment._id}`)).status).toBe(404);
    expect((await authed(other.token).post(`${FEE}/payments/${payment._id}/verify`).send({})).status).toBe(404);
  });

  it('early renewal extends from paidThrough, so no paid day is lost', async () => {
    const vendor = await sellerAccount();
    await paidThrough(vendor.seller, 20 * DAY); // inside the 30-day window
    const before = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });
    const paidPayment = await PlatformFeePayment.findById(payment._id);
    expect(paidPayment.periodFrom.toISOString()).toBe(before.paidThrough.toISOString());
  });

  it('paying is closed while paid ahead beyond the renewal window', async () => {
    const vendor = await sellerAccount();
    await paidThrough(vendor.seller, 200 * DAY);
    const res = await authed(vendor.token).post(`${FEE}/payments`).send({ acceptTerms: true, termsVersion: SELLER_TERMS_VERSION });
    expect(res.status).toBe(409);
  });

  it('a capture for a period already paid (a late capture) is recorded as a duplicate and refunded in full', async () => {
    const vendor = await sellerAccount();
    const first = await startPayment(vendor);
    // The attempt is closed (e.g. expired by the sweep) …
    await platformFeeService.applyOutcome({ paymentId: first.payment._id, outcome: 'FAILED', source: 'SYSTEM' });
    // … a second attempt pays …
    const second = await startPayment(vendor);
    await webhook({ providerPaymentId: second.payment.providerPaymentId, status: 'PAID' });
    const paidThroughAfterSecond = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough;
    // … and then the first is captured late.
    const late = await webhook({ providerPaymentId: first.payment.providerPaymentId, status: 'PAID' });
    expect(late.body.data.reason).toBe('DUPLICATE_CAPTURE');

    const duplicate = await PlatformFeePayment.findById(first.payment._id);
    expect(duplicate.duplicateCapture).toBe(true);
    expect(duplicate.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(duplicate.refundedAmount).toBe(AMOUNT);
    const account = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
    expect(account.paidThrough.toISOString()).toBe(paidThroughAfterSecond.toISOString());
  });

  it('the stale-attempt sweep closes an expired attempt that the gateway never confirmed', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    await PlatformFeePayment.updateOne({ _id: payment._id }, { $set: { expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
    const result = await platformFeeService.expireStaleAttempts({});
    expect(result.examined).toBe(1);
    const closed = await PlatformFeePayment.findById(payment._id);
    expect(closed.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(closed.failure.code).toBe('EXPIRED');
  });
});

describe('selling access after lapse + grace', () => {
  beforeEach(async () => switchFee(admin, true));

  it('blocks new products, inventory, store, ads, auctions, bookings and RFQ/quotation work with PLATFORM_FEE_LAPSED', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);
    const id = new mongoose.Types.ObjectId().toString();
    const writes = [
      ['post', '/api/v1/vendor/products'],
      ['patch', `/api/v1/vendor/products/${id}`],
      ['post', `/api/v1/vendor/inventory/${id}/adjust`],
      ['post', '/api/v1/vendor/ads/campaigns'],
      ['post', `/api/v1/vendor/ad-auctions/${id}/bids`],
      ['post', `/api/v1/vendor/ad-bookings/${id}/payments`],
      ['post', `/api/v1/vendor/b2b/rfqs/${id}/quotations`],
      ['post', `/api/v1/vendor/b2b/rfqs/${id}/responding`],
      ['post', `/api/v1/vendor/b2b/quotations/${id}/submit`],
      ['post', `/api/v1/vendor/b2b/quotations/${id}/revise`],
    ];
    for (const [method, url] of writes) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(vendor.token)[method](url).send({});
      expect(res.status, `${method.toUpperCase()} ${url}`).toBe(403);
      expect(JSON.stringify(res.body), url).toContain('PLATFORM_FEE_LAPSED');
    }
    // SellerProfile.status is NOT touched.
    expect((await SellerProfile.findById(vendor.seller._id)).status).toBe(SELLER_STATUS.APPROVED);
  });

  it('keeps reads, existing-order fulfilment, refunds, disputes and settlements open', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);
    const id = new mongoose.Types.ObjectId().toString();

    expect((await authed(vendor.token).get('/api/v1/vendor/products')).status).toBe(200);
    expect((await authed(vendor.token).get('/api/v1/vendor/settlements/balance')).status).toBe(200);
    for (const url of [
      `/api/v1/vendor/b2b/orders/${id}/process`,
      `/api/v1/vendor/b2b/orders/${id}/ready-to-ship`,
      `/api/v1/vendor/b2b/orders/${id}/cancel`,
      `/api/v1/vendor/b2b/orders/${id}/cod/refund/confirm`,
      `/api/v1/vendor/b2b/quotations/${id}/withdraw`,
      `/api/v1/vendor/b2b/rfqs/${id}/reject`,
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(vendor.token).post(url).send({});
      expect(res.status, url).not.toBe(403);
    }
    // The fee page itself stays open: this is where they pay.
    expect((await authed(vendor.token).get(FEE)).body.data.fee.state).toBe('LAPSED');
  });

  it('the seller profile keeps canSell (the workspace stays open) and reports the pause only in platformFee', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);

    // The web and mobile apps open orders, replacements, settlements and
    // payouts on `canSell`: a lapsed seller must keep them for existing orders.
    const me = await authed(vendor.token).get('/api/v1/vendor/me');
    expect(me.status).toBe(200);
    expect(me.body.data.seller.canSell).toBe(true);
    expect(me.body.data.platformFee).toMatchObject({ state: 'LAPSED', sellable: false });

    // New selling is still refused by the server guard.
    const product = await authed(vendor.token).post('/api/v1/vendor/products').send({});
    expect(product.status).toBe(403);
    expect(JSON.stringify(product.body)).toContain('PLATFORM_FEE_LAPSED');
  });

  it('hides the lapsed seller from buyers and refuses a new payment attempt on their order', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);
    expect(await sellerVisibilityService.isSellerSellable(vendor.seller._id)).toBe(false);
    expect((await sellerVisibilityService.hiddenSellerIds()).map(String)).toContain(String(vendor.seller._id));

    const order = {
      _id: new mongoose.Types.ObjectId(),
      channel: 'B2C',
      status: 'PENDING',
      paymentStatus: 'PENDING',
      sellers: [vendor.seller._id],
      payment: { method: 'UPI' },
      totals: { grandTotal: 1000 },
    };
    await expect(paymentService.initiate({ order })).rejects.toMatchObject({ statusCode: 409, code: 'SELLER_FEE_LAPSED' });
  });

  it('within grace the seller can still sell', async () => {
    const vendor = await sellerAccount();
    await paidThrough(vendor.seller, -3 * DAY);
    expect((await authed(vendor.token).get(FEE)).body.data.fee.state).toBe('GRACE');
    const res = await authed(vendor.token).post('/api/v1/vendor/products').send({});
    expect(res.status).not.toBe(403);
  });

  it('paying restores selling access immediately', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);
    expect(await sellerVisibilityService.isSellerSellable(vendor.seller._id)).toBe(false);
    // Warm the visibility cache with the lapsed state.
    expect((await sellerVisibilityService.hiddenSellerIds()).map(String)).toContain(String(vendor.seller._id));

    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });

    expect(await sellerVisibilityService.isSellerSellable(vendor.seller._id)).toBe(true);
    expect((await sellerVisibilityService.hiddenSellerIds()).map(String)).not.toContain(String(vendor.seller._id));
    const res = await authed(vendor.token).post('/api/v1/vendor/products').send({});
    expect(res.status).not.toBe(403);
    const me = await authed(vendor.token).get('/api/v1/vendor/me');
    expect(me.body.data.seller.canSell).toBe(true);
    expect(me.body.data.platformFee.state).toBe('ACTIVE');
  });

  it('existing sellers are not lapsed the moment the switch goes on: only after an admin first due date + grace', async () => {
    const vendor = await sellerAccount();
    expect((await authed(vendor.token).get(FEE)).body.data.fee).toMatchObject({ state: 'DUE', sellable: true, dueAt: null });

    await authed(admin.token).patch(`${ADMIN}/settings`).send({ firstDueAt: new Date(Date.now() - 11 * DAY).toISOString() });
    sellerVisibilityService.invalidate();
    expect((await authed(vendor.token).get(FEE)).body.data.fee.state).toBe('LAPSED');
  });
});

describe('admin controls', () => {
  beforeEach(async () => switchFee(admin, true));

  it('waive and extend restore access, and are audited and recorded in history', async () => {
    const vendor = await sellerAccount();
    await lapse(vendor.seller);

    const waive = await authed(admin.token)
      .post(`${ADMIN}/sellers/${vendor.seller._id}/waive`)
      .send({ until: new Date(Date.now() + 30 * DAY).toISOString(), reason: 'Launch offer' });
    expect(waive.status, JSON.stringify(waive.body)).toBe(200);
    expect(waive.body.data.fee.state).toBe('WAIVED');
    expect(await sellerVisibilityService.isSellerSellable(vendor.seller._id)).toBe(true);

    await authed(admin.token).post(`${ADMIN}/sellers/${vendor.seller._id}/waive`).send({ until: null });
    const before = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough;
    const extend = await authed(admin.token).post(`${ADMIN}/sellers/${vendor.seller._id}/extend`).send({ days: 15 });
    expect(extend.status).toBe(200);
    const after = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough;
    expect(after.getTime() - before.getTime()).toBe(15 * DAY);
    // 11 days overdue + 15 days = due in 4 days: inside the renewal window, selling again.
    expect(extend.body.data.fee.state).toBe('RENEWAL_DUE');

    const kinds = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).history.map((entry) => entry.kind);
    expect(kinds).toEqual(['WAIVED', 'WAIVER_CLEARED', 'EXTENDED']);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PLATFORM_FEE_WAIVED })).toBe(2);
    expect(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PLATFORM_FEE_EXTENDED })).toBe(1);
  });

  it('settings, seller list, payment history, refund and revenue', async () => {
    const vendor = await sellerAccount();
    const { payment } = await startPayment(vendor);
    await webhook({ providerPaymentId: payment.providerPaymentId, status: 'PAID' });

    const settings = await authed(admin.token).get(`${ADMIN}/settings`);
    expect(settings.body.data.settings).toMatchObject({ annualAmount: AMOUNT, periodMonths: 12, renewalWindowDays: 30, graceDays: 10, enabled: true });

    const sellers = await authed(admin.token).get(`${ADMIN}/sellers`).query({ state: 'ACTIVE' });
    expect(sellers.body.data.items.map((row) => row.sellerId)).toContain(String(vendor.seller._id));

    const history = await authed(admin.token).get(`${ADMIN}/payments`);
    expect(history.body.data.items[0]).toMatchObject({ id: String(payment._id), status: 'PAID' });

    expect((await authed(admin.token).get(`${ADMIN}/revenue`)).body.data.revenue).toMatchObject({ collected: AMOUNT, refunded: 0, net: AMOUNT });

    const refund = await authed(admin.token).post(`${ADMIN}/payments/${payment._id}/refund`).send({ reason: 'Charged in error' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(200);
    expect(refund.body.data).toMatchObject({ refunded: true, periodTakenBack: true });
    expect((await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough).toBeNull();
    expect((await authed(admin.token).get(`${ADMIN}/revenue`)).body.data.revenue).toMatchObject({ collected: AMOUNT, refunded: AMOUNT, net: 0 });

    // A second refund asks the gateway nothing.
    const again = await authed(admin.token).post(`${ADMIN}/payments/${payment._id}/refund`).send({ reason: 'Charged in error' });
    expect(again.body.data.refunded).toBe(false);
  });

  it('vendors and customers cannot reach the admin fee routes; vendors cannot refund', async () => {
    const vendor = await sellerAccount();
    const customer = await registerAndLogin();
    for (const token of [vendor.token, customer.token]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await authed(token).get(`${ADMIN}/settings`)).status).toBe(403);
      // eslint-disable-next-line no-await-in-loop
      expect((await authed(token).patch(`${ADMIN}/settings`).send({ graceDays: 60 })).status).toBe(403);
      // eslint-disable-next-line no-await-in-loop
      expect((await authed(token).post(`${ADMIN}/sellers/${vendor.seller._id}/extend`).send({ days: 365 })).status).toBe(403);
    }
    expect((await authed(customer.token).get(FEE)).status).toBe(403);
  });

  it('settings validate: no decimal paise, no period change', async () => {
    expect((await authed(admin.token).patch(`${ADMIN}/settings`).send({ annualAmount: 5000.5 })).status).toBe(422);
    expect((await authed(admin.token).patch(`${ADMIN}/settings`).send({ periodMonths: 6 })).status).toBe(422);
  });
});

describe('a duplicate capture whose automatic refund FAILS', () => {
  beforeEach(async () => switchFee(admin, true));

  /** Two closed attempts, then a third that pays: the two are captured late. */
  async function twoLateDuplicates(vendor) {
    const first = await startPayment(vendor);
    await platformFeeService.applyOutcome({ paymentId: first.payment._id, outcome: 'FAILED', source: 'SYSTEM' });
    const second = await startPayment(vendor);
    await platformFeeService.applyOutcome({ paymentId: second.payment._id, outcome: 'FAILED', source: 'SYSTEM' });
    const paying = await startPayment(vendor);
    expect((await webhook({ providerPaymentId: paying.payment.providerPaymentId, status: 'PAID' })).status).toBe(200);
    return { first: first.payment, second: second.payment, paying: paying.payment };
  }

  for (const behaviour of ['THROW', 'FAILED']) {
    it(`(${behaviour}) stays PAID and flagged, blocks no later capture, and is refunded once the gateway accepts`, async () => {
      const vendor = await sellerAccount();
      const { first, second } = await twoLateDuplicates(vendor);
      const paidThroughBefore = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough;

      __setMockRefundBehaviour(behaviour);
      // Two duplicates, both left PAID with no period: they must not collide.
      for (const duplicate of [first, second]) {
        // eslint-disable-next-line no-await-in-loop
        const late = await webhook({ providerPaymentId: duplicate.providerPaymentId, status: 'PAID' });
        expect(late.status, JSON.stringify(late.body)).toBe(200);
        expect(late.body.data.reason).toBe('DUPLICATE_CAPTURE');
        // eslint-disable-next-line no-await-in-loop
        const row = await PlatformFeePayment.findById(duplicate._id);
        expect(row).toMatchObject({ status: PAYMENT_TXN_STATUS.PAID, duplicateCapture: true, periodFrom: null, periodTo: null });
        expect(row.failure.code).toBe('DUPLICATE_REFUND_PENDING');
        expect(row.autoRefundAttempts).toBe(1);
        expect(row.refundRequestedAt).toBeNull();
      }

      // Cashfree retries the same webhook: acknowledged (200), nothing moves.
      const retried = await webhook({ providerPaymentId: first.providerPaymentId, status: 'PAID' });
      expect(retried.status).toBe(200);
      const account = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
      expect(account.paidThrough.toISOString()).toBe(paidThroughBefore.toISOString());
      expect(account.history.filter((entry) => entry.kind === 'PAID')).toHaveLength(1);

      // The next REAL renewal is captured and buys its period.
      await paidThrough(vendor.seller, 20 * DAY);
      const renewalFrom = (await VendorPlatformFee.findOne({ seller: vendor.seller._id })).paidThrough;
      const renewal = await startPayment(vendor);
      const paid = await webhook({ providerPaymentId: renewal.payment.providerPaymentId, status: 'PAID' });
      expect(paid.status, JSON.stringify(paid.body)).toBe(200);
      const renewed = await PlatformFeePayment.findById(renewal.payment._id);
      expect(renewed.status).toBe(PAYMENT_TXN_STATUS.PAID);
      expect(renewed.duplicateCapture).toBe(false);
      expect(renewed.periodFrom.toISOString()).toBe(renewalFrom.toISOString());

      // The admin list shows the money still to return.
      const listed = await authed(admin.token).get(`${ADMIN}/payments?duplicate=true`);
      expect(listed.status).toBe(200);
      expect(listed.body.data.items.map((item) => item.id).sort()).toEqual([String(first._id), String(second._id)].sort());

      // The sweep retries once the gateway accepts; the period stays put.
      __setMockRefundBehaviour(null);
      const retry = await platformFeeService.retryDuplicateRefunds({});
      expect(retry).toMatchObject({ examined: 2, refunded: 2 });
      for (const duplicate of [first, second]) {
        // eslint-disable-next-line no-await-in-loop
        const row = await PlatformFeePayment.findById(duplicate._id);
        expect(row.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
        expect(row.refundedAmount).toBe(AMOUNT);
      }
      const after = await VendorPlatformFee.findOne({ seller: vendor.seller._id });
      expect(after.paidThrough.toISOString()).toBe(renewed.periodTo.toISOString());
      expect(await platformFeeService.retryDuplicateRefunds({})).toMatchObject({ examined: 0, refunded: 0 });
    });
  }

  it('the sweep stops retrying after the cap; the admin can still refund it', async () => {
    const vendor = await sellerAccount();
    const { first } = await twoLateDuplicates(vendor);
    __setMockRefundBehaviour('THROW');
    await webhook({ providerPaymentId: first.providerPaymentId, status: 'PAID' });
    for (let i = 1; i < DUPLICATE_REFUND_MAX_ATTEMPTS + 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await platformFeeService.retryDuplicateRefunds({});
    }
    const capped = await PlatformFeePayment.findById(first._id);
    expect(capped.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(capped.autoRefundAttempts).toBe(DUPLICATE_REFUND_MAX_ATTEMPTS);

    __setMockRefundBehaviour(null);
    const refund = await authed(admin.token).post(`${ADMIN}/payments/${first._id}/refund`).send({ reason: 'Duplicate capture' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(200);
    expect((await PlatformFeePayment.findById(first._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });
});

describe('housekeeping walks EVERY approved seller', () => {
  beforeEach(async () => switchFee(admin, true));

  it('processes sellers beyond the first 1,000, in bounded batches', async () => {
    // 1,005 approved sellers with no fee account and no first due date: never due.
    const filler = Array.from({ length: 1005 }, (_, index) => ({
      _id: new mongoose.Types.ObjectId(),
      user: new mongoose.Types.ObjectId(),
      businessName: `Filler ${index}`,
      status: SELLER_STATUS.APPROVED,
      approvedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await SellerProfile.collection.insertMany(filler);

    // Created after them, so its _id sorts LAST: past the first 1,000.
    registerDomainSubscribers();
    const last = await sellerAccount();
    await paidThrough(last.seller, 5 * DAY);
    const total = await SellerProfile.countDocuments({ status: SELLER_STATUS.APPROVED });
    const position = await SellerProfile.countDocuments({ status: SELLER_STATUS.APPROVED, _id: { $lt: last.seller._id } });
    expect(position).toBeGreaterThanOrEqual(1000);

    const run = await platformFeeService.runHousekeeping({ batchSize: 400 });
    expect(run).toMatchObject({ enabled: true, examined: total, reminders: 1, batches: Math.ceil(total / 400) });
    expect(await Notification.countDocuments({ type: 'PLATFORM_FEE_REMINDER', recipient: last.user.id })).toBe(1);

    // Idempotent: a second full walk sends nothing new.
    await platformFeeService.runHousekeeping({ batchSize: 400 });
    expect(await Notification.countDocuments({ type: 'PLATFORM_FEE_REMINDER' })).toBe(1);
  });
});

describe('reminders and lapse notices are sent once', () => {
  beforeEach(async () => switchFee(admin, true));

  it('the 7-day reminder, run twice, notifies once; a lapse notifies once', async () => {
    registerDomainSubscribers();
    const soon = await sellerAccount();
    await paidThrough(soon.seller, 5 * DAY);
    const lapsed = await sellerAccount();
    await lapse(lapsed.seller);

    const first = await platformFeeService.runHousekeeping({});
    await platformFeeService.runHousekeeping({});
    expect(first).toMatchObject({ enabled: true, reminders: 1, lapsed: 1 });

    expect(await Notification.countDocuments({ type: 'PLATFORM_FEE_REMINDER' })).toBe(1);
    expect(await Notification.countDocuments({ type: 'PLATFORM_FEE_LAPSED' })).toBe(1);
  });

  it('does nothing while the switch is off', async () => {
    await switchFee(admin, false);
    expect(await platformFeeService.runHousekeeping({})).toMatchObject({ enabled: false });
  });
});
