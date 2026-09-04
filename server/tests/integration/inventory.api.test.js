import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import Order from '../../src/models/Order.js';
import AuditLog from '../../src/models/AuditLog.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import Address from '../../src/models/Address.js';
import Cart from '../../src/models/Cart.js';
import inventoryService from '../../src/services/inventory.service.js';
import orderService from '../../src/services/order.service.js';
import categoryService from '../../src/services/category.service.js';
import { withTransaction } from '../../src/utils/withTransaction.js';
import { ROLES } from '../../src/constants/roles.js';
import { SELLER_STATUS, PRODUCT_STATUS, ORDER_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import { addressInput } from '../helpers/factories.js';

/**
 * Inventory, reservations and order integration.
 *
 * The claim this file exists to prove: STOCK CANNOT GO NEGATIVE AND CANNOT BE
 * SOLD TWICE, however many buyers arrive at the same moment. Everything else
 * here is secondary to that.
 */

const INV = '/api/v1/vendor/inventory';
let category;

beforeEach(async () => {
  category = await categoryService.createCategory({ name: 'Stock Test' });
});

async function approvedSeller() {
  const session = await registerAndLogin();
  await User.updateOne({ _id: session.user.id }, { $addToSet: { roles: ROLES.VENDOR } });

  const seller = await SellerProfile.create({
    user: session.user.id,
    businessName: `Stock Seller ${Math.round(performance.now() * 1000)}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: ['B2C', 'B2B'],
  });

  return { ...session, seller };
}

/** A published product with `onHand` units of stock. */
async function stockedProduct(seller, onHand = 10, overrides = {}) {
  const product = await Product.create({
    seller: seller._id,
    name: 'Kettle',
    sku: `SKU-${Math.round(performance.now() * 1000)}`,
    category: category._id,
    description: 'Test product',
    channels: ['B2C'],
    b2c: {
      mrp: toMinor('500.00'),
      retailPrice: toMinor('400.00'),
      taxRateBasisPoints: 0,
      deliveryChargeMinor: 0,
    },
    status: PRODUCT_STATUS.PUBLISHED,
    publishedAt: new Date(),
    media: [{ url: 'https://cdn.test/x.jpg', publicId: 'x', kind: 'IMAGE' }],
    ...overrides,
  });

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': onHand, 'buckets.ALL.available': onHand } },
  );

  return product;
}

/** A customer with the product in their cart and an address saved. */
async function buyerWithCart(product, quantity = 1) {
  const session = await registerAndLogin();

  const address = await Address.create({
    ...addressInput(),
    user: session.user.id,
    isDefault: true,
  });

  await Cart.create({
    user: session.user.id,
    channel: 'B2C',
    items: [{ product: product._id, quantity }],
  });

  return { ...session, addressId: address._id.toString() };
}

const availableOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.available;
const reservedOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL.reserved;

/* -------------------------------------------------------------------------- */

describe('inventory provisioning', () => {
  it('creates a zero-stock record when a product is created', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 0);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory).not.toBeNull();
    expect(inventory.buckets.ALL.available).toBe(0);
    // A product with no stock set is NOT unlimited.
    expect(inventory.trackInventory).toBe(true);
  });

  it('keeps exactly one inventory record per product under concurrent access', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 5);
    await Inventory.syncIndexes();

    await Promise.allSettled(
      Array.from({ length: 5 }, () => inventoryService.ensureFor(product._id)),
    );

    expect(await Inventory.countDocuments({ product: product._id })).toBe(1);
  });
});

describe('vendor ownership (§33, rule 8)', () => {
  it("404s reading another vendor's inventory", async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productOfB = await stockedProduct(b.seller, 10);

    const res = await authed(a.token).get(`${INV}/${productOfB._id}`);
    expect(res.status).toBe(404);
  });

  it("404s adjusting another vendor's stock, and changes nothing", async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    const productOfB = await stockedProduct(b.seller, 10);

    const res = await authed(a.token)
      .post(`${INV}/${productOfB._id}/adjust`)
      .send({ setTo: 9999 });

    expect(res.status).toBe(404);
    expect(await availableOf(productOfB._id)).toBe(10);
  });

  it('lists only the vendor own inventory', async () => {
    const a = await approvedSeller();
    const b = await approvedSeller();
    await stockedProduct(a.seller, 10);
    await stockedProduct(b.seller, 10);

    const res = await authed(a.token).get(INV);
    expect(res.body.data).toHaveLength(1);
  });

  it('requires an approved seller on every route', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 5);
    const customer = await registerAndLogin();

    for (const [method, url] of [
      ['get', INV],
      ['get', `${INV}/${product._id}`],
      ['post', `${INV}/${product._id}/adjust`],
      ['patch', `${INV}/${product._id}/settings`],
    ]) {
      expect((await api()[method](url).send({})).status, `anon ${url}`).toBe(401);
      expect((await authed(customer.token)[method](url).send({})).status, `customer ${url}`).toBe(403);
    }
  });
});

describe('stock adjustment', () => {
  it('increases and decreases stock', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    const up = await authed(token).post(`${INV}/${product._id}/adjust`).send({ delta: 5 });
    expect(up.body.data.inventory.buckets.ALL.available).toBe(15);

    const down = await authed(token).post(`${INV}/${product._id}/adjust`).send({ delta: -3 });
    expect(down.body.data.inventory.buckets.ALL.available).toBe(12);
  });

  it('sets an absolute quantity', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    const res = await authed(token).post(`${INV}/${product._id}/adjust`).send({ setTo: 42 });
    expect(res.body.data.inventory.buckets.ALL.onHand).toBe(42);
  });

  it('refuses to take stock below zero', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 3);

    const res = await authed(token).post(`${INV}/${product._id}/adjust`).send({ delta: -10 });
    expect(res.status).toBe(400);
    expect(await availableOf(product._id)).toBe(3);
  });

  it('refuses to take on-hand below what is already reserved', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    // Hold 6 units against a real order.
    const order = await Order.create({
      orderNumber: 'ORD-TEST-1',
      user: new mongoose.Types.ObjectId(),
      items: [
        {
          product: product._id,
          seller: seller._id,
          name: 'x',
          sku: 'x',
          quantity: 6,
          unitPrice: 100,
          lineSubtotal: 600,
          taxRateBasisPoints: 0,
          taxAmount: 0,
          lineTotal: 600,
        },
      ],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: { subtotal: 600, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 600 },
    });

    await withTransaction((session) =>
      inventoryService.reserveForOrder({
        orderId: order._id,
        lines: [{ product: product._id, seller: seller._id, quantity: 6 }],
        session,
      }),
    );

    const res = await authed(token).post(`${INV}/${product._id}/adjust`).send({ setTo: 2 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reserved against live orders/i);
  });

  it('rejects both delta and setTo together', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    const res = await authed(token)
      .post(`${INV}/${product._id}/adjust`)
      .send({ delta: 1, setTo: 5 });
    expect(res.status).toBe(422);
  });

  it('writes an audit entry with before and after', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    await authed(token)
      .post(`${INV}/${product._id}/adjust`)
      .send({ setTo: 25, reason: 'Stock take' });

    const entry = await AuditLog.findOne({ action: 'STOCK_UPDATED', resourceType: 'Inventory' });
    expect(entry.before.onHand).toBe(10);
    expect(entry.after.onHand).toBe(25);
    expect(entry.message).toBe('Stock take');
  });

  it('updates settings without touching quantities', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    const res = await authed(token)
      .patch(`${INV}/${product._id}/settings`)
      .send({ lowStockThreshold: 5, unit: 'box' });

    expect(res.body.data.inventory.lowStockThreshold).toBe(5);
    expect(res.body.data.inventory.buckets.ALL.available).toBe(10);
  });

  it('flags low stock and out of stock', async () => {
    const { token, seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);

    await authed(token).patch(`${INV}/${product._id}/settings`).send({ lowStockThreshold: 5 });
    await authed(token).post(`${INV}/${product._id}/adjust`).send({ setTo: 4 });

    const low = await authed(token).get(`${INV}/${product._id}`);
    expect(low.body.data.inventory.isLowStock).toBe(true);
    expect(low.body.data.inventory.isOutOfStock).toBe(false);

    await authed(token).post(`${INV}/${product._id}/adjust`).send({ setTo: 0 });
    const out = await authed(token).get(`${INV}/${product._id}`);
    expect(out.body.data.inventory.isOutOfStock).toBe(true);
  });
});

describe('reservation — the A4 seam', () => {
  async function makeOrder(seller, product, quantity = 1) {
    return Order.create({
      orderNumber: `ORD-${Math.round(performance.now() * 1000)}`,
      user: new mongoose.Types.ObjectId(),
      items: [
        {
          product: product._id,
          seller: seller._id,
          name: 'x',
          sku: 'x',
          quantity,
          unitPrice: 100,
          lineSubtotal: 100 * quantity,
          taxRateBasisPoints: 0,
          taxAmount: 0,
          lineTotal: 100 * quantity,
        },
      ],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: { subtotal: 100, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 100 },
    });
  }

  const reserve = (order, product, seller, quantity) =>
    withTransaction((session) =>
      inventoryService.reserveForOrder({
        orderId: order._id,
        lines: [{ product: product._id, seller: seller._id, quantity }],
        session,
      }),
    );

  it('holds stock, moving it from available to reserved', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await makeOrder(seller, product, 3);

    const { reservationId } = await reserve(order, product, seller, 3);

    expect(reservationId).toBeTruthy();
    expect(await availableOf(product._id)).toBe(7);
    expect(await reservedOf(product._id)).toBe(3);
    // onHand is unchanged: the units are still physically there.
    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.onHand).toBe(10);
  });

  it('refuses when there is not enough, and holds nothing', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 2);
    const order = await makeOrder(seller, product, 5);

    await expect(reserve(order, product, seller, 5)).rejects.toThrow(/enough stock/i);

    expect(await availableOf(product._id)).toBe(2);
    expect(await reservedOf(product._id)).toBe(0);
  });

  it('rolls back EVERY line when one is short', async () => {
    const { seller } = await approvedSeller();
    const plenty = await stockedProduct(seller, 100);
    const scarce = await stockedProduct(seller, 1);
    const order = await makeOrder(seller, plenty, 1);

    await expect(
      withTransaction((session) =>
        inventoryService.reserveForOrder({
          orderId: order._id,
          lines: [
            { product: plenty._id, seller: seller._id, quantity: 5 },
            { product: scarce._id, seller: seller._id, quantity: 50 },
          ],
          session,
        }),
      ),
    ).rejects.toThrow();

    // The first line's hold was rolled back with the transaction.
    expect(await availableOf(plenty._id)).toBe(100);
    expect(await reservedOf(plenty._id)).toBe(0);
    expect(await availableOf(scarce._id)).toBe(1);
  });

  it('releases stock back', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await makeOrder(seller, product, 4);

    const { reservationId } = await reserve(order, product, seller, 4);
    expect(await availableOf(product._id)).toBe(6);

    await withTransaction((session) =>
      inventoryService.releaseReservation({ reservationId, session, reason: 'test' }),
    );

    expect(await availableOf(product._id)).toBe(10);
    expect(await reservedOf(product._id)).toBe(0);
  });

  it('is idempotent — a second release does not double-credit', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await makeOrder(seller, product, 4);
    const { reservationId } = await reserve(order, product, seller, 4);

    await withTransaction((session) => inventoryService.releaseReservation({ reservationId, session }));
    const second = await withTransaction((session) =>
      inventoryService.releaseReservation({ reservationId, session }),
    );

    expect(second.released).toBe(false);
    expect(await availableOf(product._id)).toBe(10);
  });

  it('commits a reservation, taking onHand down with reserved', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await makeOrder(seller, product, 4);
    const { reservationId } = await reserve(order, product, seller, 4);

    await withTransaction((session) => inventoryService.commitReservation({ reservationId, session }));

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.onHand).toBe(6);
    expect(inventory.buckets.ALL.reserved).toBe(0);
    expect(inventory.buckets.ALL.available).toBe(6);
  });

  it('refuses to reserve without the caller transaction', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await makeOrder(seller, product, 1);

    await expect(
      inventoryService.reserveForOrder({
        orderId: order._id,
        lines: [{ product: product._id, seller: seller._id, quantity: 1 }],
      }),
    ).rejects.toThrow(/transaction session/i);
  });

  it('holds nothing for an untracked product but still records the line', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 0);
    await Inventory.updateOne({ product: product._id }, { $set: { trackInventory: false } });
    const order = await makeOrder(seller, product, 99);

    const { reservationId } = await reserve(order, product, seller, 99);

    const reservation = await InventoryReservation.findById(reservationId);
    expect(reservation.lines[0].held).toBe(false);
    expect(await reservedOf(product._id)).toBe(0);
  });
});

describe('CONCURRENCY: stock cannot be sold twice or go negative', () => {
  it('two simultaneous buyers cannot both take the last unit', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 1);

    const orderA = await Order.create({
      orderNumber: 'ORD-A', user: new mongoose.Types.ObjectId(),
      items: [{ product: product._id, seller: seller._id, name: 'x', sku: 'x', quantity: 1, unitPrice: 100, lineSubtotal: 100, taxRateBasisPoints: 0, taxAmount: 0, lineTotal: 100 }],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: { subtotal: 100, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 100 },
    });
    const orderB = await Order.create({ ...orderA.toObject(), _id: undefined, orderNumber: 'ORD-B' });

    const results = await Promise.allSettled([
      withTransaction((session) =>
        inventoryService.reserveForOrder({ orderId: orderA._id, lines: [{ product: product._id, seller: seller._id, quantity: 1 }], session }),
      ),
      withTransaction((session) =>
        inventoryService.reserveForOrder({ orderId: orderB._id, lines: [{ product: product._id, seller: seller._id, quantity: 1 }], session }),
      ),
    ]);

    const winners = results.filter((r) => r.status === 'fulfilled');

    // EXACTLY one buyer gets it. Not two.
    expect(winners).toHaveLength(1);
    expect(await availableOf(product._id)).toBe(0);
    expect(await reservedOf(product._id)).toBe(1);
  });

  it('ten buyers racing for three units: exactly three succeed', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 3);

    const orders = [];
    for (let i = 0; i < 10; i += 1) {
      orders.push(
        await Order.create({
          orderNumber: `ORD-R${i}`, user: new mongoose.Types.ObjectId(),
          items: [{ product: product._id, seller: seller._id, name: 'x', sku: 'x', quantity: 1, unitPrice: 100, lineSubtotal: 100, taxRateBasisPoints: 0, taxAmount: 0, lineTotal: 100 }],
          shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
          billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
          totals: { subtotal: 100, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 100 },
        }),
      );
    }

    const results = await Promise.allSettled(
      orders.map((order) =>
        withTransaction((session) =>
          inventoryService.reserveForOrder({ orderId: order._id, lines: [{ product: product._id, seller: seller._id, quantity: 1 }], session }),
        ),
      ),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.available).toBe(0);
    expect(inventory.buckets.ALL.reserved).toBe(3);
    // The invariant, restated: onHand = available + reserved.
    expect(inventory.buckets.ALL.onHand).toBe(
      inventory.buckets.ALL.available + inventory.buckets.ALL.reserved,
    );
  });

  it('NEGATIVE STOCK IS UNREACHABLE under a heavy concurrent burst', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 5);

    // Every order is created BEFORE any reservation is fired. Interleaving the
    // two would start rejecting reservations while the loop is still awaiting
    // the next Order.create, i.e. before allSettled attaches a handler - which
    // Node reports as an unhandled rejection even though the test passes.
    const orders = [];
    for (let i = 0; i < 20; i += 1) {
      orders.push(
        await Order.create({
          orderNumber: `ORD-N${i}`, user: new mongoose.Types.ObjectId(),
          items: [{ product: product._id, seller: seller._id, name: 'x', sku: 'x', quantity: 2, unitPrice: 100, lineSubtotal: 200, taxRateBasisPoints: 0, taxAmount: 0, lineTotal: 200 }],
          shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
          billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
          totals: { subtotal: 200, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 200 },
        }),
      );
    }

    await Promise.allSettled(
      orders.map((order) =>
        withTransaction((session) =>
          inventoryService.reserveForOrder({ orderId: order._id, lines: [{ product: product._id, seller: seller._id, quantity: 2 }], session }),
        ),
      ),
    );

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.available).toBeGreaterThanOrEqual(0);
    expect(inventory.buckets.ALL.reserved).toBeLessThanOrEqual(5);
    expect(inventory.buckets.ALL.available + inventory.buckets.ALL.reserved).toBe(5);
  });
});

describe('reservation expiry', () => {
  it('restores the counters before retiring the row', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await Order.create({
      orderNumber: 'ORD-EXP', user: new mongoose.Types.ObjectId(),
      items: [{ product: product._id, seller: seller._id, name: 'x', sku: 'x', quantity: 4, unitPrice: 100, lineSubtotal: 400, taxRateBasisPoints: 0, taxAmount: 0, lineTotal: 400 }],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: { subtotal: 400, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 400 },
    });

    const { reservationId } = await withTransaction((session) =>
      inventoryService.reserveForOrder({ orderId: order._id, lines: [{ product: product._id, seller: seller._id, quantity: 4 }], session }),
    );

    expect(await availableOf(product._id)).toBe(6);

    // Backdate it past its expiry.
    await InventoryReservation.updateOne(
      { _id: reservationId },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );

    const swept = await inventoryService.releaseExpired();

    expect(swept.released).toBe(1);
    // Counters restored — this is what a TTL delete could never have done.
    expect(await availableOf(product._id)).toBe(10);
    expect(await reservedOf(product._id)).toBe(0);
    expect((await InventoryReservation.findById(reservationId)).status).toBe('EXPIRED');
  });

  it('leaves a live reservation alone', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const order = await Order.create({
      orderNumber: 'ORD-LIVE', user: new mongoose.Types.ObjectId(),
      items: [{ product: product._id, seller: seller._id, name: 'x', sku: 'x', quantity: 2, unitPrice: 100, lineSubtotal: 200, taxRateBasisPoints: 0, taxAmount: 0, lineTotal: 200 }],
      shippingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      billingAddress: { recipientName: 'a', recipientPhone: '1', line1: 'a', city: 'a', state: 'a', pincode: '600001' },
      totals: { subtotal: 200, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 200 },
    });

    await withTransaction((session) =>
      inventoryService.reserveForOrder({ orderId: order._id, lines: [{ product: product._id, seller: seller._id, quantity: 2 }], session }),
    );

    const swept = await inventoryService.releaseExpired();
    expect(swept.released).toBe(0);
    expect(await availableOf(product._id)).toBe(8);
  });
});

describe('ORDER INTEGRATION', () => {
  it('placing an order holds the stock', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const buyer = await buyerWithCart(product, 3);

    const order = await orderService.placeOrder(buyer.user.id, {
      shippingAddressId: buyer.addressId,
    });

    expect(order.stockReserved).toBe(true);
    expect(order.reservationId).toBeTruthy();
    expect(await availableOf(product._id)).toBe(7);
    expect(await reservedOf(product._id)).toBe(3);
  });

  it('an order that cannot be stocked is never written at all', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 1);
    const buyer = await buyerWithCart(product, 5);

    await expect(
      orderService.placeOrder(buyer.user.id, { shippingAddressId: buyer.addressId }),
    ).rejects.toThrow(/enough stock/i);

    // No half-placed order, and the cart survives so the customer can fix it.
    expect(await Order.countDocuments({})).toBe(0);
    expect(await availableOf(product._id)).toBe(1);
    const cart = await Cart.findOne({ user: buyer.user.id });
    expect(cart.items).toHaveLength(1);
  });

  it('cancelling an order gives the stock back', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 10);
    const buyer = await buyerWithCart(product, 4);

    const order = await orderService.placeOrder(buyer.user.id, {
      shippingAddressId: buyer.addressId,
    });
    expect(await availableOf(product._id)).toBe(6);

    const cancelled = await orderService.cancelByCustomer(order._id.toString(), buyer.user.id, {
      reason: 'Changed my mind',
    });

    expect(cancelled.status).toBe(ORDER_STATUS.CANCELLED);
    expect(cancelled.stockReserved).toBe(false);
    expect(await availableOf(product._id)).toBe(10);
    expect(await reservedOf(product._id)).toBe(0);
  });

  it('two buyers racing through real checkout: one order, one holds the stock', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 1);
    const alice = await buyerWithCart(product, 1);
    const bob = await buyerWithCart(product, 1);

    const results = await Promise.allSettled([
      orderService.placeOrder(alice.user.id, { shippingAddressId: alice.addressId }),
      orderService.placeOrder(bob.user.id, { shippingAddressId: bob.addressId }),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await Order.countDocuments({})).toBe(1);
    expect(await availableOf(product._id)).toBe(0);
  });
});

describe('customer-facing availability', () => {
  it('reports a band, never the exact figure', async () => {
    const { seller } = await approvedSeller();
    const product = await stockedProduct(seller, 137);

    const availability = await inventoryService.getAvailability(product._id);

    expect(availability.inStock).toBe(true);
    expect(availability.availabilityBand).toBe('IN_STOCK');
    // A competitor must not be able to read the seller's position.
    expect(JSON.stringify(availability)).not.toContain('137');
    expect(availability.onHand).toBeUndefined();
    expect(availability.reserved).toBeUndefined();
  });

  it('reports LOW when stock is thin, OUT_OF_STOCK at zero', async () => {
    const { seller } = await approvedSeller();
    const low = await stockedProduct(seller, 4);
    const none = await stockedProduct(seller, 0);

    expect((await inventoryService.getAvailability(low._id)).availabilityBand).toBe('LOW');
    expect((await inventoryService.getAvailability(none._id)).availabilityBand).toBe('OUT_OF_STOCK');
    expect((await inventoryService.getAvailability(none._id)).inStock).toBe(false);
  });

  it('treats a product with no inventory record as out of stock, not unlimited', async () => {
    const availability = await inventoryService.getAvailability(new mongoose.Types.ObjectId());
    expect(availability.inStock).toBe(false);
  });
});
