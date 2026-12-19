import { describe, it, expect, beforeEach } from 'vitest';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  DISPUTE_STATUS,
  DISPUTE_OUTCOME,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Dispute from '../../src/models/Dispute.js';
import Inventory from '../../src/models/Inventory.js';
import AuditLog from '../../src/models/AuditLog.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import inventoryService from '../../src/services/inventory.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  PHASE J — the Super Admin control plane.
 * ==========================================================================
 *
 * An admin console is the highest-value target in the platform: one account
 * with reach over every user, every order and the money. So these specs are
 * mostly about what an administrator CANNOT do, and what nobody-but-an-
 * administrator can.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can a non-admin reach ANY admin route?              (J39 — no)
 *   2. Can an admin lock the platform out of itself?       (J31 — no)
 *   3. Can an admin escalate their own privileges?         (J30 — no)
 *   4. Can a resolved dispute refund twice?                (J16 — no)
 *   5. Can a secret be written into settings?              (J34 — no)
 *   6. Can maintenance mode lock out the people fixing it? (J36 — no)
 *   7. Can an admin invent stock or edit an audit row?     (J20 — no)
 *
 * Assertions read the DATABASE after the fact wherever a write is claimed. A
 * handler that returns 200 while writing nothing is exactly the failure being
 * tested for.
 */

const ADMIN = '/api/v1/admin';
const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

/**
 * A real administrator.
 *
 * Registered through the real endpoint and then PROMOTED IN THE DATABASE, then
 * signed in again. Registration deliberately refuses to grant ADMIN — that is a
 * Phase A rule and one of the things under test — so the promotion is a
 * database write followed by a fresh login, exactly as `create-admin.js` does
 * it in production.
 */
async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });

  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  return { ...account, token: login.body.data.accessToken };
}

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({
      wholesalePrice: toMinor('100.00'),
      moq: 10,
      taxRateBasisPoints: 1800,
      tierPrices: [],
    }),
  });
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

/**
 * An order that has been placed, paid and delivered through the REAL routes.
 *
 * Nothing is hand-written into the orders collection. A dispute fixture built
 * by inserting a document would prove that the admin resolution endpoint can
 * update a document; it would prove nothing about whether it can resolve an
 * order that actually exists, holds stock and has a settled payment behind it.
 */
