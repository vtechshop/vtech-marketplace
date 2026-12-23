import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeUser, makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import AffiliateProfile from '../../src/models/AffiliateProfile.js';
import Commission from '../../src/models/Commission.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import Order from '../../src/models/Order.js';
import ReplacementRequest from '../../src/models/ReplacementRequest.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import sellerService from '../../src/services/seller.service.js';
import affiliateService from '../../src/services/affiliate.service.js';
import { ROLES, ACCOUNT_TYPE_MESSAGES } from '../../src/constants/roles.js';
import {
  AFFILIATE_STATUS,
  CHANNELS,
  COMMISSION_STATUS,
  LEDGER_STATE,
  PAYEE_TYPE,
  PRODUCT_STATUS,
  SELLER_STATUS,
} from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  ONE ACCOUNT, ONE ACCOUNT TYPE (docs/RBAC.md "One account type")
 * ==========================================================================
 *
 *   - Every account can shop, whatever its type.
 *   - VENDOR and AFFILIATE are never held together: the server refuses every
 *     road to that combination, and an administrator resolves the legacy
 *     accounts that already have it.
 *
 * Every assertion that matters reads the database afterwards.
 */

const AUTH = '/api/v1/auth';
const ADMIN = '/api/v1/admin';
const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const VENDOR_REGISTER = '/api/v1/vendor/register';

afterEach(() => {
  vi.restoreAllMocks();
});

