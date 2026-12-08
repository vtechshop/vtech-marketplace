import { describe, it, expect, beforeEach } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import { asLegacySharedOrder } from '../helpers/legacySharedOrder.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS, PAYMENT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import Order from '../../src/models/Order.js';
import Cart from '../../src/models/Cart.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import inventoryService from '../../src/services/inventory.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import {
  MULTI_SELLER_CART,
  MULTI_SELLER_ORDER,
  SHARED_ORDER_PAYMENT_REASON,
} from '../../src/domain/singleSellerOrder.js';

/**
 * ==========================================================================
 *  ONE RETAIL ORDER, ONE SELLER
 * ==========================================================================
 *
 * A cart spanning two sellers used to become one order carrying both. Every
 * seller transition refuses such an order (see multiSellerOrder.api.test.js),
 * so once paid it could never ship and its buyer could not cancel it. Until
 * orders are split per seller, checkout refuses a mixed cart — and nothing is
 * written on the way: no order, no stock hold, no payment.
 *
 * Assertions read the DATABASE, because a 409 that still wrote an order or
 * held stock is exactly the failure being tested for.
 */

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

async function vendorAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller, { stock = 50, ...overrides } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig(overrides),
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

const stockOf = async (product) => (await Inventory.findOne({ product: product._id }).lean()).buckets.ALL;

/** A customer with an address and these products in their cart, two of each. */
async function shopper(products) {
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const added = await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
  }
  return { ...customer, addressId: address.body.data.address.id };
}

const placeOrder = (customer) =>
  authed(customer.token).post(ORDERS).send({ shippingAddressId: customer.addressId });

beforeEach(() => {
  platformSettingsService.invalidate();
});

describe('a cart with items from more than one seller', () => {
  it('the checkout summary says so before anything is pressed, and numbers the sellers', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const drill = await retailProduct(alice.seller);
    const gloves = await retailProduct(alice.seller);
    const helmet = await retailProduct(bob.seller);
    const customer = await shopper([drill, helmet, gloves]);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);

    expect(summary.status).toBe(200);
    const { data } = summary.body;
    expect(data.sellerCount).toBe(2);
    expect(data.blockedReason).toBe(MULTI_SELLER_CART);
    // An address exists; the mixed cart alone is what stops the order.
    expect(data.addresses).toHaveLength(1);
    expect(data.canPlaceOrder).toBe(false);

    // Grouped by seller, numbered in cart order — never the seller's identity.
    const group = Object.fromEntries(data.lines.map((line) => [String(line.productId), line.sellerGroup]));
    expect(group[String(drill._id)]).toBe(1);
    expect(group[String(gloves._id)]).toBe(1);
    expect(group[String(helmet._id)]).toBe(2);
    expect(JSON.stringify(data)).not.toContain(String(alice.seller._id));
    expect(JSON.stringify(data)).not.toContain(String(bob.seller._id));

    // Still priced in full, so the customer sees what each part costs.
    expect(data.totals.grandTotal).toBeGreaterThan(0);
  });

  it('cannot become an order: 409 MULTI_SELLER_CART, and nothing is written or held', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const drill = await retailProduct(alice.seller);
    const helmet = await retailProduct(bob.seller);
    const customer = await shopper([drill, helmet]);
    const before = { drill: await stockOf(drill), helmet: await stockOf(helmet) };

    const placed = await placeOrder(customer);

    expect(placed.status).toBe(409);
    expect(placed.body.success).toBe(false);
    expect(placed.body.code).toBe('CONFLICT');
    expect(placed.body.errors).toEqual([{ field: 'cart', message: MULTI_SELLER_CART }]);
    expect(placed.body.message).toMatch(/items from 2 sellers/);
    expect(placed.body.message).toMatch(/one seller only/);

    // No order, so nothing exists that could be paid for.
    expect(await Order.countDocuments({ user: customer.user.id })).toBe(0);
    expect(await Payment.countDocuments({})).toBe(0);
    // No stock held for it.
    expect(await InventoryReservation.countDocuments({})).toBe(0);
    expect(await stockOf(drill)).toEqual(before.drill);
    expect(await stockOf(helmet)).toEqual(before.helmet);
    // And the cart is exactly as it was, so the customer can fix it.
    const cart = await Cart.findOne({ user: customer.user.id, channel: CHANNELS.B2C });
    expect(cart.items).toHaveLength(2);
  });

  it('checks out once the other seller\'s items are removed', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const drill = await retailProduct(alice.seller);
    const helmet = await retailProduct(bob.seller);
    const customer = await shopper([drill, helmet]);
    expect((await placeOrder(customer)).status).toBe(409);

    const cart = await authed(customer.token).get(CART);
    const helmetLine = cart.body.data.cart.lines.find((line) => String(line.productId) === String(helmet._id));
    expect(helmetLine, 'the helmet should be in the cart').toBeTruthy();
    const removed = await authed(customer.token).delete(`${CART}/items/${helmetLine.id}`);
    expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);
    expect(summary.body.data.blockedReason).toBeNull();
    expect(summary.body.data.canPlaceOrder).toBe(true);

    const placed = await placeOrder(customer);
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const order = await Order.findById(placed.body.data.order.id);
    expect(order.sellers.map(String)).toEqual([String(alice.seller._id)]);
  });
});

