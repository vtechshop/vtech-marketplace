import { describe, it, expect, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, PAYMENT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * /api/v1/customer/orders
 *
 * The questions that matter, in order:
 *   1. Can a client influence any amount that gets charged?   (rule 11)
 *   2. Is the order a faithful snapshot of what was agreed?   (§39-style)
 *   3. Can one customer reach another customer's order?       (§33, rule 8)
 *   4. Do the two missing Person 2 dependencies fail HONESTLY
 *      rather than silently succeeding?
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

async function publishedProduct(overrides = {}, b2cOverrides = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(b2cOverrides),
    ...overrides,
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  // Phase D: an order now HOLDS stock, so a product with none cannot be
  // bought. Seeding it is part of a valid fixture, not a workaround - it is
  // what a real seller does before their listing can sell anything.
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 500, 'buckets.ALL.available': 500 } },
  );

  return product;
}

/** A signed-in customer with one address and a cart holding one product. */
async function readyToCheckout({ quantity = 2, b2c = {}, productOverrides = {} } = {}) {
  const session = await registerAndLogin();
  const product = await publishedProduct(productOverrides, b2c);

  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token)
    .post(`${CART}/items`)
    .send({ productId: product.id, quantity });

  return { ...session, product, addressId: address.body.data.address.id };
}