async function signInAs(user, password = 'TestPassword123') {
  const res = await api().post(`${AUTH}/login`).send({ email: user.email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.accessToken;
}

async function adminAccount() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  return admin;
}

const rolesOf = async (userId) => [...(await User.findById(userId)).roles];

const sellerBody = (name = 'Account Type Traders') => ({
  businessName: `${name} ${new mongoose.Types.ObjectId().toString().slice(-6)}`,
  sellerType: 'WHOLESALER',
});

/** An approved affiliate, made the one way the product makes one. */
async function approvedAffiliate(admin) {
  const account = await applyAsAffiliate();
  const res = await authed(admin.token)
    .post(`${ADMIN}/affiliates/${account.affiliateId}/review`)
    .send({ decision: 'ACTIVATE' });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return account;
}

/** A published retail product of some other seller, in stock. */
async function productFor(seller) {
  const owner = seller ?? (await makeSeller()).seller;
  const product = await makeProduct({ seller: owner, channels: [CHANNELS.B2C], b2c: b2cConfig() });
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

/** Place a retail order through the real cart and checkout. */
async function placeOrder(token, product) {
  const address = await authed(token).post('/api/v1/customer/addresses').send(addressInput());
  expect(address.status, JSON.stringify(address.body)).toBe(201);
  const cart = await authed(token)
    .post('/api/v1/customer/cart/items')
    .send({ productId: product.id, quantity: 1 });
  expect(cart.status, JSON.stringify(cart.body)).toBeLessThan(300);
  const placed = await authed(token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return placed.body.data.order.id;
}

/** Shop end to end: order, start a payment, read both back. */
async function expectCanShop(token) {
  const product = await productFor();
  const orderId = await placeOrder(token, product);

  const pay = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  expect(pay.status, JSON.stringify(pay.body)).toBe(200);

  const orders = await authed(token).get(ORDERS);
  expect(orders.status).toBe(200);
  expect(orders.body.data.map((order) => order.id)).toContain(orderId);

  expect((await authed(token).get(PAYMENTS)).status).toBe(200);
  return orderId;
}

/**
 * A legacy account holding VENDOR + AFFILIATE, built the way such accounts
 * arose before the rule: an approved affiliate who then registered as a seller.
 * The seller half is written straight to the database, because the server no
 * longer lets it happen.
 */
async function legacyConflict(admin, { sellerStatus = SELLER_STATUS.APPROVED } = {}) {
  const affiliate = await approvedAffiliate(admin);
  await User.updateOne({ _id: affiliate.user.id }, { $addToSet: { roles: ROLES.VENDOR } });
  const { seller } = await makeSeller({
    user: { _id: affiliate.user.id },
    status: sellerStatus,
  });
  return { ...affiliate, userId: affiliate.user.id, seller };
}

const resolve = (token, userId, body) =>
  authed(token).post(`${ADMIN}/users/${userId}/account-type`).send(body);

/* ========================================================================== *
 * Shopping for every account type
 * ========================================================================== */

describe('every account type can shop', () => {
  it('a customer can place an order and start a payment', async () => {
    const customer = await registerAndLogin();
    await expectCanShop(customer.token);
  });

  it('a vendor can — through Sell, with a seller profile', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    await expectCanShop(vendor.token);
  });

  it('a VENDOR-only account with no CUSTOMER role can', async () => {
    const vendorOnly = await makeUser({ roles: [ROLES.VENDOR] });
    await makeSeller({ user: { _id: vendorOnly._id } });
    await expectCanShop(await signInAs(vendorOnly));
  });

  it('an approved affiliate can', async () => {
    const admin = await adminAccount();
    const affiliate = await approvedAffiliate(admin);
    const login = await api()
      .post(`${AUTH}/login`)
      .send({ email: affiliate.email, password: affiliate.password });
    await expectCanShop(login.body.data.accessToken);
  });

  it('an AFFILIATE-only account with no CUSTOMER role can', async () => {
    const affiliateOnly = await makeUser({ roles: [ROLES.AFFILIATE] });
    await expectCanShop(await signInAs(affiliateOnly));
  });

  it('a seller still sees only their own orders as a buyer', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    const customer = await registerAndLogin();
    const theirs = await placeOrder(customer.token, await productFor());

    const list = await authed(vendor.token).get(ORDERS);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([]);
    expect((await authed(vendor.token).get(`${ORDERS}/${theirs}`)).status).toBe(404);
  });
});

/* ========================================================================== *
 * The public user shape
 * ========================================================================== */

describe('accountType and roleConflict on the user', () => {
  it('a customer is CUSTOMER, on register, login and /auth/me', async () => {
    const customer = await registerAndLogin();
    expect(customer.user).toMatchObject({ accountType: ROLES.CUSTOMER, roleConflict: false });

    const login = await api()
      .post(`${AUTH}/login`)
      .send({ email: customer.email, password: customer.password });
    expect(login.body.data.user).toMatchObject({ accountType: ROLES.CUSTOMER, roleConflict: false });

    const me = await authed(customer.token).get(`${AUTH}/me`);
    expect(me.status).toBe(200);
    expect(me.body.data.user).toMatchObject({
      roles: [ROLES.CUSTOMER],
      accountType: ROLES.CUSTOMER,
      roleConflict: false,
    });
  });

  it('a seller is VENDOR and keeps CUSTOMER in roles', async () => {
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    const me = await authed(vendor.token).get(`${AUTH}/me`);
    expect(me.body.data.user.roles).toEqual(expect.arrayContaining([ROLES.CUSTOMER, ROLES.VENDOR]));
    expect(me.body.data.user).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: false });
  });

  it('an approved affiliate is AFFILIATE', async () => {
    const admin = await adminAccount();
    const affiliate = await approvedAffiliate(admin);
    const me = await authed(affiliate.token).get(`${AUTH}/me`);
    expect(me.body.data.user).toMatchObject({ accountType: ROLES.AFFILIATE, roleConflict: false });
  });

  it('a legacy VENDOR + AFFILIATE account is VENDOR and flagged', async () => {
    const legacy = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.AFFILIATE, ROLES.VENDOR] });
    const me = await authed(await signInAs(legacy)).get(`${AUTH}/me`);
    expect(me.body.data.user).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: true });
  });
});

/* ========================================================================== *
 * The roads in
 * ========================================================================== */