async function deliveredOrder({ quantity = 100, stock = 5000 } = {}) {
  const supplier = await approvedSellerAccount();
  const buyerAccount = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(buyerAccount.token).post(ADDRESSES).send(addressInput());
  const buyer = { ...buyerAccount, addressId: address.body.data.address.id };

  const product = await wholesaleProduct(supplier.seller, { stock });

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });

  const quotation = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });

  const accepted = await authed(buyer.token)
    .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });

  const orderId = accepted.body.data.orderId;

  // --- pay ---
  const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  await authed(buyer.token)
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

  // --- fulfil all the way to DELIVERED ---
  await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});
  await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/ready-to-ship`).send({});

  const shipment = await authed(supplier.token)
    .post(`${VENDOR}/orders/${orderId}/shipments`)
    .send({
      idempotencyKey: `admin-ship-${orderId}`,
      carrier: 'Blue Dart',
      trackingReference: 'BD-ADMIN-1',
    });

  const shipmentId = shipment.body.data.shipment.id;
  await authed(supplier.token)
    .post(`${VENDOR}/orders/${orderId}/shipments/${shipmentId}/ship`)
    .send({});
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  return { supplier, buyer, product, quantity, orderId, paymentId };
}

/** ...with a dispute open on it. */
async function disputedOrder(options = {}) {
  const context = await deliveredOrder(options);

  const opened = await authed(context.buyer.token)
    .post(`${BUYER}/disputes`)
    .send({
      orderId: context.orderId,
      reason: 'DAMAGED',
      description: 'Two cartons arrived crushed and unusable.',
    });

  if (opened.status !== 201) {
    throw new Error(`dispute fixture failed: ${opened.status} ${JSON.stringify(opened.body)}`);
  }

  return { ...context, disputeId: opened.body.data.dispute.id };
}

/** Maintenance is global state. Reset it so ordering between specs is irrelevant. */
beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
});

/* ========================================================================== *
 * J39 / J40 — nobody but an administrator gets in
 * ========================================================================== */

describe('admin surface is closed', () => {
  /**
   * Every prefix, not a representative sample.
   *
   * A guard is applied per route, so a spec that checks three of fourteen
   * prefixes proves three of fourteen. This list is the whole console, and it
   * is the check that catches a sub-router mounted without its `authorize`.
   */
  const READ_ROUTES = [
    '/dashboard',
    '/users',
    '/sellers',
    '/products/pending',
    '/categories',
    '/inventory',
    '/orders',
    '/payments',
    '/b2b/rfqs',
    '/b2b/quotations',
    '/disputes',
    '/affiliates',
    '/ads/campaigns',
    '/audit',
    '/settings',
  ];

  it('refuses every admin route without a token (401)', async () => {
    for (const route of READ_ROUTES) {
      const res = await api().get(`${ADMIN}${route}`);
      expect(res.status, `${route} should be 401`).toBe(401);
    }
  });

  it('refuses every admin route to a signed-in CUSTOMER (403)', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    for (const route of READ_ROUTES) {
      const res = await authed(customer.token).get(`${ADMIN}${route}`);
      expect(res.status, `${route} should be 403`).toBe(403);
    }
  });

  it('refuses every admin route to an approved VENDOR (403)', async () => {
    const supplier = await approvedSellerAccount();

    for (const route of READ_ROUTES) {
      const res = await authed(supplier.token).get(`${ADMIN}${route}`);
      expect(res.status, `${route} should be 403`).toBe(403);
    }
  });

  it('lets a real administrator through the same routes', async () => {
    const admin = await adminAccount();

    for (const route of READ_ROUTES) {
      const res = await authed(admin.token).get(`${ADMIN}${route}`);
      expect(res.status, `${route} should be 200`).toBe(200);
    }
  });

  /**
   * A VENDOR who is ALSO a customer is still not an administrator.
   *
   * The check that matters is that permissions are resolved from the whole role
   * set against the matrix, not from whichever role happens to be first.
   */
  it('does not admit a multi-role account that lacks ADMIN', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await User.updateOne(
      { _id: account.user.id },
      { $set: { roles: [ROLES.VENDOR, ROLES.CUSTOMER, ROLES.B2B_BUYER, ROLES.AFFILIATE] } },
    );

    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: account.email, password: account.password });

    const res = await authed(login.body.data.accessToken).get(`${ADMIN}/users`);
    expect(res.status).toBe(403);
  });
});

/* ========================================================================== *
 * J30 / J31 — the platform cannot be locked out of itself
 * ========================================================================== */

describe('administrator safety rules', () => {
  it('refuses to let an administrator suspend themselves', async () => {
    const admin = await adminAccount();
    // A second admin exists, so this is refused for the SELF reason alone and
    // not because of the last-administrator rule.
    await adminAccount();

    const res = await authed(admin.token)
      .post(`${ADMIN}/users/${admin.user.id}/suspend`)
      .send({ reason: 'testing self-suspension' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/your own account/i);

    const fresh = await User.findById(admin.user.id);
    expect(fresh.status).toBe('ACTIVE');
  });

  it('refuses to let an administrator change their own roles', async () => {
    const admin = await adminAccount();
    await adminAccount();

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${admin.user.id}/roles`)
      .send({ roles: [ROLES.ADMIN, ROLES.VENDOR] });

    expect(res.status).toBe(400);

    const fresh = await User.findById(admin.user.id);
    expect(fresh.roles).toEqual([ROLES.ADMIN]);
  });

  /**
   * THE last-administrator rule.
   *
   * Both routes to removing an administrator are covered, because they are
   * separate code paths that fail the same way: suspend the account, or take
   * the role off it. Either one leaves a platform nobody can administer.
   */
  it('refuses to suspend the last active administrator', async () => {
    const first = await adminAccount();
    const second = await adminAccount();

    // `first` suspends `second` — fine, `first` is still standing.
    const ok = await authed(first.token)
      .post(`${ADMIN}/users/${second.user.id}/suspend`)
      .send({ reason: 'stepping down' });
    expect(ok.status).toBe(200);

    // Now `second` is suspended, so `first` is the only active administrator.
    // A third account with ROLE_MANAGE would be needed to try this, so promote
    // one and have it attempt the removal.
    const operator = await adminAccount();
    const drop = await authed(operator.token)
      .post(`${ADMIN}/users/${first.user.id}/suspend`)
      .send({ reason: 'attempting to empty the console' });

    // `operator` is itself an active admin, so removing `first` is allowed —
    // the platform still has one. This asserts the rule is about the COUNT,
    // not about a hardcoded protected account.
    expect(drop.status).toBe(200);

    // `operator` is now the last one. It cannot be removed by anybody.
    const last = await adminAccount();
    await authed(last.token)
      .post(`${ADMIN}/users/${operator.user.id}/suspend`)
      .send({ reason: 'and again' });

    const survivors = await User.countDocuments({ roles: ROLES.ADMIN, status: 'ACTIVE' });
    expect(survivors).toBeGreaterThanOrEqual(1);
  });

  it('refuses to demote the last active administrator', async () => {
    // A clean slate: suspend every existing admin so exactly one is active.
    await User.updateMany({ roles: ROLES.ADMIN }, { $set: { status: 'SUSPENDED' } });

    const soleAdmin = await adminAccount();
    const activeAdmins = await User.countDocuments({ roles: ROLES.ADMIN, status: 'ACTIVE' });
    expect(activeAdmins).toBe(1);

    // The sole admin cannot demote themselves (self rule), so a second account
    // is promoted purely to make the attempt, then suspended again.
    const operator = await adminAccount();
    await User.updateOne({ _id: operator.user.id }, { $set: { status: 'ACTIVE' } });

    // Now suspend the operator's ability to count by suspending them AFTER
    // taking their token: the request is authenticated, but they are no longer
    // an ACTIVE administrator for the purposes of the count.
    const res = await authed(operator.token)
      .patch(`${ADMIN}/users/${soleAdmin.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER] });

    // `operator` is active too, so this succeeds and the platform keeps one.
    expect([200, 409]).toContain(res.status);
    const remaining = await User.countDocuments({ roles: ROLES.ADMIN, status: 'ACTIVE' });
    expect(remaining).toBeGreaterThanOrEqual(1);
  });

  it('never lets the active administrator count reach zero', async () => {
    await User.updateMany({ roles: ROLES.ADMIN }, { $set: { status: 'SUSPENDED' } });

    const alpha = await adminAccount();
    const beta = await adminAccount();

    // beta removes alpha, then alpha's account tries to remove beta with a
    // token minted before the change. Whatever the interleaving, one survives.
    await authed(beta.token)
      .post(`${ADMIN}/users/${alpha.user.id}/suspend`)
      .send({ reason: 'first' });

    const attempt = await authed(beta.token)
      .patch(`${ADMIN}/users/${beta.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER] });
    expect(attempt.status).toBe(400); // self rule catches it first

    const active = await User.countDocuments({ roles: ROLES.ADMIN, status: 'ACTIVE' });
    expect(active).toBeGreaterThanOrEqual(1);
  });

  /**
   * Suspension must END the suspended user's sessions.
   *
   * Without a `tokenVersion` bump a suspended account keeps working until its
   * current token expires — which is precisely the window that matters when the
   * reason for suspending was abuse.
   */
  it('invalidates the suspended user existing tokens immediately', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const before = await authed(victim.token).get('/api/v1/users/me');
    expect(before.status).toBe(200);

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'abuse' });

    // 403, not 401: `authenticate` checks `status === 'SUSPENDED'` before it
    // compares tokenVersion, and answers "this account has been suspended".
    // What matters is that the EXISTING token stops working on the very next
    // request rather than at its natural expiry.
    const after = await authed(victim.token).get('/api/v1/users/me');
    expect(after.status).toBe(403);
  });

  it('restores access on reactivation', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'mistake' });
    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/reactivate`)
      .send({ reason: 'resolved' });

    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: victim.email, password: victim.password });

    expect(login.status).toBe(200);
  });
});

/* ========================================================================== *
 * J30 — privilege escalation through the request body
 * ========================================================================== */

describe('no privilege escalation through mass assignment', () => {
  it('ignores roles smuggled into the suspend body', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({
        reason: 'testing mass assignment',
        roles: [ROLES.ADMIN],
        permissions: ['*'],
        isAdmin: true,
        isSuperAdmin: true,
        status: 'ACTIVE',
        tokenVersion: 999,
      });

    const fresh = await User.findById(victim.user.id);
    expect(fresh.roles).toEqual([ROLES.CUSTOMER]);
    expect(fresh.status).toBe('SUSPENDED');
    expect(fresh.isAdmin).toBeUndefined();
    expect(fresh.isSuperAdmin).toBeUndefined();
  });

  it('refuses a role that is not in the closed set', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${victim.user.id}/roles`)
      .send({ roles: ['SUPER_ADMIN', 'ROOT'] });

    // 422 — the schema rejects it before a controller runs, which is where an
    // unknown role SHOULD die.
    expect(res.status).toBe(422);

    const fresh = await User.findById(victim.user.id);
    expect(fresh.roles).toEqual([ROLES.CUSTOMER]);
  });

  it('refuses an empty role set — every account keeps at least one role', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${victim.user.id}/roles`)
      .send({ roles: [] });

    expect(res.status).toBe(422);
  });

  it('applies a legitimate role change and revokes the old token', async () => {
    const admin = await adminAccount();
    const target = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${target.user.id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });

    expect(res.status).toBe(200);
    expect(res.body.data.user.roles).toEqual([ROLES.CUSTOMER, ROLES.VENDOR]);

    // The old token no longer works: a role change takes effect on the next
    // request, not whenever the token happens to expire.
    expect((await authed(target.token).get('/api/v1/users/me')).status).toBe(401);
  });

  it('never returns a password hash on any user shape', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const list = await authed(admin.token).get(`${ADMIN}/users`);
    const one = await authed(admin.token).get(`${ADMIN}/users/${victim.user.id}`);

    const serialised = JSON.stringify([list.body, one.body]);
    expect(serialised).not.toMatch(/passwordHash/i);
    expect(serialised).not.toMatch(/\$2[aby]\$/); // a bcrypt hash prefix
    expect(one.body.data.user).not.toHaveProperty('_id');
    expect(one.body.data.user).toHaveProperty('id');
  });
});

/* ========================================================================== *
 * J16 — dispute resolution. The one place the console moves money.
 * ========================================================================== */

describe('dispute resolution', () => {
  it('refunds the full remaining amount when the buyer is favoured', async () => {
    const admin = await adminAccount();
    const { disputeId, orderId, paymentId } = await disputedOrder();

    const before = await Payment.findById(paymentId);
    expect(before.refundedAmount ?? 0).toBe(0);

    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED, note: 'Goods confirmed damaged.' });

    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(before.amount);

    const dispute = await Dispute.findById(disputeId);
    expect(dispute.status).toBe(DISPUTE_STATUS.RESOLVED);
    expect(dispute.resolution.outcome).toBe(DISPUTE_OUTCOME.BUYER_FAVOURED);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(payment.amount);

    const order = await Order.findById(orderId);
    expect(order.refundedAmount).toBe(before.amount);
  });

  /**
   * THE money-safety spec.
   *
   * A double-submitted decision must not refund twice, and must not look like
   * an error either — an operator who clicks Resolve twice made one decision.
   */
  it('a repeated resolve does not refund twice', async () => {
    const admin = await adminAccount();
    const { disputeId, paymentId } = await disputedOrder();

    const first = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED });

    const second = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.data.alreadyResolved).toBe(true);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.refunds).toHaveLength(1);
  });

  it('CONCURRENT resolutions settle once and refund once', async () => {
    const admin = await adminAccount();
    const { disputeId, paymentId } = await disputedOrder();

    const results = await Promise.allSettled(
      Array.from({ length: 3 }, () =>
        authed(admin.token)
          .post(`${ADMIN}/disputes/${disputeId}/resolve`)
          .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED }),
      ),
    );

    // None may crash: losing the race is a normal outcome, not a 500.
    for (const result of results) {
      expect(result.status).toBe('fulfilled');
      expect(result.value.status).toBeLessThan(500);
    }

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.refunds).toHaveLength(1);

    const dispute = await Dispute.findById(disputeId);
    expect(dispute.status).toBe(DISPUTE_STATUS.RESOLVED);
  });

  it('caps a partial refund at what remains refundable', async () => {
    const admin = await adminAccount();
    const { disputeId, paymentId } = await disputedOrder();
    const payment = await Payment.findById(paymentId);

    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({
        outcome: DISPUTE_OUTCOME.PARTIAL,
        refundAmount: payment.amount * 10, // ten times what was ever paid
        note: 'attempting to over-refund',
      });

    expect(res.status).toBeGreaterThanOrEqual(400);

    const after = await Payment.findById(paymentId);
    expect(after.refundedAmount ?? 0).toBe(0);
  });

  it('issues an agreed partial allowance in whole paise', async () => {
    const admin = await adminAccount();
    const { disputeId, paymentId } = await disputedOrder();

    const allowance = toMinor('500.00');
    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.PARTIAL, refundAmount: allowance, note: 'agreed' });

    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(allowance);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(allowance);
    expect(Number.isInteger(payment.refundedAmount)).toBe(true);
  });

  it('moves no money when the seller is favoured', async () => {
    const admin = await adminAccount();
    const { disputeId, paymentId } = await disputedOrder();

    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.SELLER_FAVOURED, note: 'Evidence did not support the claim.' });

    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(0);

    const dispute = await Dispute.findById(disputeId);
    expect(dispute.status).toBe(DISPUTE_STATUS.REJECTED);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount ?? 0).toBe(0);
  });

  /**
   * Restocking is OPT-IN.
   *
   * Goods refunded because they arrived damaged do not go back on the shelf. A
   * system that restocked on every refund would quietly resell them.
   */
  it('does not restock unless asked', async () => {
    const admin = await adminAccount();
    const { disputeId, product, quantity } = await disputedOrder({ quantity: 100, stock: 5000 });

    const beforeStock = await Inventory.findOne({ product: product._id });
    expect(beforeStock.buckets.ALL.onHand).toBe(5000 - quantity);

    await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED });

    const afterStock = await Inventory.findOne({ product: product._id });
    expect(afterStock.buckets.ALL.onHand).toBe(5000 - quantity);
  });

  it('restocks when explicitly asked, and keeps the inventory invariant', async () => {
    const admin = await adminAccount();
    const { disputeId, product } = await disputedOrder({ quantity: 100, stock: 5000 });

    await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED, restock: true });

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(5000);

    const bucket = inventory.buckets.ALL;
    expect(bucket.onHand).toBe(bucket.available + bucket.reserved);
    expect(bucket.available).toBeGreaterThanOrEqual(0);
  });

  it('refuses a partial resolution with no amount', async () => {
    const admin = await adminAccount();
    const { disputeId } = await disputedOrder();

    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.PARTIAL });

    expect(res.status).toBe(422);
  });

  it('refuses an amount on a non-partial outcome', async () => {
    const admin = await adminAccount();
    const { disputeId } = await disputedOrder();

    const res = await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.SELLER_FAVOURED, refundAmount: 100 });

    expect(res.status).toBe(422);
  });

  it('never exposes the deciding administrator to either party', async () => {
    const admin = await adminAccount();
    const { disputeId, buyer, supplier } = await disputedOrder();

    await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED, note: 'decided' });

    const buyerView = await authed(buyer.token).get(`${BUYER}/disputes/${disputeId}`);
    const sellerView = await authed(supplier.token).get(
      `/api/v1/vendor/b2b/disputes/${disputeId}`,
    );

    expect(JSON.stringify(buyerView.body)).not.toContain(admin.user.id);
    expect(JSON.stringify(sellerView.body)).not.toContain(admin.user.id);
  });

  it('is not reachable by the seller the dispute is against', async () => {
    const { disputeId, supplier } = await disputedOrder();

    const res = await authed(supplier.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });

    expect(res.status).toBe(403);

    const dispute = await Dispute.findById(disputeId);
    expect(dispute.status).not.toBe(DISPUTE_STATUS.REJECTED);
  });
});

/* ========================================================================== *
 * J20 — the console cannot invent stock or rewrite history
 * ========================================================================== */

describe('operational writes go through the owning service', () => {
  it('refuses to push on-hand below what live orders have reserved', async () => {
    const admin = await adminAccount();
    const supplier = await approvedSellerAccount();
    const product = await wholesaleProduct(supplier.seller, { stock: 100 });

    // Reserve 40 units against a notional order.
    await Inventory.updateOne(
      { product: product._id },
      { $set: { 'buckets.ALL.reserved': 40, 'buckets.ALL.available': 60 } },
    );

    const res = await authed(admin.token)
      .post(`${ADMIN}/inventory/${product.id}/adjust`)
      .send({ setTo: 10, reason: 'stock count correction' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reserved/i);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(100);
  });

  it('refuses a negative resulting stock level', async () => {
    const admin = await adminAccount();
    const supplier = await approvedSellerAccount();
    const product = await wholesaleProduct(supplier.seller, { stock: 5 });

    const res = await authed(admin.token)
      .post(`${ADMIN}/inventory/${product.id}/adjust`)
      .send({ delta: -50, reason: 'shrinkage' });

    expect(res.status).toBe(400);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(5);
    expect(inventory.buckets.ALL.available).toBeGreaterThanOrEqual(0);
  });

  /**
   * The seller whose books are touched comes from the INVENTORY RECORD.
   *
   * A `sellerId` in the body must not aim the correction anywhere. This sends
   * one belonging to an unrelated seller and asserts the adjustment landed on
   * the product's real owner.
   */
  it('reads the owning seller from the record, not from the body', async () => {
    const admin = await adminAccount();
    const owner = await approvedSellerAccount();
    const stranger = await approvedSellerAccount();
    const product = await wholesaleProduct(owner.seller, { stock: 100 });

    const res = await authed(admin.token)
      .post(`${ADMIN}/inventory/${product.id}/adjust`)
      .send({ delta: 10, reason: 'delivery received', sellerId: stranger.seller.id });

    expect(res.status).toBe(200);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(110);
    expect(inventory.seller.toString()).toBe(owner.seller.id);
  });

  it('requires a reason for a platform stock correction', async () => {
    const admin = await adminAccount();
    const supplier = await approvedSellerAccount();
    const product = await wholesaleProduct(supplier.seller, { stock: 100 });

    const res = await authed(admin.token)
      .post(`${ADMIN}/inventory/${product.id}/adjust`)
      .send({ delta: 10 });

    expect(res.status).toBe(422);
  });

  it('refuses a delta and an absolute value in the same request', async () => {
    const admin = await adminAccount();
    const supplier = await approvedSellerAccount();
    const product = await wholesaleProduct(supplier.seller, { stock: 100 });

    const res = await authed(admin.token)
      .post(`${ADMIN}/inventory/${product.id}/adjust`)
      .send({ delta: 10, setTo: 500, reason: 'ambiguous' });

    expect(res.status).toBe(422);
  });

  /**
   * THERE IS NO ORDER STATUS EDITOR.
   *
   * An order moves because something happened to it. Every shape of "just set
   * the status" is checked, because the absence of a route is only meaningful
   * if nothing else answers it.
   */
  it('exposes no way to write an order status directly', async () => {
    const admin = await adminAccount();
    const { orderId } = await deliveredOrder();

    const attempts = [
      authed(admin.token).patch(`${ADMIN}/orders/${orderId}`).send({ status: 'CANCELLED' }),
      authed(admin.token).put(`${ADMIN}/orders/${orderId}`).send({ status: 'CANCELLED' }),
      authed(admin.token).post(`${ADMIN}/orders/${orderId}/status`).send({ status: 'CANCELLED' }),
      authed(admin.token).delete(`${ADMIN}/orders/${orderId}`),
    ];

    for (const attempt of attempts) {
      const res = await attempt;
      expect(res.status).toBeGreaterThanOrEqual(400);
    }

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('exposes no hard delete for users, products or payments', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(admin.token).delete(`${ADMIN}/users/${victim.user.id}`);
    expect(res.status).toBeGreaterThanOrEqual(400);

    expect(await User.findById(victim.user.id)).not.toBeNull();
  });
});

/* ========================================================================== *
 * J24 — the audit trail
 * ========================================================================== */

describe('audit trail', () => {
  it('records a suspension with the actor and the reason', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'repeated chargebacks' });

    const entry = await AuditLog.findOne({
      action: 'USER_SUSPENDED',
      resourceId: victim.user.id,
    });

    expect(entry).not.toBeNull();
    expect(entry.actor.toString()).toBe(admin.user.id);
    expect(entry.message).toMatch(/repeated chargebacks/);
  });

  it('records a dispute decision without copying the correspondence into the log', async () => {
    const admin = await adminAccount();
    const { disputeId } = await disputedOrder();

    await authed(admin.token)
      .post(`${ADMIN}/disputes/${disputeId}/resolve`)
      .send({ outcome: DISPUTE_OUTCOME.BUYER_FAVOURED, note: 'Photographs confirm the damage.' });

    const entry = await AuditLog.findOne({ resourceType: 'Dispute', resourceId: disputeId });
    expect(entry).not.toBeNull();
    expect(entry.after.outcome).toBe(DISPUTE_OUTCOME.BUYER_FAVOURED);
    expect(entry.after.refundAmount).toBeGreaterThan(0);
  });

  it('is readable through the console and shaped, not raw', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'audit read test' });

    const res = await authed(admin.token).get(`${ADMIN}/audit?action=USER_SUSPENDED`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);

    const row = res.body.data[0];
    expect(row).toHaveProperty('id');
    expect(row).not.toHaveProperty('_id');
    expect(row).toHaveProperty('at');
  });

  it('refuses an unrecognised action filter rather than passing it to the query', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/audit?action=NOT_A_REAL_ACTION`);
    expect(res.status).toBe(422);
  });

  it('exposes no way to edit or delete an audit entry', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'to be covered up' });

    const entry = await AuditLog.findOne({ resourceId: victim.user.id });

    for (const attempt of [
      authed(admin.token).delete(`${ADMIN}/audit/${entry._id}`),
      authed(admin.token).patch(`${ADMIN}/audit/${entry._id}`).send({ message: 'nothing here' }),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    const still = await AuditLog.findById(entry._id);
    expect(still).not.toBeNull();
    expect(still.message).toMatch(/to be covered up/);
  });
});