describe('checkout summary', () => {
  it('computes subtotal, tax and total server-side', async () => {
    const { token } = await readyToCheckout({
      quantity: 2,
      b2c: {
        mrp: toMinor('500.00'),
        retailPrice: toMinor('400.00'),
        offerPrice: toMinor('300.00'),
        taxRateBasisPoints: 1800,
        deliveryChargeMinor: toMinor('40.00'),
        freeDeliveryThresholdMinor: undefined,
      },
    });

    const res = await authed(token).get(`${ORDERS}/checkout-summary`);

    expect(res.status).toBe(200);
    const { totals } = res.body.data;

    // 2 × ₹300 = ₹600 subtotal; 18% tax = ₹108; ₹40 delivery; ₹748 total.
    expect(totals.subtotal).toBe(toMinor('600.00'));
    expect(totals.taxTotal).toBe(toMinor('108.00'));
    expect(totals.deliveryTotal).toBe(toMinor('40.00'));
    expect(totals.grandTotal).toBe(toMinor('748.00'));
  });

  it('keeps every total an exact integer of paise', async () => {
    const { token } = await readyToCheckout({
      quantity: 3,
      b2c: {
        mrp: toMinor('100.00'),
        retailPrice: toMinor('99.99'),
        offerPrice: undefined,
        taxRateBasisPoints: 500,
        deliveryChargeMinor: 0,
        freeDeliveryThresholdMinor: undefined,
      },
    });

    const { totals } = (await authed(token).get(`${ORDERS}/checkout-summary`)).body.data;

    // 3 × 9999 = 29997 paise; 5% = 1499.85 -> 1500 half-up.
    expect(totals.subtotal).toBe(29997);
    expect(totals.taxTotal).toBe(1500);
    expect(totals.grandTotal).toBe(31497);
    for (const value of Object.values(totals)) expect(Number.isInteger(value)).toBe(true);
  });

  it('waives delivery above the free threshold', async () => {
    const { token } = await readyToCheckout({
      quantity: 5,
      b2c: {
        mrp: toMinor('200.00'),
        retailPrice: toMinor('200.00'),
        offerPrice: undefined,
        deliveryChargeMinor: toMinor('50.00'),
        freeDeliveryThresholdMinor: toMinor('500.00'),
      },
    });

    const { totals } = (await authed(token).get(`${ORDERS}/checkout-summary`)).body.data;
    // ₹1000 subtotal clears the ₹500 threshold.
    expect(totals.deliveryTotal).toBe(0);
  });

  it('offers the saved addresses and reports readiness', async () => {
    const { token } = await readyToCheckout();
    const res = await authed(token).get(`${ORDERS}/checkout-summary`);

    expect(res.body.data.addresses).toHaveLength(1);
    expect(res.body.data.canPlaceOrder).toBe(true);
  });

  it('refuses an empty cart', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${ORDERS}/checkout-summary`);
    expect(res.status).toBe(400);
  });

  it('refuses when an item became unavailable', async () => {
    const { token, product } = await readyToCheckout();

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).get(`${ORDERS}/checkout-summary`);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no longer available/i);
  });
});

describe('placing an order', () => {
  it('creates the order, snapshots it and empties the cart', async () => {
    const { token, addressId, product } = await readyToCheckout({
      quantity: 2,
      b2c: {
        mrp: toMinor('500.00'),
        retailPrice: toMinor('400.00'),
        offerPrice: toMinor('300.00'),
        taxRateBasisPoints: 1800,
        deliveryChargeMinor: 0,
        freeDeliveryThresholdMinor: undefined,
      },
    });

    const res = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    expect(res.status).toBe(201);
    const order = res.body.data.order;

    expect(order.orderNumber).toMatch(/^ORD-/);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.PENDING);
    expect(order.items).toHaveLength(1);
    expect(order.items[0].productId).toBe(product.id);
    expect(order.totals.grandTotal).toBe(toMinor('708.00')); // 600 + 108 tax

    // The cart is emptied in the same transaction.
    const cart = await authed(token).get(CART);
    expect(cart.body.data.cart.lines).toHaveLength(0);
  });

  it('snapshots the PRICE so a later reprice cannot change it', async () => {
    const { token, addressId, product } = await readyToCheckout({
      quantity: 1,
      b2c: {
        mrp: toMinor('500.00'),
        retailPrice: toMinor('500.00'),
        offerPrice: undefined,
        taxRateBasisPoints: 0,
        deliveryChargeMinor: 0,
        freeDeliveryThresholdMinor: undefined,
      },
    });

    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });
    const orderId = placed.body.data.order.id;

    // The seller changes the price after the order was placed.
    product.b2c.retailPrice = toMinor('50.00');
    product.b2c.mrp = toMinor('50.00');
    await product.save();

    const res = await authed(token).get(`${ORDERS}/${orderId}`);
    // An order records what was charged, not what the product costs today.
    expect(res.body.data.order.items[0].unitPrice).toBe(toMinor('500.00'));
    expect(res.body.data.order.totals.grandTotal).toBe(toMinor('500.00'));
  });

  it('snapshots the ADDRESS so editing it later does not rewrite history', async () => {
    const { token, addressId } = await readyToCheckout();

    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });
    const orderId = placed.body.data.order.id;

    await authed(token).patch(`${ADDRESSES}/${addressId}`).send({ city: 'Somewhere Else' });

    const res = await authed(token).get(`${ORDERS}/${orderId}`);
    expect(res.body.data.order.shippingAddress.city).toBe('Chennai');
  });

  it('survives the address being deleted afterwards', async () => {
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    await authed(token).delete(`${ADDRESSES}/${addressId}`);

    const res = await authed(token).get(`${ORDERS}/${placed.body.data.order.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.order.shippingAddress.recipientName).toBe('Test Recipient');
  });

  it('ignores prices and totals sent by the client', async () => {
    const { token, addressId } = await readyToCheckout({
      quantity: 2,
      b2c: {
        mrp: toMinor('400.00'),
        retailPrice: toMinor('400.00'),
        offerPrice: undefined,
        taxRateBasisPoints: 0,
        deliveryChargeMinor: 0,
        freeDeliveryThresholdMinor: undefined,
      },
    });

    const res = await authed(token).post(ORDERS).send({
      shippingAddressId: addressId,
      totals: { grandTotal: 1, subtotal: 1 },
      items: [{ productId: 'x', quantity: 999, unitPrice: 1 }],
      grandTotal: 1,
    });

    expect(res.status).toBe(201);
    // 2 × ₹400. Nothing the client sent survived.
    expect(res.body.data.order.totals.grandTotal).toBe(toMinor('800.00'));
    expect(res.body.data.order.items).toHaveLength(1);
    expect(res.body.data.order.items[0].quantity).toBe(2);
  });

  it("refuses another customer's address", async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();

    const res = await authed(alice.token)
      .post(ORDERS)
      .send({ shippingAddressId: bob.addressId });

    expect(res.status).toBe(400);
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('refuses an empty cart', async () => {
    const { token } = await registerAndLogin();
    const address = await authed(token).post(ADDRESSES).send(addressInput());

    const res = await authed(token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });

    expect(res.status).toBe(400);
  });

  it('writes no order when an item became unavailable', async () => {
    const { token, addressId, product } = await readyToCheckout();

    product.status = PRODUCT_STATUS.ARCHIVED;
    await product.save();

    const res = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    expect(res.status).toBe(400);
    // A customer must never hold an order for a delisted product.
    expect(await Order.countDocuments({})).toBe(0);
  });

  it('HOLDS stock as part of placing the order', async () => {
    // Updated in Phase D. Through A4 this asserted stockReserved:false, which
    // was the honest answer while inventoryService did not exist. It exists
    // now, so the truth this spec locks has changed with it.
    const { token, addressId, product } = await readyToCheckout({ quantity: 2 });
    const res = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    expect(res.body.data.order.stockReserved).toBe(true);

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.reserved).toBe(2);
    expect(inventory.buckets.ALL.available).toBe(498);
  });

  it('refuses an order the seller cannot stock', async () => {
    const { token, addressId, product } = await readyToCheckout({ quantity: 2 });
    await Inventory.updateOne(
      { product: product._id },
      { $set: { 'buckets.ALL.onHand': 1, 'buckets.ALL.available': 1 } },
    );

    const res = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/enough stock/i);
    expect(await Order.countDocuments({})).toBe(0);
  });
});