describe('becoming a seller', () => {
  it('a customer can register as a seller', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).post(VENDOR_REGISTER).send(sellerBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await rolesOf(customer.user.id)).toEqual([ROLES.CUSTOMER, ROLES.VENDOR]);
  });

  it('an approved affiliate cannot: 409, no seller profile, roles untouched', async () => {
    const admin = await adminAccount();
    const affiliate = await approvedAffiliate(admin);
    const before = await rolesOf(affiliate.user.id);

    const res = await authed(affiliate.token).post(VENDOR_REGISTER).send(sellerBody());

    expect(res.status).toBe(409);
    expect(res.body.message).toBe(ACCOUNT_TYPE_MESSAGES.AFFILIATE_CANNOT_SELL);
    expect(await SellerProfile.countDocuments({ user: affiliate.user.id })).toBe(0);
    expect(await rolesOf(affiliate.user.id)).toEqual(before);
    expect(before).toContain(ROLES.AFFILIATE);
  });

  it.each([AFFILIATE_STATUS.PENDING, AFFILIATE_STATUS.SUSPENDED])(
    'neither can an account whose affiliate profile is %s',
    async (status) => {
      const applicant = await applyAsAffiliate();
      await AffiliateProfile.updateOne({ _id: applicant.affiliateId }, { $set: { status } });

      const res = await authed(applicant.token).post(VENDOR_REGISTER).send(sellerBody());

      expect(res.status).toBe(409);
      expect(await SellerProfile.countDocuments({ user: applicant.user.id })).toBe(0);
      expect(await rolesOf(applicant.user.id)).not.toContain(ROLES.VENDOR);
    },
  );

  it.each([AFFILIATE_STATUS.REJECTED, AFFILIATE_STATUS.CLOSED])(
    'an account whose affiliate profile is %s can',
    async (status) => {
      const applicant = await applyAsAffiliate();
      await AffiliateProfile.updateOne({ _id: applicant.affiliateId }, { $set: { status } });

      const res = await authed(applicant.token).post(VENDOR_REGISTER).send(sellerBody());

      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(await rolesOf(applicant.user.id)).toContain(ROLES.VENDOR);
    },
  );

  it('is race-safe: an AFFILIATE role landing after the check still refuses, and leaves no profile', async () => {
    const customer = await makeUser();
    // The read that the check makes sees a customer...
    vi.spyOn(User, 'findById').mockImplementationOnce(() => ({
      select: async () => ({ roles: [ROLES.CUSTOMER] }),
    }));
    // ...but by the time the role is written, the account is an affiliate.
    await User.updateOne({ _id: customer._id }, { $set: { roles: [ROLES.AFFILIATE] } });

    await expect(sellerService.registerSeller(customer._id, sellerBody())).rejects.toMatchObject({
      statusCode: 409,
      message: ACCOUNT_TYPE_MESSAGES.AFFILIATE_CANNOT_SELL,
    });

    expect(await SellerProfile.countDocuments({ user: customer._id })).toBe(0);
    expect(await rolesOf(customer._id)).toEqual([ROLES.AFFILIATE]);
  });
});

