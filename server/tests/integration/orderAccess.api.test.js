import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeUser, makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { CHANNELS, PRODUCT_STATUS, SELLER_STATUS } from '../../src/constants/status.js';
import { repairLegacyVendorRoles } from '../../scripts/repair-legacy-vendor-roles.js';

/**
 * ==========================================================================
 *  "Could not load your orders — You do not have permission"
 * ==========================================================================
 *
 * A signed-in seller opened /orders and got a 403. At the time the server was
 * right by its own rules: the customer orders router requires ORDER_READ_OWN,
 * which only CUSTOMER and B2B_BUYER held, and that account held roles of
 * exactly ["VENDOR"] — created by the public signup form before VENDOR stopped
 * being claimable there (1898eb3), so it never received CUSTOMER.
 *
 * The rule has since changed (docs/RBAC.md "One account type"): customer
 * shopping is a capability of EVERY account and no longer depends on a
 * CUSTOMER role entry, so VENDOR and AFFILIATE hold ORDER_READ_OWN themselves.
 * These specs pin what each kind of account may read — still only its own —
 * and that the legacy repair script stays harmless.
 */

const ORDERS = '/api/v1/customer/orders';
const SELLER_ORDERS = '/api/v1/vendor/b2b/orders';

async function signInAs(user) {
  const res = await api().post('/api/v1/auth/login').send({ email: user.email, password: 'TestPassword123' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.accessToken;
}

/** A customer with a placed order, through the real cart and checkout. */
async function customerWithAnOrder() {
  const { seller } = await makeSeller();
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 50, 'buckets.ALL.available': 50 } },
  );

  const session = await registerAndLogin();
  const address = await authed(session.token).post('/api/v1/customer/addresses').send(addressInput());
  await authed(session.token).post('/api/v1/customer/cart/items').send({ productId: product.id, quantity: 1 });
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);

  return { ...session, orderId: placed.body.data.order.id };
}

describe('who may read the customer order history', () => {
  it('refuses a signed-out request', async () => {
    expect((await api().get(ORDERS)).status).toBe(401);
    expect((await api().get(`${ORDERS}/${new mongoose.Types.ObjectId()}`)).status).toBe(401);
  });

  it('serves a customer their own orders', async () => {
    const customer = await customerWithAnOrder();

    const res = await authed(customer.token).get(ORDERS);

    expect(res.status).toBe(200);
    expect(res.body.data.map((order) => order.id)).toEqual([customer.orderId]);
  });

  it('lets a seller who came in through Sell keep their order history — and only theirs', async () => {
    const seller = await registerAndLogin({ role: ROLES.VENDOR });
    expect(seller.user.roles).toEqual(expect.arrayContaining([ROLES.CUSTOMER, ROLES.VENDOR]));
    expect(seller.seller.status).toBe(SELLER_STATUS.PENDING);

    const other = await customerWithAnOrder();

    const list = await authed(seller.token).get(ORDERS);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);

    // The other customer's order, by id: 404, identical to a missing order.
    const foreign = await authed(seller.token).get(`${ORDERS}/${other.orderId}`);
    expect(foreign.status).toBe(404);
  });

  // Changed by the one-account-type rule: this used to be a 403. Shopping no
  // longer depends on a CUSTOMER role entry, so a VENDOR-only account reads
  // its own (here: no) orders.
  it('serves an account holding only VENDOR, whether or not it has a seller profile', async () => {
    const legacy = await makeUser({ roles: [ROLES.VENDOR] });
    const token = await signInAs(legacy);

    const withoutProfile = await authed(token).get(ORDERS);
    expect(withoutProfile.status).toBe(200);
    expect(withoutProfile.body.data).toEqual([]);

    await makeSeller({ user: { _id: legacy._id }, status: SELLER_STATUS.PENDING });
    expect((await authed(token).get(ORDERS)).status).toBe(200);
  });

  /**
   * An affiliate-only account can no longer be REGISTERED: AFFILIATE is not
   * self-assignable, and joining the programme ADDS the role to a customer
   * account rather than replacing it. So this is built the way such an account
   * now arises at all — as legacy data, exactly like the vendor case above.
   *
   * Changed by the one-account-type rule: this used to be a 403 ("promoting
   * does not confer buying"). The AFFILIATE bundle now holds the buyer's
   * own-order permissions on purpose, and still only its OWN orders.
   */
  it('serves an affiliate-only account its own orders', async () => {
    const affiliateOnly = await makeUser({ roles: [ROLES.AFFILIATE] });
    const token = await signInAs(affiliateOnly);
    const other = await customerWithAnOrder();

    const list = await authed(token).get(ORDERS);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
    expect((await authed(token).get(`${ORDERS}/${other.orderId}`)).status).toBe(404);
  });

  it('leaves an administrator as it was', async () => {
    const admin = await makeUser({ roles: [ROLES.ADMIN] });
    const token = await signInAs(admin);
    expect((await authed(token).get(ORDERS)).status).toBe(200);
  });
});

