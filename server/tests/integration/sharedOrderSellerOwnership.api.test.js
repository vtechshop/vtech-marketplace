import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import Shipment from '../../src/models/Shipment.js';
import inventoryService from '../../src/services/inventory.service.js';
import { ROLES } from '../../src/constants/roles.js';
import { CHANNELS, ORDER_STATUS, PRODUCT_STATUS } from '../../src/constants/status.js';

/**
 * ==========================================================================
 *  ON A SHARED ORDER, A SELLER OWNS THEIR OWN LINES — AND ONLY THOSE
 * ==========================================================================
 *
 * One retail order can carry lines from several sellers: `Order.sellers[]`
 * lists them and every item names the seller that owes it. Seeing the order is
 * decided by membership — that is right, because a seller must be able to open
 * the order they have goods on. What is NOT decided by membership is whose
 * goods those are.
 *
 * Two things went with membership when they should have gone with the line:
 *
 *   1. The vendor console was served the BUYER's view of the order, which
 *      itemises every line — so each seller read their competitors' product
 *      names, SKUs, quantities and unit prices.
 *   2. `createShipment` defaulted to every unshipped line on the order and
 *      accepted an explicit line naming any item on it, then stamped the
 *      consignment with the caller's seller id — so one seller could ship
 *      another's goods under their own name.
 *
 * Everything below runs through the real endpoints as two real sellers, one
 * customer and one administrator.
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const VENDOR_ORDERS = '/api/v1/vendor/b2b/orders';
const ADMIN_ORDERS = '/api/v1/admin/orders';
const sellerOrder = (orderId) => `${VENDOR_ORDERS}/${orderId}`;
const shipments = (orderId) => `${VENDOR_ORDERS}/${orderId}/shipments`;

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stockedProduct(seller, name) {
  const product = await makeProduct({
    seller,
    name,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } },
  );
  return product;
}

let alice;
let bob;
let aliceProduct;
let bobProduct;
let admin;

/**
 * One retail order holding a line from each seller, in processing.
 *
 * Checkout refuses such a cart now (one seller per order), so this is an order
 * placed before that rule: Alice's order through the real routes, rewritten as
 * the old checkout wrote the combined basket (tests/helpers/legacySharedOrder.js).
 */
async function sharedOrder() {
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());

  await authed(customer.token).post(`${CART}/items`).send({ productId: aliceProduct.id, quantity: 2 });

  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;
  await asLegacySharedOrder(orderId, [{ product: bobProduct, quantity: 2 }]);

  // Straight to PROCESSING: the shipment rules are what is under test, not the
  // route to them.
  await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.PROCESSING } });

  const order = await Order.findById(orderId);
  expect(order.sellers).toHaveLength(2);
  return { ...customer, orderId, order };
}

const lineOf = (order, sellerId) =>
  order.items.find((item) => String(item.seller) === String(sellerId));

beforeEach(async () => {
  admin = await adminAccount();
  alice = await sellerAccount();
  bob = await sellerAccount();
  aliceProduct = await stockedProduct(alice.seller, "Alice's Bench Grinder");
  bobProduct = await stockedProduct(bob.seller, "Bob's Torque Wrench");
});

describe('what a seller may see of a shared order', () => {
  it('shows a seller their own line, and never the other seller’s', async () => {
    const { orderId } = await sharedOrder();

    const seen = await authed(alice.token).get(sellerOrder(orderId));
    expect(seen.status).toBe(200);

    const { order } = seen.body.data;
    expect(order.items).toHaveLength(1);
    expect(order.items[0].name).toBe("Alice's Bench Grinder");
    expect(order.itemCount).toBe(1);
    expect(order.totalQuantity).toBe(2);
    expect(order.sharedWithOtherSellers).toBe(true);

    // Not a trace of the other seller's line, anywhere in the payload.
    expect(JSON.stringify(seen.body)).not.toContain("Bob's Torque Wrench");
    expect(JSON.stringify(seen.body)).not.toContain(bobProduct.sku);

    // What a seller still needs in order to fulfil is all there.
    expect(order.shippingAddress).toBeTruthy();
    expect(order.status).toBe(ORDER_STATUS.PROCESSING);
    expect(order.sellerTotals.lineTotal).toBeGreaterThan(0);
  });

  it('gives the other seller the same treatment, from their own side', async () => {
    const { orderId } = await sharedOrder();

    const seen = await authed(bob.token).get(sellerOrder(orderId));
    expect(seen.status).toBe(200);
    expect(seen.body.data.order.items).toHaveLength(1);
    expect(seen.body.data.order.items[0].name).toBe("Bob's Torque Wrench");
    expect(JSON.stringify(seen.body)).not.toContain("Alice's Bench Grinder");
  });

  it('scopes the seller’s order book the same way', async () => {
    const { orderId } = await sharedOrder();

    const list = await authed(alice.token).get(`${VENDOR_ORDERS}?channel=B2C`);
    expect(list.status).toBe(200);
    const listed = list.body.data.find((entry) => entry.id === orderId);
    expect(listed).toBeTruthy();
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].name).toBe("Alice's Bench Grinder");
    expect(JSON.stringify(list.body)).not.toContain("Bob's Torque Wrench");
  });

  it('is unchanged on a single-seller order', async () => {
    const customer = await registerAndLogin();
    const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
    await authed(customer.token).post(`${CART}/items`).send({ productId: aliceProduct.id, quantity: 2 });
    const placed = await authed(customer.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });
    const orderId = placed.body.data.order.id;

    const seen = await authed(alice.token).get(sellerOrder(orderId));
    expect(seen.status).toBe(200);

    const { order } = seen.body.data;
    const stored = await Order.findById(orderId);
    // Everything the seller saw before is still there.
    expect(order.items).toHaveLength(stored.items.length);
    expect(order.totals.grandTotal).toBe(stored.totals.grandTotal);
    expect(order.sharedWithOtherSellers).toBe(false);
  });
});