describe('becoming an affiliate', () => {
  it('a customer becomes one through the signup application and an approval', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate();
    expect(applicant.user.roles).toEqual([ROLES.CUSTOMER]);

    const res = await authed(admin.token)
      .post(`${ADMIN}/affiliates/${applicant.affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await rolesOf(applicant.user.id)).toEqual([ROLES.CUSTOMER, ROLES.AFFILIATE]);
    const me = await authed(applicant.token).get(`${AUTH}/me`);
    expect(me.body.data.user.accountType).toBe(ROLES.AFFILIATE);
  });

  it('a vendor cannot: approval refused with 409, application and roles untouched', async () => {
    const admin = await adminAccount();
    const vendor = await registerAndLogin({ role: ROLES.VENDOR });
    // How such an application exists at all: legacy data from before the rule.
    const profile = await AffiliateProfile.create({
      user: vendor.user.id,
      displayName: 'Vendor Promotions',
      referralCode: `VEND${Date.now().toString(36).toUpperCase().slice(-6)}`,
      status: AFFILIATE_STATUS.PENDING,
    });
    const before = await rolesOf(vendor.user.id);

    const res = await authed(admin.token)
      .post(`${ADMIN}/affiliates/${profile._id}/review`)
      .send({ decision: 'ACTIVATE' });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe(ACCOUNT_TYPE_MESSAGES.SELLER_CANNOT_AFFILIATE);
    expect((await AffiliateProfile.findById(profile._id)).status).toBe(AFFILIATE_STATUS.PENDING);
    expect(await rolesOf(vendor.user.id)).toEqual(before);
    expect(before).not.toContain(ROLES.AFFILIATE);
  });

  it('nor can an account with a live shop whose VENDOR role was removed', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate();
    await makeSeller({ user: { _id: applicant.user.id }, status: SELLER_STATUS.APPROVED });

    const res = await authed(admin.token)
      .post(`${ADMIN}/affiliates/${applicant.affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });

    expect(res.status).toBe(409);
    expect(await rolesOf(applicant.user.id)).toEqual([ROLES.CUSTOMER]);
  });

  it('is race-safe: a VENDOR role landing after the check still refuses, and the approval rolls back', async () => {
    const admin = await adminAccount();
    const applicant = await applyAsAffiliate();
    vi.spyOn(User, 'findById').mockImplementationOnce(() => ({
      select: async () => ({ roles: [ROLES.CUSTOMER] }),
    }));
    await User.updateOne({ _id: applicant.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

    await expect(
      affiliateService.activate(applicant.affiliateId, { actorId: admin.user.id }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect((await AffiliateProfile.findById(applicant.affiliateId)).status).toBe(
      AFFILIATE_STATUS.PENDING,
    );
    expect(await rolesOf(applicant.user.id)).toEqual([ROLES.CUSTOMER, ROLES.VENDOR]);
  });

  it('a legacy VENDOR + AFFILIATE account can still be suspended and closed', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const review = (decision) =>
      authed(admin.token)
        .post(`${ADMIN}/affiliates/${legacy.affiliateId}/review`)
        .send({ decision, reason: 'Routine check' });

    expect((await review('SUSPEND')).status).toBe(200);
    expect(await rolesOf(legacy.userId)).toEqual(
      expect.arrayContaining([ROLES.VENDOR, ROLES.AFFILIATE]),
    );

    // Reinstating would re-grant the affiliate side of the conflict: refused.
    expect((await review('ACTIVATE')).status).toBe(409);

    expect((await review('CLOSE')).status).toBe(200);
    expect(await rolesOf(legacy.userId)).not.toContain(ROLES.AFFILIATE);
    expect(await rolesOf(legacy.userId)).toContain(ROLES.VENDOR);
  });
});

/* ========================================================================== *
 * Admin roles endpoint and list
 * ========================================================================== */

describe('admin setRoles', () => {
  it('refuses VENDOR + AFFILIATE with 422 on body.roles, and changes nothing', async () => {
    const admin = await adminAccount();
    const target = await makeUser();
    const versionBefore = (await User.findById(target._id)).tokenVersion;

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${target._id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.VENDOR, ROLES.AFFILIATE] });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Resolve account type/);
    expect(res.body.errors).toEqual([expect.objectContaining({ field: 'body.roles' })]);
    const after = await User.findById(target._id);
    expect([...after.roles]).toEqual([ROLES.CUSTOMER]);
    expect(after.tokenVersion).toBe(versionBefore);
  });

  it('still lets an administrator drop one side of a legacy conflict', async () => {
    const admin = await adminAccount();
    const legacy = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR, ROLES.AFFILIATE] });

    const res = await authed(admin.token)
      .patch(`${ADMIN}/users/${legacy._id}/roles`)
      .send({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.user).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: false });
  });
});

