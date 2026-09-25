import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  AFFILIATE_STATUS,
  COMMISSION_STATUS,
  REFERRAL_STATUS,
} from '../../src/constants/status.js';
import { ROLES, SELF_ASSIGNABLE_ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import Referral from '../../src/models/Referral.js';
import Commission from '../../src/models/Commission.js';
import inventoryService from '../../src/services/inventory.service.js';
import commissionService from '../../src/services/commission.service.js';
import fulfillmentService from '../../src/services/fulfillment.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { readFileSync } from 'node:fs';
import env from '../../src/config/env.js';
import {
  runAffiliateHousekeeping,
  parseLimit,
  DEFAULT_LIMIT,
} from '../../scripts/affiliate-housekeeping.js';

/**
 * PHASE H — affiliate programme.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can one order pay two commissions?          (H12 — no)
 *   2. Can a client set its own rate or amount?    (H7  — no)
 *   3. Can an affiliate earn from their own order? (H23 — no)
 *   4. Does a refund actually claw money back?     (H13 — yes, proportionally)
 *   5. Can an affiliate see another's earnings?    (H22 — no)
 *   6. Does an affiliate get seller powers?        (H2  — no)
 *
 * Assertions read the DATABASE after the fact. A handler that reports success
 * while writing nothing is exactly the failure being tested for.
 */

const AFFILIATE = '/api/v1/affiliate';
const ADMIN = '/api/v1/admin';
const ADDRESSES = '/api/v1/customer/addresses';
const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

/** A signed-in user who has applied and been approved. */
async function activeAffiliate({ rateBasisPoints } = {}) {
  const account = await registerAndLogin();

  const registered = await authed(account.token)
    .post(`${AFFILIATE}/register`)
    .send({ displayName: 'Promo Partners' });

  if (registered.status !== 201) {
    throw new Error(`affiliate fixture failed: ${registered.status} ${JSON.stringify(registered.body)}`);
  }

  const affiliateId = registered.body.data.affiliate.id;
  const token = await adminToken();

  await authed(token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send({ decision: 'ACTIVATE' });

  if (rateBasisPoints !== undefined) {
    await authed(token)
      .patch(`${ADMIN}/affiliates/${affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: rateBasisPoints });
  }

  // The role arrived on the existing account; re-login so the token carries it.
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  return {
    ...account,
    token: login.body.data.accessToken,
    affiliateId,
    code: registered.body.data.affiliate.referralCode,
  };
}

async function publishedProduct({ stock = 5000, b2c = {}, channels = [CHANNELS.B2C] } = {}) {
  const { seller } = await makeSeller();
  const product = await makeProduct({
    seller,
    channels,
    ...(channels.includes(CHANNELS.B2C) && {
      b2c: b2cConfig({
        mrp: toMinor('500.00'),
        retailPrice: toMinor('500.00'),
        offerPrice: undefined,
        taxRateBasisPoints: 1800,
        deliveryChargeMinor: toMinor('40.00'),
        freeDeliveryThresholdMinor: undefined,
        ...b2c,
      }),
    }),
    ...(channels.includes(CHANNELS.B2B) && { b2b: b2bConfig({ moq: 10, tierPrices: [] }) }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );

  return { product, seller };
}

/** A customer who has followed an affiliate's link. */
async function referredCustomer(affiliate) {
  const customer = await registerAndLogin();
  const res = await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });

  if (res.status !== 200) {
    throw new Error(`attribution fixture failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return customer;
}

/** A placed B2C order for a referred customer. */
async function placedOrder(customer, { quantity = 2, product } = {}) {
  const listing = product ?? (await publishedProduct()).product;

  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  await authed(customer.token).post(`${CART}/items`).send({ productId: listing.id, quantity });

  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });

  if (placed.status !== 201) {
    throw new Error(`order fixture failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  }

  return { orderId: placed.body.data.order.id, order: placed.body.data.order, product: listing };
}

/** ...and paid for, through the real Phase E flow. */
async function paidOrder(customer, options = {}) {
  const context = await placedOrder(customer, options);

  const initiated = await authed(customer.token)
    .post(PAYMENTS)
    .send({ orderId: context.orderId, method: 'UPI' });

  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  const verified = await authed(customer.token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });

  if (!verified.body.data.verified) {
    throw new Error(`payment fixture failed: ${JSON.stringify(verified.body)}`);
  }

  return { ...context, paymentId };
}

/* ========================================================================== *
 * H1, H2 — the account
 * ========================================================================== */

describe('affiliate account', () => {
  it('registers against the EXISTING login rather than a second account', async () => {
    const account = await registerAndLogin();

    const res = await authed(account.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Promo Partners', website: 'https://example.test' });

    expect(res.status).toBe(201);
    expect(res.body.data.affiliate.status).toBe(AFFILIATE_STATUS.PENDING);

    // One user, one more role — not a new account.
    const user = await User.findById(account.user.id);
    expect(user.roles).toContain(ROLES.AFFILIATE);
    expect(user.email).toBe(account.email);
    expect(await User.countDocuments({ email: account.email })).toBe(1);
  });

  it('issues a server-generated, unique, uppercase referral code', async () => {
    const first = await activeAffiliate();
    const second = await activeAffiliate();

    expect(first.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(first.code).not.toBe(second.code);
    // The restricted alphabet: no 0/O, no 1/I/L.
    expect(first.code).not.toMatch(/[OIL01]/);
  });

  it('IGNORES a referral code or status a client tries to choose', async () => {
    const account = await registerAndLogin();

    const res = await authed(account.token).post(`${AFFILIATE}/register`).send({
      displayName: 'Chancer',
      referralCode: 'FREEMONEY',
      status: AFFILIATE_STATUS.ACTIVE,
      commissionRateBasisPoints: 9000,
    });

    const profile = await AffiliateProfile.findById(res.body.data.affiliate.id);
    expect(profile.referralCode).not.toBe('FREEMONEY');
    expect(profile.status).toBe(AFFILIATE_STATUS.PENDING);
    expect(profile.commissionRateBasisPoints).toBeUndefined();
  });

  it('refuses a second application from the same account', async () => {
    const account = await registerAndLogin();
    await authed(account.token).post(`${AFFILIATE}/register`).send({ displayName: 'One' });

    const again = await authed(account.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Two' });

    expect(again.status).toBe(409);
    expect(await AffiliateProfile.countDocuments({ user: account.user.id })).toBe(1);
  });

  it('an affiliate can change their display name but NOT their rate', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });

    await authed(affiliate.token).patch(`${AFFILIATE}/me`).send({
      displayName: 'Renamed',
      commissionRateBasisPoints: 9000,
      status: AFFILIATE_STATUS.SUSPENDED,
      eligibleChannels: [CHANNELS.B2B],
    });

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.displayName).toBe('Renamed');
    expect(profile.commissionRateBasisPoints).toBe(500);
    expect(profile.status).toBe(AFFILIATE_STATUS.ACTIVE);
    expect(profile.eligibleChannels).toEqual([CHANNELS.B2C]);
  });

  it('a PENDING affiliate cannot attribute anybody', async () => {
    const account = await registerAndLogin();
    const registered = await authed(account.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Not yet approved' });

    const customer = await registerAndLogin();
    const res = await authed(customer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: registered.body.data.affiliate.referralCode });

    expect(res.status).toBe(400);
    expect(await Referral.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * H2 — an affiliate is not a seller
 * ========================================================================== */

describe('SECURITY: an affiliate gets no other capability', () => {
  it('cannot reach seller endpoints', async () => {
    const affiliate = await activeAffiliate();

    expect((await authed(affiliate.token).get('/api/v1/vendor/products')).status).toBe(403);
    expect((await authed(affiliate.token).get('/api/v1/vendor/inventory')).status).toBe(403);
    expect((await authed(affiliate.token).get('/api/v1/vendor/b2b/rfqs')).status).toBe(403);
  });

  it('cannot reach admin endpoints, including affiliate administration', async () => {
    const affiliate = await activeAffiliate();

    expect((await authed(affiliate.token).get(`${ADMIN}/affiliates`)).status).toBe(403);
    expect((await authed(affiliate.token).get(`${ADMIN}/sellers`)).status).toBe(403);
    expect(
      (
        await authed(affiliate.token)
          .post(`${ADMIN}/affiliates/${affiliate.affiliateId}/review`)
          .send({ decision: 'ACTIVATE' })
      ).status,
    ).toBe(403);
  });

  it('cannot set their own rate through the admin route', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 300 });

    const res = await authed(affiliate.token)
      .patch(`${ADMIN}/affiliates/${affiliate.affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: 9000 });

    expect(res.status).toBe(403);
    expect((await AffiliateProfile.findById(affiliate.affiliateId)).commissionRateBasisPoints).toBe(300);
  });

  it('a plain customer cannot reach the affiliate dashboard', async () => {
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(`${AFFILIATE}/dashboard`)).status).toBe(403);
    expect((await authed(customer.token).get(`${AFFILIATE}/commissions`)).status).toBe(403);
  });
});

