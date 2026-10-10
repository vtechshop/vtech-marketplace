import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { PERMISSIONS } from '../../src/constants/permissions.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Cart from '../../src/models/Cart.js';
import Address from '../../src/models/Address.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * ==========================================================================
 *  AN EXISTING ACCOUNT BECOMES A BUSINESS BUYER
 * ==========================================================================
 *
 * `B2B_BUYER` could be chosen at signup and nowhere else, so a customer who
 * wanted wholesale had to register a second account. `POST
 * /customer/b2b/register` adds the role to the account they already have.
 *
 * What has to hold, in the order a mistake would cost:
 *
 *   - it acts on the CALLER's account, and cannot be pointed at anyone else's
 *   - it ADDS a role: nothing the account already held is lost
 *   - it grants the business buyer's permissions and no more — never ADMIN,
 *     never VENDOR, whatever the request body says
 *   - asked twice, it changes the account once
 *   - what the customer already owned is exactly as it was
 */

const REGISTER = '/api/v1/customer/b2b/register';
const RFQS = '/api/v1/customer/b2b/rfqs';
const RETAIL_ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const ME = '/api/v1/auth/me';

const rolesOf = async (userId) => [...(await User.findById(userId)).roles];

/** A retail order, an address and a cart line — a customer's own things. */
async function customerWithHistory() {
  const sellerAccount = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: sellerAccount.user.id } });
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 500, 'buckets.ALL.available': 500 } },
  );

  const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
  const placed = await authed(customer.token)
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  // Something left in the cart, too.
  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });

  return { customer, orderId: placed.body.data.order.id, addressId: address.body.data.address.id };
}

describe('POST /customer/b2b/register', () => {
  it('adds the business buyer role to a signed-in customer', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });
    expect(await rolesOf(customer.user.id)).toEqual([ROLES.CUSTOMER]);

    const res = await authed(customer.token).post(REGISTER).send();

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.changed).toBe(true);
    expect(res.body.data.user.id).toBe(customer.user.id);
    expect(res.body.data.user.roles).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
    expect(await rolesOf(customer.user.id)).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
  });

  it('answers with the account as every other endpoint presents it — and no secret', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(customer.token).post(REGISTER).send();
    const me = await authed(customer.token).get(ME);

    expect(res.body.data.user).toEqual(me.body.data.user);
    expect(res.body.data.user).not.toHaveProperty('password');
    expect(res.body.data.user).not.toHaveProperty('tokenVersion');
  });

  it('grants the business buyer permissions, on the SAME session', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    // Before: browsing is allowed, asking for a quote is not.
    expect((await authed(customer.token).get(RFQS)).status).toBe(403);

    const res = await authed(customer.token).post(REGISTER).send();
    expect(res.body.data.user.permissions).toEqual(
      expect.arrayContaining([PERMISSIONS.B2B_QUOTE_REQUEST, PERMISSIONS.B2B_ORDER_PLACE]),
    );

    // After: the token issued before the change opens the wholesale desk. The
    // server resolves permissions from the account on every request, so nobody
    // is signed out to make this take effect.
    expect((await authed(customer.token).get(RFQS)).status).toBe(200);
    expect((await authed(customer.token).get(ME)).status).toBe(200);
  });
});

describe('it adds a role and takes none away', () => {
  it('keeps CUSTOMER', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(customer.token).post(REGISTER).send();

    const roles = await rolesOf(customer.user.id);
    expect(roles).toContain(ROLES.CUSTOMER);
    expect(roles).toContain(ROLES.B2B_BUYER);
    expect(roles).toHaveLength(2);
  });

  it('keeps every other role the account already held', async () => {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: account.user.id }, { $addToSet: { roles: ROLES.AFFILIATE } });
    expect(await rolesOf(account.user.id)).toEqual([ROLES.CUSTOMER, ROLES.AFFILIATE]);

    const res = await authed(account.token).post(REGISTER).send();

    expect(res.status).toBe(200);
    expect(await rolesOf(account.user.id)).toEqual([ROLES.CUSTOMER, ROLES.AFFILIATE, ROLES.B2B_BUYER]);
  });

  it('keeps a seller a seller', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const before = await rolesOf(account.user.id);
    expect(before).toContain(ROLES.VENDOR);

    await authed(account.token).post(REGISTER).send();

    expect(await rolesOf(account.user.id)).toEqual([...before, ROLES.B2B_BUYER]);
  });
});