describe('admin user list', () => {
  it('carries accountType and roleConflict, and filters to conflicts', async () => {
    const admin = await adminAccount();
    const customer = await makeUser();
    const vendor = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });
    const conflict = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.AFFILIATE, ROLES.VENDOR] });

    const all = await authed(admin.token).get(`${ADMIN}/users?limit=100`);
    expect(all.status).toBe(200);
    const row = (id) => all.body.data.find((user) => user.id === String(id));
    expect(row(customer._id)).toMatchObject({ accountType: ROLES.CUSTOMER, roleConflict: false });
    expect(row(vendor._id)).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: false });
    expect(row(conflict._id)).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: true });

    const only = await authed(admin.token).get(`${ADMIN}/users?roleConflict=true&limit=100`);
    expect(only.status).toBe(200);
    expect(only.body.data.length).toBeGreaterThan(0);
    expect(only.body.data.every((user) => user.roleConflict)).toBe(true);
    expect(only.body.data.map((user) => user.id)).toContain(String(conflict._id));
    expect(only.body.data.map((user) => user.id)).not.toContain(String(vendor._id));

    const unfiltered = await authed(admin.token).get(`${ADMIN}/users?roleConflict=false&limit=100`);
    expect(unfiltered.body.data.map((user) => user.id)).toContain(String(vendor._id));

    expect((await authed(admin.token).get(`${ADMIN}/users?roleConflict=maybe`)).status).toBe(422);
  });
});

/* ========================================================================== *
 * Resolving a legacy account
 * ========================================================================== */