describe('seller order management stays behind seller identity and status', () => {
  it.each([SELLER_STATUS.PENDING, SELLER_STATUS.REJECTED, SELLER_STATUS.SUSPENDED])(
    'refuses a %s seller',
    async (status) => {
      const session = await registerAndLogin({ role: ROLES.VENDOR });
      await makeSeller({ user: { _id: session.user.id }, status });

      expect((await authed(session.token).get(SELLER_ORDERS)).status).toBe(403);
    },
  );

  it('serves an APPROVED seller', async () => {
    const session = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: session.user.id }, status: SELLER_STATUS.APPROVED });

    expect((await authed(session.token).get(SELLER_ORDERS)).status).toBe(200);
  });

  it('refuses a customer with no seller profile', async () => {
    const customer = await registerAndLogin();
    expect((await authed(customer.token).get(SELLER_ORDERS)).status).toBe(403);
  });
});

describe('repairing legacy VENDOR-only accounts', () => {
  it('reports without writing unless asked to apply', async () => {
    const legacy = await makeUser({ roles: [ROLES.VENDOR] });

    const report = await repairLegacyVendorRoles();

    expect(report).toMatchObject({ apply: false, matched: 1, modified: 0 });
    expect((await User.findById(legacy._id).lean()).roles).toEqual([ROLES.VENDOR]);
  });

  it('adds CUSTOMER to accounts that signed up as VENDOR, and touches nothing else', async () => {
    const legacy = await makeUser({ roles: [ROLES.VENDOR] });
    const { seller } = await makeSeller({ user: { _id: legacy._id }, status: SELLER_STATUS.PENDING });
    // Signed up as VENDOR, then joined the affiliate programme — the shape the
    // account in the bug report reached while it was being investigated.
    const legacyThenAffiliate = await makeUser({ roles: [ROLES.VENDOR, ROLES.AFFILIATE] });
    const sellerFromSell = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });
    // Signed up as an affiliate, then started selling: legitimate today.
    const affiliateSeller = await makeUser({ roles: [ROLES.AFFILIATE, ROLES.VENDOR] });
    const admin = await makeUser({ roles: [ROLES.ADMIN] });

    const result = await repairLegacyVendorRoles({ apply: true });
    expect(result).toMatchObject({ apply: true, matched: 2, modified: 2 });

    expect((await User.findById(legacy._id).lean()).roles).toEqual([ROLES.VENDOR, ROLES.CUSTOMER]);
    expect((await User.findById(legacyThenAffiliate._id).lean()).roles).toEqual([
      ROLES.VENDOR,
      ROLES.AFFILIATE,
      ROLES.CUSTOMER,
    ]);
    expect((await User.findById(sellerFromSell._id).lean()).roles).toEqual([ROLES.CUSTOMER, ROLES.VENDOR]);
    expect((await User.findById(affiliateSeller._id).lean()).roles).toEqual([ROLES.AFFILIATE, ROLES.VENDOR]);
    expect((await User.findById(admin._id).lean()).roles).toEqual([ROLES.ADMIN]);

    // Seller identity and status are an administrator's, not this script's.
    expect((await SellerProfile.findById(seller._id).lean()).status).toBe(SELLER_STATUS.PENDING);

    // Idempotent.
    expect(await repairLegacyVendorRoles({ apply: true })).toMatchObject({ matched: 0, modified: 0 });
  });

  it('never overrides roles an administrator set, even with VENDOR first', async () => {
    const admin = await makeUser({ roles: [ROLES.ADMIN] });
    const adminToken = await signInAs(admin);

    // VENDOR first and no CUSTOMER — the legacy shape — but an administrator
    // chose it. (Was [VENDOR, AFFILIATE]; setRoles now refuses that pair.)
    const decided = await makeUser({ roles: [ROLES.CUSTOMER] });
    const set = await authed(adminToken)
      .patch(`/api/v1/admin/users/${decided._id}/roles`)
      .send({ roles: [ROLES.VENDOR] });
    expect(set.status, JSON.stringify(set.body)).toBe(200);

    // Revoking sessions is logged under the same audit action, but decides
    // nothing about roles, so it does not shield a legacy account.
    const legacy = await makeUser({ roles: [ROLES.VENDOR] });
    const revoked = await authed(adminToken)
      .post(`/api/v1/admin/users/${legacy._id}/revoke-sessions`)
      .send({ reason: 'Lost phone' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    const result = await repairLegacyVendorRoles({ apply: true });

    expect(result).toMatchObject({ matched: 1, modified: 1 });
    expect(result.accounts.map((account) => String(account._id))).toEqual([String(legacy._id)]);
    expect((await User.findById(decided._id).lean()).roles).toEqual([ROLES.VENDOR]);
    expect((await User.findById(legacy._id).lean()).roles).toEqual([ROLES.VENDOR, ROLES.CUSTOMER]);
  });

  // The order history no longer waits for the repair (one-account-type rule:
  // VENDOR holds ORDER_READ_OWN). What still matters is that the repair grants
  // no seller surface the account was not already allowed.
  it('leaves the repaired account its order history, and no seller surface it was not already allowed', async () => {
    const legacy = await makeUser({ roles: [ROLES.VENDOR] });
    await makeSeller({ user: { _id: legacy._id }, status: SELLER_STATUS.PENDING });
    const token = await signInAs(legacy);
    expect((await authed(token).get(ORDERS)).status).toBe(200);
    expect((await authed(token).get(SELLER_ORDERS)).status).toBe(403);

    await repairLegacyVendorRoles({ apply: true });

    expect((await authed(token).get(ORDERS)).status).toBe(200);
    expect((await authed(token).get(SELLER_ORDERS)).status).toBe(403);
  });
});