describe('order history and detail', () => {
  it('lists only the customer own orders, newest first', async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();

    await authed(alice.token).post(ORDERS).send({ shippingAddressId: alice.addressId });
    await authed(bob.token).post(ORDERS).send({ shippingAddressId: bob.addressId });

    const res = await authed(alice.token).get(ORDERS);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.meta.pagination.total).toBe(1);
  });

  it('paginates', async () => {
    const session = await readyToCheckout();

    for (let i = 0; i < 3; i += 1) {
      await authed(session.token)
        .post(`${CART}/items`)
        .send({ productId: session.product.id, quantity: 1 });
      await authed(session.token).post(ORDERS).send({ shippingAddressId: session.addressId });
    }

    const res = await authed(session.token).get(`${ORDERS}?page=1&limit=2`);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta.pagination.totalPages).toBe(2);
  });

  it('returns a full detail with a timeline', async () => {
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    const res = await authed(token).get(`${ORDERS}/${placed.body.data.order.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.order.timeline.map((event) => event.status)).toEqual([
      ORDER_STATUS.PENDING,
      ORDER_STATUS.PAYMENT_PENDING,
    ]);
    expect(res.body.data.canCancel).toBe(true);
  });

  it("404s on another customer's order", async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();

    const placed = await authed(bob.token).post(ORDERS).send({ shippingAddressId: bob.addressId });

    const res = await authed(alice.token).get(`${ORDERS}/${placed.body.data.order.id}`);
    expect(res.status).toBe(404);
  });

  it('404s identically for a foreign order and a missing one', async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();
    const placed = await authed(bob.token).post(ORDERS).send({ shippingAddressId: bob.addressId });

    const foreign = await authed(alice.token).get(`${ORDERS}/${placed.body.data.order.id}`);
    const missing = await authed(alice.token).get(
      `${ORDERS}/${new mongoose.Types.ObjectId()}`,
    );

    expect(foreign.status).toBe(missing.status);
    expect(foreign.body.message).toBe(missing.body.message);
  });

  it('rejects every route without a token', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    for (const [method, url] of [
      ['get', ORDERS],
      ['post', ORDERS],
      ['get', `${ORDERS}/checkout-summary`],
      ['get', `${ORDERS}/${id}`],
      ['post', `${ORDERS}/${id}/cancel`],
      ['post', `${ORDERS}/${id}/payment/initiate`],
    ]) {
      const res = await api()[method](url).send({});
      expect(res.status, `${method} ${url}`).toBe(401);
    }
  });
});

describe('cancellation', () => {
  it('lets a customer cancel while payment is pending', async () => {
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    const res = await authed(token)
      .post(`${ORDERS}/${placed.body.data.order.id}/cancel`)
      .send({ reason: 'Changed my mind' });

    expect(res.status).toBe(200);
    expect(res.body.data.order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(res.body.data.order.cancellationReason).toBe('Changed my mind');
  });

  it('refuses to cancel twice', async () => {
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });
    const orderId = placed.body.data.order.id;

    await authed(token).post(`${ORDERS}/${orderId}/cancel`).send({});
    const again = await authed(token).post(`${ORDERS}/${orderId}/cancel`).send({});

    expect(again.status).toBe(400);
  });

  it('refuses to cancel once the order has moved past payment', async () => {
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    // Simulate the state Person 2's fulfilment would produce.
    const order = await Order.findById(placed.body.data.order.id);
    order.status = ORDER_STATUS.PROCESSING;
    await order.save();

    const res = await authed(token).post(`${ORDERS}/${placed.body.data.order.id}/cancel`).send({});

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no longer be cancelled/i);
  });

  it("cannot cancel another customer's order", async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();
    const placed = await authed(bob.token).post(ORDERS).send({ shippingAddressId: bob.addressId });

    const res = await authed(alice.token)
      .post(`${ORDERS}/${placed.body.data.order.id}/cancel`)
      .send({});

    expect(res.status).toBe(404);

    const check = await authed(bob.token).get(`${ORDERS}/${placed.body.data.order.id}`);
    expect(check.body.data.order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });
});

describe('the Person 2 dependencies are connected, and still fail honestly', () => {
  it('payment initiation opens a real attempt WITHOUT marking the order paid', async () => {
    // Updated in Phase E. Through D this asserted 503 "paymentService does not
    // exist", which was the honest answer while it did not. It does now, so the
    // truth this spec locks changed with it - the assertion is inverted rather
    // than deleted, because the half that matters is unchanged: initiating a
    // payment must NEVER be what makes an order paid.
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    const res = await authed(token)
      .post(`${ORDERS}/${placed.body.data.order.id}/payment/initiate`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.data.payment.paymentId).toBeTruthy();
    expect(res.body.data.payment.status).toBe('PENDING');

    // Crucially, and unchanged from A4: the order is NOT paid.
    const check = await authed(token).get(`${ORDERS}/${placed.body.data.order.id}`);
    expect(check.body.data.order.paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);
    expect(check.body.data.order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('still enforces ownership before anything else', async () => {
    const alice = await readyToCheckout();
    const bob = await readyToCheckout();
    const placed = await authed(bob.token).post(ORDERS).send({ shippingAddressId: bob.addressId });

    const res = await authed(alice.token)
      .post(`${ORDERS}/${placed.body.data.order.id}/payment/initiate`)
      .send({});

    // 404 (not yours). Ownership is resolved before a payment can be opened.
    expect(res.status).toBe(404);
  });

  it('holds a reservation and stops at PAYMENT_PENDING until payment is verified', async () => {
    // Inventory is connected (D) and payment is connected (E). Placing an order
    // still only gets as far as PAYMENT_PENDING: money has to be verified with
    // the provider before CONFIRMED, and placement alone verifies nothing.
    const { token, addressId } = await readyToCheckout();
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    const order = await Order.findById(placed.body.data.order.id);
    expect(order.stockReserved).toBe(true);
    expect(order.reservationId).not.toBeNull();
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('cancelling releases the held stock in the same transaction', async () => {
    const { token, addressId, product } = await readyToCheckout({ quantity: 3 });
    const placed = await authed(token).post(ORDERS).send({ shippingAddressId: addressId });

    expect((await Inventory.findOne({ product: product._id })).buckets.ALL.reserved).toBe(3);

    await authed(token).post(`${ORDERS}/${placed.body.data.order.id}/cancel`).send({});

    const inventory = await Inventory.findOne({ product: product._id });
    expect(inventory.buckets.ALL.reserved).toBe(0);
    expect(inventory.buckets.ALL.available).toBe(500);
  });
});