describe('POST /admin/users/:userId/account-type', () => {
  it('keep VENDOR: closes the affiliate profile, drops AFFILIATE, keeps paid history', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const paid = await Commission.create({
      affiliate: legacy.affiliateId,
      order: new mongoose.Types.ObjectId(),
      orderNumber: 'ORD-PAID-1',
      channel: CHANNELS.B2C,
      basisAmount: 100000,
      rateBasisPoints: 500,
      amount: 5000,
      status: COMMISSION_STATUS.PAID,
    });
    const versionBefore = (await User.findById(legacy.userId)).tokenVersion;

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'VENDOR',
      reason: 'Owner chose to keep selling',
    });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.user).toMatchObject({ accountType: ROLES.VENDOR, roleConflict: false });
    expect(res.body.data.user.roles).not.toContain(ROLES.AFFILIATE);

    const user = await User.findById(legacy.userId);
    expect([...user.roles]).toEqual(expect.arrayContaining([ROLES.CUSTOMER, ROLES.VENDOR]));
    expect(user.roles).not.toContain(ROLES.AFFILIATE);
    expect(user.tokenVersion).toBe(versionBefore + 1);

    // Closed, not deleted; the shop is untouched; the paid commission is as it was.
    expect((await AffiliateProfile.findById(legacy.affiliateId)).status).toBe(
      AFFILIATE_STATUS.CLOSED,
    );
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.APPROVED);
    const kept = await Commission.findById(paid._id).lean();
    expect(kept).toMatchObject({ status: COMMISSION_STATUS.PAID, amount: 5000 });

    const audit = await AuditLog.findOne({
      action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
      resourceId: user._id,
    }).lean();
    expect(audit).toBeTruthy();
    expect(String(audit.actor)).toBe(admin.user.id);
    expect(audit.after).toMatchObject({ keep: 'VENDOR', reason: 'Owner chose to keep selling' });
    expect(audit.before.roles).toContain(ROLES.AFFILIATE);
    expect(audit.after.roles).not.toContain(ROLES.AFFILIATE);

    // The old session is over.
    expect((await authed(legacy.token).get(`${AUTH}/me`)).status).toBe(401);
  });

  it('keep VENDOR is refused while commission is unpaid, and nothing changes', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const owed = await Commission.create({
      affiliate: legacy.affiliateId,
      order: new mongoose.Types.ObjectId(),
      orderNumber: 'ORD-OWED-1',
      channel: CHANNELS.B2C,
      basisAmount: 100000,
      rateBasisPoints: 500,
      amount: 5000,
      status: COMMISSION_STATUS.PAYABLE,
    });

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'VENDOR',
      reason: 'Owner chose to keep selling',
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/1 commission not yet paid out/);
    expect((await AffiliateProfile.findById(legacy.affiliateId)).status).toBe(
      AFFILIATE_STATUS.ACTIVE,
    );
    expect(await rolesOf(legacy.userId)).toEqual(
      expect.arrayContaining([ROLES.VENDOR, ROLES.AFFILIATE]),
    );
    expect(await Commission.findById(owed._id).lean()).toMatchObject({
      status: COMMISSION_STATUS.PAYABLE,
      amount: 5000,
    });
  });

  it('keep AFFILIATE: suspends the shop, drops VENDOR, deletes nothing', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.user).toMatchObject({ accountType: ROLES.AFFILIATE, roleConflict: false });

    expect(await rolesOf(legacy.userId)).not.toContain(ROLES.VENDOR);
    expect(await rolesOf(legacy.userId)).toContain(ROLES.AFFILIATE);
    const seller = await SellerProfile.findById(legacy.seller._id);
    expect(seller.status).toBe(SELLER_STATUS.SUSPENDED);
    expect((await AffiliateProfile.findById(legacy.affiliateId)).status).toBe(
      AFFILIATE_STATUS.ACTIVE,
    );

    const audit = await AuditLog.findOne({
      action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
      resourceId: new mongoose.Types.ObjectId(legacy.userId),
    }).lean();
    expect(audit.after).toMatchObject({ keep: 'AFFILIATE' });

    // The kept affiliate can be suspended and reinstated as normal...
    const review = (decision) =>
      authed(admin.token)
        .post(`${ADMIN}/affiliates/${legacy.affiliateId}/review`)
        .send({ decision, reason: 'Routine check' });
    expect((await review('SUSPEND')).status).toBe(200);
    expect((await review('ACTIVATE')).status).toBe(200);

    // ...and the suspended shop cannot be put back on sale under it.
    const reinstate = await authed(admin.token)
      .post(`${ADMIN}/sellers/${legacy.seller._id}/suspension`)
      .send({ suspended: false, reason: 'Trying to reinstate' });
    expect(reinstate.status).toBe(409);
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.SUSPENDED);
  });

  it('keep AFFILIATE is refused while the shop has an open order', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const buyer = await registerAndLogin();
    await placeOrder(buyer.token, await productFor(legacy.seller));
    expect(await Order.countDocuments({ sellers: legacy.seller._id })).toBe(1);

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/1 open retail order\b/);
    expect(res.body.message).toMatch(/delivered or cancelled/);
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.APPROVED);
    expect(await rolesOf(legacy.userId)).toEqual(
      expect.arrayContaining([ROLES.VENDOR, ROLES.AFFILIATE]),
    );
  });

  it('keep AFFILIATE is refused while the shop has an active replacement request', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const buyer = await makeUser();
    const request = await ReplacementRequest.create({
      requestNumber: `RR-TEST-${new mongoose.Types.ObjectId().toString().slice(-8)}`,
      order: new mongoose.Types.ObjectId(),
      orderNumber: 'ORD-RR-1',
      item: new mongoose.Types.ObjectId(),
      buyer: buyer._id,
      seller: legacy.seller._id,
      product: { id: new mongoose.Types.ObjectId(), name: 'Rice 5kg' },
      quantity: 1,
      reason: 'DAMAGED',
      description: 'Bag arrived torn',
      deliveredAt: new Date(),
      windowEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    expect(ReplacementRequest.ACTIVE).toContain(request.status);

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/1 active replacement request\b/);
    expect(res.body.message).toMatch(/finished first/);
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.APPROVED);
    expect(await rolesOf(legacy.userId)).toEqual(
      expect.arrayContaining([ROLES.VENDOR, ROLES.AFFILIATE]),
    );

    // A finished request no longer holds the shop open.
    await ReplacementRequest.updateOne({ _id: request._id }, { $set: { status: 'COMPLETED' } });
    const done = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.SUSPENDED);
  });

  it('keep AFFILIATE is refused while seller earnings are unpaid', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const entry = await SettlementLedgerEntry.create({
      referenceKey: `test:${legacy.seller._id}:earning`,
      type: 'SELLER_EARNING',
      direction: 'CREDIT',
      payeeType: PAYEE_TYPE.SELLER,
      seller: legacy.seller._id,
      amount: 25000,
      state: LEDGER_STATE.HELD,
    });

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/1 earning entry not yet paid out/);
    expect((await SellerProfile.findById(legacy.seller._id)).status).toBe(SELLER_STATUS.APPROVED);
    expect(await SettlementLedgerEntry.findById(entry._id).lean()).toMatchObject({
      state: LEDGER_STATE.HELD,
      amount: 25000,
    });
  });

  it('answers 409 for an account that does not hold both', async () => {
    const admin = await adminAccount();
    const vendor = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });

    const res = await resolve(admin.token, vendor._id, { keep: 'VENDOR', reason: 'Just checking' });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe(ACCOUNT_TYPE_MESSAGES.NO_CONFLICT);
  });

  it('answers 404 for an unknown account, 422 for a bad body, 400 on yourself', async () => {
    const admin = await adminAccount();
    const legacy = await makeUser({ roles: [ROLES.VENDOR, ROLES.AFFILIATE] });

    expect(
      (await resolve(admin.token, new mongoose.Types.ObjectId(), { keep: 'VENDOR', reason: 'Valid reason' }))
        .status,
    ).toBe(404);
    expect((await resolve(admin.token, legacy._id, { keep: 'ADMIN', reason: 'Valid reason' })).status).toBe(422);
    expect((await resolve(admin.token, legacy._id, { keep: 'VENDOR', reason: ' no ' })).status).toBe(422);
    expect((await resolve(admin.token, legacy._id, { keep: 'VENDOR' })).status).toBe(422);
    expect((await resolve(admin.token, admin.user.id, { keep: 'VENDOR', reason: 'Valid reason' })).status).toBe(
      400,
    );
    expect(await rolesOf(legacy._id)).toEqual([ROLES.VENDOR, ROLES.AFFILIATE]);
  });

  it('refuses a non-admin with 403', async () => {
    const customer = await registerAndLogin();
    const legacy = await makeUser({ roles: [ROLES.VENDOR, ROLES.AFFILIATE] });

    const res = await resolve(customer.token, legacy._id, { keep: 'VENDOR', reason: 'Valid reason' });

    expect(res.status).toBe(403);
    expect(await rolesOf(legacy._id)).toEqual([ROLES.VENDOR, ROLES.AFFILIATE]);
  });

  it('works for a legacy account with roles and no profiles behind them', async () => {
    const admin = await adminAccount();
    const legacy = await makeUser({ roles: [ROLES.VENDOR, ROLES.AFFILIATE] });

    const res = await resolve(admin.token, legacy._id, { keep: 'AFFILIATE', reason: 'Valid reason' });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await rolesOf(legacy._id)).toEqual([ROLES.AFFILIATE]);
  });
});