/* ========================================================================== *
 * H4, H5, H6 — referral and attribution
 * ========================================================================== */

describe('attribution', () => {
  it('attributes a signed-in customer to the affiliate behind the code', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);

    const referral = await Referral.findOne({ customer: customer.user.id });
    expect(referral.affiliate.toString()).toBe(affiliate.affiliateId);
    expect(referral.status).toBe(REFERRAL_STATUS.ACTIVE);
    expect(referral.code).toBe(affiliate.code);
    expect(referral.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('LAST VALID REFERRAL WINS: the second link supersedes the first', async () => {
    const first = await activeAffiliate();
    const second = await activeAffiliate();
    const customer = await registerAndLogin();

    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: first.code });
    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: second.code });

    const active = await Referral.find({
      customer: customer.user.id,
      status: REFERRAL_STATUS.ACTIVE,
    });
    expect(active).toHaveLength(1);
    expect(active[0].affiliate.toString()).toBe(second.affiliateId);

    // The first is kept as evidence, not deleted.
    const superseded = await Referral.findOne({
      customer: customer.user.id,
      status: REFERRAL_STATUS.SUPERSEDED,
    });
    expect(superseded.affiliate.toString()).toBe(first.affiliateId);
    expect(superseded.supersededBy.toString()).toBe(active[0]._id.toString());
  });

  it('re-following the SAME link refreshes the window without churning rows', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);

    const before = await Referral.findOne({ customer: customer.user.id });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });

    expect(await Referral.countDocuments({ customer: customer.user.id })).toBe(1);
    const after = await Referral.findOne({ customer: customer.user.id });
    expect(after._id.toString()).toBe(before._id.toString());
    expect(after.expiresAt.getTime()).toBeGreaterThanOrEqual(before.expiresAt.getTime());
  });

  it('SELF-REFERRAL is refused', async () => {
    const affiliate = await activeAffiliate();

    const res = await authed(affiliate.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: affiliate.code });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/your own referral link/i);
    expect(await Referral.countDocuments({})).toBe(0);
  });

  it('refuses an unknown code without confirming it is unknown', async () => {
    const customer = await registerAndLogin();

    const res = await authed(customer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: 'ZZZZZZZZ' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not valid/i);
  });

  it('a suspended affiliate stops attributing, and live referrals stop earning', async () => {
    const affiliate = await activeAffiliate();
    const referred = await referredCustomer(affiliate);
    const token = await adminToken();

    await authed(token)
      .post(`${ADMIN}/affiliates/${affiliate.affiliateId}/review`)
      .send({ decision: 'SUSPEND', reason: 'Suspicious traffic' });

    const newCustomer = await registerAndLogin();
    const attempt = await authed(newCustomer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: affiliate.code });
    expect(attempt.status).toBe(400);

    // The existing referral is retired too.
    const referral = await Referral.findOne({ customer: referred.user.id });
    expect(referral.status).toBe(REFERRAL_STATUS.EXPIRED);
  });

  it('CONCURRENT attributions leave exactly one active referral', async () => {
    const first = await activeAffiliate();
    const second = await activeAffiliate();
    const customer = await registerAndLogin();

    await Promise.allSettled([
      authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: first.code }),
      authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: second.code }),
      authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: first.code }),
    ]);

    const active = await Referral.find({
      customer: customer.user.id,
      status: REFERRAL_STATUS.ACTIVE,
    });
    expect(active).toHaveLength(1);
  });
});

/* ========================================================================== *
 * H17 — the public referral link
 * ========================================================================== */

describe('public referral endpoint', () => {
  it('records an anonymous click and redirects', async () => {
    const affiliate = await activeAffiliate();

    const res = await api().get(`/api/v1/r/${affiliate.code}`);

    expect(res.status).toBe(302);
    expect((await AffiliateProfile.findById(affiliate.affiliateId)).clickCount).toBe(1);
  });

  it('creates NO attribution — that binds to an account, not a cookie', async () => {
    const affiliate = await activeAffiliate();
    await api().get(`/api/v1/r/${affiliate.code}`);

    expect(await Referral.countDocuments({})).toBe(0);
  });

  it('cannot be used to enumerate codes: a bad code answers identically', async () => {
    const affiliate = await activeAffiliate();

    const valid = await api().get(`/api/v1/r/${affiliate.code}`);
    const invalid = await api().get('/api/v1/r/ZZZZZZZZ');

    expect(valid.status).toBe(302);
    expect(invalid.status).toBe(302);
    // No affiliate name, id or commission data in either.
    expect(JSON.stringify(invalid.body)).not.toContain(affiliate.affiliateId);
  });

  it('exposes nothing about the affiliate', async () => {
    const affiliate = await activeAffiliate();
    const res = await api().get(`/api/v1/r/${affiliate.code}`);

    const body = JSON.stringify(res.body ?? {});
    expect(body).not.toContain('Promo Partners');
    expect(body).not.toContain(affiliate.affiliateId);
  });
});