describe('a cart from one seller checks out exactly as before', () => {
  it('several products from one seller: summary open, order placed, stock held, payment started', async () => {
    const alice = await vendorAccount();
    const drill = await retailProduct(alice.seller);
    const gloves = await retailProduct(alice.seller);
    const customer = await shopper([drill, gloves]);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);
    expect(summary.status).toBe(200);
    expect(summary.body.data.sellerCount).toBe(1);
    expect(summary.body.data.blockedReason).toBeNull();
    expect(summary.body.data.canPlaceOrder).toBe(true);
    expect(new Set(summary.body.data.lines.map((line) => line.sellerGroup))).toEqual(new Set([1]));

    const placed = await placeOrder(customer);
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);

    const order = await Order.findById(placed.body.data.order.id);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.sellers).toHaveLength(1);
    expect(order.items).toHaveLength(2);
    // The same prices the summary showed.
    expect(order.totals.grandTotal).toBe(summary.body.data.totals.grandTotal);
    expect(order.totals.deliveryTotal).toBe(summary.body.data.totals.deliveryTotal);
    // Stock held, cart emptied.
    expect(order.stockReserved).toBe(true);
    expect((await stockOf(drill)).reserved).toBe(2);
    expect((await Cart.findOne({ user: customer.user.id, channel: CHANNELS.B2C })).items).toHaveLength(0);

    const initiated = await authed(customer.token).post(PAYMENTS).send({ orderId: order.id, method: 'UPI' });
    expect(initiated.status, JSON.stringify(initiated.body)).toBeLessThan(300);
    expect(initiated.body.data.payment.paymentId).toBeTruthy();
  });
});

/**
 * An order carrying two sellers can only exist if it was placed before this
 * rule: a real order for one seller, rewritten as the old checkout wrote the
 * combined basket (tests/helpers/legacySharedOrder.js).
 */
async function sharedLegacyOrder() {
  const alice = await vendorAccount();
  const bob = await vendorAccount();
  const drill = await retailProduct(alice.seller);
  const helmet = await retailProduct(bob.seller);
  const customer = await shopper([drill]);

  const placed = await placeOrder(customer);
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;

  await asLegacySharedOrder(orderId, [{ product: helmet, quantity: 2 }]);
  expect((await Order.findById(orderId)).sellers).toHaveLength(2);

  return { customer, orderId, drill };
}

describe('a shared order placed before the rule cannot be paid for', () => {
  it('refuses an online payment on both routes, and opens no payment', async () => {
    const { customer, orderId } = await sharedLegacyOrder();

    const viaPayments = await authed(customer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    const viaOrder = await authed(customer.token).post(`${ORDERS}/${orderId}/payment/initiate`).send({ method: 'UPI' });

    for (const response of [viaPayments, viaOrder]) {
      expect(response.status).toBe(409);
      expect(response.body.errors).toEqual([{ field: 'order', message: MULTI_SELLER_ORDER }]);
      expect(response.body.message).toBe(SHARED_ORDER_PAYMENT_REASON);
    }
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.PENDING);
  });

  it('offers no cash on delivery, says why, and refuses to confirm it', async () => {
    await platformSettingsService.update({ cod: { enabled: true, maxOrderAmount: null } });
    platformSettingsService.invalidate();
    const { customer, orderId } = await sharedLegacyOrder();

    const options = await authed(customer.token).get(`${ORDERS}/${orderId}/payment-options`);
    expect(options.status).toBe(200);
    const cod = options.body.data.methods.find((method) => method.method === 'COD');
    expect(cod).toEqual({ method: 'COD', available: false, reason: SHARED_ORDER_PAYMENT_REASON });

    const confirmed = await authed(customer.token).post(`${ORDERS}/${orderId}/cod`).send({});
    expect(confirmed.status).toBe(409);
    expect(confirmed.body.message).toBe(SHARED_ORDER_PAYMENT_REASON);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('can still be cancelled by its buyer, which gives the stock back', async () => {
    const { customer, orderId, drill } = await sharedLegacyOrder();
    expect((await stockOf(drill)).reserved).toBe(2);

    const cancelled = await authed(customer.token).post(`${ORDERS}/${orderId}/cancel`).send({});
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
    expect((await stockOf(drill)).reserved).toBe(0);
  });
});