/* ========================================================================== *
 * The affiliate workspace refuses a legacy VENDOR + AFFILIATE account
 * ========================================================================== */

describe('affiliate workspace while VENDOR + AFFILIATE is unresolved', () => {
  const AFFILIATE = '/api/v1/affiliate';

  const workspaceCalls = (token) => [
    ['PATCH /me', authed(token).patch(`${AFFILIATE}/me`).send({})],
    ['GET /dashboard', authed(token).get(`${AFFILIATE}/dashboard`)],
    ['GET /referrals', authed(token).get(`${AFFILIATE}/referrals`)],
    ['GET /commissions', authed(token).get(`${AFFILIATE}/commissions`)],
    [
      'GET /commissions/:id',
      authed(token).get(`${AFFILIATE}/commissions/${new mongoose.Types.ObjectId()}`),
    ],
    ['GET /payouts/balance', authed(token).get(`${AFFILIATE}/payouts/balance`)],
    ['GET /payouts/destination', authed(token).get(`${AFFILIATE}/payouts/destination`)],
    ['PUT /payouts/destination', authed(token).put(`${AFFILIATE}/payouts/destination`).send({})],
    ['GET /payouts', authed(token).get(`${AFFILIATE}/payouts`)],
    ['POST /payouts', authed(token).post(`${AFFILIATE}/payouts`).send({})],
    ['GET /payouts/history', authed(token).get(`${AFFILIATE}/payouts/history`)],
    [
      'GET /payouts/:id',
      authed(token).get(`${AFFILIATE}/payouts/${new mongoose.Types.ObjectId()}`),
    ],
  ];

  it('refuses every workspace route with the shared "needs review" message', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);

    for (const [label, call] of workspaceCalls(legacy.token)) {
      const res = await call;
      expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(403);
      expect(res.body.message, label).toBe(ACCOUNT_TYPE_MESSAGES.ROLE_CONFLICT);
      expect(res.body.errors, label).toEqual([{ field: 'accountType', message: 'ROLE_CONFLICT' }]);
    }
  });

  it('keeps the status lookup, the vendor workspace and the money untouched', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    const owed = await Commission.create({
      affiliate: legacy.affiliateId,
      order: new mongoose.Types.ObjectId(),
      orderNumber: 'ORD-OWED-GUARD',
      channel: CHANNELS.B2C,
      basisAmount: 100000,
      rateBasisPoints: 500,
      amount: 5000,
      status: COMMISSION_STATUS.PAYABLE,
    });

    // The apps read the affiliate status here to show the "needs review" notice.
    const me = await authed(legacy.token).get(`${AFFILIATE}/me`);
    expect(me.status, JSON.stringify(me.body)).toBe(200);

    // The Vendor workspace is the one this account keeps using.
    const vendor = await authed(legacy.token).get('/api/v1/vendor/me');
    expect(vendor.status, JSON.stringify(vendor.body)).toBe(200);
    expect(vendor.body.data.isSeller).toBe(true);

    // Nothing about the affiliate's money changed.
    expect((await AffiliateProfile.findById(legacy.affiliateId)).status).toBe(
      AFFILIATE_STATUS.ACTIVE,
    );
    expect(await Commission.findById(owed._id).lean()).toMatchObject({
      status: COMMISSION_STATUS.PAYABLE,
      amount: 5000,
    });
  });

  it('opens again by itself once an administrator keeps AFFILIATE', async () => {
    const admin = await adminAccount();
    const legacy = await legacyConflict(admin);
    expect((await authed(legacy.token).get(`${AFFILIATE}/dashboard`)).status).toBe(403);

    const res = await resolve(admin.token, legacy.userId, {
      keep: 'AFFILIATE',
      reason: 'Owner chose to keep promoting',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // Resolving signs the account out; a fresh session reaches the workspace.
    const fresh = await api()
      .post(`${AUTH}/login`)
      .send({ email: legacy.email, password: legacy.password });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
    const dashboard = await authed(fresh.body.data.accessToken).get(`${AFFILIATE}/dashboard`);
    expect(dashboard.status, JSON.stringify(dashboard.body)).toBe(200);
  });

  it('does not affect an ordinary affiliate', async () => {
    const admin = await adminAccount();
    const affiliate = await approvedAffiliate(admin);
    expect((await authed(affiliate.token).get(`${AFFILIATE}/dashboard`)).status).toBe(200);
    expect((await authed(affiliate.token).get(`${AFFILIATE}/payouts/balance`)).status).toBe(200);
  });
});