describe('asked twice', () => {
  it('succeeds again and changes nothing more', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    const first = await authed(customer.token).post(REGISTER).send();
    const second = await authed(customer.token).post(REGISTER).send();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.data.changed).toBe(true);
    expect(second.body.data.changed).toBe(false);
    expect(second.body.data.user.roles).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);

    const roles = await rolesOf(customer.user.id);
    expect(roles.filter((role) => role === ROLES.B2B_BUYER)).toHaveLength(1);
    expect(roles).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
  });

  it('holds one role when the two requests arrive together', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    const answers = await Promise.all([
      authed(customer.token).post(REGISTER).send(),
      authed(customer.token).post(REGISTER).send(),
      authed(customer.token).post(REGISTER).send(),
    ]);

    expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
    expect(await rolesOf(customer.user.id)).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
    // Exactly one of them was the change, and exactly one change was recorded.
    expect(answers.filter((res) => res.body.data.changed)).toHaveLength(1);
    expect(
      await AuditLog.countDocuments({ action: AUDIT_ACTIONS.USER_ROLES_CHANGED, resourceId: customer.user.id }),
    ).toBe(1);
  });

  it('is a no-op for an account registered as a business buyer', async () => {
    const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const before = await rolesOf(buyer.user.id);
    const tokenVersion = (await User.findById(buyer.user.id)).tokenVersion;

    const res = await authed(buyer.token).post(REGISTER).send();

    expect(res.status).toBe(200);
    expect(res.body.data.changed).toBe(false);
    expect(await rolesOf(buyer.user.id)).toEqual(before);
    expect((await User.findById(buyer.user.id)).tokenVersion).toBe(tokenVersion);
  });
});