describe('what a seller may ship on a shared order', () => {
  it('ships only its own lines by default', async () => {
    const { orderId, order } = await sharedOrder();

    const created = await authed(alice.token)
      .post(shipments(orderId))
      .send({ idempotencyKey: 'alice-default-lines', carrier: 'BlueDart' });

    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { shipment } = created.body.data;
    expect(shipment.lines).toHaveLength(1);
    expect(shipment.lines[0].name).toBe("Alice's Bench Grinder");

    const stored = await Shipment.findById(shipment.id);
    expect(String(stored.seller)).toBe(String(alice.seller._id));
    expect(stored.lines).toHaveLength(1);
    expect(String(stored.lines[0].orderItem)).toBe(String(lineOf(order, alice.seller._id)._id));
  });

  it('refuses a line that belongs to the other seller', async () => {
    const { orderId, order } = await sharedOrder();
    const bobLine = lineOf(order, bob.seller._id);

    const attempt = await authed(alice.token)
      .post(shipments(orderId))
      .send({
        idempotencyKey: 'alice-takes-bobs-line',
        lines: [{ orderItemId: bobLine._id.toString(), quantity: 1 }],
      });

    expect(attempt.status).toBe(400);
    // The refusal says nothing about what else is on the order.
    expect(attempt.body.message).toMatch(/not on this order/i);
    expect(attempt.body.message).not.toMatch(/Bob|Torque/i);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
  });

  it('refuses a mixed consignment outright, shipping neither line', async () => {
    const { orderId, order } = await sharedOrder();

    const attempt = await authed(alice.token)
      .post(shipments(orderId))
      .send({
        idempotencyKey: 'alice-mixed-consignment',
        lines: [
          { orderItemId: lineOf(order, alice.seller._id)._id.toString(), quantity: 1 },
          { orderItemId: lineOf(order, bob.seller._id)._id.toString(), quantity: 1 },
        ],
      });

    expect(attempt.status).toBe(400);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
  });

  it('leaves the other seller free to ship their own line afterwards', async () => {
    const { orderId, order } = await sharedOrder();

    const first = await authed(alice.token)
      .post(shipments(orderId))
      .send({ idempotencyKey: 'alice-ships-first' });
    expect(first.status).toBe(201);

    const second = await authed(bob.token)
      .post(shipments(orderId))
      .send({ idempotencyKey: 'bob-ships-second' });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data.shipment.lines).toHaveLength(1);
    expect(second.body.data.shipment.lines[0].name).toBe("Bob's Torque Wrench");

    const stored = await Shipment.find({ order: orderId }).sort({ createdAt: 1 });
    expect(stored).toHaveLength(2);
    expect(String(stored[0].seller)).toBe(String(alice.seller._id));
    expect(String(stored[1].seller)).toBe(String(bob.seller._id));

    // Each consignment carries exactly one line, and they are different lines.
    expect(String(stored[0].lines[0].orderItem)).not.toBe(String(stored[1].lines[0].orderItem));
  });

  it('tells a seller who has already shipped everything of theirs, without mentioning the rest', async () => {
    const { orderId } = await sharedOrder();

    expect(
      (await authed(alice.token).post(shipments(orderId)).send({ idempotencyKey: 'alice-all-1' }))
        .status,
    ).toBe(201);

    const again = await authed(alice.token)
      .post(shipments(orderId))
      .send({ idempotencyKey: 'alice-all-2' });

    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already been shipped/i);
  });
});

describe('everyone else is unaffected', () => {
  it('keeps a non-member seller out entirely', async () => {
    const { orderId } = await sharedOrder();
    const stranger = await sellerAccount();

    expect((await authed(stranger.token).get(sellerOrder(orderId))).status).toBe(404);
    expect(
      (await authed(stranger.token).post(shipments(orderId)).send({ idempotencyKey: 'stranger-1' }))
        .status,
    ).toBe(404);
  });

  it('leaves the customer’s own view of the whole order intact', async () => {
    const { token, orderId } = await sharedOrder();

    const seen = await authed(token).get(`${ORDERS}/${orderId}`);
    expect(seen.status).toBe(200);
    // The buyer bought both lines and still sees both.
    expect(seen.body.data.order.items).toHaveLength(2);
    const names = seen.body.data.order.items.map((item) => item.name);
    expect(names).toContain("Alice's Bench Grinder");
    expect(names).toContain("Bob's Torque Wrench");
    expect(seen.body.data.order.sellerTotals).toBeUndefined();
  });

  it('leaves the administrator’s view of the whole order intact', async () => {
    const { orderId } = await sharedOrder();

    const seen = await authed(admin.token).get(`${ADMIN_ORDERS}/${orderId}`);
    expect(seen.status).toBe(200);
    expect(seen.body.data.order.items).toHaveLength(2);
    expect(seen.body.data.order.sellerIds).toHaveLength(2);
  });

  it('cannot be bypassed through the retail channel of the same endpoint', async () => {
    const { orderId } = await sharedOrder();

    // The order book, asked for as retail rather than wholesale: same scoping.
    const list = await authed(alice.token).get(`${VENDOR_ORDERS}?channel=B2C`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain("Bob's Torque Wrench");

    // And the per-order read, whichever way it is reached.
    const detail = await authed(alice.token).get(sellerOrder(orderId));
    expect(detail.body.data.order.items).toHaveLength(1);
  });
});