/* ========================================================================== *
 * H8, H9, H11, H12 — commission creation
 * ========================================================================== */

describe('commission creation', () => {
  it('creates NOTHING when the order is merely placed', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);

    await placedOrder(customer);

    expect(await Commission.countDocuments({})).toBe(0);
  });

  it('creates a PENDING commission when the order is PAID', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);

    const { orderId } = await paidOrder(customer, { quantity: 2 });

    const commission = await Commission.findOne({ order: orderId });
    expect(commission).toBeTruthy();
    expect(commission.status).toBe(COMMISSION_STATUS.PENDING);
    expect(commission.affiliate.toString()).toBe(affiliate.affiliateId);
  });

  it('calculates on the SUBTOTAL — not tax, not delivery', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);

    // 2 × ₹500 = ₹1000 subtotal; 18% tax = ₹180; ₹40 delivery; ₹1220 total.
    const { orderId } = await paidOrder(customer, { quantity: 2 });
    const order = await Order.findById(orderId);
    expect(order.totals.subtotal).toBe(toMinor('1000.00'));
    expect(order.totals.grandTotal).toBe(toMinor('1220.00'));

    const commission = await Commission.findOne({ order: orderId });
    // 5% of the SUBTOTAL, not of the total.
    expect(commission.basisAmount).toBe(toMinor('1000.00'));
    expect(commission.rateBasisPoints).toBe(500);
    expect(commission.amount).toBe(toMinor('50.00'));
  });

  it('rounds HALF_UP and stays an exact integer of paise', async () => {
    // ₹333.33 at 3.33%: 33333 × 333 / 10000 = 1109.9889 paise -> 1110 half-up.
    expect(commissionService.calculate(33_333, 333)).toBe(1110);
    expect(Number.isInteger(commissionService.calculate(33_333, 333))).toBe(true);

    // The exact half rounds UP, not to even: 100 × 50 / 10000 = 0.5 -> 1.
    expect(commissionService.calculate(100, 50)).toBe(1);

    // And just below the half rounds down, so the boundary is real.
    expect(commissionService.calculate(99, 50)).toBe(0);
  });

  it('refuses an impossible rate rather than paying it', async () => {
    expect(() => commissionService.calculate(1000, 10_001)).toThrow();
    expect(() => commissionService.calculate(1000, -1)).toThrow();
    expect(() => commissionService.calculate(1000, 5.5)).toThrow();
  });

  it('creates NOTHING for an unreferred customer', async () => {
    const customer = await registerAndLogin();
    await paidOrder(customer);

    expect(await Commission.countDocuments({})).toBe(0);
  });

  it('SELF-REFERRAL earns nothing even if an attribution somehow exists', async () => {
    const affiliate = await activeAffiliate();
    const other = await activeAffiliate();

    // Attribute the affiliate's own account to somebody else, then rewrite the
    // referral to point at themselves — the state a race or a later role change
    // could in principle produce.
    await authed(affiliate.token).post(`${AFFILIATE}/attribute`).send({ code: other.code });
    await Referral.updateOne(
      { customer: affiliate.user.id },
      { $set: { affiliate: affiliate.affiliateId } },
    );

    const { orderId } = await paidOrder(affiliate);

    expect(await Commission.countDocuments({ order: orderId })).toBe(0);
  });

  it('IDEMPOTENT: a repeated payment event creates one commission', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    await commissionService.ensureForOrder(orderId);
    await commissionService.ensureForOrder(orderId);

    expect(await Commission.countDocuments({ order: orderId })).toBe(1);
  });

  it('CONCURRENT creation attempts produce exactly one commission', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await placedOrder(customer);

    // Mark it paid without going through the event, then race the creators.
    await Order.updateOne({ _id: orderId }, { $set: { paymentStatus: 'VERIFIED' } });

    const attempts = [
      commissionService.ensureForOrder(orderId),
      commissionService.ensureForOrder(orderId),
      commissionService.ensureForOrder(orderId),
    ];
    await Promise.allSettled(attempts);

    expect(await Commission.countDocuments({ order: orderId })).toBe(1);
  });

  it('marks the referral CONVERTED, once', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    const referral = await Referral.findOne({ customer: customer.user.id });
    expect(referral.status).toBe(REFERRAL_STATUS.CONVERTED);
    expect(referral.convertedOrder.toString()).toBe(orderId);
  });
});

/* ========================================================================== *
 * H19 — channels
 * ========================================================================== */

describe('channel eligibility', () => {
  it('a B2B order earns nothing unless the affiliate is enabled for B2B', async () => {
    const affiliate = await activeAffiliate();
    const customer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });

    // A B2B order, built directly — the full RFQ flow is Phase F's to test.
    const { product, seller } = await publishedProduct({ channels: [CHANNELS.B2B] });
    const order = await Order.create({
      orderNumber: `ORD-AFF-${Date.now()}`,
      user: customer.user.id,
      channel: CHANNELS.B2B,
      items: [
        {
          product: product._id,
          seller: seller._id,
          name: product.name,
          sku: product.sku,
          quantity: 100,
          unitPrice: toMinor('100.00'),
          lineSubtotal: toMinor('10000.00'),
          taxRateBasisPoints: 0,
          taxAmount: 0,
          lineTotal: toMinor('10000.00'),
        },
      ],
      sellers: [seller._id],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: {
        subtotal: toMinor('10000.00'),
        taxTotal: 0,
        deliveryTotal: 0,
        discountTotal: 0,
        grandTotal: toMinor('10000.00'),
      },
      paymentStatus: 'VERIFIED',
    });

    const blocked = await commissionService.ensureForOrder(order._id);
    expect(blocked.created).toBe(false);
    expect(blocked.reason).toBe('CHANNEL_NOT_ELIGIBLE');

    // Enable B2B and it earns — at the B2B rate, not the retail one.
    const token = await adminToken();
    await authed(token)
      .patch(`${ADMIN}/affiliates/${affiliate.affiliateId}/configuration`)
      .send({ eligibleChannels: [CHANNELS.B2C, CHANNELS.B2B], b2bCommissionRateBasisPoints: 100 });

    const allowed = await commissionService.ensureForOrder(order._id);
    expect(allowed.created).toBe(true);
    // 1% of ₹10,000, not the 5% retail default.
    expect(allowed.commission.rateBasisPoints).toBe(100);
    expect(allowed.commission.amount).toBe(toMinor('100.00'));
  });
});

/* ========================================================================== *
 * H10 — lifecycle
 * ========================================================================== */