describe('SECURITY: whose account, and how much', () => {
  it('refuses a caller who is not signed in', async () => {
    const res = await api().post(REGISTER).send();

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('refuses a token that is not a session', async () => {
    const res = await api().post(REGISTER).set('Authorization', 'Bearer not-a-real-token').send();
    expect(res.status).toBe(401);
  });

  it('cannot be pointed at another account — an id in the body is not read', async () => {
    const caller = await registerAndLogin({ role: ROLES.CUSTOMER });
    const bystander = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(caller.token)
      .post(REGISTER)
      .send({ userId: bystander.user.id, id: bystander.user.id, user: bystander.user.id });

    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(caller.user.id);
    // The caller was upgraded. The account named in the body was not touched.
    expect(await rolesOf(caller.user.id)).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
    expect(await rolesOf(bystander.user.id)).toEqual([ROLES.CUSTOMER]);
  });

  it('cannot be pointed at another account through the address either', async () => {
    const caller = await registerAndLogin({ role: ROLES.CUSTOMER });
    const bystander = await registerAndLogin({ role: ROLES.CUSTOMER });

    const byPath = await authed(caller.token).post(`${REGISTER}/${bystander.user.id}`).send();
    const byQuery = await authed(caller.token).post(`${REGISTER}?userId=${bystander.user.id}`).send();

    expect(byPath.status).toBe(404);
    expect(byQuery.status).toBe(200);
    expect(byQuery.body.data.user.id).toBe(caller.user.id);
    expect(await rolesOf(bystander.user.id)).toEqual([ROLES.CUSTOMER]);
  });

  it('grants B2B_BUYER and nothing else, whatever roles the body asks for', async () => {
    const caller = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(caller.token)
      .post(REGISTER)
      .send({ role: ROLES.ADMIN, roles: [ROLES.ADMIN, ROLES.VENDOR], permissions: ['admin:panel:access'] });

    expect(res.status).toBe(200);
    const roles = await rolesOf(caller.user.id);
    expect(roles).toEqual([ROLES.CUSTOMER, ROLES.B2B_BUYER]);
    expect(roles).not.toContain(ROLES.ADMIN);
    expect(roles).not.toContain(ROLES.VENDOR);
    expect(res.body.data.user.permissions).not.toContain(PERMISSIONS.ADMIN_PANEL_ACCESS);
    // And the admin console is as closed to them as it was.
    expect((await authed(caller.token).get('/api/v1/admin/users')).status).toBe(403);
  });

  it('leaves the session as it was: no token is revoked, none is issued', async () => {
    const caller = await registerAndLogin({ role: ROLES.CUSTOMER });
    const before = (await User.findById(caller.user.id)).tokenVersion;

    const res = await authed(caller.token).post(REGISTER).send();

    expect((await User.findById(caller.user.id)).tokenVersion).toBe(before);
    expect(res.body.data).not.toHaveProperty('accessToken');
    expect(res.body.data).not.toHaveProperty('refreshToken');
  });

  it('is refused to a suspended account, like everything else', async () => {
    const caller = await registerAndLogin({ role: ROLES.CUSTOMER });
    await User.updateOne({ _id: caller.user.id }, { $set: { status: 'SUSPENDED' } });

    const res = await authed(caller.token).post(REGISTER).send();

    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThanOrEqual(403);
    expect(await rolesOf(caller.user.id)).toEqual([ROLES.CUSTOMER]);
  });
});

describe('what the customer already had', () => {
  it('is exactly as it was: the order, the address and the cart', async () => {
    const { customer, orderId, addressId } = await customerWithHistory();
    const snapshot = async () => ({
      order: (await Order.findById(orderId)).toObject(),
      address: (await Address.findById(addressId)).toObject(),
      cart: (await Cart.findOne({ user: customer.user.id })).toObject(),
      orders: await Order.countDocuments({ user: customer.user.id }),
    });
    const before = await snapshot();

    const res = await authed(customer.token).post(REGISTER).send();
    expect(res.status).toBe(200);

    expect(await snapshot()).toEqual(before);
    expect(before.order.channel).toBe(CHANNELS.B2C);
    expect(before.cart.items).toHaveLength(1);
  });

  it('is still reachable the retail way after the upgrade', async () => {
    const { customer, orderId, addressId } = await customerWithHistory();

    await authed(customer.token).post(REGISTER).send();

    const list = await authed(customer.token).get(RETAIL_ORDERS);
    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).toEqual([orderId]);

    const order = await authed(customer.token).get(`${RETAIL_ORDERS}/${orderId}`);
    expect(order.status).toBe(200);
    expect(order.body.data.order.channel).toBe(CHANNELS.B2C);

    const addresses = await authed(customer.token).get(ADDRESSES);
    expect(addresses.body.data.addresses.map((address) => address.id)).toContain(addressId);

    const cart = await authed(customer.token).get(CART);
    expect(cart.status).toBe(200);
    expect(cart.body.data.cart.lines).toHaveLength(1);
  });

  it('still belongs to them alone: another upgraded account cannot read it', async () => {
    const { orderId } = await customerWithHistory();
    const stranger = await registerAndLogin({ role: ROLES.CUSTOMER });
    await authed(stranger.token).post(REGISTER).send();

    expect((await authed(stranger.token).get(`${RETAIL_ORDERS}/${orderId}`)).status).toBe(404);
    expect((await authed(stranger.token).get(`/api/v1/customer/b2b/orders/${orderId}`)).status).toBe(404);
  });
});

describe('the audit log', () => {
  it('records the role change once, by the account holder, with before and after', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    await authed(customer.token).post(REGISTER).send();
    await authed(customer.token).post(REGISTER).send();

    const entries = await AuditLog.find({
      action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
      resourceType: 'User',
      resourceId: customer.user.id,
    });
    // The second call changed nothing, so it recorded nothing.
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry.actor.toString()).toBe(customer.user.id);
    expect(entry.before).toEqual({ roles: [ROLES.CUSTOMER] });
    expect(entry.after).toEqual({ roles: [ROLES.CUSTOMER, ROLES.B2B_BUYER] });
  });
});