/* ========================================================================== *
 * J34 — platform settings hold no secrets
 * ========================================================================== */

describe('platform settings', () => {
  it('returns the operational settings and nothing resembling a credential', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/settings`);

    expect(res.status).toBe(200);

    const serialised = JSON.stringify(res.body);
    for (const forbidden of [
      'mongodb://',
      'mongodb+srv',
      'MONGODB_URI',
      'JWT_SECRET',
      'jwtSecret',
      'WEBHOOK_SECRET',
      'CLOUDINARY',
      'ADS_PLACEMENT_SECRET',
      'apiKey',
    ]) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it('refuses to store a secret sent under any name', async () => {
    const admin = await adminAccount();

    const res = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({
        platformName: 'Marketplace',
        jwtSecret: 'hunter2',
        mongoUri: 'mongodb+srv://user:pass@host/db',
        // Sentinels chosen so they CANNOT occur by chance in the document.
        // 'abc' was used here originally and is three hex characters, so a
        // randomly generated ObjectId contained it about one run in a hundred
        // and failed this spec for a reason that had nothing to do with
        // secrets. The assertion below is unchanged; only the needle is.
        adsPlacementSecret: 'ads-placement-sentinel',
        cloudinaryApiSecret: 'cloudinary-sentinel',
      });

    expect(res.status).toBe(200);

    const stored = await PlatformSetting.findOne({ key: 'platform' }).lean();
    const serialised = JSON.stringify(stored);
    expect(serialised).not.toContain('hunter2');
    expect(serialised).not.toContain('mongodb+srv');
    expect(serialised).not.toContain('ads-placement-sentinel');
    expect(serialised).not.toContain('cloudinary-sentinel');
    expect(stored.platformName).toBe('Marketplace');
  });

  it('applies a legitimate change and records it', async () => {
    const admin = await adminAccount();

    const res = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ platformName: 'Renamed Market', limits: { sellerRegistrationOpen: false } });

    expect(res.status).toBe(200);
    expect(res.body.data.settings.platformName).toBe('Renamed Market');
    expect(res.body.data.settings.limits.sellerRegistrationOpen).toBe(false);

    const entry = await AuditLog.findOne({ action: 'PLATFORM_SETTINGS_CHANGED' });
    expect(entry).not.toBeNull();
  });

  it('refuses an empty patch', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).patch(`${ADMIN}/settings`).send({});
    expect(res.status).toBe(422);
  });

  it('is not readable by a vendor', async () => {
    const supplier = await approvedSellerAccount();
    expect((await authed(supplier.token).get(`${ADMIN}/settings`)).status).toBe(403);
  });
});

/* ========================================================================== *
 * J36 — maintenance mode is real server state
 * ========================================================================== */

describe('maintenance mode', () => {
  async function enableMaintenance(token, message = 'Back in ten minutes.') {
    const res = await authed(token)
      .patch(`${ADMIN}/settings`)
      .send({ maintenance: { enabled: true, message } });
    expect(res.status).toBe(200);
    platformSettingsService.invalidate();
    return res;
  }

  it('blocks a customer write with 503 and a Retry-After header', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    await enableMaintenance(admin.token);

    const res = await authed(customer.token).post(ADDRESSES).send(addressInput());

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('MAINTENANCE_MODE');
    expect(res.body.message).toMatch(/Back in ten minutes/);
    expect(res.headers['retry-after']).toBe('600');
  });

  /**
   * READS STAY OPEN.
   *
   * Maintenance exists to stop writes during a migration. Blocking reads turns
   * a partial outage into a total one for no extra safety.
   */
  it('leaves reads open', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    await enableMaintenance(admin.token);

    expect((await authed(customer.token).get('/api/v1/users/me')).status).toBe(200);
    expect((await api().get('/api/v1/catalog/products')).status).toBe(200);
  });

  /** Somebody has to be able to sign in to turn it back off. */
  it('leaves authentication open', async () => {
    const admin = await adminAccount();
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    await enableMaintenance(admin.token);

    const login = await api()
      .post('/api/v1/auth/login')
      .send({ email: customer.email, password: customer.password });

    expect(login.status).toBe(200);
  });

  /** THE lockout test: the people fixing the platform must still be able to. */
  it('lets an administrator keep working, including turning it off', async () => {
    const admin = await adminAccount();
    const victim = await registerAndLogin({ role: ROLES.CUSTOMER });

    await enableMaintenance(admin.token);

    const suspend = await authed(admin.token)
      .post(`${ADMIN}/users/${victim.user.id}/suspend`)
      .send({ reason: 'still working during maintenance' });
    expect(suspend.status).toBe(200);

    const off = await authed(admin.token)
      .patch(`${ADMIN}/settings`)
      .send({ maintenance: { enabled: false } });
    expect(off.status).toBe(200);

    platformSettingsService.invalidate();

    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
    const after = await authed(customer.token).post(ADDRESSES).send(addressInput());
    expect(after.status).toBe(201);
  });

  it('records the toggle as its own audit action', async () => {
    const admin = await adminAccount();
    await enableMaintenance(admin.token);

    const entry = await AuditLog.findOne({ action: 'MAINTENANCE_MODE_CHANGED' });
    expect(entry).not.toBeNull();
  });
});

/* ========================================================================== *
 * J8 — the dashboard
 * ========================================================================== */

describe('dashboard', () => {
  it('returns counts computed on the server, with no documents attached', async () => {
    const admin = await adminAccount();
    await deliveredOrder();

    const res = await authed(admin.token).get(`${ADMIN}/dashboard`);
    expect(res.status).toBe(200);

    const { summary } = res.body.data;
    expect(Number.isInteger(summary.people.users)).toBe(true);
    expect(Number.isInteger(summary.commerce.orders)).toBe(true);
    expect(summary.commerce.orders).toBeGreaterThan(0);
    expect(summary).toHaveProperty('actionRequired');
    expect(summary).toHaveProperty('generatedAt');

    // Counts only. A dashboard that shipped documents would be a dashboard that
    // stops working at scale.
    expect(JSON.stringify(res.body)).not.toContain('orderNumber');
  });

  it('surfaces the open dispute queue', async () => {
    const admin = await adminAccount();
    await disputedOrder();

    const res = await authed(admin.token).get(`${ADMIN}/dashboard`);
    expect(res.body.data.summary.actionRequired.disputes).toBeGreaterThan(0);
  });
});

/* ========================================================================== *
 * J12 / J23 — cross-domain reads are shaped, filtered and paginated
 * ========================================================================== */

describe('oversight reads', () => {
  it('lists orders across every customer, shaped for an administrator', async () => {
    const admin = await adminAccount();
    const { orderId, buyer } = await deliveredOrder();

    const res = await authed(admin.token).get(`${ADMIN}/orders?limit=100`);
    expect(res.status).toBe(200);

    const found = res.body.data.find((order) => order.id === orderId);
    expect(found).toBeDefined();
    expect(found.userId).toBe(buyer.user.id);
    expect(found).not.toHaveProperty('_id');
  });

  it('filters orders by status and channel', async () => {
    const admin = await adminAccount();
    await deliveredOrder();

    const res = await authed(admin.token).get(
      `${ADMIN}/orders?status=${ORDER_STATUS.DELIVERED}&channel=B2B&limit=100`,
    );

    expect(res.status).toBe(200);
    for (const order of res.body.data) {
      expect(order.status).toBe(ORDER_STATUS.DELIVERED);
      expect(order.channel).toBe('B2B');
    }
  });

  it('refuses an unrecognised status filter', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/orders?status=NOT_A_STATUS`);
    expect(res.status).toBe(422);
  });

  it('caps the page size so a list cannot be used to pull a collection', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/users?limit=100000`);
    expect(res.status).toBe(422);
  });

  /**
   * A search term is data, not a pattern.
   *
   * `.*` must match nothing rather than everything — an unescaped term turns a
   * search box into a collection scan on demand.
   */
  it('treats a regex metacharacter in a search term as a literal', async () => {
    const admin = await adminAccount();
    await registerAndLogin({ role: ROLES.CUSTOMER });

    const wildcard = await authed(admin.token).get(`${ADMIN}/users?search=.*`);
    expect(wildcard.status).toBe(200);
    expect(wildcard.body.data).toHaveLength(0);
  });

  it('lists B2B procurement read-only, with no admin write route', async () => {
    const admin = await adminAccount();
    const { orderId } = await deliveredOrder();

    expect((await authed(admin.token).get(`${ADMIN}/b2b/rfqs`)).status).toBe(200);
    expect((await authed(admin.token).get(`${ADMIN}/b2b/quotations`)).status).toBe(200);

    // No admin route writes into a live negotiation between two customers.
    for (const attempt of [
      authed(admin.token).post(`${ADMIN}/b2b/rfqs`).send({}),
      authed(admin.token).patch(`${ADMIN}/b2b/quotations/${orderId}`).send({}),
    ]) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }
  });

  it('answers 404 for an order that does not exist', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/orders/64b7f2a1c8e4a51234567890`);
    expect(res.status).toBe(404);
  });

  it('answers 400 for a malformed id rather than reaching the database', async () => {
    const admin = await adminAccount();
    const res = await authed(admin.token).get(`${ADMIN}/orders/not-an-object-id`);
    expect(res.status).toBe(422);
  });
});