describe('commission lifecycle', () => {
  it('APPROVES on delivery and only then', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.PENDING);

    await commissionService.approveForOrder(orderId);

    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.APPROVED);
    expect(commission.approvedAt).toBeTruthy();
    expect(commission.eligibleAt).toBeTruthy();
  });

  it('IDEMPOTENT: approving twice records one transition', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    await commissionService.approveForOrder(orderId);
    await commissionService.approveForOrder(orderId);

    const commission = await Commission.findOne({ order: orderId });
    expect(
      commission.statusHistory.filter((e) => e.status === COMMISSION_STATUS.APPROVED),
    ).toHaveLength(1);
  });

  it('becomes PAYABLE only after the return window closes', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    await commissionService.approveForOrder(orderId);

    // Not yet — the window has not passed.
    const early = await commissionService.promotePayable({ holdDays: 15 });
    expect(early.promoted).toBe(0);
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.APPROVED);

    // Backdate the approval past the window.
    await Commission.updateOne(
      { order: orderId },
      { $set: { approvedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000) } },
    );

    const promoted = await commissionService.promotePayable({ holdDays: 15 });
    expect(promoted.promoted).toBe(1);
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.PAYABLE);
  });

  it('never reaches PAID in this phase — that is Phase K', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    await commissionService.approveForOrder(orderId);
    await Commission.updateOne(
      { order: orderId },
      { $set: { approvedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
    );
    await commissionService.promotePayable({ holdDays: 1 });

    expect(await Commission.countDocuments({ status: COMMISSION_STATUS.PAID })).toBe(0);
  });

  it('refuses an undeclared transition', () => {
    expect(() =>
      commissionService.commissionStateMachine.assertTransition(
        COMMISSION_STATUS.PAID,
        COMMISSION_STATUS.PAYABLE,
      ),
    ).toThrow();
  });
});

/* ========================================================================== *
 * H13 — reversal
 * ========================================================================== */

describe('reversal', () => {
  it('a FULLY REFUNDED order reverses the commission in full', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);
    const { orderId, paymentId } = await paidOrder(customer, { quantity: 2 });

    const before = await Commission.findOne({ order: orderId });
    expect(before.amount).toBe(toMinor('50.00'));

    // A full refund through the real Phase E route, which emits order.refunded.
    const token = await adminToken();
    const refunded = await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ reason: 'Order returned', idempotencyKey: 'full-refund-00001' });
    expect(refunded.status).toBe(200);

    const after = await Commission.findOne({ order: orderId });
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.reversedAmount).toBe(before.amount);
    expect(after.netAmount).toBe(0);
    // The record survives — it is not deleted.
    expect(after.reversals).toHaveLength(1);
  });

  /**
   * A RETAIL customer cannot cancel a paid order — that is the Phase A4 rule,
   * which Phase G deliberately left unchanged. So the paid-cancellation path
   * that reaches the affiliate handler is the B2B one, and this drives it
   * end to end rather than asserting on a service call.
   */
  it('a CANCELLED paid order reverses the commission in full', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });

    const { product, seller } = await publishedProduct();
    const { orderId } = await paidOrder(customer, { quantity: 2, product });
    const before = await Commission.findOne({ order: orderId });
    expect(before.amount).toBe(toMinor('50.00'));

    /**
     * Cancelled by the SELLER.
     *
     * This used to POST to `/customer/b2b/orders/:id/cancel` as the buyer, and
     * the order here is a RETAIL one — it worked only because that route did
     * not check the order's channel, which is the cross-channel defect
     * `b2bOrderBoundary.api.test.js` now covers. A paid retail order is past
     * the buyer's own cancellation window by design, so the legitimate actor is
     * the seller, whose window (`SELLER_CANCELLABLE`) includes CONFIRMED.
     *
     * The subject of this test is unchanged: one ORDER_EVENTS.CANCELLED, and
     * what it does to the commission.
     */
    const cancelled = await fulfillmentService.cancelB2BOrder(orderId, {
      sellerId: seller._id,
      reason: 'Changed my mind',
    });
    expect(cancelled.changed).toBe(true);

    const after = await Commission.findOne({ order: orderId });
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.netAmount).toBe(0);
    // A cancellation refunds too, and reversal is CUMULATIVE — so the two
    // events together still take back exactly the commission, never twice.
    expect(after.reversedAmount).toBe(before.amount);
  });

  it('a PARTIAL refund reverses proportionally', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);
    const { orderId, paymentId } = await paidOrder(customer, { quantity: 2 });

    const commission = await Commission.findOne({ order: orderId });
    const payment = await Payment.findById(paymentId);
    expect(commission.amount).toBe(toMinor('50.00'));

    // Refund exactly half the order total.
    const token = await adminToken();
    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: Math.floor(payment.amount / 2), idempotencyKey: 'half-refund-0001' });

    const after = await Commission.findOne({ order: orderId });
    // Half of ₹50.
    expect(after.reversedAmount).toBe(toMinor('25.00'));
    expect(after.netAmount).toBe(toMinor('25.00'));
    // Still live — only part came back.
    expect(after.status).toBe(COMMISSION_STATUS.PENDING);
  });

  it('two partial refunds accumulate rather than overwrite', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);
    const { orderId, paymentId } = await paidOrder(customer, { quantity: 2 });
    const payment = await Payment.findById(paymentId);
    const token = await adminToken();

    const quarter = Math.floor(payment.amount / 4);
    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: quarter, idempotencyKey: 'quarter-one-0001' });
    await authed(token)
      .post(`/api/v1/admin/payments/${paymentId}/refund`)
      .send({ amount: quarter, idempotencyKey: 'quarter-two-0001' });

    const after = await Commission.findOne({ order: orderId });
    // Half the order refunded in two steps -> half the commission reversed.
    expect(after.reversedAmount).toBeGreaterThanOrEqual(toMinor('24.00'));
    expect(after.reversedAmount).toBeLessThanOrEqual(toMinor('26.00'));
    expect(after.reversals.length).toBeGreaterThanOrEqual(1);
    expect(after.reversedAmount).toBeLessThanOrEqual(after.amount);
  });

  it('IDEMPOTENT: repeated reversal never over-reverses', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    const commission = await Commission.findOne({ order: orderId });

    await commissionService.reverseForOrder(orderId, { full: true, reason: 'Test' });
    await commissionService.reverseForOrder(orderId, { full: true, reason: 'Test' });
    await commissionService.reverseForOrder(orderId, { full: true, reason: 'Test' });

    const after = await Commission.findOne({ order: orderId });
    expect(after.reversedAmount).toBe(commission.amount);
    expect(after.netAmount).toBe(0);
    expect(after.reversals).toHaveLength(1);
  });

  it('CONCURRENT reversals reverse once', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    const commission = await Commission.findOne({ order: orderId });

    await Promise.allSettled([
      commissionService.reverseForOrder(orderId, { full: true, reason: 'A' }),
      commissionService.reverseForOrder(orderId, { full: true, reason: 'B' }),
      commissionService.reverseForOrder(orderId, { full: true, reason: 'C' }),
    ]);

    const after = await Commission.findOne({ order: orderId });
    expect(after.reversedAmount).toBe(commission.amount);
    expect(after.reversedAmount).toBeLessThanOrEqual(after.amount);
  });

  it('a refund racing an approval leaves a coherent commission', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    await Promise.allSettled([
      commissionService.approveForOrder(orderId),
      commissionService.reverseForOrder(orderId, { full: true, reason: 'Refunded' }),
    ]);

    const after = await Commission.findOne({ order: orderId });
    expect(after.reversedAmount).toBeLessThanOrEqual(after.amount);
    expect(after.netAmount).toBeGreaterThanOrEqual(0);
    expect([
      COMMISSION_STATUS.PENDING,
      COMMISSION_STATUS.APPROVED,
      COMMISSION_STATUS.REVERSED,
    ]).toContain(after.status);
  });
});

/* ========================================================================== *
 * H15, H22 — dashboard and isolation
 * ========================================================================== */

describe('dashboard and isolation', () => {
  it('shows the affiliate their own earnings, broken down', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer, { quantity: 2 });
    await commissionService.approveForOrder(orderId);

    const res = await authed(affiliate.token).get(`${AFFILIATE}/dashboard`);

    expect(res.status).toBe(200);
    expect(res.body.data.affiliate.referralCode).toBe(affiliate.code);
    expect(res.body.data.affiliate.stats.conversions).toBe(1);
    expect(res.body.data.affiliate.stats.approvedAmount).toBe(toMinor('50.00'));
    expect(res.body.data.affiliate.stats.pendingAmount).toBe(0);
    expect(res.body.data.effectiveRateBasisPoints).toBe(500);
  });

  it('never names the customer behind a referral', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    await paidOrder(customer);

    const res = await authed(affiliate.token).get(`${AFFILIATE}/referrals`);
    const body = JSON.stringify(res.body);

    expect(res.body.data[0].customerRef).toHaveLength(6);
    expect(body).not.toContain(customer.email);
    expect(body).not.toContain(customer.user.id);
  });

  it('one affiliate cannot see another’s commissions', async () => {
    const earner = await activeAffiliate();
    const customer = await referredCustomer(earner);
    const { orderId } = await paidOrder(customer);
    const commission = await Commission.findOne({ order: orderId });

    const intruder = await activeAffiliate();

    const list = await authed(intruder.token).get(`${AFFILIATE}/commissions`);
    expect(list.body.data).toHaveLength(0);

    const detail = await authed(intruder.token).get(
      `${AFFILIATE}/commissions/${commission._id.toString()}`,
    );
    expect(detail.status).toBe(404);
  });

  it('a forged commission id is not found rather than refused', async () => {
    const affiliate = await activeAffiliate();

    const res = await authed(affiliate.token).get(
      `${AFFILIATE}/commissions/64b7f9e2c1a2b3d4e5f60718`,
    );
    expect(res.status).toBe(404);
  });

  it('a commission never exposes the customer or the order id to the affiliate', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    const res = await authed(affiliate.token).get(`${AFFILIATE}/commissions`);
    const commission = res.body.data[0];

    expect(commission.orderNumber).toMatch(/^ORD-/);
    expect(commission).not.toHaveProperty('orderId');
    expect(commission).not.toHaveProperty('customerId');
    expect(JSON.stringify(res.body)).not.toContain(orderId);
  });
});

/* ========================================================================== *
 * Administration and money discipline
 * ========================================================================== */

describe('administration', () => {
  it('an admin can activate, configure and suspend', async () => {
    const account = await registerAndLogin();
    const registered = await authed(account.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Under review' });
    const affiliateId = registered.body.data.affiliate.id;
    const token = await adminToken();

    const activated = await authed(token)
      .post(`${ADMIN}/affiliates/${affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });
    expect(activated.body.data.affiliate.status).toBe(AFFILIATE_STATUS.ACTIVE);

    const configured = await authed(token)
      .patch(`${ADMIN}/affiliates/${affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: 750 });
    expect(configured.body.data.affiliate.commissionRateBasisPoints).toBe(750);

    const suspended = await authed(token)
      .post(`${ADMIN}/affiliates/${affiliateId}/review`)
      .send({ decision: 'SUSPEND', reason: 'Policy breach' });
    expect(suspended.body.data.affiliate.status).toBe(AFFILIATE_STATUS.SUSPENDED);
  });

  it('suspension does NOT void commissions already earned', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    const token = await adminToken();

    await authed(token)
      .post(`${ADMIN}/affiliates/${affiliate.affiliateId}/review`)
      .send({ decision: 'SUSPEND', reason: 'Under investigation' });

    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.PENDING);
    expect(commission.reversedAmount).toBe(0);
  });

  it('rejects a decimal commission rate at the boundary', async () => {
    const affiliate = await activeAffiliate();
    const token = await adminToken();

    const res = await authed(token)
      .patch(`${ADMIN}/affiliates/${affiliate.affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: 5.5 });

    expect(res.status).toBe(422);
  });
});

describe('money discipline', () => {
  it('every stored affiliate amount is an exact integer of paise', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 333 });
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer, { quantity: 3 });

    const commission = await Commission.findOne({ order: orderId });
    const order = await Order.findById(orderId);

    // 3 × ₹500 = ₹1500 subtotal. 3.33% of 150000 paise = exactly 4995.
    expect(order.totals.subtotal).toBe(toMinor('1500.00'));
    expect(commission.amount).toBe(4995);

    for (const value of [commission.basisAmount, commission.amount, commission.reversedAmount]) {
      expect(Number.isInteger(value)).toBe(true);
    }

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    for (const value of Object.values(profile.stats.toObject())) {
      if (typeof value === 'number') expect(Number.isInteger(value)).toBe(true);
    }
  });

  it('a commission can never exceed its basis', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 10_000 });
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer, { quantity: 1 });

    const commission = await Commission.findOne({ order: orderId });
    const order = await Order.findById(orderId);

    expect(commission.amount).toBe(order.totals.subtotal);
    expect(commission.amount).toBeLessThanOrEqual(commission.basisAmount);
  });
});

/* ========================================================================== *
 * Architecture
 * ========================================================================== */

describe('ARCHITECTURE: no second order or product domain', () => {
  it('commissions reference the SAME orders collection', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);

    const collections = await Order.db.db.listCollections().toArray();
    const names = collections.map((collection) => collection.name);

    expect(names).toContain('orders');
    expect(names).toContain('commissions');
    expect(names).not.toContain('affiliateorders');
    expect(names).not.toContain('b2borders');

    const commission = await Commission.findOne({ order: orderId });
    expect(await Order.findById(commission.order)).toBeTruthy();
  });

  it('a normal customer checkout is unaffected by the programme', async () => {
    const customer = await registerAndLogin();
    const { orderId } = await paidOrder(customer);

    const order = await Order.findById(orderId);
    expect(order.status).toBe('CONFIRMED');
    expect(order.paymentStatus).toBe('VERIFIED');
    expect(await Commission.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * A2 - the production sweep that promotes payable commissions
 * ========================================================================== */

/**
 * THESE SPECS DRIVE THE PRODUCTION ENTRY POINT, NOT THE SERVICE.
 *
 * `promotePayable()` was already correct and already covered. What was missing
 * was anything in production that CALLS it: no scheduler existed, so APPROVED
 * commissions never became PAYABLE and `POST /affiliate/payouts` answered
 * "There is nothing payable to pay out yet" for ever.
 *
 * The specs earlier in this file call `commissionService.promotePayable()`
 * directly and therefore could never have caught that - they supply by hand the
 * very call production was missing. So every spec below goes through
 * `runAffiliateHousekeeping()`, the function the cron service actually runs.
 * Remove the promotion from that script and these fail; keep it and they pass.
 *
 * Elapsed time is simulated the way this file already does it, by backdating
 * `approvedAt`. That moves the CLOCK, not the outcome - the status transition
 * is still performed by the production job under test.
 */
describe('A2 - the affiliate housekeeping job', () => {
  it('is importable without running or connecting to anything', () => {
    expect(typeof runAffiliateHousekeeping).toBe('function');
    expect(DEFAULT_LIMIT).toBe(200);
  });

  it('reads --limit, and refuses to turn a typo into a no-op', () => {
    expect(parseLimit(['--limit=50'])).toBe(50);
    expect(parseLimit(['--limit=0'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--limit=-5'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit(['--limit=abc'])).toBe(DEFAULT_LIMIT);
    expect(parseLimit([])).toBe(DEFAULT_LIMIT);
  });

  /**
   * The window must come from configuration, not from a constant in the script.
   * Hard-coded, it would mean changing AFFILIATE_HOLD_DAYS moved the payout
   * rule everywhere EXCEPT in the job that enforces it.
   */
  it('applies the CONFIGURED hold window rather than a hard-coded one', async () => {
    const result = await runAffiliateHousekeeping();

    expect(result.action).toBe('AFFILIATE_HOUSEKEEPING');
    expect(result.holdDays).toBe(env.AFFILIATE_HOLD_DAYS);
    expect(result.limit).toBe(DEFAULT_LIMIT);
    expect(Number.isFinite(Date.parse(result.at))).toBe(true);
  });

  it('leaves a commission still inside its return window APPROVED', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    await commissionService.approveForOrder(orderId);

    const result = await runAffiliateHousekeeping();

    expect(result.promoted).toBe(0);
    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.APPROVED);
    expect(commission.payableAt ?? null).toBeNull();
  });

  it('promotes a commission whose return window has closed', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    await commissionService.approveForOrder(orderId);

    // Backdate the approval past the configured window: the clock, not the
    // outcome. The promotion itself is the job's to perform.
    await Commission.updateOne({ order: orderId }, { $set: { approvedAt: new Date(Date.now() - (env.AFFILIATE_HOLD_DAYS + 5) * 86400000) } });

    const result = await runAffiliateHousekeeping();

    expect(result.promoted).toBe(1);
    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.PAYABLE);
    expect(commission.payableAt).toBeTruthy();
  });

  /**
   * A cron runs this every night for ever. The second pass must change nothing,
   * and must not append a second transition to a row it already moved.
   */
  it('is idempotent: a second pass promotes nothing and records one transition', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    await commissionService.approveForOrder(orderId);
    await Commission.updateOne({ order: orderId }, { $set: { approvedAt: new Date(Date.now() - (env.AFFILIATE_HOLD_DAYS + 5) * 86400000) } });

    expect((await runAffiliateHousekeeping()).promoted).toBe(1);

    const second = await runAffiliateHousekeeping();
    expect(second.promoted).toBe(0);

    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.PAYABLE);
    expect(
      commission.statusHistory.filter((entry) => entry.status === COMMISSION_STATUS.PAYABLE),
    ).toHaveLength(1);
    // One commission, not two - the sweep promotes, it never creates.
    expect(await Commission.countDocuments({ order: orderId })).toBe(1);
  });

  it('promotes only the expired commission and leaves an unexpired one alone', async () => {
    const affiliate = await activeAffiliate();

    const agedCustomer = await referredCustomer(affiliate);
    const aged = await paidOrder(agedCustomer);
    await commissionService.approveForOrder(aged.orderId);
    await Commission.updateOne({ order: aged.orderId }, { $set: { approvedAt: new Date(Date.now() - (env.AFFILIATE_HOLD_DAYS + 5) * 86400000) } });

    const freshCustomer = await referredCustomer(affiliate);
    const fresh = await paidOrder(freshCustomer);
    await commissionService.approveForOrder(fresh.orderId);

    const result = await runAffiliateHousekeeping();

    expect(result.promoted).toBe(1);
    expect((await Commission.findOne({ order: aged.orderId })).status).toBe(
      COMMISSION_STATUS.PAYABLE,
    );
    expect((await Commission.findOne({ order: fresh.orderId })).status).toBe(
      COMMISSION_STATUS.APPROVED,
    );
  });

  it('never writes PAID - that edge belongs to a payout', async () => {
    const affiliate = await activeAffiliate();
    const customer = await referredCustomer(affiliate);
    const { orderId } = await paidOrder(customer);
    await commissionService.approveForOrder(orderId);
    await Commission.updateOne(
      { order: orderId },
      { $set: { approvedAt: new Date(Date.now() - 400 * 86400000) } },
    );

    await runAffiliateHousekeeping();

    expect(await Commission.countDocuments({ status: COMMISSION_STATUS.PAID })).toBe(0);
  });

  /**
   * The point of A2. A correct sweep that nobody runs IS the defect, so the
   * wiring is asserted rather than described: delete the cron service or rename
   * the npm script and this fails.
   */
  it('is wired into the deployment rather than left as an unused script', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.scripts['housekeeping:affiliate']).toContain('affiliate-housekeeping.js');

    const blueprint = readFileSync(new URL('../../render.yaml', import.meta.url), 'utf8');
    expect(blueprint).toContain('type: cron');
    expect(blueprint).toContain('npm run housekeeping:affiliate');
    // A schedule, not merely a service definition.
    expect(blueprint).toMatch(/schedule:/);
  });
});


/* ========================================================================== *
 * The affiliate lifecycle, and who is allowed to move it
 * ========================================================================== */

/** Applied, not yet reviewed — where every real affiliate starts. */
async function pendingAffiliate() {
  const account = await registerAndLogin();

  const registered = await authed(account.token)
    .post(`${AFFILIATE}/register`)
    .send({ displayName: 'Applicant Promotions' });

  if (registered.status !== 201) {
    throw new Error(
      `pending affiliate fixture failed: ${registered.status} ${JSON.stringify(registered.body)}`,
    );
  }

  // The role arrived on the existing account; re-login so the token carries it.
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  return {
    ...account,
    token: login.body.data.accessToken,
    affiliateId: registered.body.data.affiliate.id,
    code: registered.body.data.affiliate.referralCode,
  };
}

const review = (token, affiliateId, body) =>
  authed(token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send(body);

const statusOf = async (affiliateId) =>
  (await AffiliateProfile.findById(affiliateId)).status;

describe('the affiliate lifecycle is the server\'s to decide', () => {
  /**
   * Every one of these reads the DATABASE afterwards. A handler that answers
   * 200 and writes nothing is the failure being tested for, and it is not
   * hypothetical — it is what an unguarded decision endpoint looks like.
   */

  it('PENDING -> ACTIVE on approval, and records who did it', async () => {
    const affiliate = await pendingAffiliate();
    const token = await adminToken();

    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.PENDING);

    const res = await review(token, affiliate.affiliateId, { decision: 'ACTIVATE' });

    expect(res.status).toBe(200);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.status).toBe(AFFILIATE_STATUS.ACTIVE);
    expect(profile.approvedAt, 'approval is dated').not.toBeNull();
    expect(
      profile.statusHistory.map((entry) => entry.status),
      'the application and the approval are both on the record',
    ).toEqual([AFFILIATE_STATUS.PENDING, AFFILIATE_STATUS.ACTIVE]);
  });

  it('PENDING -> REJECTED, with the reason kept', async () => {
    const affiliate = await pendingAffiliate();
    const token = await adminToken();

    const res = await review(token, affiliate.affiliateId, {
      decision: 'REJECT',
      reason: 'Traffic sources do not meet the policy',
    });

    expect(res.status).toBe(200);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.status).toBe(AFFILIATE_STATUS.REJECTED);
    expect(profile.approvedAt, 'a rejected applicant was never approved').toBeNull();
    expect(profile.statusHistory.at(-1).note).toBe('Traffic sources do not meet the policy');
  });

  it('ACTIVE -> SUSPENDED, and the reason is readable afterwards', async () => {
    const affiliate = await activeAffiliate();
    const token = await adminToken();

    const res = await review(token, affiliate.affiliateId, {
      decision: 'SUSPEND',
      reason: 'Incentivised traffic',
    });

    expect(res.status).toBe(200);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.status).toBe(AFFILIATE_STATUS.SUSPENDED);
    expect(profile.suspensionReason).toBe('Incentivised traffic');
  });

  it('ACTIVE -> CLOSED', async () => {
    const affiliate = await activeAffiliate();
    const token = await adminToken();

    const res = await review(token, affiliate.affiliateId, { decision: 'CLOSE' });

    expect(res.status).toBe(200);
    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.CLOSED);
  });

  it('SUSPENDED -> ACTIVE reinstates without re-dating the original approval', async () => {
    const affiliate = await activeAffiliate();
    const token = await adminToken();

    const approvedAt = (await AffiliateProfile.findById(affiliate.affiliateId)).approvedAt;

    await review(token, affiliate.affiliateId, { decision: 'SUSPEND', reason: 'Checking' });
    const res = await review(token, affiliate.affiliateId, { decision: 'ACTIVATE' });

    expect(res.status).toBe(200);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.status).toBe(AFFILIATE_STATUS.ACTIVE);
    expect(profile.suspensionReason, 'the suspension is cleared').toBeNull();
    expect(profile.approvedAt.getTime(), 'still the FIRST approval').toBe(approvedAt.getTime());
  });
});

describe('transitions the state machine does not allow are refused', () => {
  /**
   * REJECTED and CLOSED are terminal by design: a rejected applicant reapplies,
   * they are not quietly un-rejected. The refusal must come from the SERVER —
   * the console hides the buttons, and a hidden button stops nobody holding a
   * token.
   */

  it('a REJECTED applicant cannot be activated', async () => {
    const affiliate = await pendingAffiliate();
    const token = await adminToken();

    await review(token, affiliate.affiliateId, { decision: 'REJECT' });
    const res = await review(token, affiliate.affiliateId, { decision: 'ACTIVATE' });

    expect(res.status).toBe(400);
    expect(await statusOf(affiliate.affiliateId), 'and nothing moved').toBe(
      AFFILIATE_STATUS.REJECTED,
    );
  });

  it('a CLOSED account cannot be reopened', async () => {
    const affiliate = await activeAffiliate();
    const token = await adminToken();

    await review(token, affiliate.affiliateId, { decision: 'CLOSE' });
    const res = await review(token, affiliate.affiliateId, { decision: 'ACTIVATE' });

    expect(res.status).toBe(400);
    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.CLOSED);
  });

  it('a PENDING applicant cannot be suspended — there is nothing to suspend yet', async () => {
    const affiliate = await pendingAffiliate();
    const token = await adminToken();

    const res = await review(token, affiliate.affiliateId, {
      decision: 'SUSPEND',
      reason: 'Premature',
    });

    expect(res.status).toBe(400);
    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.PENDING);
  });

  it('a decision outside the enum is refused before it reaches the service', async () => {
    const affiliate = await pendingAffiliate();
    const token = await adminToken();

    const res = await review(token, affiliate.affiliateId, { decision: 'APPROVE' });

    expect(res.status).toBe(422);
    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.PENDING);
  });
});

describe('only an administrator may review or configure an affiliate', () => {
  it('an affiliate cannot review themselves', async () => {
    const affiliate = await pendingAffiliate();

    const res = await review(affiliate.token, affiliate.affiliateId, { decision: 'ACTIVATE' });

    expect(res.status).toBe(403);
    expect(await statusOf(affiliate.affiliateId), 'still awaiting a real decision').toBe(
      AFFILIATE_STATUS.PENDING,
    );
  });

  it('another affiliate cannot review them either', async () => {
    const affiliate = await pendingAffiliate();
    const other = await activeAffiliate();

    const res = await review(other.token, affiliate.affiliateId, { decision: 'REJECT' });

    expect(res.status).toBe(403);
    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.PENDING);
  });

  it('an ordinary customer cannot review, and a stranger cannot either', async () => {
    const affiliate = await pendingAffiliate();
    const customer = await registerAndLogin();

    expect((await review(customer.token, affiliate.affiliateId, { decision: 'ACTIVATE' })).status)
      .toBe(403);

    const anonymous = await api()
      .post(`${ADMIN}/affiliates/${affiliate.affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });
    expect(anonymous.status).toBe(401);

    expect(await statusOf(affiliate.affiliateId)).toBe(AFFILIATE_STATUS.PENDING);
  });

  it('an affiliate cannot set their own commission rate', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });

    const res = await authed(affiliate.token)
      .patch(`${ADMIN}/affiliates/${affiliate.affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: 9000 });

    expect(res.status).toBe(403);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.commissionRateBasisPoints, 'the rate is untouched').toBe(500);
  });

  it('an administrator can, and it is persisted', async () => {
    const affiliate = await activeAffiliate({ rateBasisPoints: 500 });
    const token = await adminToken();

    const res = await authed(token)
      .patch(`${ADMIN}/affiliates/${affiliate.affiliateId}/configuration`)
      .send({ commissionRateBasisPoints: 750, attributionWindowDays: 21 });

    expect(res.status).toBe(200);

    const profile = await AffiliateProfile.findById(affiliate.affiliateId);
    expect(profile.commissionRateBasisPoints).toBe(750);
    expect(profile.attributionWindowDays).toBe(21);
  });

  it('a customer cannot read the review queue', async () => {
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(`${ADMIN}/affiliates`)).status).toBe(403);
  });
});

describe('the referral link an affiliate is told to publish', () => {
  /**
   * THIS RETURNED NULL.
   *
   * `referralUrlFor` answered only when AFFILIATE_REFERRAL_BASE_URL was set,
   * which nothing set — while the /r redirect had always fallen back to the
   * CORS origin. So the redirect worked and the link the affiliate was shown
   * was empty: an affiliate programme with no link to share.
   */

  it('is a real absolute URL ending in the affiliate\'s own code', async () => {
    const affiliate = await activeAffiliate();

    const res = await authed(affiliate.token).get(`${AFFILIATE}/me`);

    expect(res.status).toBe(200);

    const { referralUrl, referralCode } = res.body.data.affiliate;

    expect(referralUrl, 'an affiliate with no link has nothing to promote').not.toBeNull();
    expect(() => new URL(referralUrl), 'must be absolute, not a bare path').not.toThrow();
    expect(referralUrl.endsWith(`/r/${referralCode}`)).toBe(true);
    expect(referralCode).toBe(affiliate.code);
  });

  it('is issued from the moment of application, not from approval', async () => {
    const affiliate = await pendingAffiliate();

    const res = await authed(affiliate.token).get(`${AFFILIATE}/me`);

    expect(res.body.data.affiliate.referralUrl).not.toBeNull();
    expect(res.body.data.affiliate.referralUrl.endsWith(`/r/${affiliate.code}`)).toBe(true);
  });

  /**
   * THE TEST THAT WOULD HAVE CAUGHT BUILDING IT ON THE WRONG HOST.
   *
   * A link is only worth publishing if it RESOLVES, so this follows the exact
   * URL the affiliate was handed rather than a path assumed to match it. Built
   * on the storefront origin instead of the API's, this fails.
   */
  it('resolves: the published link is a real route that records the click', async () => {
    const affiliate = await activeAffiliate();

    const me = await authed(affiliate.token).get(`${AFFILIATE}/me`);
    const { referralUrl } = me.body.data.affiliate;

    const before = (await AffiliateProfile.findById(affiliate.affiliateId)).clickCount;

    const res = await api().get(new URL(referralUrl).pathname);

    expect(res.status, 'the link an affiliate publishes must resolve').toBe(302);
    // ...and it lands the visitor on the storefront still carrying the code.
    expect(res.headers.location).toContain(`ref=${affiliate.code}`);

    const after = (await AffiliateProfile.findById(affiliate.affiliateId)).clickCount;
    expect(after, 'the click was recorded').toBe(before + 1);
  });

  it('sends the visitor to the STOREFRONT, not back to the API', async () => {
    const affiliate = await activeAffiliate();

    const res = await api().get(`${env.API_PREFIX}/v1/r/${affiliate.code}`);

    expect(res.status).toBe(302);
    // The redirect target is the frontend origin; the link itself is not.
    expect(new URL(res.headers.location).origin).toBe(new URL(env.CORS_ORIGINS[0]).origin);
  });
});

describe('affiliate payouts are reachable by the affiliate and nobody else', () => {
  it('an affiliate can read their own payouts and balance', async () => {
    const affiliate = await activeAffiliate();

    expect((await authed(affiliate.token).get(`${AFFILIATE}/payouts`)).status).toBe(200);
    expect((await authed(affiliate.token).get(`${AFFILIATE}/payouts/balance`)).status).toBe(200);
  });

  it('an ordinary customer cannot', async () => {
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(`${AFFILIATE}/payouts`)).status).toBe(403);
    expect((await authed(customer.token).get(`${AFFILIATE}/payouts/balance`)).status).toBe(403);
  });

  it('and a stranger is not asked which affiliate they meant', async () => {
    expect((await api().get(`${AFFILIATE}/payouts`)).status).toBe(401);
  });
});

describe('the AFFILIATE role cannot be claimed at signup', () => {
  /**
   * THE SAME DEFECT AS THE VENDOR ONE, WEARING DIFFERENT CLOTHES.
   *
   * Registration used to accept `role: 'AFFILIATE'` from the request body. That
   * granted AFFILIATE_DASHBOARD_READ, AFFILIATE_PROFILE_MANAGE,
   * COMMISSION_READ_OWN and the payout permissions to an account with no
   * AffiliateProfile — and, the part that matters most, with no PENDING status
   * for an administrator to review. The programme's entire admission control is
   * that status, and self-assignment walked around it.
   */

  it('is not offered as a self-assignable role', () => {
    expect(SELF_ASSIGNABLE_ROLES).not.toContain(ROLES.AFFILIATE);
  });

  it('refuses a registration that asks for it, and creates nothing', async () => {
    const email = `selfassign-${Date.now()}@example.com`;

    const res = await api().post('/api/v1/auth/register').send({
      firstName: 'Self',
      lastName: 'Assigner',
      email,
      password: 'TestPass123',
      role: ROLES.AFFILIATE,
    });

    expect(res.status).toBe(422);
    expect(await User.findOne({ email }), 'the account was created anyway').toBeNull();
  });

  it('an ordinary account holds no affiliate powers, however it was registered', async () => {
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(`${AFFILIATE}/dashboard`)).status).toBe(403);
    expect((await authed(customer.token).get(`${AFFILIATE}/commissions`)).status).toBe(403);

    const user = await User.findOne({ email: customer.email });
    expect(user.roles).not.toContain(ROLES.AFFILIATE);
    expect(await AffiliateProfile.findOne({ user: user._id })).toBeNull();
  });

  it('the legitimate way in still works, and still lands on PENDING', async () => {
    const account = await registerAndLogin();

    const res = await authed(account.token)
      .post(`${AFFILIATE}/register`)
      .send({ displayName: 'Joined The Normal Way' });

    expect(res.status).toBe(201);
    expect(res.body.data.affiliate.status).toBe(AFFILIATE_STATUS.PENDING);

    // The profile and the role arrive together, in one transaction.
    const user = await User.findOne({ email: account.email });
    expect(user.roles).toContain(ROLES.AFFILIATE);

    const profile = await AffiliateProfile.findOne({ user: user._id });
    expect(profile.status).toBe(AFFILIATE_STATUS.PENDING);
    expect(profile.referralCode).toBeTruthy();
  });
});
